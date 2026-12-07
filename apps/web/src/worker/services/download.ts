import { buildR2Key, sanitizeRelativeMediaPath } from './r2-sign';

export const STANDARD_DOWNLOAD_REL_PATH = 'download/video.mp4';

export interface HlsVariant {
  uri: string;
  bandwidth: number;
  width: number;
  height: number;
}

export interface HlsMediaPlaylist {
  initUri: string | null;
  segmentUris: string[];
}

export interface LegacyHlsDownloadPlan {
  orderedR2Keys: string[];
  totalSizeBytes: number;
  variantPlaylistPath: string;
}

/**
 * Turns a video title into a clean, cross-platform `.mp4` download filename.
 * Preserves Unicode accents (encoded via RFC 5987 in Content-Disposition) while stripping
 * control characters, path separators, and Windows-reserved characters.
 */
export function sanitizeDownloadFilename(title: string): string {
  const withoutExt = title.trim().replace(/\.mp4$/i, '');
  const cleaned = withoutExt
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of control bytes
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\<>:"|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    .trim();

  return `${cleaned || 'video'}.mp4`;
}

/**
 * Builds an RFC 6266 + RFC 5987 `Content-Disposition: attachment` header with an ASCII
 * fallback `filename="..."` and UTF-8 percent-encoded `filename*=UTF-8''...` for accents.
 */
export function buildContentDisposition(filename: string): string {
  const safeName = sanitizeDownloadFilename(filename);
  const asciiFallback = safeName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  const finalAscii = asciiFallback && asciiFallback !== '.mp4' ? asciiFallback : 'video.mp4';
  const rfc5987 = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `attachment; filename="${finalAscii}"; filename*=UTF-8''${rfc5987}`;
}

/**
 * Parses all `#EXT-X-STREAM-INF` entries from an HLS master playlist.
 */
export function parseMasterPlaylist(m3u8Text: string): HlsVariant[] {
  const lines = m3u8Text.split(/\r?\n/);
  const variants: HlsVariant[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() || '';
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const attrs = line.slice('#EXT-X-STREAM-INF:'.length);
    const bwMatch = attrs.match(/(?:^|,)BANDWIDTH=(\d+)/i);
    const avgBwMatch = attrs.match(/(?:^|,)AVERAGE-BANDWIDTH=(\d+)/i);
    const resMatch = attrs.match(/(?:^|,)RESOLUTION=(\d+)x(\d+)/i);

    const bandwidth = bwMatch
      ? Number.parseInt(bwMatch[1]!, 10)
      : avgBwMatch
        ? Number.parseInt(avgBwMatch[1]!, 10)
        : 0;
    const width = resMatch ? Number.parseInt(resMatch[1]!, 10) : 0;
    const height = resMatch ? Number.parseInt(resMatch[2]!, 10) : 0;

    // Next non-empty, non-comment line is the variant playlist URI
    let uri = '';
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]?.trim() || '';
      if (!next) continue;
      if (next.startsWith('#')) continue;
      uri = next;
      i = j;
      break;
    }

    if (uri) {
      variants.push({ uri, bandwidth, width, height });
    }
  }

  return variants;
}

/**
 * Selects the highest-quality variant from an HLS master playlist.
 * Prefers largest pixel area (`width * height`), breaking ties by `BANDWIDTH`.
 * Never assumes `v0` is the highest rendition.
 */
export function selectBestHlsVariant(m3u8Text: string): HlsVariant | null {
  const variants = parseMasterPlaylist(m3u8Text);
  if (variants.length === 0) return null;

  return variants.reduce((best, current) => {
    const bestPixels = best.width * best.height;
    const curPixels = current.width * current.height;
    if (curPixels !== bestPixels) {
      return curPixels > bestPixels ? current : best;
    }
    return current.bandwidth > best.bandwidth ? current : best;
  });
}

/**
 * Parses an HLS media playlist (`playlist.m3u8`), extracting the fMP4 initialization
 * segment (`#EXT-X-MAP:URI="..."`) and all media segments in exact playlist order.
 */
export function parseMediaPlaylist(m3u8Text: string): HlsMediaPlaylist {
  const lines = m3u8Text.split(/\r?\n/);
  let initUri: string | null = null;
  const segmentUris: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MAP:')) {
      if (initUri === null) {
        const quoted = line.match(/URI="([^"]+)"/i);
        const unquoted = !quoted ? line.match(/URI=([^,\s]+)/i) : null;
        const extracted = quoted?.[1] || unquoted?.[1] || null;
        if (extracted) {
          initUri = extracted.trim();
        }
      }
      continue;
    }

    if (line.startsWith('#')) continue;
    segmentUris.push(line);
  }

  return { initUri, segmentUris };
}

/**
 * Resolves a relative URI against a directory path (e.g. `hls/` + `v0/playlist.m3u8` -> `hls/v0/playlist.m3u8`)
 * and validates the result through `sanitizeRelativeMediaPath`.
 */
export function resolveRelativeHlsPath(baseFilePath: string, uri: string): string | null {
  const cleanUri = uri.split(/[?#]/)[0]?.trim() || '';
  if (!cleanUri || /^https?:\/\//i.test(cleanUri) || cleanUri.startsWith('/')) {
    return null;
  }

  const slashIdx = baseFilePath.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? baseFilePath.slice(0, slashIdx + 1) : '';
  return sanitizeRelativeMediaPath(`${baseDir}${cleanUri}`);
}

export interface HlsProbeSegment {
  segmentPath: string;
  sizeBytes: number | null;
}

/**
 * Finds the first playable media segment (`.m4s` / `.ts`, falling back to `init.mp4`)
 * for a video's HLS package using at most 3 R2 operations.
 * Used by `/api/admin/stream-health` so external clients (Admin browser, Desktop, CLI/n8n)
 * can fetch 64 bytes through the real public Cloudflare edge and detect HTML restriction pages.
 */
export async function resolveHlsProbeSegment(
  bucket: R2Bucket,
  videoId: string,
  masterRelativePath = 'hls/master.m3u8',
): Promise<HlsProbeSegment | null> {
  const safeMaster = sanitizeRelativeMediaPath(masterRelativePath);
  if (!safeMaster) return null;

  const masterObj = await bucket.get(buildR2Key(videoId, safeMaster));
  if (!masterObj) return null;

  const variants = parseMasterPlaylist(await masterObj.text());
  const firstVariant = variants[0];
  if (!firstVariant) return null;

  const variantPlaylistPath = resolveRelativeHlsPath(safeMaster, firstVariant.uri);
  if (!variantPlaylistPath) return null;

  const playlistObj = await bucket.get(buildR2Key(videoId, variantPlaylistPath));
  if (!playlistObj) return null;

  const parsed = parseMediaPlaylist(await playlistObj.text());
  const candidateUri = parsed.segmentUris[0] ?? parsed.initUri;
  if (!candidateUri) return null;

  const segmentPath = resolveRelativeHlsPath(variantPlaylistPath, candidateUri);
  if (!segmentPath) return null;

  const head = await bucket.head(buildR2Key(videoId, segmentPath));
  if (!head) return null;

  return {
    segmentPath,
    sizeBytes: head.size,
  };
}

/**
 * Resolves a download plan for legacy HLS-only videos (uploaded before Plan C standard MP4).
 * Reads `master.m3u8`, picks the highest variant, reads its `playlist.m3u8` in exact segment order,
 * and computes `Content-Length` via paginated R2 prefix listings (1,000 objects per call).
 */
export async function resolveLegacyHlsDownloadPlan(
  bucket: R2Bucket,
  videoId: string,
  masterRelativePath = 'hls/master.m3u8',
): Promise<LegacyHlsDownloadPlan | null> {
  const safeMaster = sanitizeRelativeMediaPath(masterRelativePath);
  if (!safeMaster) return null;

  const masterObj = await bucket.get(buildR2Key(videoId, safeMaster));
  if (!masterObj) return null;

  const masterText = await masterObj.text();
  const bestVariant = selectBestHlsVariant(masterText);
  if (!bestVariant) return null;

  const variantPlaylistPath = resolveRelativeHlsPath(safeMaster, bestVariant.uri);
  if (!variantPlaylistPath) return null;

  const playlistObj = await bucket.get(buildR2Key(videoId, variantPlaylistPath));
  if (!playlistObj) return null;

  const playlistText = await playlistObj.text();
  const parsed = parseMediaPlaylist(playlistText);
  if (parsed.segmentUris.length === 0) return null;

  const orderedRelPaths: string[] = [];
  if (parsed.initUri) {
    const initPath = resolveRelativeHlsPath(variantPlaylistPath, parsed.initUri);
    if (!initPath) return null;
    orderedRelPaths.push(initPath);
  }
  for (const segUri of parsed.segmentUris) {
    const segPath = resolveRelativeHlsPath(variantPlaylistPath, segUri);
    if (!segPath) return null;
    orderedRelPaths.push(segPath);
  }

  const orderedR2Keys = orderedRelPaths.map((p) => buildR2Key(videoId, p));

  // List the variant directory prefix in batches of 1,000 to collect exact byte sizes efficiently
  const slashIdx = variantPlaylistPath.lastIndexOf('/');
  const variantDirRel = slashIdx >= 0 ? variantPlaylistPath.slice(0, slashIdx + 1) : 'hls/';
  const variantR2Prefix = buildR2Key(videoId, variantDirRel);

  const sizeMap = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix: variantR2Prefix, cursor, limit: 1000 });
    for (const obj of listed.objects) {
      sizeMap.set(obj.key, obj.size);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  let totalSizeBytes = 0;
  for (const key of orderedR2Keys) {
    let sz = sizeMap.get(key);
    if (sz === undefined) {
      const head = await bucket.head(key);
      if (!head) return null;
      sz = head.size;
    }
    totalSizeBytes += sz;
  }

  return {
    orderedR2Keys,
    totalSizeBytes,
    variantPlaylistPath,
  };
}

/**
 * Streams a sequence of R2 objects consecutively as a single pull-based `ReadableStream`.
 * Opens only one R2 object at a time (respecting backpressure and minimizing memory) and
 * cleanly cancels the active reader if the HTTP client disconnects.
 */
export function createConcatenatedR2Stream(
  bucket: R2Bucket,
  orderedKeys: string[],
): ReadableStream<Uint8Array> {
  let index = 0;
  let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        if (!currentReader) {
          if (index >= orderedKeys.length) {
            controller.close();
            return;
          }
          const key = orderedKeys[index++]!;
          const obj = await bucket.get(key);
          if (!obj || !('body' in obj)) {
            controller.error(new Error(`Missing R2 segment: ${key}`));
            return;
          }
          currentReader = obj.body.getReader();
        }

        const { done, value } = await currentReader.read();
        if (done) {
          currentReader.releaseLock();
          currentReader = null;
          continue;
        }
        if (value && value.byteLength > 0) {
          controller.enqueue(value);
          return;
        }
      }
    },
    async cancel(reason) {
      if (currentReader) {
        try {
          await currentReader.cancel(reason);
        } catch {
          // Ignore cancellation cleanup errors
        }
        currentReader = null;
      }
    },
  });
}
