export interface OpenGraphMeta {
  title: string;
  description: string;
  imageUrl?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
  ogType?: 'website' | 'video.other';
  embedUrl?: string;
  embedWidth?: number;
  embedHeight?: number;
  oembedUrl?: string;
  pageUrl: string;
  siteName: string;
}

/**
 * Uses Cloudflare's native HTMLRewriter to inject OpenGraph / Twitter / oEmbed tags into index.html
 * without regex HTML parsing, stripping any static fallback meta tags to avoid duplicates.
 */
export function injectOpenGraph(response: Response, meta: OpenGraphMeta): Response {
  const safeTitle = escapeAttr(meta.title);
  const safeDesc = escapeAttr(meta.description.trim().slice(0, 200));
  const safeUrl = escapeAttr(meta.pageUrl);
  const safeSite = escapeAttr(meta.siteName);
  const ogType = meta.ogType ?? 'website';

  const hasEmbed = Boolean(meta.embedUrl);
  const embedW = meta.embedWidth ?? 1280;
  const embedH = meta.embedHeight ?? 720;

  const tags: string[] = [
    `<meta name="description" content="${safeDesc}" />`,
    `<meta property="og:site_name" content="${safeSite}" />`,
    `<meta property="og:type" content="${ogType}" />`,
    `<meta property="og:title" content="${safeTitle}" />`,
    `<meta property="og:description" content="${safeDesc}" />`,
    `<meta property="og:url" content="${safeUrl}" />`,
    `<meta name="twitter:card" content="${hasEmbed ? 'player' : 'summary_large_image'}" />`,
    `<meta name="twitter:title" content="${safeTitle}" />`,
    `<meta name="twitter:description" content="${safeDesc}" />`,
  ];

  if (meta.imageUrl) {
    const safeImg = escapeAttr(meta.imageUrl);
    const safeImgAlt = escapeAttr(meta.imageAlt || meta.title);
    tags.push(`<meta property="og:image" content="${safeImg}" />`);
    tags.push(`<meta property="og:image:alt" content="${safeImgAlt}" />`);
    if (meta.imageWidth && meta.imageHeight) {
      tags.push(`<meta property="og:image:width" content="${meta.imageWidth}" />`);
      tags.push(`<meta property="og:image:height" content="${meta.imageHeight}" />`);
    }
    tags.push(`<meta name="twitter:image" content="${safeImg}" />`);
  }

  if (meta.embedUrl) {
    const safeEmbed = escapeAttr(meta.embedUrl);
    tags.push(`<meta property="og:video" content="${safeEmbed}" />`);
    tags.push(`<meta property="og:video:secure_url" content="${safeEmbed}" />`);
    tags.push(`<meta property="og:video:type" content="text/html" />`);
    tags.push(`<meta property="og:video:width" content="${embedW}" />`);
    tags.push(`<meta property="og:video:height" content="${embedH}" />`);
    tags.push(`<meta name="twitter:player" content="${safeEmbed}" />`);
    tags.push(`<meta name="twitter:player:width" content="${embedW}" />`);
    tags.push(`<meta name="twitter:player:height" content="${embedH}" />`);
  }

  if (meta.oembedUrl) {
    const safeOembed = escapeAttr(meta.oembedUrl);
    tags.push(
      `<link rel="alternate" type="application/json+oembed" href="${safeOembed}" title="${safeTitle}" />`,
    );
  }

  const pageTitle =
    meta.title === meta.siteName ? meta.siteName : `${meta.title} — ${meta.siteName}`;

  return new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(pageTitle);
      },
    })
    .on(
      'meta[property^="og:"], meta[name^="twitter:"], meta[name="description"], link[type="application/json+oembed"]',
      {
        element(el) {
          el.remove();
        },
      },
    )
    .on('head', {
      element(el) {
        el.append(`\n    ${tags.join('\n    ')}\n  `, { html: true });
      },
    })
    .transform(response);
}

function escapeAttr(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
