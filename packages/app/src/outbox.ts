/**
 * The outbox (residue C11-06; DESIGN §11.4, §13.1; design:D86, design:D103, design:D104): enqueue,
 * flush, and retirement after a bundle swap. The page and the service worker run this same module
 * (one code path); a Web Lock keeps their flushes in serial order.
 */
import { bundleOrderKey, checkBundleOrdering, compareBundles, nextUlid } from '@trip/core';
import type { Bundle, Op } from '@trip/core';
import { getKv, inTx, outboxRecords, request, setKv, storedFiles } from './db.js';
import type { StoredBundle } from './db.js';
import { combineView, outboxOps } from './combine.js';
import {
  fieldHlc,
  needsRollover,
  opFilePath,
  retire,
  stampOp,
  swapAllowed,
  toLines,
} from './outbox-plan.js';
import { appendLines, toSource } from './source-github.js';

/** The Web Lock every flush runs under, page and service worker alike. */
export const FLUSH_LOCK = 'trip-outbox-flush';
/** What the service worker posts to its pages once a Background Sync flush settles. */
export const FLUSHED_MESSAGE = 'trip:outbox-flushed';
/** The Background Sync tag that flushes the outbox. */
export const SYNC_TAG = 'outbox';

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** This install's device ULID, minted on first start (design:D104). */
export function ensureDevice(): Promise<string> {
  return inTx(['kv'], 'readwrite', async (tx) => {
    const kv = tx.objectStore('kv');
    const known: unknown = await request(kv.get('device'));
    if (typeof known === 'string') return known;
    const device = nextUlid(null, Date.now());
    await request(kv.put(device, 'device'));
    return device;
  });
}

/**
 * Stamps the intent and writes the record and both counters in one transaction (DESIGN §13.1:
 * ids stay monotonic and the HLC never goes back across restarts). Throws when not paired.
 */
export function enqueue(intent: unknown): Promise<Op> {
  if (typeof intent !== 'object' || intent === null || Array.isArray(intent)) {
    return Promise.reject(new Error('an intent is an object: {target, field, op, value, base?}'));
  }
  const nowMs = Date.now();
  return inTx(['kv', 'outbox', 'bundle'], 'readwrite', async (tx) => {
    const kv = tx.objectStore('kv');
    const device: unknown = await request(kv.get('device'));
    const src = toSource(await request(kv.get('source')));
    if (typeof device !== 'string') throw new Error('this install has no device id yet');
    if (src === null) throw new Error('not paired: no source to write to');
    const lastUlid: unknown = await request(kv.get('lastUlid'));
    const lastHlc: unknown = await request(kv.get('lastHlc'));
    const stored = (await request(tx.objectStore('bundle').get('current'))) as
      StoredBundle | undefined;
    const records = await outboxRecords(tx);
    // The field's last edit as this install sees it: the bundle's clock, its tail and the
    // outbox folded together, so the op is stamped past it whatever this device's clock says.
    const seenHlc =
      stored === undefined
        ? null
        : fieldHlc(
            intent as Record<string, unknown>,
            combineView({
              bundle: stored.bundle,
              user: src.user,
              outbox: outboxOps(records, stored.bundle, src.user),
              device,
              nowMs,
            }).files,
            src.user,
          );
    const stamped = stampOp(intent as Record<string, unknown>, {
      device,
      actor: src.user,
      lastUlid: typeof lastUlid === 'string' ? lastUlid : null,
      lastHlc: typeof lastHlc === 'string' ? lastHlc : null,
      nowMs,
      seenHlc,
    });
    await request(tx.objectStore('outbox').add({ op: stamped.op, delivered: false }));
    await request(kv.put(stamped.lastUlid, 'lastUlid'));
    await request(kv.put(stamped.lastHlc, 'lastHlc'));
    return stamped.op;
  });
}

export interface FlushResult {
  /** How many ops the PUT carried (0: nothing was pending, and no request was made). */
  sent: number;
  path?: string;
}

/**
 * Sends every undelivered op, in id order, as one PUT to this device's op file for the UTC month
 * (rolling to the next part before 512 KiB), under the flush lock. Rejects when the ops stay
 * undelivered: a thrown `fetch` (offline), `rejected`, `exhausted` or `unreadable`; a 401 also
 * sets `kv.authFailed`.
 */
export function flush(): Promise<FlushResult> {
  const locks = (navigator as Partial<Navigator>).locks;
  if (locks === undefined) return flushNow();
  return locks.request(FLUSH_LOCK, () => flushNow());
}

async function flushNow(): Promise<FlushResult> {
  const pending = (await outboxRecords()).filter((r) => !r.delivered);
  if (pending.length === 0) return { sent: 0 };
  const src = toSource(await getKv('source'));
  const token = await getKv('token');
  const device = await getKv('device');
  if (src === null || typeof token !== 'string' || typeof device !== 'string') {
    throw new Error('not paired: the outbox is kept');
  }

  const nowMs = Date.now();
  const files = await storedFiles();
  const at = (part: number): string => opFilePath({ user: src.user, device, nowMs, part });
  let part = 0;
  while (files.some((f) => f.path === at(part + 1))) part++;
  let path = at(part);
  let base = files.find((f) => f.path === path) ?? null;
  const lines = toLines(pending.map((r) => r.op));
  if (base !== null && needsRollover(bytes(base.content), bytes(lines.join('')))) {
    path = at(part + 1);
    base = null;
  }

  const res = await appendLines({
    src,
    token,
    path,
    lines,
    base: base === null ? null : { content: base.content, sha: base.sha },
    message: `ops: ${String(pending.length)} from ${device}`,
  });
  if (!res.ok) {
    if (res.status === 401) await setKv('authFailed', true);
    throw new Error(`flush ${res.reason} (status ${String(res.status)}): the outbox is kept`);
  }

  const deliveredAt = new Date().toISOString();
  await inTx(['outbox', 'files', 'kv'], 'readwrite', async (tx) => {
    const outbox = tx.objectStore('outbox');
    for (const r of pending) {
      const current: unknown = await request(outbox.get(r.op.id));
      if (current !== undefined) await request(outbox.put({ ...r, delivered: true, deliveredAt }));
    }
    await request(tx.objectStore('files').put({ path, content: res.content, sha: res.sha }));
    // Diagnostics' "last sync": the time of the last flush that delivered ops (plan v0.1 C15).
    await request(tx.objectStore('kv').put(deliveredAt, 'lastSync'));
  });
  return { sent: pending.length, path };
}

/** Where a held bundle came from (H14; absent on a stored record = git). */
export type BundleSource = 'git' | 'mqtt';

/**
 * The held-bundle decision (H14; residue 36 B-3), pure: whether `candidate` from `source` replaces
 * `held`. A candidate whose ordering fields disagree with its files is refused; the held `version`
 * again is a no-op; otherwise core's `compareBundles` with the candidate first, so a cross-source
 * full tie goes to git and a same-source one to the candidate (an authored-only git rebuild keeps
 * the watermark). With `fresh` (the held bundle won't paint) only the ordering check applies.
 */
export function candidateWins(
  candidate: Bundle,
  source: BundleSource,
  held: StoredBundle | undefined,
  fresh = false,
): boolean {
  if (!checkBundleOrdering(candidate).ok) return false;
  if (held === undefined || fresh) return true;
  if (held.version === candidate.version) return false;
  const cand = { source, ...bundleOrderKey(candidate) };
  const current = { source: held.source ?? 'git', ...bundleOrderKey(held.bundle) };
  return compareBundles(cand, current) === cand;
}

/**
 * Swaps a checked bundle in and retires the outbox ops it allows, in one transaction over
 * `bundle` and `outbox` (residue C11-04, C7-09), when it wins the held-bundle decision
 * (`candidateWins`, inside the same transaction). From git it is also a compare-and-swap: when
 * the stored bundle's ETag is no longer `sentEtag` (the one the fetch was sent with), another tab
 * swapped first and nothing is written or retired. An MQTT swap keeps the stored ETag. Resolves
 * whether it swapped.
 */
export async function swapBundle(
  bundle: Bundle,
  etag: string | null,
  user: string,
  device: string,
  sentEtag: string | null,
  opts: { source?: BundleSource; fresh?: boolean } = {},
): Promise<boolean> {
  const source = opts.source ?? 'git';
  const overlay = bundle.overlays[user];
  const view = {
    foldedThrough: overlay?.foldedThrough ?? {},
    quarantine: Object.keys(overlay?.quarantine.ops ?? {}),
  };
  return inTx(['bundle', 'outbox'], 'readwrite', async (tx) => {
    const store = tx.objectStore('bundle');
    const current = (await request(store.get('current'))) as StoredBundle | undefined;
    if (source === 'git' && !swapAllowed(current, sentEtag)) return false;
    if (!candidateWins(bundle, source, current, opts.fresh === true)) return false;
    const stored: StoredBundle = {
      bundle,
      etag: source === 'git' ? etag : (current?.etag ?? null),
      version: bundle.version,
      fetchedAt: new Date().toISOString(),
      source,
    };
    await request(store.put(stored, 'current'));
    const records = await outboxRecords(tx);
    const keep = new Set(retire(records, view, device).map((r) => r.op.id));
    const outbox = tx.objectStore('outbox');
    for (const r of records) if (!keep.has(r.op.id)) await request(outbox.delete(r.op.id));
    return true;
  });
}

/** The `kv` key of the op ids the relay acked (C20 B-4; H4). */
export const RELAY_ACKED_KEY = 'relayAcked';

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The outbox ops the relay hasn't acked, in id order (the live layer's re-publish set). */
export async function unackedOps(): Promise<Op[]> {
  const acked = new Set(idList(await getKv(RELAY_ACKED_KEY)));
  return (await outboxRecords()).filter((r) => !acked.has(r.op.id)).map((r) => r.op);
}

/**
 * Adds acked ids to `kv.relayAcked`, pruned to ids still in the outbox. Only the re-publish set
 * changes: outbox retirement is the bundle's (H4; DESIGN §13.1).
 */
export async function recordAcked(ids: readonly string[]): Promise<void> {
  await inTx(['kv', 'outbox'], 'readwrite', async (tx) => {
    const kv = tx.objectStore('kv');
    const inOutbox = new Set((await outboxRecords(tx)).map((r) => r.op.id));
    const next = new Set(idList(await request(kv.get(RELAY_ACKED_KEY))));
    for (const id of ids) next.add(id);
    await request(kv.put([...next].filter((id) => inOutbox.has(id)).sort(), RELAY_ACKED_KEY));
  });
}
