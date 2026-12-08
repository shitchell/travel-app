// The blank page's minimal service worker (residue R4-01). Its start id is minted when this
// script starts, so a cold start (after `kill`, or a new registration after `clear-storage`)
// reports a new one and a page reload (same running worker) the same one.
const startId = crypto.randomUUID();
const startedAt = new Date().toISOString();

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'trip:start-info') event.ports[0]?.postMessage({ startId, startedAt });
});
