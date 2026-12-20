/**
 * Service Worker — Sistem Posyandu Terpadu v3.3.0
 * Strategi:
 * - Aset statis shell (HTML/CSS/JS/ikon/manifest): Cache-First dengan pembaruan latar (Stale-While-Revalidate).
 * - API Google Apps Script (script.google.com / googleusercontent.com): Network-Only (tidak pernah cache data pasien sensitif).
 */
const CACHE_NAME = 'posyandu-shell-v3.3.0';
const SHELL_ASSETS = [
  './',
  './index.html',
  './style.css',
  './config.js',
  './export.js',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('posyandu-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Jangan pernah cache panggilan API Apps Script
  if (
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com')
  ) {
    event.respondWith(
      fetch(req).catch(() =>
        new Response(
          JSON.stringify({ ok: false, offline: true, error: 'Tidak ada koneksi internet. Menampilkan data cache lokal.' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    return;
  }

  // Untuk aset app shell (same-origin): Stale-While-Revalidate
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const networkFetch = fetch(req)
            .then((networkRes) => {
              if (networkRes && networkRes.status === 200) {
                cache.put(req, networkRes.clone());
              }
              return networkRes;
            })
            .catch(() => {
              if (cached) return cached;
              if (req.mode === 'navigate') return cache.match('./index.html');
              return new Response('Offline', { status: 503, statusText: 'Offline' });
            });
          return cached || networkFetch;
        })
      )
    );
  }
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
