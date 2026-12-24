/**
 * The device half of the sealed queue and the content-free digest (chunk 49, plan-v0.2 C28;
 * spec calls 4, 7, 8, 11; DESIGN-v25 §14.1 "The sealed queue", "Digest times"). No DOM and no
 * `node:`: the page and the service worker both run it, every part injected.
 *
 * One sync record in kv (`SEALED_SYNC_KEY`): the `pushSub` and zone it last synced for, the
 * last-synced queue (`syncedQueueOf`, no plaintext; null while the sealed layer is off) and what
 * digest it last posted. Written, with the opaque-id secret, only after every sender call of the
 * run succeeded, so a failed run is retried whole by the next. Before a run sends queue calls it
 * marks the record `unsettled`: a run that failed or was cut off (the page closed mid-sync) may
 * have put items the record doesn't know of (new dummies, due inside two horizons), so the next
 * run replaces the whole queue instead of a delta that would leave them stored.
 *
 * The page and the service worker both sync (a data-updated push makes both run): each whole run
 * holds one lock (`SEALED_SYNC_LOCK`, a Web Lock across both contexts), so no two runs read the same
 * record and send different dummies, or each draw a fresh secret (review C1).
 */
import {
  SEALED_HORIZON_MS,
  SEALED_PAD_TO,
  callPushSender,
  diffSealedQueue,
  digestInstants,
  encryptPushMessage,
  planSealedQueue,
  syncedQueueOf,
} from '@trip/core';
import type {
  LoadOk,
  PushCallFailureKind,
  PushFetch,
  SealedItem,
  SealedQueueDiff,
  SyncedQueue,
} from '@trip/core';

/** kv: the per-subscription opaque-id secret, base64url (call 4). */
export const SEALED_SECRET_KEY = 'sealedSecret';
/** kv: the sync record (`SealedSyncRecord`). */
export const SEALED_SYNC_KEY = 'sealedSync';
/** kv: the sender's id for this device's subscription (as `platform.ts` `PUSH_SUB_KEY`). */
const PUSH_SUB_KEY = 'pushSub';
/** kv: notifications switched on (as `platform.ts` `NOTIFICATIONS_KEY`); a run needs it true. */
const NOTIFICATIONS_KEY = 'notifications';
const SECRET_BYTES = 32;
/** The Web Lock every sync run (and the clear) holds, in the page and the service worker. */
export const SEALED_SYNC_LOCK = 'trip-sealed-sync';

/** Runs `work` while holding the sealed-sync lock. */
export type RunLocked = <T>(work: () => Promise<T>) => Promise<T>;
/** `navigator.locks`, as far as the sync uses it. */
export interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

/**
 * The sealed-sync lock over `locks` (`navigator.locks` in the page and the worker); where the
 * browser has none, runs the work unlocked.
 */
export function sealedLock(locks: LockManagerLike | undefined): RunLocked {
  if (locks === undefined) return (work) => work();
  return (work) => locks.request(SEALED_SYNC_LOCK, work);
}

interface SealedSyncRecord {
  sub: string;
  zone: string;
  queue: SyncedQueue | null;
  /** The digest settings last posted (layer and times, as JSON) and how far that list reaches. */
  digest: { key: string; untilMs: number };
  /** Set before a run's queue calls, cleared by its success: the next run must replace. */
  unsettled?: true;
}

export interface SealedSyncDeps {
  fetch: PushFetch;
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  joinPush(): Promise<{ senderUrl: string; vapidPublicKey: string; token: string } | null>;
  subscription(): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } } | null>;
  nowMs(): number;
  deviceZone(): string;
  load(): Promise<LoadOk | null>;
  settings(): Promise<Readonly<Record<string, unknown>>>;
  homeTz?: string | undefined;
  builtinTasks?: Record<string, unknown> | undefined;
  random?: (() => number) | undefined;
  /** Holds the sealed-sync lock around a whole run (`sealedLock`); none: unlocked. */
  lock?: RunLocked | undefined;
}

function toB64u(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64u(text: string): Uint8Array | null {
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function isRecord(v: unknown): v is SealedSyncRecord {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const d = r['digest'] as Record<string, unknown> | null | undefined;
  return (
    typeof r['sub'] === 'string' &&
    typeof r['zone'] === 'string' &&
    typeof r['queue'] === 'object' &&
    typeof d === 'object' &&
    d !== null &&
    typeof d['key'] === 'string' &&
    typeof d['untilMs'] === 'number'
  );
}

/** The digest settings that change what is posted: the layer switch and the times. */
function digestKey(settings: Readonly<Record<string, unknown>>): string {
  return JSON.stringify([
    settings['reminders.layers.digest'] === true,
    settings['reminders.digest_times'] ?? null,
  ]);
}

/** A sync run's options: `replace` sends the whole queue as a replace, whatever was synced. */
export interface SealedSyncOptions {
  replace?: boolean | undefined;
}

/**
 * Brings the sender's sealed queue and digest schedule in line with this device's data, settings,
 * zone and subscription (calls 7, 8, 11). Resolves `{ok: false}` when a sender call failed (the
 * record left `unsettled`, the secret untouched); `{ok: true}` when in line or with nothing to sync to. Never rejects.
 */
export async function syncSealedQueue(
  deps: SealedSyncDeps,
  opts: SealedSyncOptions = {},
): Promise<{ ok: boolean }> {
  try {
    return await locked(deps)(() => run(deps, opts.replace === true));
  } catch {
    return { ok: false };
  }
}

const locked = (deps: { lock?: RunLocked | undefined }): RunLocked =>
  deps.lock ?? ((work) => work());

/**
 * A sender refusal that certainly didn't apply the call: a 401, another 4xx, or the client's own
 * refusal before sending (no status). A fetch that threw, a bad reply or a 5xx may have: a gateway's
 * 502/503/504 can come after the write landed (review R2-C2a).
 */
const definite = (res: { kind: PushCallFailureKind; status?: number | undefined }): boolean =>
  res.kind === 'unauthorized' ||
  (res.kind === 'refused' &&
    (res.status === undefined || (res.status >= 400 && res.status <= 499)));

/**
 * Notifications turned off (review PS3): empties this subscription's sealed queue (a replace with
 * `items: []`) and posts an empty digest, so neither stays at the sender for weeks. Drops the record
 * once both landed (a later sync replaces from scratch); else marks it unsettled. Best effort,
 * under the sync lock; resolves `{ok: false}` when a call failed. Never rejects.
 */
export async function clearSealedQueue(
  deps: Pick<SealedSyncDeps, 'fetch' | 'kv' | 'joinPush' | 'subscription' | 'lock'>,
): Promise<{ ok: boolean }> {
  try {
    return await locked(deps)(async () => {
      const sub = await deps.kv.get(PUSH_SUB_KEY);
      if (typeof sub !== 'string' || sub === '') return { ok: true };
      const push = await deps.joinPush();
      if (push === null) return { ok: true };
      const auth = { senderUrl: push.senderUrl, credential: push.token };
      const stored = await deps.kv.get(SEALED_SYNC_KEY);
      const prev = isRecord(stored) ? stored : null;
      if (prev !== null) await deps.kv.set(SEALED_SYNC_KEY, { ...prev, unsettled: true });
      const queue = await callPushSender(deps.fetch, {
        ...auth,
        route: 'queueReplace',
        params: { sub },
        body: { items: [] },
      });
      const subscription = await deps.subscription();
      const digest =
        subscription === null
          ? { ok: true }
          : await callPushSender(deps.fetch, {
              ...auth,
              route: 'subscribe',
              body: { subscription, digest: [] },
            });
      if (!queue.ok || !digest.ok) return { ok: false };
      await deps.kv.set(SEALED_SYNC_KEY, null);
      return { ok: true };
    });
  } catch {
    return { ok: false };
  }
}

async function run(deps: SealedSyncDeps, replace: boolean): Promise<{ ok: boolean }> {
  // Read inside the lock: a run queued behind a clear (notifications being turned off, kv set
  // false first) sends nothing, though the subscription is still held (review R2-PS3a).
  if ((await deps.kv.get(NOTIFICATIONS_KEY)) !== true) return { ok: true };
  const sub = await deps.kv.get(PUSH_SUB_KEY);
  if (typeof sub !== 'string' || sub === '') return { ok: true };
  const push = await deps.joinPush();
  if (push === null) return { ok: true };
  const subscription = await deps.subscription();
  if (subscription === null) return { ok: true };

  const nowMs = deps.nowMs();
  const zone = deps.deviceZone();
  const settings = await deps.settings();
  const storedRecord = await deps.kv.get(SEALED_SYNC_KEY);
  const prev = isRecord(storedRecord) ? storedRecord : null;
  const sameSub = prev !== null && prev.sub === sub;
  const auth = { senderUrl: push.senderUrl, credential: push.token };
  // A new subscription (review PS3): the old one's queue is emptied first, best effort.
  if (prev !== null && !sameSub && prev.queue !== null) {
    await callPushSender(deps.fetch, {
      ...auth,
      route: 'queueReplace',
      params: { sub: prev.sub },
      body: { items: [] },
    });
  }
  const sealedOn = settings['reminders.layers.sealed'] === true;

  // The secret: kept per subscription, new with a new one.
  let secretText: string | null = null;
  if (sealedOn) {
    const kept = await deps.kv.get(SEALED_SECRET_KEY);
    const keptBytes = typeof kept === 'string' ? fromB64u(kept) : null;
    if (sameSub && keptBytes !== null && keptBytes.length > 0) secretText = kept as string;
    else {
      const fresh = new Uint8Array(SECRET_BYTES);
      globalThis.crypto.getRandomValues(fresh);
      secretText = toB64u(fresh);
    }
  }

  // The queue: what to send, and what to keep after.
  let diff: SealedQueueDiff | null = null;
  let nextQueue: SyncedQueue | null = null;
  if (sealedOn && secretText !== null) {
    const data = await deps.load();
    if (data === null) return { ok: true };
    // A replace (first sync, new sub, unsettled, asked for) draws fresh dummies; a delta keeps the
    // synced ones, so an unchanged plan sends nothing (review PS2). A zone change: core ignores it.
    const base = sameSub && !replace && prev.unsettled !== true ? (prev.queue ?? null) : null;
    const plan = await planSealedQueue(data, {
      nowMs,
      deviceZone: zone,
      homeTz: deps.homeTz,
      settings,
      builtinTasks: deps.builtinTasks,
      secret: fromB64u(secretText) as Uint8Array,
      random: deps.random,
      keep: base,
    });
    // Given now: an item put before and past its deliverAt is neither deleted nor forgotten, so
    // the next plan still leaves it out (review R2-C5a).
    diff = diffSealedQueue(base, plan, zone, nowMs);
    nextQueue = syncedQueueOf(zone, plan, { prev: base, nowMs });
  } else if (sameSub && prev.queue !== null) {
    diff = { kind: 'replace', items: [] };
  }

  if (diff !== null) {
    const marked = prev !== null && prev.unsettled !== true;
    if (marked) await deps.kv.set(SEALED_SYNC_KEY, { ...prev, unsettled: true });
    const sent = await sendDiff(deps.fetch, auth, sub, subscription.keys, diff);
    if (!sent.ok) {
      // Refused outright before any call landed: the sender's queue is as the record says. A call
      // that may have landed (unreachable, a bad reply) leaves the record unsettled (review C2).
      if (marked && sent.landed === 0 && sent.definite) await deps.kv.set(SEALED_SYNC_KEY, prev);
      return { ok: false };
    }
  }

  // The digest: re-posted on a zone change, a digest-settings change, or running low.
  const key = digestKey(settings);
  const digestOn = settings['reminders.layers.digest'] === true;
  let digest = prev?.digest ?? { key: '', untilMs: 0 };
  const zoneChanged = prev !== null && prev.zone !== zone;
  const repost =
    prev === null
      ? digestOn
      : (digestOn && (zoneChanged || digest.untilMs - nowMs < SEALED_HORIZON_MS / 2)) ||
        digest.key !== key;
  if (repost) {
    const res = await callPushSender(deps.fetch, {
      ...auth,
      route: 'subscribe',
      body: { subscription, digest: digestInstants({ nowMs, deviceZone: zone, settings }) },
    });
    if (!res.ok) return { ok: false };
    digest = { key, untilMs: nowMs + SEALED_HORIZON_MS };
  } else if (prev === null) {
    digest = { key, untilMs: nowMs + SEALED_HORIZON_MS };
  }

  if (secretText !== null) await deps.kv.set(SEALED_SECRET_KEY, secretText);
  const record: SealedSyncRecord = { sub, zone, queue: nextQueue, digest };
  await deps.kv.set(SEALED_SYNC_KEY, record);
  return { ok: true };
}

async function sealed(
  keys: { p256dh: string; auth: string },
  item: SealedItem,
): Promise<{ deliverAt: string; ciphertext: string }> {
  const bytes = await encryptPushMessage(keys, item.plaintext, { padTo: SEALED_PAD_TO });
  return { deliverAt: item.deliverAt, ciphertext: toB64u(bytes) };
}

/**
 * Sends a diff: `ok` when the sender accepted every call; `landed`, how many it accepted;
 * `definite`, whether the failed call was certainly not applied (a refusal, not a lost reply).
 */
async function sendDiff(
  fetch: PushFetch,
  auth: { senderUrl: string; credential: string },
  sub: string,
  keys: { p256dh: string; auth: string },
  diff: SealedQueueDiff,
): Promise<{ ok: boolean; landed: number; definite: boolean }> {
  if (diff.kind === 'replace') {
    const items = [];
    for (const i of diff.items)
      items.push({ occurrenceId: i.occurrenceId, ...(await sealed(keys, i)) });
    const res = await callPushSender(fetch, {
      ...auth,
      route: 'queueReplace',
      params: { sub },
      body: { items },
    });
    if (res.ok) return { ok: true, landed: 1, definite: true };
    return { ok: false, landed: 0, definite: definite(res) };
  }
  let landed = 0;
  for (const i of diff.put) {
    const res = await callPushSender(fetch, {
      ...auth,
      route: 'queuePut',
      params: { sub, occurrenceId: i.occurrenceId },
      body: await sealed(keys, i),
    });
    if (!res.ok) return { ok: false, landed, definite: definite(res) };
    landed += 1;
  }
  for (const id of diff.delete) {
    const res = await callPushSender(fetch, {
      ...auth,
      route: 'queueDelete',
      params: { sub, occurrenceId: id },
    });
    if (!res.ok) return { ok: false, landed, definite: definite(res) };
    landed += 1;
  }
  return { ok: true, landed, definite: true };
}
