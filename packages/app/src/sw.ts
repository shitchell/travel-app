/**
 * The service worker (residue C11-04, C11-06; DESIGN §10 "Service worker", "Outbox durability"),
 * built by vite-plugin-pwa's `injectManifest`: the shell is precached (Workbox 7.4), outdated
 * precaches are cleaned up, and a Background Sync on tag `outbox` flushes the outbox through the
 * page's own `flush` (one code path), rejecting on failure so the browser retries. A new worker
 * waits (no `skipWaiting`), so a shell update takes effect on the next start. The bundle is not
 * cached here: the page fetches it network-first.
 */
import { CLOCK_MESSAGE, START_INFO_MESSAGE, freezeClock } from '@trip/test-bridge';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { FLUSHED_MESSAGE, SYNC_TAG, flush } from './outbox.js';

/** The worker-scope events this file handles (the program's lib is DOM, not WebWorker). */
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}
interface WorkerScope {
  clients: {
    matchAll(opts: {
      type: 'window';
      includeUncontrolled: boolean;
    }): Promise<{ postMessage(message: unknown): void }[]>;
  };
  __WB_MANIFEST: Parameters<typeof precacheAndRoute>[0];
  addEventListener(type: 'sync', listener: (event: SyncEvent) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

const scope = self as unknown as WorkerScope;

// Written as `self.__WB_MANIFEST` so the build finds its injection point.
precacheAndRoute((self as unknown as WorkerScope).__WB_MANIFEST);
cleanupOutdatedCaches();

scope.addEventListener('sync', (event) => {
  if (event.tag !== SYNC_TAG) return;
  // The pages read again what the flush changed (delivered ops, a refused token, last sync).
  const tell = (): Promise<void> =>
    scope.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((pages) => {
        for (const page of pages) page.postMessage({ type: FLUSHED_MESSAGE });
      })
      .catch(() => undefined);
  event.waitUntil(
    flush().then(
      async (res) => {
        await tell();
        return res;
      },
      async (err: unknown) => {
        await tell();
        throw err;
      },
    ),
  );
});

if (__TRIP_TEST__) {
  // C0's start info (face B `sw.startInfo()`): minted when this script starts, so a cold start
  // reports a new id and a page reload the same one.
  const startId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  scope.addEventListener('message', (event) => {
    const data = event.data as { type?: unknown; at?: unknown } | null;
    if (data?.type === START_INFO_MESSAGE) event.ports[0]?.postMessage({ startId, startedAt });
    // Face B's world clock (BUILD 5.1-5.2): Playwright's fake clock doesn't reach workers.
    if (data?.type === CLOCK_MESSAGE && typeof data.at === 'number') {
      freezeClock(self, data.at);
      event.ports[0]?.postMessage('clock-set');
    }
  });
}
