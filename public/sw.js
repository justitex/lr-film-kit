import { createPreviewQueue } from './preview-queue.js';
const CACHE = 'lr-film-shell-v157';
const PREVIEWS = 'lr-film-device-previews-v1';
const schedulePreview = createPreviewQueue(2);
const SHELL = ['/preview-queue.js', '/', '/styles.css?v=101', '/app.js?v=127', '/auto-tone.js?v=1', '/local-adjust.js?v=5', '/style-merge.js?v=2', '/recipe-groups.js', '/auto-pick-score.js', '/iphone-share.js', '/memory-collage.js', '/offline-store.js', '/review-interactions.js', '/similar-compare.js', '/folder-tree.js', '/similar-review.js', '/grid-zoom.js', '/geometry-tools.js?v=2', '/look-preview.js?v=13', '/portrait-regions.js?v=6', '/portrait-smoothing-math.js', '/color-pipeline.js', '/manifest.webmanifest', '/video-placeholder.svg', '/icons/icon-192.png', '/icons/favicon-64.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== PREVIEWS).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// A separate bounded cache survives shell updates. Cached JPEGs are shared
// between explicit interval downloads, neighbor preloads, and the viewer.
async function previewResponse(request) {
  const background = request.headers.get('X-LR-Prefetch') === '1';
  const result = await schedulePreview(request.url, async () => {
    const cache = await caches.open(PREVIEWS);
    const cached = await cache.match(request.url);
    if (cached && Date.now() - Number(cached.headers.get('X-LR-Stored')) < 86400000) {
      return { response: cached, stored: true };
    }
    let response;
    try {
      response = await fetch(new Request(request.url, { credentials: 'same-origin' }));
    } catch (error) {
      if (cached) return { response: cached, stored: true };
      throw error;
    }
    if (!response.ok) return { response, stored: false };
    const headers = new Headers(response.headers);
    headers.set('X-LR-Stored', String(Date.now()));
    const stored = new Response(await response.blob(), { status: 200, headers });
    try {
      await cache.delete(request.url);
      await cache.put(request.url, stored.clone());
      const keys = await cache.keys();
      // Enough for two 250-photo intervals; oldest downloads go first.
      for (const key of keys.slice(0, Math.max(0, keys.length - 500))) await cache.delete(key);
      return { response: stored, stored: true };
    } catch {
      return { response: stored, stored: false };
    }
  }, background);
  if (background && result.response.ok && !result.stored) {
    return new Response('裝置空間不足，無法保存暫存', { status: 507 });
  }
  return result.response.clone();
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (/^\/api\/photos\/[A-Za-z0-9_-]+\/preview$/u.test(url.pathname)
      && url.searchParams.get('size') === '1600') {
    event.respondWith(previewResponse(event.request));
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    const thumbnail = /^\/api\/photos\/[A-Za-z0-9_-]+\/preview$/u.test(url.pathname)
      && url.searchParams.get('size') === '320';
    const json = url.pathname === '/api/photos'
      || url.pathname === '/api/folders'
      || url.pathname === '/api/facets'
      || url.pathname === '/api/time-slices'
      || /^\/api\/photos\/[A-Za-z0-9_-]+\/(metadata|markers)$/u.test(url.pathname);
    if (!thumbnail && !json) return;
  }
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request)),
  );
});
