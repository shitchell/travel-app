// The phone check's service worker: precache (so the installed app opens offline and on mobile
// data), the outbox's Background Sync, pushes and the periodic background refresh. Everything it
// sees goes into the IndexedDB `log` store and, when it can, to the laptop.
const CACHE = 'phone-check-v1';
const SHELL = [
  '/',
  '/index.html',
  '/app.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
];
const NETWORK_ONLY = ['/session', '/event', '/scan', '/sub', '/sleep-start', '/flush', '/health'];

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('phone-check', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('log')) d.createObjectStore('log', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('outbox')) {
        d.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      }
      if (!d.objectStoreNames.contains('cfg')) d.createObjectStore('cfg');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function store(name, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(name, mode);
    const q = fn(t.objectStore(name));
    t.oncomplete = () => resolve(q && q.result);
    t.onerror = () => reject(t.error);
  });
}
const id = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const clock = (d = new Date()) => d.toTimeString().slice(0, 8);
const channel = new BroadcastChannel('phone-check');

async function addLog(kind, fields = {}) {
  const e = { id: id(), t: new Date().toISOString(), kind, ...fields, sent: false };
  await store('log', 'readwrite', (s) => s.put(e));
  channel.postMessage({ kind });
  return e;
}
async function sendUnsent() {
  const all = await store('log', 'readonly', (s) => s.getAll());
  const unsent = all.filter((e) => !e.sent);
  if (!unsent.length) return 0;
  const r = await fetch('/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(unsent.map((e) => ({ ...e, sent: undefined }))),
  });
  const { have } = await r.json();
  await store('log', 'readwrite', (s) => {
    for (const e of unsent) if (have.includes(e.id)) s.put({ ...e, sent: true });
  });
  return have.length;
}
async function notify(title, body, tag) {
  try {
    await self.registration.showNotification(title, { body, tag });
  } catch {
    // no permission: nothing to show
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(CACHE);
      await c.addAll(SHELL);
      await c.add('/mqtt.esm.js').catch(() => {
        // the relay part is off on the laptop: the page works without it
      });
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || NETWORK_ONLY.includes(u.pathname)) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)),
  );
});

async function flush(lastChance) {
  await addLog('sync-fired', {
    at: new Date().toISOString(),
    lastChance,
    onLine: navigator.onLine,
  });
  const ops = await store('outbox', 'readonly', (s) => s.getAll());
  if (ops.length) {
    try {
      const r = await fetch('/flush', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ n: ops.length, ops }),
      });
      if (!r.ok) throw new Error(`the laptop answered ${r.status}`);
    } catch (err) {
      await addLog('sync-failed', { error: String(err && err.message) });
      throw err;
    }
    await store('outbox', 'readwrite', (s) => s.clear());
    await addLog('sync-flushed', { n: ops.length });
    await notify('Trip check: test edit sent', `Sent at ${clock()}.`, 'pc-sync');
  }
  await sendUnsent().catch(() => {
    // sent later by the page
  });
}
self.addEventListener('sync', (e) => {
  if (e.tag === 'outbox') e.waitUntil(flush(e.lastChance));
});

self.addEventListener('push', (e) => {
  e.waitUntil(
    (async () => {
      const shownAt = new Date().toISOString();
      let j;
      try {
        j = e.data ? e.data.json() : null;
      } catch {
        j = null;
      }
      const title = (j && j.title) || 'Trip check';
      await notify(title, (j && j.body) || '', (j && j.tag) || 'pc-push');
      await addLog('push-shown', { tag: j && j.tag, sentAt: j && j.sentAt, shownAt });
      await sendUnsent().catch(() => {
        // sent later by the page
      });
    })(),
  );
});

self.addEventListener('periodicsync', (e) => {
  e.waitUntil(
    (async () => {
      await addLog('psync-ran', { tag: e.tag });
      await notify('Trip check: background refresh ran', `Ran at ${clock()}.`, 'pc-psync');
      await sendUnsent().catch(() => {
        // sent later by the page
      });
    })(),
  );
});
