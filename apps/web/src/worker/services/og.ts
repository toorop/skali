export interface OpenGraphMeta {
  title: string;
  description: string;
  imageUrl?: string;
  pageUrl: string;
  siteName: string;
}

/**
 * Uses Cloudflare's native HTMLRewriter to inject OpenGraph / Twitter tags into the SPA index.html
 * for public video pages without regex HTML parsing.
 */
export function injectOpenGraph(response: Response, meta: OpenGraphMeta): Response {
  const safeTitle = escapeAttr(meta.title);
  const safeDesc = escapeAttr(meta.description.slice(0, 200));
  const safeUrl = escapeAttr(meta.pageUrl);
  const safeSite = escapeAttr(meta.siteName);

  const tags: string[] = [
    `<meta property="og:site_name" content="${safeSite}" />`,
    `<meta property="og:type" content="video.other" />`,
    `<meta property="og:title" content="${safeTitle}" />`,
    `<meta property="og:description" content="${safeDesc}" />`,
    `<meta property="og:url" content="${safeUrl}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${safeTitle}" />`,
    `<meta name="twitter:description" content="${safeDesc}" />`,
  ];

  if (meta.imageUrl) {
    const safeImg = escapeAttr(meta.imageUrl);
    tags.push(`<meta property="og:image" content="${safeImg}" />`);
    tags.push(`<meta name="twitter:image" content="${safeImg}" />`);
  }

  return new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(`${meta.title} — ${meta.siteName}`);
      },
    })
    .on('head', {
      element(el) {
        el.append(tags.join('\n    '), { html: true });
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
