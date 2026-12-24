/**
 * The in-app test bridge's stub (face B, `window.__trip`; BUILD-v2 5.2; plan v0.1 C0). It is
 * compiled only into test builds: the app imports it behind a build flag that production
 * dead-code-eliminates, and `BRIDGE_MARKER` is how a bundle is checked for it.
 */

import type { FakeGeolocation, FakePermission, FakeReading } from './geolocation.js';

export { fakeGeolocation } from './geolocation.js';
export type { FakeGeolocation, FakePermission, FakeReading } from './geolocation.js';

/** Package identity for `@trip/test-bridge`. */
export const packageName = '@trip/test-bridge';

/** Appears verbatim in any bundle that includes the bridge, and in no other bundle. */
export const BRIDGE_MARKER = 'trip-test-bridge:v0';

/** The bridge API's version. */
export const BRIDGE_VERSION = 0;

/** What the controlling service worker reports about its current start. */
export interface StartInfo {
  startId: string;
  startedAt: string;
}

/** The message the bridge posts to the service worker to ask for its start info. */
export const START_INFO_MESSAGE = 'trip:start-info';

/** The message the bridge posts to the service worker to freeze its clock (`{type, at}`). */
export const CLOCK_MESSAGE = 'trip:set-clock';

/** The message the bridge posts to the service worker to override its zone (`{type, zone}`). */
export const ZONE_MESSAGE = 'trip:set-zone';

/**
 * Where a scope's zone override lives: the app's `deviceZone()` reads this registered symbol, so
 * the app needs nothing from the bridge (which stays out of production builds).
 */
const ZONE_OVERRIDE = Symbol.for('trip.zoneOverride');

/**
 * Overrides `scope`'s device zone (the page's window or the worker's scope) with `zone`, or clears
 * it with null. Run in the page by `world.setZone` and in the service worker on `ZONE_MESSAGE`.
 */
export function setZoneOverride(scope: object, zone: string | null): void {
  const slot = scope as Record<symbol, unknown>;
  if (zone === null) Reflect.deleteProperty(slot, ZONE_OVERRIDE);
  else slot[ZONE_OVERRIDE] = zone;
}

/** `scope`'s zone override, if one is set: what the app's `deviceZone()` returns first. */
export function zoneOverride(scope: object): string | undefined {
  const v = (scope as Record<symbol, unknown>)[ZONE_OVERRIDE];
  return typeof v === 'string' ? v : undefined;
}

/** Whether `zone` is an IANA zone name Intl accepts. */
function isZone(zone: string): boolean {
  if (zone === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A realm whose `Date` the world clock patches: the page's window or the worker's scope. */
export interface ClockScope {
  Date: DateConstructor;
}

const realDates = new WeakMap<ClockScope, DateConstructor>();
const frozenAt = new WeakMap<ClockScope, number>();

/**
 * Freezes `scope`'s clock at `at` (ms since the epoch): `Date.now()`, `new Date()` and `Date()`
 * read it until the next call; `new Date(x)` and the statics behave as the real `Date`. Run in the
 * page by `world.setClock` and in the service worker on `CLOCK_MESSAGE` (BUILD 5.1-5.2).
 */
export function freezeClock(scope: ClockScope, at: number): void {
  frozenAt.set(scope, at);
  if (realDates.has(scope)) return;
  const Real = scope.Date;
  realDates.set(scope, Real);
  const now = (): number => frozenAt.get(scope) ?? Real.now();
  function FrozenDate(this: unknown, ...args: unknown[]): Date | string {
    // Called without `new`, `Date()` is a string (TS types `new.target` here as never undefined).
    if ((new.target as unknown) === undefined) return new Real(now()).toString();
    return args.length === 0 ? new Real(now()) : (Reflect.construct(Real, args) as Date);
  }
  FrozenDate.prototype = Real.prototype;
  // The statics (`parse`, `UTC`) are the real ones; only `now` reads the frozen clock.
  Object.setPrototypeOf(FrozenDate, Real);
  const patched = FrozenDate as unknown as DateConstructor & { now: () => number };
  patched.now = now;
  scope.Date = patched;
}

export interface TokenCalls {
  set(value: string): Promise<void>;
  get(): Promise<string | null>;
}

/**
 * What the app shell hands the bridge (plan v0.1 C11; residue C11-01, C11-05, C11-07): the
 * bridge calls the shell's own code paths, never a parallel implementation (BUILD-v2 §5.2).
 */
export interface AppHooks {
  /** The app's `kv.token`, the token its `github` source sends. */
  token: TokenCalls;
  source: { set(src: unknown): Promise<void>; get(): Promise<unknown> };
  outbox: { enqueue(intent: unknown): Promise<unknown> };
  state: {
    /** Resolves once the start-up render and bundle fetch (or its timeout or failure) settled. */
    ready(): Promise<void>;
    device(): Promise<string | null>;
    /** The outbox's records not yet retired, `{op, delivered}`, in op id order. */
    outbox(): Promise<unknown[]>;
    /** The diagnostics page's fields (plan v0.1 C15; DESIGN §21 phase 1). */
    diagnostics(): Promise<unknown>;
    /** The live layer: `{lock: 'held' | 'waiting' | 'none', connected}` (plan v0.2 C20 H14). */
    transport(): Promise<{ lock: 'held' | 'waiting' | 'none'; connected: boolean }>;
    /**
     * The held bundle: `{source: 'git' | 'mqtt', version, generation, watermark}`, the watermark
     * being core `bundleOrderKey`'s, or null with none (C20 H14).
     */
    bundle(): Promise<{
      source: 'git' | 'mqtt';
      version: string;
      generation: number;
      watermark: Record<string, number>;
    } | null>;
    /** `{id, resolved, ticks}`. */
    resolvedTrip(id: string): Promise<unknown>;
    /** The app's own setting resolution: `{key, value, layer}` (spec-gate digest S3). */
    settings: { resolve: (key: string) => Promise<unknown> };
    /**
     * The Location Service (chunk 45 S7): `{enabled, permissionState, watching, watchCount,
     * fixes: [{atMs, acc_m, nearest?: {activity, dist_m}}], sheet: null | {activity}}`.
     */
    location?: { current: () => Promise<unknown> };
    /**
     * A View's evaluated sections as the app shows them (chunk 47, plan-v0.2 C26):
     * `{sections: [{section, label?, hidden?, items}], hidden}`, as of the clock, the current or
     * overridden location and the resolved settings; rejects when the View is refused.
     */
    viewSections?: (viewId: string) => Promise<unknown>;
    /**
     * The in-app reminder layer (chunk 48, plan-v0.2 C27): `{lastOpenMs, notified, checks}`, the
     * last check's clock, the occurrence ids notified (persisted) and the checks since load.
     */
    reminders?: { current: () => Promise<unknown> };
    /**
     * The sealed queue's device side (chunk 49, plan-v0.2 C28): `{secret, sync}`, the
     * per-subscription opaque-id secret (base64url, or null) and the kv sync record.
     */
    sealedQueue?: { current: () => Promise<unknown> };
  };
  /** The app's outbox flush, the UI's own; rejects when the ops stay unsent. */
  sync: { flush(): Promise<unknown> };
  /** The resolved layout: `[{page, id, w, props, stale?}]` and where it came from (GAP-L3). */
  layout: {
    instances: () => Promise<unknown[]>;
    source: () => Promise<'default' | 'stored' | 'safe' | 'fallback'>;
    /** The page ids the app draws outside the layout, e.g. `['diagnostics']` (chunk 26 A6). */
    builtinPages: () => Promise<string[]>;
  };
  /** The registered widgets, `[{name, version}]` (W1). */
  widgets: { list: () => Promise<unknown[]> };
  /**
   * The app's own zone check (the one it runs on open and on visibility): on a changed zone it
   * replaces the sealed queue and re-posts the digest schedule (C28 call 13).
   */
  zoneCheck?: () => Promise<unknown>;
}

/** Control of the world (BUILD-v2 5.2; which calls ship: residue R4-26). */
export interface WorldCalls {
  /** Freezes the clock at `iso` in the page and in the active service worker. */
  setClock(iso: string): Promise<void>;
  /** Moves the frozen clock forward by `ms` (from now when it was not set). */
  advance(ms: number): Promise<void>;
  /**
   * Expires this device's PAT (design:D109): hands the token to the test harness's
   * `EXPIRE_PAT_BINDING`, after which the GitHub mock answers 401 to it.
   */
  expirePat(): Promise<void>;
  /** One fix to the fake geolocation's active watches (chunk 45 S7; test builds only). */
  setLocation(reading: FakeReading): Promise<void>;
  /** The fake geolocation's permission; under `prompt`, a request acts as accepting (S7). */
  setLocationPermission(state: FakePermission): Promise<void>;
  /**
   * Overrides the device zone (an IANA name Intl accepts) in the page and in the active service
   * worker, then runs the app's zone check (C28 call 13; test builds only).
   */
  setZone(zone: string): Promise<void>;
}

/**
 * The window function `trip-drive` exposes behind `world.expirePat` (a Playwright binding, so it
 * works offline); it takes the token and makes the GitHub mock refuse it.
 */
export const EXPIRE_PAT_BINDING = '__tripExpirePat';

export interface TripBridge {
  version: number;
  marker: string;
  token: TokenCalls;
  sw: { startInfo(): Promise<StartInfo | null> };
  world: WorldCalls;
  source?: AppHooks['source'];
  outbox?: AppHooks['outbox'];
  state?: AppHooks['state'];
  sync?: AppHooks['sync'];
  layout?: AppHooks['layout'];
  widgets?: AppHooks['widgets'];
}

/** The window shape the bridge needs: IndexedDB, the service worker container, and a slot. */
export interface BridgeHost extends ClockScope {
  indexedDB: IDBFactory;
  navigator: { serviceWorker?: ServiceWorkerContainer };
  __trip?: TripBridge;
}

const DB_NAME = 'trip-test-bridge';
const STORE = 'kv';
const TOKEN_KEY = 'token';
const START_INFO_TIMEOUT_MS = 5000;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB request failed'));
    };
  });
}

async function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  const open = idb.open(DB_NAME, 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore(STORE);
  };
  return request(open);
}

async function withStore<T>(
  idb: IDBFactory,
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb(idb);
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => {
        resolve();
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('IndexedDB transaction failed'));
      };
    });
    const result = await request(body(tx.objectStore(STORE)));
    await done;
    return result;
  } finally {
    db.close();
  }
}

function isStartInfo(value: unknown): value is StartInfo {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v['startId'] === 'string' && typeof v['startedAt'] === 'string';
}

/** Asks the controlling service worker for its start info; null when nothing controls the page. */
function askStartInfo(container: ServiceWorkerContainer | undefined): Promise<StartInfo | null> {
  const worker = container?.controller;
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('the service worker did not answer the start-info message'));
    }, START_INFO_TIMEOUT_MS);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(isStartInfo(event.data) ? event.data : null);
    };
    worker.postMessage({ type: START_INFO_MESSAGE }, [channel.port2]);
  });
}

/**
 * Posts `message` to the active service worker (if any) with a reply port, resolving once it
 * answers. The registration's active worker, not `controller`: a first visit's page is not
 * controlled.
 */
async function tellWorker(
  container: ServiceWorkerContainer | undefined,
  message: { type: string; [key: string]: unknown },
): Promise<void> {
  if (container === undefined) return;
  const reg = await container.getRegistration();
  const worker = reg?.active ?? container.controller;
  if (!worker) return;
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error(`the service worker did not answer the ${message.type} message`));
    }, START_INFO_TIMEOUT_MS);
    channel.port1.onmessage = () => {
      clearTimeout(timer);
      channel.port1.close();
      resolve();
    };
    worker.postMessage(message, [channel.port2]);
  });
}

function worldCalls(
  win: BridgeHost,
  token: () => Promise<string | null>,
  geo: FakeGeolocation | undefined,
  zoneCheck: (() => Promise<unknown>) | undefined,
): WorldCalls {
  const fake = (call: string): FakeGeolocation => {
    if (geo === undefined) throw new Error(`${call}: this page has no fake geolocation`);
    return geo;
  };
  const set = async (at: number): Promise<void> => {
    freezeClock(win, at);
    await tellWorker(win.navigator.serviceWorker, { type: CLOCK_MESSAGE, at });
  };
  return {
    setClock(iso: string): Promise<void> {
      const at = Date.parse(iso);
      if (Number.isNaN(at)) return Promise.reject(new Error(`not an ISO instant: ${iso}`));
      return set(at);
    },
    advance(ms: number): Promise<void> {
      if (!Number.isFinite(ms)) return Promise.reject(new Error('advance needs a finite ms'));
      return set(win.Date.now() + ms);
    },
    async expirePat(): Promise<void> {
      const value = await token();
      if (value === null) throw new Error('expirePat: this device has no token');
      const hook = (win as unknown as Record<string, unknown>)[EXPIRE_PAT_BINDING];
      if (typeof hook !== 'function') throw new Error('expirePat: no test harness to expire it');
      await (hook as (token: string) => Promise<void>)(value);
    },
    async setLocation(reading: FakeReading): Promise<void> {
      fake('setLocation').setLocation(reading);
      await Promise.resolve();
    },
    async setLocationPermission(state: FakePermission): Promise<void> {
      fake('setLocationPermission').setPermission(state);
      await Promise.resolve();
    },
    async setZone(zone: string): Promise<void> {
      if (!isZone(zone)) throw new Error(`not an IANA time zone: ${JSON.stringify(zone)}`);
      setZoneOverride(win, zone);
      await tellWorker(win.navigator.serviceWorker, { type: ZONE_MESSAGE, zone });
      await zoneCheck?.();
    },
  };
}

/**
 * The bridge's own token store, for a page with no app shell (C0's blank fixture). The app passes
 * its hooks instead, so its token lives in its own `kv` store (residue C11-01).
 */
function ownTokenStore(idb: IDBFactory): TokenCalls {
  return {
    async set(value: string): Promise<void> {
      await withStore(idb, 'readwrite', (s) => s.put(value, TOKEN_KEY));
    },
    async get(): Promise<string | null> {
      const value: unknown = await withStore(idb, 'readonly', (s) => s.get(TOKEN_KEY));
      return typeof value === 'string' ? value : null;
    },
  };
}

/**
 * Installs `window.__trip` on `win` and returns it; with `app`, its calls are the shell's; with
 * `geo`, the world's location calls drive that fake geolocation (the one the app reads).
 */
export function installBridge(win: BridgeHost, app?: AppHooks, geo?: FakeGeolocation): TripBridge {
  const token = app?.token ?? ownTokenStore(win.indexedDB);
  const bridge: TripBridge = {
    version: BRIDGE_VERSION,
    marker: BRIDGE_MARKER,
    token,
    sw: {
      startInfo: () => askStartInfo(win.navigator.serviceWorker),
    },
    world: worldCalls(win, () => token.get(), geo, app?.zoneCheck),
    ...(app === undefined
      ? {}
      : {
          source: app.source,
          outbox: app.outbox,
          state: app.state,
          sync: app.sync,
          layout: app.layout,
          widgets: app.widgets,
        }),
  };
  win.__trip = bridge;
  return bridge;
}
