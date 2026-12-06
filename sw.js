/* Hopspot offline helper: keeps the app on the phone so it opens with no internet. */
const VERSION = 'hs-core-2026.12.05-2126';
const CORE = ['./', 'index.html', 'app.css', 'js/version.js', 'js/core.js', 'js/qr.js', 'js/hours.js', 'js/map.js', 'js/app.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })));
    const first = !(await self.clients.matchAll()).length || !self.registration.active;
    if (first) await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('hs-core-') && k !== VERSION) await caches.delete(k);
    await self.clients.claim();
    for (const c of await self.clients.matchAll()) c.postMessage('core-ready');
  })());
});
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // map pieces + servers: handled by the app
  if (/\/(ping\.txt|speed\.bin)$/.test(url.pathname)) return; // always the real internet
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    if (req.mode === 'navigate') {
      const hit = await c.match('index.html');
      if (hit) return hit;
    }
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(req); }
    catch (err) { return (req.mode === 'navigate' && await c.match('index.html')) || new Response('Offline', { status: 503 }); }
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window' });
    if (all.length) return all[0].focus();
    return self.clients.openWindow('./#outbox');
  })());
});
