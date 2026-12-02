const CACHE = 'medicos-ventanilla-v6';
// Al cambiar live.js, sube ?v= en tv.html/ventanilla.html/movil.html y esta versión.
const SHELL = [
  '/ventanilla.html',
  '/styles.css',
  '/live.js?v=4',
  '/common.js',
  '/tv-announcer.mjs',
  '/vendor/socket.io.min.js',
  '/medicos-logo.svg',
  '/medicos-icon.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (url) => {
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response.ok) await cache.put(url, response);
      } catch { /* se reintenta en la próxima visita */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Red primero (para no servir nunca un live.js viejo), caché solo como respaldo sin internet.
// Se limita a la ventanilla y sus assets: no debe interceptar la TV, el kiosco ni el móvil.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/') || url.pathname.startsWith('/video/')) return;
  const isPage = url.pathname === '/ventanilla.html' || url.pathname === '/ventanilla';
  const isAsset = /\.(?:css|js|mjs|svg|png|jpe?g|ico|webp|woff2?)$/i.test(url.pathname);
  if (!isPage && !isAsset) return;

  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
      }
      return response;
    } catch {
      const cached = (await caches.match(request)) || (await caches.match(request, { ignoreSearch: true }));
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await caches.match('/ventanilla.html', { ignoreSearch: true });
        if (shell) return shell;
      }
      return new Response('Sin conexión. Vuelve a intentar cuando la red esté disponible.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
