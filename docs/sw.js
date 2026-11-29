const ROOT = new URL('./', self.location.href);
const CACHE_PREFIX = 'snapcopy:' + ROOT.pathname + ':';
const CACHE = CACHE_PREFIX + 'v2';
const APP_FILES = [
  './', './index.html', './style.css', './app.js', './graphics.js', './camera.js', './manifest.webmanifest',
  './assets/brand.svg', './assets/icon.svg', './assets/icon-192.png', './assets/icon-512.png',
  './assets/apple-touch-icon.png', './assets/scene.webp',
];
const APP_URLS = new Set(APP_FILES.map(path => new URL(path, ROOT).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(APP_FILES.map(path => new Request(new URL(path, ROOT), { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const requestURL = new URL(event.request.url);
  if (requestURL.origin !== ROOT.origin) return;
  requestURL.search = '';
  if (event.request.mode === 'navigate' && (requestURL.href === ROOT.href || requestURL.href === new URL('index.html', ROOT).href)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(new URL('./', ROOT))).then(response => response || fetch(event.request)));
  } else if (APP_URLS.has(requestURL.href)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(requestURL)).then(response => response || fetch(event.request)));
  }
});
