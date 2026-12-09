/**
 * The service worker (residue C11-04, C11-06; DESIGN §10 "Service worker", "Outbox durability"),
 * built by vite-plugin-pwa's `injectManifest`: the shell is precached (Workbox 7.4), outdated
 * precaches are cleaned up, and a Background Sync on tag `outbox` flushes the outbox through the
 * page's own `flush` (one code path), rejecting on failure so the browser retries. A new worker
 * waits (no `skipWaiting`), so a shell update takes effect on the next start. The bundle is not
 * cached here: the page fetches it network-first.
 */
import { START_INFO_MESSAGE } from '@trip/test-bridge';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { SYNC_TAG, flush } from './outbox.js';

/** The worker-scope events this file handles (the program's lib is DOM, not WebWorker). */
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}
interface WorkerScope {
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
  event.waitUntil(flush());
});

if (__TRIP_TEST__) {
  // C0's start info (face B `sw.startInfo()`): minted when this script starts, so a cold start
  // reports a new id and a page reload the same one.
  const startId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  scope.addEventListener('message', (event) => {
    const data = event.data as { type?: unknown } | null;
    if (data?.type === START_INFO_MESSAGE) event.ports[0]?.postMessage({ startId, startedAt });
  });
}
