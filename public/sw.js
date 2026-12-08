// Qtatie service worker. Bump VERSION on every frontend change so clients
// drop the old cache. API calls are never cached here — the app keeps its own
// last-known snapshot in localStorage for offline reading.

const VERSION = 'qtatie-v13';
const SHELL = [
  '/js/sound.js', '/js/theme.js', '/js/shared/categories.js',
  '/', '/css/app.css', '/js/app.js', '/js/core.js', '/js/api.js', '/js/i18n.js', '/js/ui.js',
  '/js/shared/money.js', '/js/views/start.js', '/js/views/home.js', '/js/views/group.js', '/js/views/forms.js',
  '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

// A page can ask a freshly installed worker to take over straight away.
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // Navigations: network first so deploys show up, cached shell when offline.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/')));
    return;
  }
  // Static files: stale-while-revalidate.
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(req);
    const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
