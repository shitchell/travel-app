// The blank page's minimal service worker (residue R4-01). Its start id is minted when this
// script starts, so a cold start (after `kill`, or a new registration after `clear-storage`)
// reports a new one and a page reload (same running worker) the same one.
const startId = crypto.randomUUID();
const startedAt = new Date().toISOString();

// Where `install` stamps an id of its own: only a new registration (or a reinstall) changes it,
// so a cold start of the same registration reads the same one.
const INSTALL_CACHE = 'c0-sw-install';
const INSTALL_KEY = '/c0-install-id';

// The `n` of each /ping this worker forwarded, so a test can tell a fetch went through it.
const pings = [];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(INSTALL_CACHE)
      .then((cache) => cache.put(INSTALL_KEY, new Response(crypto.randomUUID())))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// /ping goes to the network through this worker, its response marked `x-trip-via: sw`.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname !== '/ping') return;
  pings.push(url.searchParams.get('n'));
  event.respondWith(
    fetch(event.request).then((res) => {
      const headers = new Headers(res.headers);
      headers.set('x-trip-via', 'sw');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'trip:start-info') event.ports[0]?.postMessage({ startId, startedAt });
  if (event.data?.type === 'c0:pings') event.ports[0]?.postMessage([...pings]);
});
