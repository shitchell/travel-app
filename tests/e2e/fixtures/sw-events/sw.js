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

// `?holdActivate=1` on the worker's URL holds `activate` open until the page releases it
// (`window.swReleaseActivate()`, over a BroadcastChannel), so a spec can act while the worker is
// `activating` for as long as it needs (issue #18); the worker then records an `activated` event.
// The channel is opened at script start, so a release can't arrive before anyone listens.
const holdActivate = new URL(self.location.href).searchParams.get('holdActivate') === '1';
const releaseChannel = new BroadcastChannel('sw-events-hold');
const activateReleased = new Promise((resolve) => {
  releaseChannel.onmessage = (event) => {
    if (event.data === 'release-activate') resolve();
  };
});

self.addEventListener('activate', (event) => {
  if (holdActivate) {
    event.waitUntil(
      Promise.all([self.clients.claim(), activateReleased]).then(() =>
        record({ type: 'activated' }),
      ),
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
  // A payload's `holdMs` delays `showNotification` by that long, so a spec can read notifications
  // while the handler is still running (issue #18).
  const holdMs = Number(payload.holdMs ?? 0);
  event.waitUntil(
    record({ type: 'push', data: text })
      .then(() => new Promise((resolve) => setTimeout(resolve, holdMs)))
      .then(() =>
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
