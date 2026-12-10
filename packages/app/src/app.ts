/**
 * The app shell (plan v0.1 C11; residue C11-01..C11-08; DESIGN §10): on every start it asks for
 * persistent storage, renders at once from IndexedDB, then fetches the bundle network-first (4 s
 * timeout), checks it, swaps it in with the outbox retirements it allows, and renders again. The
 * view is core's fold of the bundle, its tail and the outbox (`combine.ts`).
 */
import type { Op } from '@trip/core';
import { checkBundle } from './bundle-check.js';
import { combineView, outboxOps } from './combine.js';
import { getKv, getStoredBundle, outboxRecords, setKv } from './db.js';
import { exportOutbox } from './export.js';
import { SYNC_TAG, enqueue, ensureDevice, flush, swapBundle } from './outbox.js';
import { background, storage } from './platform.js';
import { render } from './render.js';
import type { ShellView, TripRow } from './render.js';
import { fetchBundle, toSource } from './source-github.js';
import { loadFiles, resolveOne } from './view.js';

/** Renders the shell's first text into `root`, before IndexedDB is read. */
export function mountApp(root: HTMLElement): void {
  root.textContent = 'Trip';
}

/** The shell's calls, as the UI and the test bridge (`AppHooks`) use them. */
export interface Shell {
  token: { set(value: string): Promise<void>; get(): Promise<string | null> };
  source: { set(src: unknown): Promise<void>; get(): Promise<unknown> };
  outbox: { enqueue(intent: unknown): Promise<Op> };
  state: {
    ready(): Promise<void>;
    device(): Promise<string | null>;
    outbox(): Promise<{ op: Op; delivered: boolean }[]>;
    resolvedTrip(id: string): Promise<{ id: string; resolved: unknown; ticks: unknown }>;
  };
  sync: { flush(): Promise<unknown> };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

type CurrentView =
  | { kind: 'not-paired' }
  | { kind: 'no-data' }
  | {
      kind: 'view';
      user: string;
      files: Record<string, unknown>;
      loaded: Awaited<ReturnType<typeof loadFiles>>;
    };

/** The combined view, loaded: what the list and the bridge read. */
async function currentView(): Promise<CurrentView> {
  const src = toSource(await getKv('source'));
  if (src === null) return { kind: 'not-paired' };
  const stored = await getStoredBundle();
  if (stored === undefined) return { kind: 'no-data' };
  const device = await getKv('device');
  const view = combineView({
    bundle: stored.bundle,
    user: src.user,
    outbox: outboxOps(await outboxRecords(), stored.bundle, src.user),
    device: typeof device === 'string' ? device : '',
    nowMs: Date.now(),
  });
  const loaded = await loadFiles(view.files, src.user);
  return { kind: 'view', user: src.user, files: view.files, loaded };
}

function tripRows(collections: Record<string, Record<string, unknown>>): TripRow[] {
  const trips = collections['trips'] ?? {};
  return Object.keys(trips)
    .sort()
    .map((id) => {
      const t = trips[id];
      const field = (k: string): string => (isObj(t) && typeof t[k] === 'string' ? t[k] : '');
      return { id, name: field('name') || id, start: field('start'), end: field('end') };
    });
}

async function shellView(): Promise<ShellView> {
  const v = await currentView();
  if (v.kind === 'not-paired') return { paired: false, trips: null };
  if (v.kind === 'no-data' || !v.loaded.ok) return { paired: true, trips: null };
  return { paired: true, trips: tripRows(v.loaded.collections) };
}

/**
 * Fetches the bundle and swaps it in when it passes the boundary check (C11-04). With `fresh` (the
 * stored bundle would not paint) the fetch sends no ETag, so a 304 can't keep the broken one.
 */
async function refreshBundle(device: string, fresh = false): Promise<void> {
  const src = toSource(await getKv('source'));
  if (src === null) return;
  const token = await getKv('token');
  const stored = await getStoredBundle();
  const sentEtag = stored?.etag ?? null;
  const res = await fetchBundle(
    src,
    typeof token === 'string' ? token : null,
    fresh ? null : sentEtag,
  );
  if (res.kind === 'unauthorized') {
    await setKv('authFailed', true);
    return;
  }
  if (res.kind !== 'ok') return;
  const checked = await checkBundle(res.value);
  // A bad bundle leaves the old one and its ETag in place.
  if (!checked.ok) return;
  // Compare-and-swap against the ETag read above: a tab that swapped first wins.
  await swapBundle(checked.bundle, res.etag, src.user, device, sentEtag);
}

function download(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

async function exportNow(): Promise<void> {
  const device = await getKv('device');
  const src = toSource(await getKv('source'));
  const records = await outboxRecords();
  const out = exportOutbox({
    device: typeof device === 'string' ? device : '',
    actor: src?.user ?? '',
    records,
    nowMs: Date.now(),
  });
  download(out.fileName, out.text);
}

/** Starts the shell in `root` and returns its calls. */
export function startShell(root: HTMLElement): Shell {
  mountApp(root);
  const onExport = (): void => {
    void exportNow();
  };
  const paint = async (): Promise<void> => {
    render(root, await shellView(), onExport);
  };

  // Where Background Sync is unavailable (no SyncManager, no active worker within the timeout, or
  // `register` refused): flush now when online, else on the next `online`; a failed flush waits
  // for the next `online` too (C11-06).
  let flushOnOnline = false;
  const flushNowOrOnline = (): void => {
    if (!navigator.onLine) {
      flushOnOnline = true;
      return;
    }
    void flush().catch(() => {
      flushOnOnline = true;
    });
  };
  window.addEventListener('online', () => {
    if (!flushOnOnline) return;
    flushOnOnline = false;
    flushNowOrOnline();
  });
  /** One-off Background Sync for the outbox, or the fallback above. */
  const requestFlush = async (): Promise<void> => {
    if ((await background.requestSync(SYNC_TAG)) === 'unsupported') flushNowOrOnline();
  };
  /**
   * Asks for a flush when any op is undelivered: at start and after pairing changes, so ops a
   * dropped sync registration left behind (capped retries, a 401 until re-pairing) still go.
   */
  const flushPending = async (): Promise<void> => {
    if ((await outboxRecords()).some((r) => !r.delivered)) await requestFlush();
  };

  const started = (async () => {
    const device = await ensureDevice();
    // Again on every start (DESIGN §10): a tab gets false, the installed app true.
    void storage
      .persist()
      .then((persisted) => setKv('persisted', persisted))
      .catch(() => undefined);
    try {
      // A stored bundle that won't paint must not stop the refresh that can replace it.
      const painted = await paint().then(
        () => true,
        () => false,
      );
      await refreshBundle(device, !painted);
      await paint();
    } finally {
      void flushPending().catch(() => undefined);
    }
  })();
  const ready = started.catch(() => undefined);

  return {
    token: {
      async set(value: string): Promise<void> {
        await setKv('token', value);
        void flushPending().catch(() => undefined);
      },
      async get(): Promise<string | null> {
        const value = await getKv('token');
        return typeof value === 'string' ? value : null;
      },
    },
    source: {
      async set(src: unknown): Promise<void> {
        const value = toSource(src);
        if (value === null) throw new Error('a github source needs owner, repo and user');
        await setKv('source', value);
        void flushPending().catch(() => undefined);
      },
      get: () => getKv('source'),
    },
    outbox: {
      async enqueue(intent: unknown): Promise<Op> {
        await ready;
        const op = await enqueue(intent);
        // One-off Background Sync; where it is absent, a flush now or on the next `online`.
        await requestFlush();
        await paint();
        return op;
      },
    },
    state: {
      ready: () => ready,
      async device(): Promise<string | null> {
        const value = await getKv('device');
        return typeof value === 'string' ? value : null;
      },
      async outbox() {
        return (await outboxRecords()).map((r) => ({ op: r.op, delivered: r.delivered }));
      },
      async resolvedTrip(id: string) {
        const v = await currentView();
        if (v.kind !== 'view') throw new Error(`no data to resolve ${id} from`);
        if (!v.loaded.ok) throw new Error('the bundle did not load');
        const ticks = v.files[`${v.user}/state/ticks.json`];
        return {
          id,
          resolved: resolveOne(v.loaded, id, Date.now()),
          ticks: isObj(ticks) ? (ticks[id] ?? null) : null,
        };
      },
    },
    sync: { flush: () => flush() },
  };
}
