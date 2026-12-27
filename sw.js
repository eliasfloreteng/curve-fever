// Offline support: serve from the network when possible, fall back to cache, also
// when the server is there but answers with an error (while it restarts).
const CACHE = 'curvefever-v2';
const FILES = [
  './', 'index.html', 'css/style.css', 'js/main.js', 'js/engine.js', 'js/render.js',
  'js/audio.js', 'js/icons.js', 'js/config.js', 'js/netcode.js', 'js/online.js',
  'img/logo.svg', 'img/favicon.svg', 'img/icon-192.png',
  'manifest.webmanifest',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request)
    .then((res) => {
      if (res.ok && (res.type === 'basic' || res.type === 'cors')) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      if (res.status >= 400) {
        return caches.match(e.request, { ignoreSearch: true }).then((old) => old || res);
      }
      return res;
    })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
