/**
 * The service worker (residue C11-04, C11-06; DESIGN §10 "Service worker", "Outbox durability"),
 * built by vite-plugin-pwa's `injectManifest`: the shell is precached (Workbox 7.4), outdated
 * precaches are cleaned up, and a Background Sync on tag `outbox` flushes the outbox through the
 * page's own `flush` (one code path), rejecting on failure so the browser retries. A new worker
 * waits (no `skipWaiting`), so a shell update takes effect on the next start. The bundle is not
 * cached here: the page fetches it network-first. Pushes (C22b-12, C22b-14): every push shows a
 * notification, a data-updated one after the shared bundle refresh (`refresh.ts`); a changed
 * subscription is re-POSTed to the push sender; a tapped notification focuses or opens the app.
 */
import {
  CLOCK_MESSAGE,
  START_INFO_MESSAGE,
  ZONE_MESSAGE,
  freezeClock,
  setZoneOverride,
} from '@trip/test-bridge';
import { decodePushMessage } from '@trip/core';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { getKv, readJoinCode, setKv } from './db.js';
import {
  SEALED_SYNC_PERIODIC_TAG,
  runSealedSync,
  snapshotSchedule,
  storedDigestToday,
} from './device-view.js';
import { FLUSHED_MESSAGE, SYNC_TAG, ensureDevice, flush } from './outbox.js';
import type { PushManagerLike, PushSubscriptionLike } from './platform.js';
import { handleNotificationClick, handlePush, handleSubscriptionChange } from './push-worker.js';
import { refreshBundle } from './refresh.js';
import { loadConfig } from './runtime-config.js';
import { deviceZone } from './view.js';

/** The worker-scope events this file handles (the program's lib is DOM, not WebWorker). */
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}
interface PushEvent extends ExtendableEvent {
  readonly data: { text(): string } | null;
}
interface PushSubscriptionChangeEvent extends ExtendableEvent {
  readonly newSubscription?: PushSubscriptionLike | null;
  readonly oldSubscription?: PushSubscriptionLike | null;
}
interface WorkerScope {
  clients: {
    matchAll(opts: {
      type: 'window';
      includeUncontrolled: boolean;
    }): Promise<{ postMessage(message: unknown): void; focus(): Promise<unknown> }[]>;
    openWindow(url: string): Promise<unknown>;
  };
  registration: {
    scope: string;
    pushManager: PushManagerLike;
    showNotification(title: string, options?: { body?: string; tag?: string }): Promise<void>;
  };
  __WB_MANIFEST: Parameters<typeof precacheAndRoute>[0];
  addEventListener(type: 'sync' | 'periodicsync', listener: (event: SyncEvent) => void): void;
  addEventListener(type: 'push', listener: (event: PushEvent) => void): void;
  addEventListener(
    type: 'pushsubscriptionchange',
    listener: (event: PushSubscriptionChangeEvent) => void,
  ): void;
  addEventListener(
    type: 'notificationclick',
    listener: (event: ExtendableEvent & { notification: { close(): void } }) => void,
  ): void;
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

/** Posts `message` to every open page (uncontrolled ones included). */
async function tellPages(message: { type: string }): Promise<void> {
  const pages = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const page of pages) page.postMessage(message);
}

/** The stored join code's push block, read from IndexedDB (C22b-14). */
async function joinPush(): Promise<{
  senderUrl: string;
  vapidPublicKey: string;
  token: string;
} | null> {
  return (await readJoinCode())?.push ?? null;
}

/** The kv store, as the push handlers use it. */
const kv = { get: getKv, set: setKv };

/** One sealed-queue and digest sync from the worker (`device-view.ts`), on the worker's clock. */
function syncSealed(opts: { replace?: boolean } = {}): Promise<{ ok: boolean }> {
  return runSealedSync(
    {
      fetch: (url, init) => fetch(url, init),
      pushManager: () => Promise.resolve(scope.registration.pushManager),
      nowMs: () => Date.now(),
    },
    opts,
  );
}

/** `event.waitUntil(work)`, tolerating a synthetic event that can't be extended (C22b-18). */
function keepAlive(event: ExtendableEvent, work: Promise<void>): void {
  try {
    event.waitUntil(work);
  } catch {
    // The work still runs; the event just isn't held open for it.
  }
}

// C22b-12: every push shows a notification; a data-updated push refreshes the bundle first.
scope.addEventListener('push', (event) => {
  let data: string | null;
  try {
    data = event.data?.text() ?? null;
  } catch {
    data = null;
  }
  // A data-updated push changed the data: the sealed queue follows it (call 7).
  const dataChanged = data !== null && decodePushMessage(data)?.kind === 'data-updated';
  keepAlive(
    event,
    handlePush(data, {
      refreshBundle: async () => {
        await refreshBundle(await ensureDevice());
      },
      tellPages,
      showNotification: (title, options) => scope.registration.showNotification(title, options),
      deviceZone,
      syncSealed,
      digestToday: () => storedDigestToday(Date.now()),
    }).then(async () => {
      if (dataChanged) await syncSealed();
    }),
  );
});

// C22b-14: the push service replaced the subscription: the worker re-POSTs it.
scope.addEventListener('pushsubscriptionchange', (event) => {
  keepAlive(
    event,
    handleSubscriptionChange(
      {
        newSubscription: event.newSubscription ?? null,
        oldSubscription: event.oldSubscription ?? null,
      },
      {
        pushManager: scope.registration.pushManager,
        // config.json as the worker reads it now (C22b round 1, SEC-01).
        config: async () => (await loadConfig()).config,
        joinPush,
        fetch: (url, init) => fetch(url, init),
        kv,
        schedule: snapshotSchedule(() => Date.now()),
      },
    ).then(async () => {
      // A new subscription is a new sealed queue: the sync replaces it (call 7), also when the
      // sender's sub id (from the endpoint) is unchanged but the keys are new (review C4).
      await syncSealed({ replace: true });
    }),
  );
});

// C28 (spec call 8): the best-effort periodic refresh: the bundle, then the zone check and sync.
// Background refresh only, never a reminder carrier (DESIGN §14.1).
scope.addEventListener('periodicsync', (event) => {
  if (event.tag !== SEALED_SYNC_PERIODIC_TAG) return;
  keepAlive(
    event,
    (async () => {
      await refreshBundle(await ensureDevice()).catch(() => undefined);
      await syncSealed();
    })(),
  );
});

// C22b-14: a tapped notification focuses the app, or opens it.
scope.addEventListener('notificationclick', (event) => {
  event.notification.close();
  keepAlive(
    event,
    handleNotificationClick({ clients: scope.clients, scopeUrl: scope.registration.scope }),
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
    // C28 call 13: the world's zone, behind the worker's own deviceZone().
    const zone = (data as { zone?: unknown } | null)?.zone;
    if (data?.type === ZONE_MESSAGE && typeof zone === 'string') {
      setZoneOverride(self, zone);
      event.ports[0]?.postMessage('zone-set');
    }
  });
}
