const CACHE_NAME = 'posyandu-v3-static-1';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=3.0.0',
  './config.js?v=3.0.0',
  './app.js?v=3.0.0',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);

  // Jangan pernah cache API Google Apps Script atau request POST
  if (req.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }

  // Network-first agar pembaruan config.js / app.js selalu langsung terbaca
  e.respondWith(
    fetch(req)
      .then((res) => {
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req))
  );
});
