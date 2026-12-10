// Registers the fixture's worker. `window.swEvents()` reads what the worker recorded;
// `window.swShow(title, body)` asks the worker to show a notification itself. The page's query
// string is passed on to the worker's URL (e.g. `?holdActivate=1`, read by sw.js); `window.swReleaseActivate()` releases that hold.
void navigator.serviceWorker.register(`/sw.js${location.search}`);

const EVENTS_CACHE = 'c12-sw-events';
const EVENTS_KEY = '/c12-events';

window.swEvents = async () => {
  const cache = await caches.open(EVENTS_CACHE);
  const res = await cache.match(EVENTS_KEY);
  return res ? res.json() : [];
};

window.swShow = async (title, body) => {
  const reg = await navigator.serviceWorker.ready;
  const worker = reg.active;
  if (!worker) throw new Error('no active worker');
  await new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    worker.postMessage({ type: 'c12:show', title, body }, [channel.port2]);
  });
};

window.swReleaseActivate = () => {
  const channel = new BroadcastChannel('sw-events-hold');
  channel.postMessage('release-activate');
  channel.close();
};
