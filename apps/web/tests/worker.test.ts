import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import initialMigrationSql from '../migrations/0001_initial.sql?raw';
import viewsMigrationSql from '../migrations/0002_video_views.sql?raw';
import { createAuthToken, ensureAdminBootstrap } from '../src/worker/services/auth';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../src/worker/db/schema';
import type { Env } from '../src/worker/env';

const testEnv = env as unknown as Env;

async function applyMigrations() {
  for (const sql of [initialMigrationSql, viewsMigrationSql]) {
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
});
