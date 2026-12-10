// C12's events fixture worker. Every push it handles shows a notification (Chrome requires
// `userVisibleOnly`; DESIGN §14.1) titled from the payload's `title`, and every push, sync and
// periodic-sync event is appended to a cache entry the page reads (`window.swEvents()`).
const EVENTS_CACHE = 'c12-sw-events';
const EVENTS_KEY = '/c12-events';

// Appends run one at a time, so two events handled together don't overwrite each other.
let queue = Promise.resolve();
function record(entry) {
  queue = queue.then(async () => {
    const cache = await caches.open(EVENTS_CACHE);
    const res = await cache.match(EVENTS_KEY);
    const list = res ? await res.json() : [];
    list.push({ ...entry, at: Date.now() });
    await cache.put(EVENTS_KEY, new Response(JSON.stringify(list)));
  });
  return queue;
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

// `?activateHoldMs=<n>` on the worker's URL holds `activate` open for n ms, so a spec can act while
// the worker is `activating` (issue #18); the worker then records an `activated` event.
const activateHoldMs = Number(new URL(self.location.href).searchParams.get('activateHoldMs') ?? 0);

self.addEventListener('activate', (event) => {
  if (activateHoldMs > 0) {
    event.waitUntil(
      Promise.all([
        self.clients.claim(),
        new Promise((resolve) => setTimeout(resolve, activateHoldMs)),
      ]).then(() => record({ type: 'activated' })),
    );
    return;
  }
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  const text = event.data ? event.data.text() : '';
  let payload = {};
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { title: text };
  }
  event.waitUntil(
    record({ type: 'push', data: text }).then(() =>
      self.registration.showNotification(String(payload.title ?? 'push'), {
        body: String(payload.body ?? ''),
        tag: String(payload.tag ?? 'c12-push'),
      }),
    ),
  );
});

self.addEventListener('periodicsync', (event) => {
  event.waitUntil(record({ type: 'periodicsync', tag: event.tag }));
});

self.addEventListener('sync', (event) => {
  event.waitUntil(record({ type: 'sync', tag: event.tag }));
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'c12:show') return;
  const { title, body } = event.data;
  event.waitUntil(
    self.registration
      .showNotification(String(title), { body: String(body), tag: 'c12-shown' })
      .then(() => event.ports[0]?.postMessage('shown')),
  );
});
