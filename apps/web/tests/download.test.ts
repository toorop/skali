import { describe, expect, it } from 'vitest';
import { isDownloadAllowedForActor } from '../src/worker/services/access';
import {
  buildContentDisposition,
  parseMasterPlaylist,
  parseMediaPlaylist,
  resolveRelativeHlsPath,
  sanitizeDownloadFilename,
  selectBestHlsVariant,
} from '../src/worker/services/download';
import {
  issueDownloadToken,
  issueMediaToken,
  verifyDownloadToken,
  verifyMediaToken,
} from '../src/worker/services/playback';

describe('HLS playlist parsing & variant selection', () => {
  it('picks highest resolution variant even when it is not v0', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
      'v0/playlist.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=22000000,RESOLUTION=3840x2160,CODECS="avc1.640033,mp4a.40.2"',
      'v2/playlist.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
      'v1/playlist.m3u8',
    ].join('\n');

    const variants = parseMasterPlaylist(master);
    expect(variants).toHaveLength(3);

    const best = selectBestHlsVariant(master);
    expect(best).toEqual({
      uri: 'v2/playlist.m3u8',
      bandwidth: 22_000_000,
      width: 3840,
      height: 2160,
    });
  });

  it('breaks resolution ties by bandwidth and falls back to bandwidth when resolution is absent', () => {
    const tied = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
      'v0/playlist.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=9500000,RESOLUTION=1920x1080',
      'v1/playlist.m3u8',
    ].join('\n');
    expect(selectBestHlsVariant(tied)?.uri).toBe('v1/playlist.m3u8');

    const noRes = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000',
      'low/playlist.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=6000000',
      'high/playlist.m3u8',
    ].join('\n');
    expect(selectBestHlsVariant(noRes)?.uri).toBe('high/playlist.m3u8');
    expect(selectBestHlsVariant('#EXTM3U\n')).toBeNull();
  });

  it('parses EXT-X-MAP and preserves exact playlist segment order', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-INDEPENDENT-SEGMENTS',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:6.000000,',
      'seg_00002.m4s',
      '#EXTINF:6.000000,',
      'seg_00000.m4s',
      '#EXTINF:4.500000,',
      'seg_00001.m4s',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const parsed = parseMediaPlaylist(playlist);
    expect(parsed.initUri).toBe('init.mp4');
    expect(parsed.segmentUris).toEqual(['seg_00002.m4s', 'seg_00000.m4s', 'seg_00001.m4s']);
  });

  it('resolves relative HLS paths safely and rejects traversal or external URLs', () => {
    expect(resolveRelativeHlsPath('hls/master.m3u8', 'v1/playlist.m3u8')).toBe('hls/v1/playlist.m3u8');
    expect(resolveRelativeHlsPath('hls/v1/playlist.m3u8', 'init.mp4')).toBe('hls/v1/init.mp4');
    expect(resolveRelativeHlsPath('hls/v1/playlist.m3u8', 'seg_00000.m4s?v=1')).toBe(
      'hls/v1/seg_00000.m4s',
    );
    expect(resolveRelativeHlsPath('hls/v1/playlist.m3u8', '../../secret.mp4')).toBeNull();
    expect(resolveRelativeHlsPath('hls/master.m3u8', 'https://evil.example/a.m3u8')).toBeNull();
    expect(resolveRelativeHlsPath('hls/master.m3u8', '/etc/passwd')).toBeNull();
  });
});

describe('Download filename sanitization & RFC 5987 Content-Disposition', () => {
  it('sanitizes titles and builds ASCII + UTF-8 Content-Disposition', () => {
    expect(sanitizeDownloadFilename("Vacances d'été : Bretagne / 2025")).toBe(
      "Vacances d'été Bretagne 2025.mp4",
    );
    expect(sanitizeDownloadFilename('Clip.mp4')).toBe('Clip.mp4');
    expect(sanitizeDownloadFilename('   ...///   ')).toBe('video.mp4');

    const header = buildContentDisposition("Mariage Chloé & Léo (2025)");
    expect(header).toContain('attachment;');
    expect(header).toContain('filename="Mariage Chloe & Leo (2025).mp4"');
    expect(header).toContain("filename*=UTF-8''Mariage%20Chlo%C3%A9%20%26%20L%C3%A9o%20%282025%29.mp4");
  });
});

describe('Download access rule & HMAC token scope isolation', () => {
  const secret = 'test-secret-key-for-hmac-downloads';

  it('allows admin and owner even when allowDownload is false, restricts others to allowDownload=true', () => {
    const locked = { ownerId: 'owner-1', allowDownload: false };
    const open = { ownerId: 'owner-1', allowDownload: true };

    const admin = { id: 'admin-1', email: 'a@b.c', displayName: 'Admin', role: 'admin' as const, locale: 'fr' as const };
    const owner = { id: 'owner-1', email: 'o@b.c', displayName: 'Owner', role: 'viewer' as const, locale: 'fr' as const };
    const viewer = { id: 'viewer-1', email: 'v@b.c', displayName: 'Viewer', role: 'viewer' as const, locale: 'fr' as const };

    expect(isDownloadAllowedForActor(null, locked)).toBe(false);
    expect(isDownloadAllowedForActor(viewer, locked)).toBe(false);
    expect(isDownloadAllowedForActor(admin, locked)).toBe(true);
    expect(isDownloadAllowedForActor(owner, locked)).toBe(true);

    expect(isDownloadAllowedForActor(null, open)).toBe(true);
    expect(isDownloadAllowedForActor(viewer, open)).toBe(true);
  });

  it('binds filename to download token and isolates download tokens from play/thumb tokens', async () => {
    const dlTok = await issueDownloadToken(secret, 'vid123', 1, 'Été 2025.mp4');
    expect(await verifyDownloadToken(secret, 'vid123', dlTok.token, 'Été 2025.mp4')).not.toBeNull();
    expect(await verifyDownloadToken(secret, 'vid123', dlTok.token, 'Other.mp4')).toBeNull();
    expect(await verifyDownloadToken(secret, 'other', dlTok.token, 'Été 2025.mp4')).toBeNull();

    // Download token cannot be used as a play/thumb media token
    expect(await verifyMediaToken(secret, 'vid123', dlTok.token)).toBeNull();

    // Play & thumb tokens cannot be used as download tokens
    const playTok = await issueMediaToken(secret, 'vid123', 1, true, 'play');
    const thumbTok = await issueMediaToken(secret, 'vid123', 1, true, 'thumb');
    expect(await verifyDownloadToken(secret, 'vid123', playTok.token, 'Été 2025.mp4')).toBeNull();
    expect(await verifyDownloadToken(secret, 'vid123', thumbTok.token, 'Été 2025.mp4')).toBeNull();
  });
});
