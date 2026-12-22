// Speichert die Seite auf dem Gerät, damit sie sofort und auch ohne Internet öffnet.
// Schlafdaten laufen nicht hier durch: Anfragen an Google werden nicht angefasst.
const NAME = 'schlaf-report-1';
const DATEIEN = ['./', 'style.css', 'd3.min.js', 'qrcode.js', 'runtime.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n.startsWith('schlaf-report-') && n !== NAME).map((n) => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    const alt = await c.match(e.request, { ignoreSearch: true });
    const frisch = fetch(e.request, { cache: 'no-cache' }).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!alt) return frisch;
    e.waitUntil(frisch.catch(() => {}));
    return alt;
  })());
});
