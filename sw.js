const CACHE_NAME = 'ckttc38-usatt-shell-v6';

// Paths are relative to this service worker file. On GitHub Pages that means
// /ck38-table-tennis/sw.js precaches /ck38-table-tennis/*, not the domain root.
const SHELL_ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

function resolveShell(path) {
  return new URL(path, self.location).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const indexUrl = resolveShell('./index.html');
    const directoryUrl = resolveShell('./');

    await Promise.all(SHELL_ASSETS.map(async (path) => {
      const url = resolveShell(path);
      const response = await fetch(url, { cache: 'reload' });
      if (!response || !response.ok) {
        throw new Error('Failed to precache ' + url);
      }
      // Copy the body so a redirect (./ -> index.html) can still be stored.
      const stored = new Response(await response.blob(), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers
      });
      await cache.put(url, stored);
    }));

    const indexResponse = await cache.match(indexUrl);
    if (indexResponse) {
      await cache.put(directoryUrl, indexResponse.clone());
      await cache.put(indexUrl, indexResponse.clone());
    }

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

function isApiRequest(url) {
  return url.hostname.includes('script.google.com')
    || url.hostname.includes('googleusercontent.com')
    || url.hostname.includes('script.googleusercontent.com');
}

async function matchShell(request) {
  const cache = await caches.open(CACHE_NAME);
  const direct = await cache.match(request, { ignoreSearch: true });
  if (direct) return direct;

  const url = new URL(request.url);
  const isAppNavigation = request.mode === 'navigate'
    || url.pathname.endsWith('/')
    || url.pathname.endsWith('/index.html');
  if (!isAppNavigation) return null;

  return (await cache.match(resolveShell('./index.html'), { ignoreSearch: true }))
    || (await cache.match(resolveShell('./'), { ignoreSearch: true }));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (isApiRequest(url) || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cached = await matchShell(request);
    if (cached) return cached;

    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
