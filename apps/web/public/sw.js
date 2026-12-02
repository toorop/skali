// Lightweight Skali PWA Service Worker.
// Enables clean home-screen installation on Android, iOS, and desktop without ever caching
// signed HMAC media URLs (/media/*) or authenticated API responses (/api/*).

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/media/') ||
    url.pathname.startsWith('/og-')
  ) {
    return;
  }

  // Always prefer network so auth state and video catalog stay fresh
  event.respondWith(fetch(req));
});
