import { describe, expect, it } from 'vitest';
import {
  buildEmbedIframeCode,
  buildShareUrl,
  buildSocialShareLinks,
} from '../src/client/components/video/SharePanel';

describe('SharePanel URL builders', () => {
  it('builds canonical video and collection share URLs with zero tracking params', () => {
    expect(buildShareUrl('https://video.example.com/', 'video', 'abc123', null)).toBe(
      'https://video.example.com/v/abc123',
    );
    expect(buildShareUrl('https://video.example.com', 'video', 'abc123', 0)).toBe(
      'https://video.example.com/v/abc123',
    );
    expect(buildShareUrl('https://video.example.com', 'video', 'abc123', 83.9)).toBe(
      'https://video.example.com/v/abc123?t=83',
    );
    expect(buildShareUrl('https://video.example.com', 'collection', 'vacances-2026', 42)).toBe(
      'https://video.example.com/c/vacances-2026',
    );
  });

  it('builds encoded privacy-preserving intent links for all 8 networks', () => {
    const url = 'https://video.example.com/v/abc123?t=83';
    const title = 'Été & Mer: 4K';
    const links = buildSocialShareLinks(url, title);

    expect(links.map((l) => l.id)).toEqual([
      'email',
      'whatsapp',
      'telegram',
      'x',
      'facebook',
      'linkedin',
      'bluesky',
      'reddit',
    ]);

    const byId = Object.fromEntries(links.map((l) => [l.id, l]));
    expect(byId.email!.href).toBe(
      `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(url)}`,
    );
    expect(byId.whatsapp!.href).toBe(
      `https://wa.me/?text=${encodeURIComponent(`${title} ${url}`)}`,
    );
    expect(byId.telegram!.href).toBe(
      `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(title)}`,
    );
    expect(byId.x!.href).toBe(
      `https://x.com/intent/post?url=${encodeURIComponent(url)}&text=${encodeURIComponent(title)}`,
    );
    expect(byId.facebook!.href).toBe(
      `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`,
    );
    expect(byId.linkedin!.href).toBe(
      `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`,
    );
    expect(byId.bluesky!.href).toBe(
      `https://bsky.app/intent/compose?text=${encodeURIComponent(`${title} ${url}`)}`,
    );
    expect(byId.reddit!.href).toBe(
      `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`,
    );
  });

  it('builds iframe embed code with escaped title and optional start timestamp', () => {
    const code = buildEmbedIframeCode('https://video.example.com', 'vid1', 'Film "A"', 90);
    expect(code).toContain('src="https://video.example.com/embed/vid1?t=90"');
    expect(code).toContain('title="Film &quot;A&quot;"');

    const codeNoT = buildEmbedIframeCode('https://video.example.com', 'vid1', 'Simple', null);
    expect(codeNoT).toContain('src="https://video.example.com/embed/vid1"');
  });
});
