export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number | null | undefined, locale: 'fr' | 'en'): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const units = locale === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  const decimals = unitIdx <= 1 ? 0 : value >= 100 ? 0 : 1;
  const formatted = new Intl.NumberFormat(locale === 'fr' ? 'fr-FR' : 'en-US', {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0,
  }).format(value);
  return `${formatted}\u00A0${units[unitIdx]}`;
}

export const R2_FREE_STORAGE_GB = 10;
export const R2_PRICE_PER_GB_MONTH_USD = 0.015;
const DECIMAL_GB_BYTES = 1_000_000_000;

export interface R2StorageEstimate {
  totalBytes: number;
  totalGb: number;
  billableGb: number;
  monthlyUsd: number;
  freeTierUsedPct: number;
}

/**
 * Estimates Cloudflare R2 Standard monthly storage cost from total bytes stored.
 * Cloudflare R2 bills on decimal GB (10^9 bytes): first 10 GB/month free,
 * $0.015/GB-month beyond 10 GB, $0 egress.
 */
export function estimateR2StorageCost(totalBytes: number): R2StorageEstimate {
  const safeBytes = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
  const totalGb = safeBytes / DECIMAL_GB_BYTES;
  const billableGb = Math.max(0, totalGb - R2_FREE_STORAGE_GB);
  const monthlyUsd = billableGb * R2_PRICE_PER_GB_MONTH_USD;
  const freeTierUsedPct = Math.min(100, (totalGb / R2_FREE_STORAGE_GB) * 100);
  return {
    totalBytes: safeBytes,
    totalGb,
    billableGb,
    monthlyUsd,
    freeTierUsedPct,
  };
}

export function formatUsdMonthly(amountUsd: number, locale: 'fr' | 'en'): string {
  const safe = Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd : 0;
  const formatted = new Intl.NumberFormat(locale === 'fr' ? 'fr-FR' : 'en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
  return locale === 'fr' ? `${formatted} / mois` : `${formatted} / mo`;
}

/**
 * Formats byte counts in decimal SI units (1 GB = 10^9 B) to match Cloudflare R2 billing.
 */
export function formatStorageSize(bytes: number | null | undefined, locale: 'fr' | 'en'): string {
  const safe = Number.isFinite(bytes ?? 0) && (bytes ?? 0) > 0 ? (bytes as number) : 0;
  const units = locale === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  if (safe === 0) return `0\u00A0${units[2]}`;
  let value = safe;
  let unitIdx = 0;
  while (value >= 1000 && unitIdx < units.length - 1) {
    value /= 1000;
    unitIdx++;
  }
  const decimals = unitIdx <= 1 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  const formatted = new Intl.NumberFormat(locale === 'fr' ? 'fr-FR' : 'en-US', {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0,
  }).format(value);
  return `${formatted}\u00A0${units[unitIdx]}`;
}

export function formatViews(count: number | null | undefined, locale: 'fr' | 'en'): string {
  const n = Math.max(0, Math.floor(count || 0));
  const formatted = new Intl.NumberFormat(
    locale === 'fr' ? 'fr-FR' : 'en-US',
    n >= 10_000 ? { notation: 'compact', maximumFractionDigits: 1 } : undefined,
  ).format(n);
  if (locale === 'fr') {
    return `${formatted} ${n <= 1 ? 'vue' : 'vues'}`;
  }
  return `${formatted} ${n === 1 ? 'view' : 'views'}`;
}

export function formatDate(isoOrUnix: string | number | null | undefined, locale: 'fr' | 'en'): string {
  if (!isoOrUnix) return '';
  const date = typeof isoOrUnix === 'number' ? new Date(isoOrUnix * 1000) : new Date(isoOrUnix);
  if (Number.isNaN(date.getTime())) return String(isoOrUnix);
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function parseTimecode(tc: string): number | null {
  const parts = tc.trim().split(':').map((p) => Number.parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  if (parts.length === 1) return parts[0]!;
  return null;
}

export interface SpriteCue {
  start: number;
  end: number;
  imageUrl: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function parseSpriteVtt(vttText: string, vttUrl: string): SpriteCue[] {
  const baseUrl = new URL(vttUrl, window.location.origin);
  const lines = vttText.split(/\r?\n/);
  const cues: SpriteCue[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() || '';
    if (!line.includes('-->')) continue;
    const [startStr, endStr] = line.split('-->').map((s) => s.trim());
    const start = parseVttTimestamp(startStr || '');
    const end = parseVttTimestamp(endStr || '');
    const payload = lines[i + 1]?.trim() || '';
    const [imgRel, frag] = payload.split('#xywh=');
    if (start === null || end === null || !imgRel || !frag) continue;
    const nums = frag.split(',').map((n) => Number.parseInt(n, 10));
    if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) continue;
    const imageUrl = new URL(imgRel, baseUrl).toString();
    cues.push({
      start,
      end,
      imageUrl,
      x: nums[0]!,
      y: nums[1]!,
      w: nums[2]!,
      h: nums[3]!,
    });
  }
  return cues;
}

function parseVttTimestamp(ts: string): number | null {
  const parts = ts.split(':');
  if (parts.length === 3) {
    const h = Number.parseFloat(parts[0]!);
    const m = Number.parseFloat(parts[1]!);
    const s = Number.parseFloat(parts[2]!);
    return Number.isFinite(h + m + s) ? h * 3600 + m * 60 + s : null;
  }
  if (parts.length === 2) {
    const m = Number.parseFloat(parts[0]!);
    const s = Number.parseFloat(parts[1]!);
    return Number.isFinite(m + s) ? m * 60 + s : null;
  }
  return null;
}
