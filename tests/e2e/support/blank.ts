/**
 * Shared helpers for C0's blank-page specs (residue R4-01, R4-17): reading the bridge stub
 * (`window.__trip`, face B) and the blank fixture's service worker from inside the page.
 */
import { expect, type Page } from '@playwright/test';

export interface StartInfo {
  startId: string;
  startedAt: string;
}

/** The C0 bridge stub's shape (contract B). */
export interface TripBridge {
  version: number;
  marker: string;
  token: { set(value: string): Promise<void>; get(): Promise<string | null> };
  sw: { startInfo(): Promise<StartInfo | null> };
}

export type BridgeWindow = Window & { __trip: TripBridge };

/** The test's baseURL, which the Playwright config's webServer serves (contract D). */
export function requireBaseURL(baseURL: string | undefined): string {
  expect(typeof baseURL, 'the Playwright config sets baseURL to the blank fixture server').toBe(
    'string',
  );
  return baseURL ?? '';
}

/** Waits until the bridge is installed and the blank page's service worker controls the page. */
export async function waitForBlankReady(page: Page): Promise<void> {
  await page.waitForFunction(() => '__trip' in window);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return;
    await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        resolve();
      });
    });
  });
}

export async function startInfo(page: Page): Promise<StartInfo | null> {
  return page.evaluate(() => (window as unknown as BridgeWindow).__trip.sw.startInfo());
}

export async function readToken(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as unknown as BridgeWindow).__trip.token.get());
}

export interface PingResult {
  /** The `n` query value this fetch sent (unique per call). */
  n: string;
  ok: boolean;
  /** The response's `x-trip-via` header (`sw` when the blank page's worker forwarded it). */
  via: string | null;
}

/** Fetches /ping with a fresh `n` and reports whether it succeeded and which way it came. */
export async function ping(page: Page): Promise<PingResult> {
  return page.evaluate(async () => {
    const n = crypto.randomUUID();
    try {
      const res = await fetch(`/ping?n=${n}`, { cache: 'no-store' });
      return { n, ok: res.ok, via: res.headers.get('x-trip-via') };
    } catch {
      return { n, ok: false, via: null };
    }
  });
}

/** The `n` of each /ping the controlling service worker has forwarded, in order. */
export async function workerPings(page: Page): Promise<(string | null)[]> {
  return page.evaluate(async () => {
    const controller = navigator.serviceWorker.controller;
    if (controller === null) throw new Error('the page has no controlling service worker');
    const channel = new MessageChannel();
    const reply = new Promise<(string | null)[]>((resolve) => {
      channel.port1.onmessage = (event: MessageEvent<(string | null)[]>) => {
        resolve(event.data);
      };
    });
    controller.postMessage({ type: 'c0:pings' }, [channel.port2]);
    return reply;
  });
}

/** The id the blank page's service worker stamped at `install`, or null when none is stored. */
export async function installId(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const res = await caches.match('/c0-install-id', { cacheName: 'c0-sw-install' });
    return res === undefined ? null : res.text();
  });
}

export interface RegistrationInfo {
  scope: string;
  activeScriptURL: string | null;
}

/** The origin's service worker registrations, as seen from the page. */
export async function registrations(page: Page): Promise<RegistrationInfo[]> {
  return page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistrations()).map((r) => ({
      scope: r.scope,
      activeScriptURL: r.active?.scriptURL ?? null,
    })),
  );
}

const DB = 'c0-test-db';
const STORE = 'items';

/** Writes one record into an IndexedDB database the test owns (not the bridge's). */
export async function writeOwnRecord(page: Page, value: string): Promise<void> {
  await page.evaluate(
    async ({ db, store, value }) => {
      const open = indexedDB.open(db, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(store);
      };
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        open.onsuccess = () => {
          resolve(open.result);
        };
        open.onerror = () => {
          reject(new Error('open failed'));
        };
      });
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction(store, 'readwrite');
        tx.objectStore(store).put(value, 'k');
        tx.oncomplete = () => {
          resolve();
        };
        tx.onerror = () => {
          reject(new Error('write failed'));
        };
      });
      database.close();
    },
    { db: DB, store: STORE, value },
  );
}

/** Reads the record back, or null when the database or record is gone. */
export async function readOwnRecord(page: Page): Promise<string | null> {
  return page.evaluate(
    async ({ db, store }) => {
      const names = (await indexedDB.databases()).map((d) => d.name);
      if (!names.includes(db)) return null;
      const open = indexedDB.open(db);
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        open.onsuccess = () => {
          resolve(open.result);
        };
        open.onerror = () => {
          reject(new Error('open failed'));
        };
      });
      if (!database.objectStoreNames.contains(store)) {
        database.close();
        return null;
      }
      const value = await new Promise<unknown>((resolve, reject) => {
        const req = database.transaction(store, 'readonly').objectStore(store).get('k');
        req.onsuccess = () => {
          resolve(req.result);
        };
        req.onerror = () => {
          reject(new Error('read failed'));
        };
      });
      database.close();
      return typeof value === 'string' ? value : null;
    },
    { db: DB, store: STORE },
  );
}
