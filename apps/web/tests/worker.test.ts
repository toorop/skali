import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import initialMigrationSql from '../migrations/0001_initial.sql?raw';
import viewsMigrationSql from '../migrations/0002_video_views.sql?raw';
import downloadMigrationSql from '../migrations/0003_video_download.sql?raw';
import passwordsMigrationSql from '../migrations/0004_video_passwords.sql?raw';
import { createAuthToken, ensureAdminBootstrap } from '../src/worker/services/auth';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../src/worker/db/schema';
import type { Env } from '../src/worker/env';

const testEnv = env as unknown as Env;

async function applyMigrations() {
  for (const sql of [
    initialMigrationSql,
    viewsMigrationSql,
    downloadMigrationSql,
    passwordsMigrationSql,
  ]) {
    const withoutComments = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    const statements = withoutComments
      .split(/;\s*(?:\r?\n|$)/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of statements) {
      await testEnv.DB.prepare(stmt).run();
    }
  }
}

async function loginAs(email: string): Promise<string> {
  const db = drizzle(testEnv.DB, { schema });
  const user = await ensureAdminBootstrap(db, testEnv, email);
  if (!user) throw new Error(`User not found: ${email}`);
  const { rawToken } = await createAuthToken(db, user.id, 'login');
  const res = await SELF.fetch(
    `http://localhost/api/auth/verify?token=${encodeURIComponent(rawToken)}&mode=json`,
    { headers: { Accept: 'application/json' } },
  );
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie');
  expect(setCookie).toContain('skali_session=');
  return setCookie!.split(';')[0]!;
}

describe('Skali Worker E2E (Auth, Uploads, ACL, HMAC Streaming, FTS5, OG)', () => {
  let adminCookie: string;
  let apiKeyRaw: string;

  beforeAll(async () => {
    await applyMigrations();
    adminCookie = await loginAs('admin@test.local');
  });

  it('health endpoint responds ok with version', async () => {
    const res = await SELF.fetch('http://localhost/api/health');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { status: string; version: string } };
    expect(json.data.status).toBe('ok');
    expect(json.data.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('magic link enforces one-time use and neutral allowlist response', async () => {
    const unknownRes = await SELF.fetch('http://localhost/api/auth/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'stranger@example.com' }),
    });
    expect(unknownRes.status).toBe(200);

    const db = drizzle(testEnv.DB, { schema });
    const admin = await ensureAdminBootstrap(db, testEnv, 'admin@test.local');
    const { rawToken } = await createAuthToken(db, admin!.id, 'login');

    const first = await SELF.fetch(
      `http://localhost/api/auth/verify?token=${encodeURIComponent(rawToken)}&mode=json`,
      { headers: { Accept: 'application/json' } },
    );
    expect(first.status).toBe(200);

    // Reusing the same token must fail
    const second = await SELF.fetch(
      `http://localhost/api/auth/verify?token=${encodeURIComponent(rawToken)}&mode=json`,
      { headers: { Accept: 'application/json' } },
    );
    expect(second.status).toBe(401);
  });

  it('creates API key, uploads video via signed direct URLs, streams via HMAC, enforces ACL & FTS5 & OG', async () => {
    // 1. Create API key as admin
    const keyRes = await SELF.fetch('http://localhost/api/admin/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Test Desktop' }),
    });
    expect(keyRes.status).toBe(201);
    const keyJson = (await keyRes.json()) as { data: { apiKey: { id: string; rawKey: string } } };
    apiKeyRaw = keyJson.data.apiKey.rawKey;
    expect(apiKeyRaw.startsWith('skl_')).toBe(true);

    // 2. Init upload using Bearer API key + X-Skali-Client desktop version tracking
    const initRes = await SELF.fetch('http://localhost/api/uploads/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeyRaw}`,
        'X-Skali-Client': 'desktop/0.1.0',
      },
      body: JSON.stringify({
        title: 'Vacances Bretagne 2025',
        description: 'Balade sur la côte sauvage et coucher de soleil',
        recordedAt: '2025-07-14',
        durationSec: 120,
        width: 1920,
        height: 1080,
        fps: 30,
        chapters: [{ startSec: 0, title: 'Plage du matin' }],
        tags: ['vacances', 'bretagne'],
        autoThumbnails: ['thumbs/auto_0.webp', 'thumbs/auto_1.webp'],
      }),
    });
    expect(initRes.status).toBe(201);
    const {
      data: { videoId },
    } = (await initRes.json()) as { data: { videoId: string } };

    // 3. Path traversal must be rejected on presign
    const badPresign = await SELF.fetch(`http://localhost/api/uploads/${videoId}/presign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeyRaw}`,
      },
      body: JSON.stringify({ files: [{ path: '../other/secret.m3u8' }] }),
    });
    expect(badPresign.status).toBe(400);

    // 4. Presign valid HLS + thumb + sprite files
    const presignRes = await SELF.fetch(`http://localhost/api/uploads/${videoId}/presign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeyRaw}`,
      },
      body: JSON.stringify({
        files: [
          { path: 'hls/master.m3u8' },
          { path: 'hls/v0/seg_00001.m4s' },
          { path: 'thumbs/auto_0.webp' },
          { path: 'sprite/sprite.vtt' },
        ],
      }),
    });
    expect(presignRes.status).toBe(200);
    const {
      data: { urls },
    } = (await presignRes.json()) as {
      data: { urls: Array<{ path: string; putUrl: string; contentType: string }> };
    };

    // 5. PUT files directly using the signed URLs
    const payloadMap: Record<string, string> = {
      'hls/master.m3u8': '#EXTM3U\n#EXT-X-VERSION:7\nv0/playlist.m3u8\n',
      'hls/v0/seg_00001.m4s': 'FAKE_FMP4_BYTES',
      'thumbs/auto_0.webp': 'FAKE_WEBP_BYTES',
      'sprite/sprite.vtt': 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nsprite.webp#xywh=0,0,160,90\n',
    };
    for (const u of urls) {
      const putRes = await SELF.fetch(u.putUrl.replace('http://localhost:5173', 'http://localhost'), {
        method: 'PUT',
        headers: { 'Content-Type': u.contentType },
        body: payloadMap[u.path]!,
      });
      expect(putRes.status).toBe(200);
    }

    // 6. Complete upload -> becomes ready draft
    const completeRes = await SELF.fetch(`http://localhost/api/uploads/${videoId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeyRaw}`,
      },
      body: JSON.stringify({ sizeBytes: 1024 }),
    });
    expect(completeRes.status).toBe(200);

    // 7. Draft is hidden from anonymous users & FTS5 search & OG
    const anonVideo = await SELF.fetch(`http://localhost/api/videos/${videoId}`);
    expect(anonVideo.status).toBe(401);

    const anonSearch = await SELF.fetch('http://localhost/api/search?q=bretagne');
    const anonSearchJson = (await anonSearch.json()) as { data: { videos: unknown[] } };
    expect(anonSearchJson.data.videos.length).toBe(0);

    const ogHome = await SELF.fetch('http://localhost/');
    const ogHomeHtml = await ogHome.text();
    expect(ogHomeHtml).toContain('/og-default.png');
    expect(ogHomeHtml).toContain('og:image:width');

    const ogDraft = await SELF.fetch(`http://localhost/v/${videoId}`);
    const ogDraftHtml = await ogDraft.text();
    expect(ogDraftHtml).not.toContain('Vacances Bretagne 2025');
    expect(ogDraftHtml).toContain('/og-default.png');

    // 8. Admin can search via FTS5 (accent-insensitive)
    const adminSearch = await SELF.fetch('http://localhost/api/search?q=cote', {
      headers: { Cookie: adminCookie },
    });
    const adminSearchJson = (await adminSearch.json()) as { data: { videos: Array<{ id: string }> } };
    expect(adminSearchJson.data.videos.map((v) => v.id)).toContain(videoId);

    // 9. Create group & invite viewer user, restrict video to that group
    const grpRes = await SELF.fetch('http://localhost/api/admin/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Famille' }),
    });
    expect(grpRes.status).toBe(201);
    const {
      data: { group },
    } = (await grpRes.json()) as { data: { group: { id: string } } };

    const invRes = await SELF.fetch('http://localhost/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        email: 'mamie@test.local',
        displayName: 'Mamie',
        groupIds: [group.id],
        sendEmail: false,
      }),
    });
    expect(invRes.status).toBe(201);
    const invJson = (await invRes.json()) as { data: { inviteUrl: string } };
    expect(invJson.data.inviteUrl).toContain('/api/auth/verify?token=');

    // Log in as viewer via invite link
    const viewerVerify = await SELF.fetch(
      invJson.data.inviteUrl.replace('http://localhost:5173', 'http://localhost') + '&mode=json',
      { headers: { Accept: 'application/json' } },
    );
    expect(viewerVerify.status).toBe(200);
    const viewerCookie = viewerVerify.headers.get('set-cookie')!.split(';')[0]!;

    // Restrict video to group 'Famille'
    const patchRes = await SELF.fetch(`http://localhost/api/admin/videos/${videoId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        visibility: 'restricted',
        access: { userIds: [], groupIds: [group.id] },
      }),
    });
    expect(patchRes.status).toBe(200);

    // Viewer in group can view & obtain private HMAC playback token
    const playRes = await SELF.fetch(`http://localhost/api/videos/${videoId}/playback`, {
      method: 'POST',
      headers: { Cookie: viewerCookie },
    });
    expect(playRes.status).toBe(200);
    const {
      data: { masterUrl, mode },
    } = (await playRes.json()) as { data: { masterUrl: string; mode: string } };
    expect(mode).toBe('r');

    // Fetch master.m3u8 via HMAC URL -> succeeds with private Cache-Control
    const hlsRes = await SELF.fetch(`http://localhost${masterUrl}`);
    expect(hlsRes.status).toBe(200);
    expect(hlsRes.headers.get('cache-control')).toContain('private');
    expect(await hlsRes.text()).toContain('#EXTM3U');

    // Tampered HMAC token must be rejected with 403
    const urlParts = masterUrl.split('/');
    urlParts[3] = `${urlParts[3]}X`;
    const tamperedRes = await SELF.fetch(`http://localhost${urlParts.join('/')}`);
    expect(tamperedRes.status).toBe(403);

    // Invalid relative path must be rejected with 400
    const badPathRes = await SELF.fetch(
      `http://localhost${masterUrl.replace('hls/master.m3u8', 'secret/file.txt')}`,
    );
    expect(badPathRes.status).toBe(400);

    // Upload pre-generated OG card via admin endpoint -> used by /s/:token and public /v/:id
    const ogForm = new FormData();
    ogForm.append('file', new File(['FAKE_OG_JPEG_BYTES'], 'og.jpg', { type: 'image/jpeg' }));
    const ogUploadRes = await SELF.fetch(`http://localhost/api/admin/videos/${videoId}/og-card`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: ogForm,
    });
    expect(ogUploadRes.status).toBe(200);

    // 10. Share link grants anonymous playback & OG preview, then revocation blocks both
    const shareRes = await SELF.fetch('http://localhost/api/admin/share-links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ targetType: 'video', targetId: videoId, label: 'Cousin' }),
    });
    expect(shareRes.status).toBe(201);
    const {
      data: { shareLink },
    } = (await shareRes.json()) as { data: { shareLink: { id: string; token: string } } };

    const shareOgRes = await SELF.fetch(`http://localhost/s/${shareLink.token}`);
    const shareOgHtml = await shareOgRes.text();
    expect(shareOgHtml).toContain('Vacances Bretagne 2025');
    expect(shareOgHtml).toContain('thumbs/og.jpg');

    const sharePlay = await SELF.fetch(
      `http://localhost/api/videos/${videoId}/playback?share=${shareLink.token}`,
      { method: 'POST' },
    );
    expect(sharePlay.status).toBe(200);

    // Revoke share link
    await SELF.fetch(`http://localhost/api/admin/share-links/${shareLink.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    const revokedPlay = await SELF.fetch(
      `http://localhost/api/videos/${videoId}/playback?share=${shareLink.token}`,
      { method: 'POST' },
    );
    expect(revokedPlay.status).toBe(401);

    const revokedOgRes = await SELF.fetch(`http://localhost/s/${shareLink.token}`);
    const revokedOgHtml = await revokedOgRes.text();
    expect(revokedOgHtml).not.toContain('Vacances Bretagne 2025');
    expect(revokedOgHtml).toContain('/og-default.png');

    // 11. Switch video to public -> OG tags injected with thumbs/og.jpg & public edge cache headers set
    await SELF.fetch(`http://localhost/api/admin/videos/${videoId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ visibility: 'public' }),
    });

    const ogPub = await SELF.fetch(`http://localhost/v/${videoId}`);
    const ogPubHtml = await ogPub.text();
    expect(ogPubHtml).toContain('og:title');
    expect(ogPubHtml).toContain('Vacances Bretagne 2025');
    expect(ogPubHtml).toContain('thumbs/og.jpg');
    expect(ogPubHtml).toContain('property="og:video"');
    expect(ogPubHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(ogPubHtml).toContain('application/json+oembed');

    // Verify oEmbed JSON endpoint for public video
    const oembedRes = await SELF.fetch(
      `http://localhost/api/oembed?url=${encodeURIComponent(`http://localhost/v/${videoId}`)}`,
    );
    expect(oembedRes.status).toBe(200);
    const oembedJson = (await oembedRes.json()) as { type: string; html: string; title: string };
    expect(oembedJson.type).toBe('video');
    expect(oembedJson.title).toBe('Vacances Bretagne 2025');
    expect(oembedJson.html).toContain(`/embed/${videoId}`);

    // Verify custom site OG card + tagline + legal settings
    await SELF.fetch('http://localhost/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        siteName: 'Skali Famille',
        tagline: 'Nos meilleurs souvenirs',
        legal: {
          publisherName: 'Jean Dupont',
          contactEmail: 'contact@example.com',
          hostingProvider: 'Cloudflare, Inc.',
        },
      }),
    });
    const meWithLegal = (await (await SELF.fetch('http://localhost/api/auth/me')).json()) as {
      data: {
        site: {
          legal: { publisherName: string; contactEmail: string; hostingProvider: string };
        };
      };
    };
    expect(meWithLegal.data.site.legal.publisherName).toBe('Jean Dupont');
    expect(meWithLegal.data.site.legal.contactEmail).toBe('contact@example.com');
    expect(meWithLegal.data.site.legal.hostingProvider).toBe('Cloudflare, Inc.');
    const siteOgForm = new FormData();
    siteOgForm.append('file', new File(['FAKE_SITE_OG_BYTES'], 'og-default.jpg', { type: 'image/jpeg' }));
    const siteOgRes = await SELF.fetch('http://localhost/api/admin/site-og-card', {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: siteOgForm,
    });
    expect(siteOgRes.status).toBe(200);
    const customHomeHtml = await (await SELF.fetch('http://localhost/')).text();
    expect(customHomeHtml).toContain('/og-site.jpg?v=');
    expect(customHomeHtml).toContain('Nos meilleurs souvenirs');
    const fetchedSiteOg = await SELF.fetch('http://localhost/og-site.jpg');
    expect(fetchedSiteOg.status).toBe(200);
    expect(await fetchedSiteOg.text()).toBe('FAKE_SITE_OG_BYTES');

    // Verify dynamic PWA manifest reflects configured site name & tagline
    const manifestRes = await SELF.fetch('http://localhost/manifest.webmanifest');
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');
    const manifestJson = (await manifestRes.json()) as {
      name: string;
      description: string;
      display: string;
    };
    expect(manifestJson.name).toBe('Skali Famille');
    expect(manifestJson.description).toBe('Nos meilleurs souvenirs');
    expect(manifestJson.display).toBe('standalone');

    // Verify dedicated Collection OG card (signed URL)
    const colRes = await SELF.fetch('http://localhost/api/admin/collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Été 2025', visibility: 'public', videoIds: [videoId] }),
    });
    expect(colRes.status).toBe(201);
    const {
      data: { collection },
    } = (await colRes.json()) as { data: { collection: { id: string; slug: string } } };
    const colOgForm = new FormData();
    colOgForm.append('file', new File(['FAKE_COL_OG_BYTES'], 'og.jpg', { type: 'image/jpeg' }));
    expect(
      (
        await SELF.fetch(`http://localhost/api/admin/collections/${collection.id}/og-card`, {
          method: 'POST',
          headers: { Cookie: adminCookie },
          body: colOgForm,
        })
      ).status,
    ).toBe(200);
    const colPageHtml = await (await SELF.fetch(`http://localhost/c/${collection.slug}`)).text();
    expect(colPageHtml).toContain('Été 2025');
    const colImgMatch = colPageHtml.match(/property="og:image" content="([^"]+)"/);
    expect(colImgMatch?.[1]).toContain(`/og-collection/${collection.id}/`);
    const colImgRes = await SELF.fetch(colImgMatch![1]!.replace('http://localhost:5173', 'http://localhost'));
    expect(colImgRes.status).toBe(200);
    expect(await colImgRes.text()).toBe('FAKE_COL_OG_BYTES');

    const pubPlay = await SELF.fetch(`http://localhost/api/videos/${videoId}/playback`, {
      method: 'POST',
    });
    expect(pubPlay.status).toBe(200);
    const pubData = (await pubPlay.json()) as { data: { masterUrl: string; mode: string } };
    expect(pubData.data.mode).toBe('p');

    const segUrl = pubData.data.masterUrl.replace('hls/master.m3u8', 'hls/v0/seg_00001.m4s');
    const segRes = await SELF.fetch(`http://localhost${segUrl}`);
    expect(segRes.status).toBe(200);
    expect(segRes.headers.get('cache-control')).toContain('public');
    expect(segRes.headers.get('cache-control')).toContain('immutable');
    expect(await segRes.text()).toBe('FAKE_FMP4_BYTES');

    // 11b. Privacy-preserving view counter (daily HMAC dedup, includes admin)
    const v1 = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}/view`, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.10', 'User-Agent': 'BrowserA/1.0' },
      })
    ).json()) as { data: { counted: boolean; viewsCount: number } };
    expect(v1.data).toEqual({ counted: true, viewsCount: 1 });

    // Same anonymous viewer on same day -> deduplicated
    const v1Dup = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}/view`, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.10', 'User-Agent': 'BrowserA/1.0' },
      })
    ).json()) as { data: { counted: boolean; viewsCount: number } };
    expect(v1Dup.data).toEqual({ counted: false, viewsCount: 1 });

    // Different anonymous viewer -> counted
    const v2 = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}/view`, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.20', 'User-Agent': 'BrowserB/1.0' },
      })
    ).json()) as { data: { counted: boolean; viewsCount: number } };
    expect(v2.data).toEqual({ counted: true, viewsCount: 2 });

    // Admin viewer -> counted once per day too
    const vAdmin1 = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}/view`, {
        method: 'POST',
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { counted: boolean; viewsCount: number } };
    expect(vAdmin1.data).toEqual({ counted: true, viewsCount: 3 });

    const vAdminDup = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}/view`, {
        method: 'POST',
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { counted: boolean; viewsCount: number } };
    expect(vAdminDup.data).toEqual({ counted: false, viewsCount: 3 });

    // Verify viewsCount is exposed on video detail and catalog list (with views_desc sort)
    const detailWithViews = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}`)
    ).json()) as { data: { video: { viewsCount: number } } };
    expect(detailWithViews.data.video.viewsCount).toBe(3);

    const listByViews = (await (
      await SELF.fetch('http://localhost/api/videos?sort=views_desc')
    ).json()) as { data: { videos: Array<{ id: string; viewsCount: number }> } };
    expect(listByViews.data.videos[0]?.viewsCount).toBe(3);

    // Verify 1-click admin magic-login + tracked desktop version in /api/auth/me
    const magicLoginRes = await SELF.fetch('http://localhost/api/admin/magic-login', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKeyRaw}` },
    });
    expect(magicLoginRes.status).toBe(200);
    const magicLoginJson = (await magicLoginRes.json()) as { data: { loginUrl: string } };
    expect(magicLoginJson.data.loginUrl).toContain('/api/auth/verify?token=');

    const adminMe = (await (
      await SELF.fetch('http://localhost/api/auth/me', { headers: { Cookie: adminCookie } })
    ).json()) as {
      data: { system?: { webVersion: string; lastDesktopVersion: string | null } };
    };
    expect(adminMe.data.system?.webVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(adminMe.data.system?.lastDesktopVersion).toBe('0.1.0');

    // 12. Delete video cleans up R2 & FTS5
    const delRes = await SELF.fetch(`http://localhost/api/admin/videos/${videoId}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
    expect(await testEnv.MEDIA_BUCKET.head(`videos/${videoId}/hls/master.m3u8`)).toBeNull();
  });

  it('enforces download ACL, zero-cookie invariant, legacy HLS fallback and multipart standard MP4 with Range', async () => {
    const dlKeyRes = await SELF.fetch('http://localhost/api/admin/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Download Test Desktop' }),
    });
    expect(dlKeyRes.status).toBe(201);
    const dlApiKey = (
      (await dlKeyRes.json()) as { data: { apiKey: { rawKey: string } } }
    ).data.apiKey.rawKey;

    // 1. Legacy HLS-only video (no download/video.mp4): v1 (1080p) is higher quality than v0 (720p)
    const legacyInit = await SELF.fetch('http://localhost/api/uploads/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({
        title: "Film d'été : Bretagne",
        durationSec: 18,
        width: 1920,
        height: 1080,
        fps: 30,
      }),
    });
    expect(legacyInit.status).toBe(201);
    const legacyInitJson = (await legacyInit.json()) as {
      data: { videoId: string; supportsDownload: boolean; supportsMultipart: boolean };
    };
    expect(legacyInitJson.data.supportsDownload).toBe(true);
    expect(legacyInitJson.data.supportsMultipart).toBe(true);
    const legacyId = legacyInitJson.data.videoId;

    const legacyFiles: Record<string, string> = {
      'hls/master.m3u8': [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720',
        'v0/playlist.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080',
        'v1/playlist.m3u8',
      ].join('\n'),
      'hls/v0/playlist.m3u8': '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nseg_00000.m4s\n#EXT-X-ENDLIST\n',
      'hls/v0/init.mp4': 'LOW_INIT|',
      'hls/v0/seg_00000.m4s': 'LOW_SEG0',
      'hls/v1/playlist.m3u8': [
        '#EXTM3U',
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXTINF:6.0,',
        'seg_00000.m4s',
        '#EXTINF:6.0,',
        'seg_00001.m4s',
        '#EXT-X-ENDLIST',
      ].join('\n'),
      'hls/v1/init.mp4': 'INIT_1080P|',
      'hls/v1/seg_00000.m4s': 'SEG0_1080P|',
      'hls/v1/seg_00001.m4s': 'SEG1_1080P',
    };

    const legacyPresign = await SELF.fetch(`http://localhost/api/uploads/${legacyId}/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({ files: Object.keys(legacyFiles).map((path) => ({ path })) }),
    });
    expect(legacyPresign.status).toBe(200);
    const legacyUrls = (
      (await legacyPresign.json()) as {
        data: { urls: Array<{ path: string; putUrl: string; contentType: string }> };
      }
    ).data.urls;

    for (const u of legacyUrls) {
      const putRes = await SELF.fetch(
        u.putUrl.replace('http://localhost:5173', 'http://localhost'),
        { method: 'PUT', headers: { 'Content-Type': u.contentType }, body: legacyFiles[u.path]! },
      );
      expect(putRes.status).toBe(200);
    }

    const legacyComplete = await SELF.fetch(`http://localhost/api/uploads/${legacyId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({}),
    });
    expect(legacyComplete.status).toBe(200);

    // Publish as public (allowDownload defaults to false!)
    await SELF.fetch(`http://localhost/api/admin/videos/${legacyId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ visibility: 'public' }),
    });

    // Anonymous cannot download while allowDownload=false, and receives zero cookies
    const anonLockedRes = await SELF.fetch(`http://localhost/api/videos/${legacyId}/playback`, {
      method: 'POST',
    });
    expect(anonLockedRes.status).toBe(200);
    expect(anonLockedRes.headers.get('set-cookie')).toBeNull();
    const anonLocked = (await anonLockedRes.json()) as {
      data: { masterUrl: string; downloadUrl: string | null; downloadSizeBytes: number | null };
    };
    expect(anonLocked.data.downloadUrl).toBeNull();
    expect(anonLocked.data.downloadSizeBytes).toBeNull();

    // Play token cannot be abused on /download/
    const playToken = anonLocked.data.masterUrl.split('/')[3]!;
    const abusePlay = await SELF.fetch(
      `http://localhost/media/${legacyId}/${playToken}/download/video.mp4`,
    );
    expect(abusePlay.status).toBe(403);

    // Admin can still download even while allowDownload=false
    const adminLockedRes = await SELF.fetch(`http://localhost/api/videos/${legacyId}/playback`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(adminLockedRes.status).toBe(200);
    const adminLocked = (await adminLockedRes.json()) as {
      data: { downloadUrl: string | null; downloadSizeBytes: number | null };
    };
    expect(adminLocked.data.downloadUrl).toContain(`/media/${legacyId}/`);
    expect(adminLocked.data.downloadSizeBytes).toBe(
      'INIT_1080P|SEG0_1080P|SEG1_1080P'.length,
    );

    // Enable allowDownload=true -> share link and anonymous visitors can download with zero cookies
    const enableRes = await SELF.fetch(`http://localhost/api/admin/videos/${legacyId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ visibility: 'private', allowDownload: true }),
    });
    expect(enableRes.status).toBe(200);

    const shareCreate = await SELF.fetch('http://localhost/api/admin/share-links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ targetType: 'video', targetId: legacyId, label: 'Client' }),
    });
    const shareToken = (
      (await shareCreate.json()) as { data: { shareLink: { token: string } } }
    ).data.shareLink.token;

    const sharePlayRes = await SELF.fetch(
      `http://localhost/api/videos/${legacyId}/playback?share=${shareToken}`,
      { method: 'POST' },
    );
    expect(sharePlayRes.status).toBe(200);
    expect(sharePlayRes.headers.get('set-cookie')).toBeNull();
    const sharePlay = (await sharePlayRes.json()) as {
      data: { downloadUrl: string; downloadSizeBytes: number };
    };
    expect(sharePlay.data.downloadUrl).toBeTruthy();
    expect(sharePlay.data.downloadSizeBytes).toBe('INIT_1080P|SEG0_1080P|SEG1_1080P'.length);

    // HEAD & GET on legacy HLS download URL -> concatenated highest variant in playlist order
    const legacyHead = await SELF.fetch(`http://localhost${sharePlay.data.downloadUrl}`, {
      method: 'HEAD',
    });
    expect(legacyHead.status).toBe(200);
    expect(legacyHead.headers.get('set-cookie')).toBeNull();
    expect(legacyHead.headers.get('content-type')).toBe('video/mp4');
    expect(legacyHead.headers.get('content-length')).toBe(
      String('INIT_1080P|SEG0_1080P|SEG1_1080P'.length),
    );
    expect(legacyHead.headers.get('content-disposition')).toContain('attachment;');
    expect(legacyHead.headers.get('content-disposition')).toContain("filename*=UTF-8''");
    expect(legacyHead.headers.get('cache-control')).toBe('private, no-store');

    const legacyDl = await SELF.fetch(`http://localhost${sharePlay.data.downloadUrl}`);
    expect(legacyDl.status).toBe(200);
    expect(legacyDl.headers.get('set-cookie')).toBeNull();
    expect(await legacyDl.text()).toBe('INIT_1080P|SEG0_1080P|SEG1_1080P');

    // Tampered filename or using download token for HLS fails with 403
    const dlToken = sharePlay.data.downloadUrl.split('/')[3]!;
    expect(
      (
        await SELF.fetch(
          `http://localhost/media/${legacyId}/${dlToken}/download/spoofed.mp4`,
        )
      ).status,
    ).toBe(403);
    expect(
      (await SELF.fetch(`http://localhost/media/${legacyId}/${dlToken}/hls/master.m3u8`)).status,
    ).toBe(403);

    // 2. Plan C standard MP4 uploaded via R2 multipart endpoints with allowDownload=true at init
    const mp4Init = await SELF.fetch('http://localhost/api/uploads/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({
        title: 'Mariage Sophie & Marc',
        durationSec: 3600,
        width: 3840,
        height: 2160,
        fps: 25,
        allowDownload: true,
      }),
    });
    expect(mp4Init.status).toBe(201);
    const mp4Id = ((await mp4Init.json()) as { data: { videoId: string } }).data.videoId;

    // Verify allowDownload persisted at init (true for mp4Id, false by default for legacyId)
    // and hasStandardDownload is exposed only to admins
    const legacyAdminDetail = (await (
      await SELF.fetch(`http://localhost/api/videos/${legacyId}`, {
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { video: { allowDownload: boolean; hasStandardDownload?: boolean } } };
    expect(legacyAdminDetail.data.video.hasStandardDownload).toBe(false);

    const mp4InitDetail = (await (
      await SELF.fetch(`http://localhost/api/videos/${mp4Id}`, {
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { video: { allowDownload: boolean; hasStandardDownload?: boolean } } };
    expect(mp4InitDetail.data.video.allowDownload).toBe(true);
    expect(mp4InitDetail.data.video.hasStandardDownload).toBe(false);

    // Upload master.m3u8 via normal presign
    const mp4Presign = await SELF.fetch(`http://localhost/api/uploads/${mp4Id}/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({ files: [{ path: 'hls/master.m3u8' }] }),
    });
    const masterPut = (
      (await mp4Presign.json()) as {
        data: { urls: Array<{ putUrl: string; contentType: string }> };
      }
    ).data.urls[0]!;
    await SELF.fetch(masterPut.putUrl.replace('http://localhost:5173', 'http://localhost'), {
      method: 'PUT',
      headers: { 'Content-Type': masterPut.contentType },
      body: '#EXTM3U\n#EXT-X-VERSION:7\n',
    });

    // Upload download/video.mp4 via R2 multipart create -> part -> complete
    const mpuCreate = await SELF.fetch(`http://localhost/api/uploads/${mp4Id}/multipart/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({ path: 'download/video.mp4', contentType: 'video/mp4' }),
    });
    expect(mpuCreate.status).toBe(201);
    const { uploadId } = ((await mpuCreate.json()) as { data: { uploadId: string } }).data;

    const mp4Payload = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_FASTSTART_MP4';
    const mpuPart = await SELF.fetch(
      `http://localhost/api/uploads/${mp4Id}/multipart/part?path=${encodeURIComponent('download/video.mp4')}&uploadId=${encodeURIComponent(uploadId)}&partNumber=1`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${dlApiKey}`,
          'Content-Type': 'application/octet-stream',
        },
        body: mp4Payload,
      },
    );
    expect(mpuPart.status).toBe(200);
    const partInfo = ((await mpuPart.json()) as { data: { partNumber: number; etag: string } })
      .data;

    const mpuComplete = await SELF.fetch(
      `http://localhost/api/uploads/${mp4Id}/multipart/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
        body: JSON.stringify({
          path: 'download/video.mp4',
          uploadId,
          parts: [partInfo],
        }),
      },
    );
    expect(mpuComplete.status).toBe(200);

    const mp4Complete = await SELF.fetch(`http://localhost/api/uploads/${mp4Id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dlApiKey}` },
      body: JSON.stringify({}),
    });
    expect(mp4Complete.status).toBe(200);

    // Make public (allowDownload was already set to true at upload init)
    await SELF.fetch(`http://localhost/api/admin/videos/${mp4Id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ visibility: 'public' }),
    });

    // Admin sees hasStandardDownload=true; anonymous visitor does not receive internal flag
    const mp4AdminAfter = (await (
      await SELF.fetch(`http://localhost/api/videos/${mp4Id}`, {
        headers: { Cookie: adminCookie },
      })
    ).json()) as {
      data: {
        video: {
          allowDownload: boolean;
          hasStandardDownload?: boolean;
          downloadSizeBytes?: number | null;
        };
      };
    };
    expect(mp4AdminAfter.data.video.allowDownload).toBe(true);
    expect(mp4AdminAfter.data.video.hasStandardDownload).toBe(true);
    expect(mp4AdminAfter.data.video.downloadSizeBytes).toBe(mp4Payload.length);

    const mp4AnonAfter = (await (
      await SELF.fetch(`http://localhost/api/videos/${mp4Id}`)
    ).json()) as {
      data: {
        video: {
          allowDownload: boolean;
          hasStandardDownload?: boolean;
          downloadSizeBytes?: number | null;
        };
      };
    };
    expect(mp4AnonAfter.data.video.allowDownload).toBe(true);
    expect(mp4AnonAfter.data.video.hasStandardDownload).toBeUndefined();
    expect(mp4AnonAfter.data.video.downloadSizeBytes).toBeUndefined();

    const mp4PlayRes = await SELF.fetch(`http://localhost/api/videos/${mp4Id}/playback`, {
      method: 'POST',
    });
    expect(mp4PlayRes.status).toBe(200);
    expect(mp4PlayRes.headers.get('set-cookie')).toBeNull();
    const mp4Play = (await mp4PlayRes.json()) as {
      data: { masterUrl: string; downloadUrl: string; downloadSizeBytes: number };
    };
    expect(mp4Play.data.downloadSizeBytes).toBe(mp4Payload.length);

    // Direct access to download/video.mp4 using the playback token must be rejected with 403
    const directBypassUrl = mp4Play.data.masterUrl.replace('hls/master.m3u8', 'download/video.mp4');
    expect((await SELF.fetch(`http://localhost${directBypassUrl}`)).status).toBe(403);

    // Full download + HTTP Range (206 Partial Content) on standard MP4
    const mp4Full = await SELF.fetch(`http://localhost${mp4Play.data.downloadUrl}`);
    expect(mp4Full.status).toBe(200);
    expect(mp4Full.headers.get('accept-ranges')).toBe('bytes');
    expect(mp4Full.headers.get('content-length')).toBe(String(mp4Payload.length));
    expect(await mp4Full.text()).toBe(mp4Payload);

    const mp4Range = await SELF.fetch(`http://localhost${mp4Play.data.downloadUrl}`, {
      headers: { Range: 'bytes=10-19' },
    });
    expect(mp4Range.status).toBe(206);
    expect(mp4Range.headers.get('content-range')).toBe(`bytes 10-19/${mp4Payload.length}`);
    expect(mp4Range.headers.get('content-length')).toBe('10');
    expect(await mp4Range.text()).toBe('ABCDEFGHIJ');

    // Non-admin cannot delete the MP4
    const unauthDelMp4 = await SELF.fetch(`http://localhost/api/admin/videos/${mp4Id}/download`, {
      method: 'DELETE',
    });
    expect(unauthDelMp4.status).toBe(401);

    // Admin deletes the standalone MP4 to reclaim R2 storage while keeping HLS intact
    const delMp4Res = await SELF.fetch(`http://localhost/api/admin/videos/${mp4Id}/download`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delMp4Res.status).toBe(200);
    const delMp4Body = (await delMp4Res.json()) as {
      data: { ok: boolean; freedBytes: number; sizeBytes: number; allowDownload: boolean };
    };
    expect(delMp4Body.data.ok).toBe(true);
    expect(delMp4Body.data.freedBytes).toBe(mp4Payload.length);
    expect(delMp4Body.data.allowDownload).toBe(false);
    expect(await testEnv.MEDIA_BUCKET.head(`videos/${mp4Id}/download/video.mp4`)).toBeNull();
    // HLS master playlist remains untouched
    expect(await testEnv.MEDIA_BUCKET.head(`videos/${mp4Id}/hls/master.m3u8`)).not.toBeNull();

    const mp4AdminAfterDel = (await (
      await SELF.fetch(`http://localhost/api/videos/${mp4Id}`, {
        headers: { Cookie: adminCookie },
      })
    ).json()) as {
      data: {
        video: {
          allowDownload: boolean;
          hasStandardDownload?: boolean;
          downloadSizeBytes?: number | null;
        };
      };
    };
    expect(mp4AdminAfterDel.data.video.allowDownload).toBe(false);
    expect(mp4AdminAfterDel.data.video.hasStandardDownload).toBe(false);
    expect(mp4AdminAfterDel.data.video.downloadSizeBytes).toBeNull();

    // Idempotent second call frees 0 bytes
    const delMp4Again = (await (
      await SELF.fetch(`http://localhost/api/admin/videos/${mp4Id}/download`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { ok: boolean; freedBytes: number } };
    expect(delMp4Again.data.ok).toBe(true);
    expect(delMp4Again.data.freedBytes).toBe(0);

    // Cleanup both videos
    await SELF.fetch(`http://localhost/api/admin/videos/${legacyId}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    await SELF.fetch(`http://localhost/api/admin/videos/${mp4Id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(await testEnv.MEDIA_BUCKET.head(`videos/${mp4Id}/download/video.mp4`)).toBeNull();
  });

  it('supports named video passwords with per-password view counts, share-link video views, inactive purge, and stream health probe', async () => {
    const initRes = await SELF.fetch('http://localhost/api/uploads/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Festival Screener Film',
        description: 'Confidential screener synopsis',
        durationSec: 180,
        width: 1920,
        height: 1080,
        fps: 24,
        files: [
          { path: 'hls/master.m3u8', contentType: 'application/vnd.apple.mpegurl' },
          { path: 'hls/1080p/playlist.m3u8', contentType: 'application/vnd.apple.mpegurl' },
          { path: 'hls/1080p/seg_00001.m4s', contentType: 'video/iso.segment' },
        ],
      }),
    });
    expect(initRes.status).toBe(201);
    const {
      data: { videoId },
    } = (await initRes.json()) as { data: { videoId: string } };

    const masterM3u8 =
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080\n1080p/playlist.m3u8\n';
    const mediaM3u8 = '#EXTM3U\n#EXTINF:4.0,\nseg_00001.m4s\n#EXT-X-ENDLIST\n';
    const fmp4Bytes = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x73, 0x74, 0x79, 0x70, 0x6d, 0x73, 0x64, 0x68, 0x00, 0x00, 0x00,
      0x00, 0x6d, 0x73, 0x64, 0x68, 0x6d, 0x73, 0x69, 0x78,
    ]);

    await testEnv.MEDIA_BUCKET.put(`videos/${videoId}/hls/master.m3u8`, masterM3u8);
    await testEnv.MEDIA_BUCKET.put(`videos/${videoId}/hls/1080p/playlist.m3u8`, mediaM3u8);
    await testEnv.MEDIA_BUCKET.put(`videos/${videoId}/hls/1080p/seg_00001.m4s`, fmp4Bytes, {
      httpMetadata: { contentType: 'video/iso.segment' },
    });

    await SELF.fetch(`http://localhost/api/uploads/${videoId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({}),
    });

    // Set video as password-protected (stored fail-closed as visibility='private', passwordProtected=true)
    const patchRes = await SELF.fetch(`http://localhost/api/admin/videos/${videoId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ visibility: 'private', passwordProtected: true, allowEmbed: true }),
    });
    expect(patchRes.status).toBe(200);

    // Must remain hidden from public catalog
    const pubList = (await (await SELF.fetch('http://localhost/api/videos')).json()) as {
      data: { videos: Array<{ id: string }> };
    };
    expect(pubList.data.videos.some((v) => v.id === videoId)).toBe(false);

    // Anonymous GET returns passwordRequired gate without leaking description
    const gated = (await (await SELF.fetch(`http://localhost/api/videos/${videoId}`)).json()) as {
      data: { video: { passwordRequired?: boolean; description: string } };
    };
    expect(gated.data.video.passwordRequired).toBe(true);
    expect(gated.data.video.description).toBe('');

    const gatedPlay = await SELF.fetch(`http://localhost/api/videos/${videoId}/playback`, {
      method: 'POST',
    });
    expect(gatedPlay.status).toBe(403);

    // Admin creates 2 named passwords (e.g. two film festivals)
    const pw1Res = await SELF.fetch('http://localhost/api/admin/video-passwords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        videoId,
        label: 'Jury Clermont',
        password: 'clermont2026',
        expiresInDays: 30,
      }),
    });
    expect(pw1Res.status).toBe(201);
    const {
      data: { videoPassword: pw1 },
    } = (await pw1Res.json()) as { data: { videoPassword: { id: string; password: string } } };
    expect(pw1.password).toBe('clermont2026');

    // Duplicate active password on same video is rejected with 409
    const dupRes = await SELF.fetch('http://localhost/api/admin/video-passwords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ videoId, label: 'Dup', password: 'clermont2026' }),
    });
    expect(dupRes.status).toBe(409);

    const pw2Res = await SELF.fetch('http://localhost/api/admin/video-passwords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ videoId, label: 'Jury Annecy', password: 'annecy2026' }),
    });
    expect(pw2Res.status).toBe(201);
    const {
      data: { videoPassword: pw2 },
    } = (await pw2Res.json()) as { data: { videoPassword: { id: string } } };

    // Wrong password returns 403
    const badUnlock = await SELF.fetch(`http://localhost/api/videos/${videoId}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badUnlock.status).toBe(403);

    // Valid password returns stateless unlock token with ZERO cookies
    const okUnlock = await SELF.fetch(`http://localhost/api/videos/${videoId}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'clermont2026' }),
    });
    expect(okUnlock.status).toBe(200);
    expect(okUnlock.headers.get('set-cookie')).toBeNull();
    const {
      data: { unlockToken },
    } = (await okUnlock.json()) as { data: { unlockToken: string } };

    // Unlocked viewer gets full metadata, playback, and counts a view attributed to Jury Clermont
    const unlockedDetail = (await (
      await SELF.fetch(`http://localhost/api/videos/${videoId}`, {
        headers: { 'X-Skali-Unlock': unlockToken },
      })
    ).json()) as { data: { video: { description: string; passwordRequired?: boolean } } };
    expect(unlockedDetail.data.video.passwordRequired).toBeUndefined();
    expect(unlockedDetail.data.video.description).toBe('Confidential screener synopsis');

    const unlockedPlay = await SELF.fetch(`http://localhost/api/videos/${videoId}/playback`, {
      method: 'POST',
      headers: { 'X-Skali-Unlock': unlockToken },
    });
    expect(unlockedPlay.status).toBe(200);

    const viewRes = await SELF.fetch(`http://localhost/api/videos/${videoId}/view`, {
      method: 'POST',
      headers: { 'X-Skali-Unlock': unlockToken, 'User-Agent': 'FestivalBrowser/1.0' },
    });
    expect(viewRes.status).toBe(200);

    const pwList = (await (
      await SELF.fetch(`http://localhost/api/admin/video-passwords?videoId=${videoId}`, {
        headers: { Cookie: adminCookie },
      })
    ).json()) as {
      data: {
        passwords: Array<{
          id: string;
          label: string;
          password: string | null;
          viewsCount: number;
          lastUsedAt: number | null;
        }>;
      };
    };
    const clermontRow = pwList.data.passwords.find((p) => p.id === pw1.id)!;
    const annecyRow = pwList.data.passwords.find((p) => p.id === pw2.id)!;
    expect(clermontRow.password).toBe('clermont2026');
    expect(clermontRow.viewsCount).toBe(1);
    expect(clermontRow.lastUsedAt).not.toBeNull();
    expect(annecyRow.viewsCount).toBe(0);

    // Revoking Jury Clermont immediately invalidates its unlock token while Annecy still works
    await SELF.fetch(`http://localhost/api/admin/video-passwords/${pw1.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    const afterRevokePlay = await SELF.fetch(`http://localhost/api/videos/${videoId}/playback`, {
      method: 'POST',
      headers: { 'X-Skali-Unlock': unlockToken },
    });
    expect(afterRevokePlay.status).toBe(403);

    const annecyUnlock = await SELF.fetch(`http://localhost/api/videos/${videoId}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'annecy2026' }),
    });
    expect(annecyUnlock.status).toBe(200);

    // Purge inactive passwords removes only the revoked Clermont password
    const purgePw = (await (
      await SELF.fetch('http://localhost/api/admin/video-passwords/inactive', {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { deletedCount: number } };
    expect(purgePw.data.deletedCount).toBeGreaterThanOrEqual(1);

    // Video share-link view counting + targetTitle + inactive purge
    const shareCreate = (await (
      await SELF.fetch('http://localhost/api/admin/share-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ targetType: 'video', targetId: videoId, label: 'Press link' }),
      })
    ).json()) as { data: { shareLink: { id: string; token: string } } };

    const shareView = await SELF.fetch(
      `http://localhost/api/videos/${videoId}/view?share=${shareCreate.data.shareLink.token}`,
      { method: 'POST', headers: { 'User-Agent': 'PressBrowser/2.0' } },
    );
    expect(shareView.status).toBe(200);

    const shareList = (await (
      await SELF.fetch('http://localhost/api/admin/share-links', {
        headers: { Cookie: adminCookie },
      })
    ).json()) as {
      data: { shareLinks: Array<{ id: string; viewsCount: number; targetTitle: string | null }> };
    };
    const pressLink = shareList.data.shareLinks.find((l) => l.id === shareCreate.data.shareLink.id)!;
    expect(pressLink.viewsCount).toBe(1);
    expect(pressLink.targetTitle).toBe('Festival Screener Film');

    await SELF.fetch(`http://localhost/api/admin/share-links/${pressLink.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    const purgeLinks = (await (
      await SELF.fetch('http://localhost/api/admin/share-links/inactive', {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      })
    ).json()) as { data: { deletedCount: number } };
    expect(purgeLinks.data.deletedCount).toBeGreaterThanOrEqual(1);

    // Stream health probe endpoint returns a valid signed HLS segment URL
    const healthRes = await SELF.fetch('http://localhost/api/admin/stream-health', {
      headers: { Cookie: adminCookie },
    });
    expect(healthRes.status).toBe(200);
    const healthData = (await healthRes.json()) as {
      data: { status: string; probeUrl: string | null; segmentPath: string | null };
    };
    expect(healthData.data.status).toBe('ready');
    expect(healthData.data.probeUrl).toContain(`/media/${videoId}/`);
    expect(healthData.data.segmentPath).toBe('hls/1080p/seg_00001.m4s');

    const probeSeg = await SELF.fetch(`http://localhost${healthData.data.probeUrl}`, {
      headers: { Range: 'bytes=0-15' },
    });
    expect(probeSeg.status).toBe(206);
    expect(probeSeg.headers.get('set-cookie')).toBeNull();
    const probedBytes = new Uint8Array(await probeSeg.arrayBuffer());
    expect(String.fromCharCode(...probedBytes.slice(4, 8))).toBe('styp');

    // Cleanup
    await SELF.fetch(`http://localhost/api/admin/videos/${videoId}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
  });
});
