/**
 * The in-app test bridge's stub (face B, `window.__trip`; BUILD-v2 5.2; plan v0.1 C0). It is
 * compiled only into test builds: the app imports it behind a build flag that production
 * dead-code-eliminates, and `BRIDGE_MARKER` is how a bundle is checked for it.
 */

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
    /** `{id, resolved, ticks}`. */
    resolvedTrip(id: string): Promise<unknown>;
  };
}

export interface TripBridge {
  version: number;
  marker: string;
  token: TokenCalls;
  sw: { startInfo(): Promise<StartInfo | null> };
  source?: AppHooks['source'];
  outbox?: AppHooks['outbox'];
  state?: AppHooks['state'];
}

/** The window shape the bridge needs: IndexedDB, the service worker container, and a slot. */
export interface BridgeHost {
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

/** Installs `window.__trip` on `win` and returns it; with `app`, its calls are the shell's. */
export function installBridge(win: BridgeHost, app?: AppHooks): TripBridge {
  const bridge: TripBridge = {
    version: BRIDGE_VERSION,
    marker: BRIDGE_MARKER,
    token: app?.token ?? ownTokenStore(win.indexedDB),
    sw: {
      startInfo: () => askStartInfo(win.navigator.serviceWorker),
    },
    ...(app === undefined ? {} : { source: app.source, outbox: app.outbox, state: app.state }),
  };
  win.__trip = bridge;
  return bridge;
}
