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
