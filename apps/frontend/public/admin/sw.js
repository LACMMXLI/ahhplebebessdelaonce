/* Service worker del panel: permite instalarlo como app y abrirlo aunque el internet falle un momento.
   Siempre intenta la red primero (para ver lo más nuevo) y solo usa la copia guardada si no hay conexión.
   Nunca guarda respuestas de la API: los pedidos siempre se piden en vivo. */
const CACHE = 'plebes-panel-v2';
const SHELL = ['./', '../css/base.css', '../css/admin.css', '../js/admin.js', '../js/lib.js', '../js/icons.js', '../js/fx.js',
  '../js/ticket.js', '../js/vendor/qrcode.js', '../config.js', '../assets/logo.webp', '../fonts/inter.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
