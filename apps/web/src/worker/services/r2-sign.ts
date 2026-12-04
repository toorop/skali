import { AwsClient } from 'aws4fetch';
import type { Env } from '../env';

const ALLOWED_UPLOAD_PREFIXES = ['hls/', 'thumbs/', 'sprite/', 'download/'] as const;
const ALLOWED_UPLOAD_EXTENSIONS = [
  '.m3u8',
  '.m4s',
  '.mp4',
  '.webp',
  '.jpg',
  '.jpeg',
  '.png',
  '.vtt',
] as const;

export function sanitizeRelativeMediaPath(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    return null;
  }
  if (!/^[a-zA-Z0-9._/-]+$/.test(normalized)) {
    return null;
  }
  const hasAllowedPrefix = ALLOWED_UPLOAD_PREFIXES.some((p) => normalized.startsWith(p));
  if (!hasAllowedPrefix) return null;

  const lower = normalized.toLowerCase();
  const hasAllowedExt = ALLOWED_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!hasAllowedExt) return null;

  return normalized;
}

export function buildR2Key(videoId: string, relativePath: string): string {
  return `videos/${videoId}/${relativePath}`;
}

export function guessMediaContentType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (lower.endsWith('.m4s')) return 'video/iso.segment';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.vtt')) return 'text/vtt; charset=utf-8';
  return 'application/octet-stream';
}

export function hasR2S3Credentials(env: Env): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID &&
      env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY &&
      env.R2_BUCKET_NAME,
  );
}

/**
 * Generates an S3 v4 presigned PUT URL pointing directly at the private R2 bucket.
 */
export async function presignR2PutUrl(
  env: Env,
  r2Key: string,
  contentType: string,
  expiresInSec = 1800,
): Promise<{ url: string; expiresAt: number }> {
  if (!hasR2S3Credentials(env)) {
    throw new Error('R2 S3 credentials are not configured');
  }

  const aws = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID!,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    region: 'auto',
    service: 's3',
  });

  const encodedKey = r2Key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const endpoint = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${encodeURIComponent(env.R2_BUCKET_NAME)}/${encodedKey}`;
  const urlObj = new URL(endpoint);
  urlObj.searchParams.set('X-Amz-Expires', String(expiresInSec));

  const signed = await aws.sign(
    new Request(urlObj.toString(), {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
      },
    }),
    { aws: { signQuery: true } },
  );

  return {
    url: signed.url,
    expiresAt: Math.floor(Date.now() / 1000) + expiresInSec,
  };
}

/**
 * Deletes all R2 objects under `videos/{videoId}/`.
 */
export async function deleteAllR2VideoObjects(bucket: R2Bucket, videoId: string): Promise<number> {
  const prefix = `videos/${videoId}/`;
  let cursor: string | undefined;
  let deleted = 0;

  do {
    const listed = await bucket.list({ prefix, cursor, limit: 1000 });
    const keys = listed.objects.map((o) => o.key);
    if (keys.length > 0) {
      await bucket.delete(keys);
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return deleted;
}
