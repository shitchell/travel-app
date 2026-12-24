/**
 * The device's data as both the page and the service worker read it (chunk 49, plan-v0.2 C28):
 * the stored bundle folded with the outbox (`currentView`), the snapshot of resolved reminder
 * settings the page keeps for the worker, and the digest's "today" (spec call 11). No Preact and
 * no DOM: the worker can't resolve settings itself (`resolveFor` pulls in the widgets), so the
 * page writes what it resolved and the worker reads that.
 */
import { dueReminders } from '@trip/core';
import type { LoadOk, PushFetch } from '@trip/core';
import { meta } from '@trip/core-plugins';
import { combineView, outboxOps } from './combine.js';
import { getKv, getStoredBundle, outboxRecords, readJoinCode, setKv } from './db.js';
import { NOTIFICATIONS_KEY } from './platform.js';
import type { DigestSchedule, PushManagerLike } from './platform.js';
import { REMINDER_SETTING_KEYS, reminderLabel } from './reminder-layer.js';
import { clearSealedQueue, sealedLock, syncSealedQueue } from './sealed-sync.js';
import type { LockManagerLike, SealedSyncOptions } from './sealed-sync.js';
import { toSource } from './source-github.js';
import { deviceZone, loadFiles } from './view.js';

export type CurrentView =
  | { kind: 'not-paired' }
  | { kind: 'no-data' }
  | {
      kind: 'view';
      user: string;
      files: Record<string, unknown>;
      loaded: Awaited<ReturnType<typeof loadFiles>>;
    };

/** The combined view, loaded: what the list, the bridge and the service worker read. */
export async function currentView(): Promise<CurrentView> {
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

/** The loaded data, or null with none (not paired, no bundle, or a bundle that didn't load). */
export async function currentLoad(): Promise<LoadOk | null> {
  const v = await currentView();
  return v.kind === 'view' && v.loaded.ok ? v.loaded : null;
}

/** The Periodic Background Sync tag the app registers when the digest or sealed layer is on. */
export const SEALED_SYNC_PERIODIC_TAG = 'reminders-refresh';

/** kv: the page's snapshot of the resolved settings the worker's reminder work needs. */
export const REMINDER_SNAPSHOT_KEY = 'reminderSettings';

/** The settings the sealed queue, the digest and `dueReminders` read, by full key. */
export const SEALED_SETTING_KEYS: readonly string[] = [
  ...REMINDER_SETTING_KEYS,
  'reminders.layers.digest',
  'reminders.layers.sealed',
  'reminders.layers.slot_minutes',
  'reminders.digest_times',
];

export interface ReminderSnapshot {
  settings: Record<string, unknown>;
  /** The resolved `calendar.home_tz`. */
  homeTz?: string | undefined;
}

/** Reads a stored snapshot; null when none was written (or it is malformed). */
export function readSnapshot(raw: unknown): ReminderSnapshot | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const settings = r['settings'];
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return null;
  const homeTz = r['homeTz'];
  return {
    settings: { ...(settings as Record<string, unknown>) },
    ...(typeof homeTz === 'string' ? { homeTz } : {}),
  };
}

/** The local calendar date (`YYYY-MM-DD`) of `ms` in `zone`. */
function localDate(ms: number, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
}

/**
 * The digest's day (call 11): the due reminders whose reminder time falls on today's date in the
 * device zone, in time order, counted, with their Task titles (`reminderLabel`).
 */
export function digestTodayOf(
  load: LoadOk,
  opts: {
    nowMs: number;
    deviceZone: string;
    homeTz?: string | undefined;
    settings: Readonly<Record<string, unknown>>;
    builtinTasks?: Record<string, unknown> | undefined;
  },
): { count: number; titles: string[] } {
  const today = localDate(opts.nowMs, opts.deviceZone);
  const due = dueReminders(load, {
    nowMs: opts.nowMs,
    deviceZone: opts.deviceZone,
    homeTz: opts.homeTz,
    location: null,
    settings: opts.settings,
    builtinTasks: opts.builtinTasks ?? meta.tasks,
  })
    .filter(
      (r) => r.remindAt !== null && localDate(Date.parse(r.remindAt), opts.deviceZone) === today,
    )
    .sort((a, b) => Date.parse(a.remindAt as string) - Date.parse(b.remindAt as string));
  const titles = due.map(
    (r) =>
      reminderLabel(load, r.id.slice(0, r.id.length - r.occurrence.length - 1), {
        nowMs: opts.nowMs,
        deviceZone: opts.deviceZone,
        homeTz: opts.homeTz,
        builtinTasks: opts.builtinTasks ?? meta.tasks,
      }).title,
  );
  return { count: due.length, titles };
}

/** The stored snapshot, or null with none. */
export async function storedSnapshot(): Promise<ReminderSnapshot | null> {
  return readSnapshot(await getKv(REMINDER_SNAPSHOT_KEY));
}

/** A subscription's `{endpoint, keys}` as the sender takes it, or null. */
function subscriptionJson(
  sub: { toJSON(): unknown } | null | undefined,
): { endpoint: string; keys: { p256dh: string; auth: string } } | null {
  if (sub === null || sub === undefined) return null;
  const json = sub.toJSON() as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown } | null;
  } | null;
  const endpoint = json?.endpoint;
  const p256dh = json?.keys?.p256dh;
  const auth = json?.keys?.auth;
  if (typeof endpoint !== 'string' || typeof p256dh !== 'string' || typeof auth !== 'string') {
    return null;
  }
  return { endpoint, keys: { p256dh, auth } };
}

export interface DeviceSyncParts {
  fetch: PushFetch;
  pushManager(): Promise<Pick<PushManagerLike, 'getSubscription'> | undefined>;
  nowMs(): number;
}

/**
 * The sealed-sync lock over this context's `navigator.locks` (the page's or the worker's; one
 * origin, so one lock across both); unlocked where the browser has none (review C1).
 */
function contextLock(): ReturnType<typeof sealedLock> {
  const nav = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator;
  return sealedLock(nav?.locks);
}

/** The sender parts both runs share: kv, the join code's push block, the held subscription. */
function senderParts(parts: DeviceSyncParts) {
  return {
    fetch: parts.fetch,
    kv: { get: getKv, set: setKv },
    joinPush: async () => (await readJoinCode())?.push ?? null,
    subscription: async () =>
      subscriptionJson(await (await parts.pushManager())?.getSubscription()),
    lock: contextLock(),
  };
}

/**
 * Notifications being turned off (review PS3): empties the sender's sealed queue and digest for
 * the held subscription (`clearSealedQueue`), before it is unsubscribed. Never rejects.
 */
export async function runSealedClear(parts: DeviceSyncParts): Promise<{ ok: boolean }> {
  try {
    return await clearSealedQueue(senderParts(parts));
  } catch {
    return { ok: false };
  }
}

/**
 * One sealed-queue and digest sync (`syncSealedQueue`) over this device's stored data, its push
 * pairing and the page's settings snapshot: the page's and the service worker's one entry. Nothing
 * with notifications off or before the page wrote a snapshot (the worker can't resolve settings,
 * and reading none as "off" would empty the queue). Never rejects.
 */
export async function runSealedSync(
  parts: DeviceSyncParts,
  opts: SealedSyncOptions = {},
): Promise<{ ok: boolean }> {
  try {
    if ((await getKv(NOTIFICATIONS_KEY)) !== true) return { ok: true };
    const snap = await storedSnapshot();
    if (snap === null) return { ok: true };
    return await syncSealedQueue(
      {
        ...senderParts(parts),
        nowMs: () => parts.nowMs(),
        deviceZone,
        load: currentLoad,
        settings: () => Promise.resolve(snap.settings),
        homeTz: snap.homeTz,
        builtinTasks: meta.tasks,
      },
      opts,
    );
  } catch {
    return { ok: false };
  }
}

/** The digest schedule's parts from the snapshot (none: no settings, so the digest is off). */
export function snapshotSchedule(nowMs: () => number): DigestSchedule {
  return {
    nowMs,
    deviceZone,
    settings: async () => (await storedSnapshot())?.settings ?? {},
  };
}

/** Today's digest items from the stored data and snapshot (call 11); rejects with no data. */
export async function storedDigestToday(
  nowMs: number,
): Promise<{ count: number; titles: string[] }> {
  const load = await currentLoad();
  if (load === null) throw new Error('no local data to read today from');
  const snap = await storedSnapshot();
  return digestTodayOf(load, {
    nowMs,
    deviceZone: deviceZone(),
    homeTz: snap?.homeTz,
    settings: snap?.settings ?? {},
  });
}
