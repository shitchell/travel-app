/**
 * The sealed queue and the content-free digest, the pure half (chunk 49, plan-v0.2 C28;
 * DESIGN-v25 §14.1 "Reminder layers", "The sealed queue", "Digest times"; residue R7-07,
 * R7P-04). Browser-safe: the page and the service worker share it; the clock, zone, settings,
 * secret and random source come in.
 *
 * - `planSealedQueue`: what the device hands the sender. The time-only reminders of C27's
 *   `dueReminders` (task-relevant trips, unticked, unskipped) whose reminder instant falls in
 *   `(now, now + SEALED_HORIZON_MS]`, each under an opaque id (`sealedOccurrenceId`), delivered
 *   at its instant rounded down to `reminders.layers.slot_minutes`; padded with dummies to
 *   `sealedQueueSize`. Each item's plaintext is encrypted by the caller at `SEALED_PAD_TO`.
 *   Given the last-synced queue (`keep`), its dummies stay until their time nears, and a real
 *   item `keep` already holds at the same rounded `deliverAt`, now at or before now, is left out
 *   (put already: the sender has sent it or is sending it). Any other real item past its
 *   `deliverAt` is queued, and the sender sends it at once (review R2-C5a).
 * - `syncedQueueOf` / `diffSealedQueue`: the last-synced map (no plaintext) and the put/delete
 *   delta to the next plan, or a whole replace (first sync, zone change). Given now, the delta
 *   never deletes an id whose synced `deliverAt` is past, and the map carries such ids on.
 * - `digestInstants`: the UTC instants of each `reminders.digest_times` local time over the
 *   same horizon, for the subscribe call's `digest`.
 */
import { tripDay } from './checkin.js';
import type { LoadOk } from './loader.js';
import type { Occurrence } from './occurrences.js';
import { SEALED_PAD_TO, encodePushMessage } from './push-sender.js';
import { dueReminders } from './reminders.js';
import { resolvedAll } from './things-to-do.js';
import { utcMs, wallMsAt, wallToInstant } from './time.js';

export { SEALED_PAD_TO };

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

/** How far ahead the sealed queue and the digest reach: 14 days (R7P-04). */
export const SEALED_HORIZON_MS = 14 * DAY_MS;

/** A queue holds a multiple of this many items, real and dummy, at least one block. */
const SEALED_BLOCK = 16;
/** An opaque id's length: 22 base64url characters, 132 bits of the HMAC. */
const SEALED_ID_LENGTH = 22;
const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** One item the device queues at the sender, before encryption. */
export interface SealedItem {
  /** `sealedOccurrenceId` of the reminder, or a dummy's random id of the same shape. */
  occurrenceId: string;
  /** When the sender delivers it, a UTC ISO instant. */
  deliverAt: string;
  /** `encodePushMessage` of a sealed or dummy message; encrypt it at `SEALED_PAD_TO`. */
  plaintext: string;
}

/** What the device keeps of its last sync: the zone, and per opaque id its time and a hash. */
export interface SyncedQueue {
  zone: string;
  items: Record<string, { deliverAt: string; hash: string }>;
}

export type SealedQueueDiff =
  { kind: 'replace'; items: SealedItem[] } | { kind: 'delta'; put: SealedItem[]; delete: string[] };

export interface PlanSealedQueueOptions {
  nowMs: number;
  deviceZone: string;
  homeTz?: string | undefined;
  /** Resolved settings by full key (`reminders.*`, `calendar.*`, `todo.*`). */
  settings?: Readonly<Record<string, unknown>> | undefined;
  builtinTasks?: Record<string, unknown> | undefined;
  /** The device's per-subscription secret, the HMAC key of every opaque id. */
  secret: Uint8Array;
  /** A [0, 1) source for dummy times and ids; default `crypto.getRandomValues`. */
  random?: (() => number) | undefined;
  /**
   * The last-synced queue: its dummies are kept (same id and time) while their time is past this
   * sync's `now + horizon` and on the slot grid, so an unchanged plan diffs to nothing (review
   * PS2). Ignored for another zone. Null or absent: every dummy is drawn fresh.
   */
  keep?: SyncedQueue | null | undefined;
}

function toB64u(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The id the sender sees for a reminder: base64url of HMAC-SHA-256(secret, `DueReminder.id`),
 * its first 22 characters. Stable for one secret, unlinkable to the trip, Task or date without it.
 */
export async function sealedOccurrenceId(secret: Uint8Array, id: string): Promise<string> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (subtle === undefined)
    throw new Error('sealed queue: Web Crypto (crypto.subtle) is unavailable');
  const key = await subtle.importKey(
    'raw',
    Uint8Array.from(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await subtle.sign('HMAC', key, Uint8Array.from(new TextEncoder().encode(id)));
  return toB64u(new Uint8Array(mac)).slice(0, SEALED_ID_LENGTH);
}

/** How many items a queue of `real` reminders holds: the next multiple of 16, at least 16. */
export function sealedQueueSize(real: number): number {
  return Math.max(SEALED_BLOCK, Math.ceil(Math.max(0, real) / SEALED_BLOCK) * SEALED_BLOCK);
}

/** A [0, 1) draw from the platform's CSPRNG. */
function cryptoRandom(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return (buf[0] as number) / 2 ** 32;
}

/** `reminders.layers.slot_minutes` in milliseconds; 0 (exact) for anything not a positive count. */
function slotMs(settings: Readonly<Record<string, unknown>> | undefined): number {
  const v = settings?.['reminders.layers.slot_minutes'];
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) * MIN_MS : 0;
}

/** A dummy's time: a whole-minute (or whole-slot) instant drawn uniformly in `(lo, hi]`. */
function dummyTime(lo: number, hi: number, grid: number, r: number): number {
  const first = Math.floor(lo / grid) * grid + grid;
  const last = Math.floor(hi / grid) * grid;
  if (last < first) return hi;
  const n = (last - first) / grid + 1;
  return first + Math.min(n - 1, Math.floor(r * n)) * grid;
}

/** The Task text (an occurrence's own, if overridden) and trip name each reminder id points at. */
interface Label {
  text: string;
  trip: string;
  occurrences: Map<string, string>;
}

function labels(load: LoadOk, opts: PlanSealedQueueOptions): Map<string, Label> {
  const resolved = resolvedAll(load, {
    nowMs: opts.nowMs,
    deviceZone: opts.deviceZone,
    homeTz: opts.homeTz,
    builtinTasks: opts.builtinTasks,
  });
  const out = new Map<string, Label>();
  for (const [tripId, trip] of Object.entries(resolved)) {
    const name = trip.trip['name'];
    const tripName = typeof name === 'string' && name !== '' ? name : tripId;
    for (const task of trip.derived.tasks) {
      const text = typeof task.text === 'string' && task.text !== '' ? task.text : task.id;
      const occurrences = new Map<string, string>();
      const occ = task['occurrences'];
      if (Array.isArray(occ)) {
        for (const o of occ as Occurrence[]) {
          if (typeof o.text === 'string' && o.text !== '') occurrences.set(o.key, o.text);
        }
      }
      out.set(`${tripId}.${task.id}.`, { text, trip: tripName, occurrences });
    }
  }
  return out;
}

/**
 * The queue the device hands the sender now: every time-only reminder in `(now, now + horizon]`,
 * then dummies to `sealedQueueSize`, ordered by opaque id. `[]` when the sealed layer is off.
 */
export async function planSealedQueue(
  load: LoadOk,
  opts: PlanSealedQueueOptions,
): Promise<SealedItem[]> {
  if (opts.settings?.['reminders.layers.sealed'] !== true) return [];
  const random = opts.random ?? cryptoRandom;
  const { nowMs, deviceZone } = opts;
  const end = nowMs + SEALED_HORIZON_MS;
  const slot = slotMs(opts.settings);
  const due = dueReminders(load, {
    nowMs,
    deviceZone,
    homeTz: opts.homeTz,
    location: null,
    settings: opts.settings,
    builtinTasks: opts.builtinTasks,
  }).filter((r) => {
    if (r.kind !== 'time' || r.remindAt === null) return false;
    const t = Date.parse(r.remindAt);
    return t > nowMs && t <= end;
  });
  const names = due.length === 0 ? new Map<string, Label>() : labels(load, opts);
  const keep = opts.keep ?? null;
  const sameZoneKeep = keep !== null && keep.zone === deviceZone ? keep : null;
  const items: SealedItem[] = [];
  for (const r of due) {
    const at = Date.parse(r.remindAt as string);
    const label = names.get(r.id.slice(0, r.id.length - r.occurrence.length));
    const title = label?.occurrences.get(r.occurrence) ?? label?.text ?? r.id;
    // Rounded down, never later. One whose deliverAt is at or before now is left out only when the
    // last sync put it at that deliverAt: the sender has sent (and dropped) it or is still sending
    // it, and a re-put would send it twice. Never put before (added inside its slot, say): queued,
    // the sender sends it at once. With no `keep` (a replace) a sent one is put again: a rare
    // double within one slot beats a reminder that never fires (review R2-C5a).
    const deliverAt = slot > 0 ? Math.floor(at / slot) * slot : at;
    const occurrenceId = await sealedOccurrenceId(opts.secret, r.id);
    const deliverIso = new Date(deliverAt).toISOString();
    if (deliverAt <= nowMs && sameZoneKeep !== null) {
      const was = Object.hasOwn(sameZoneKeep.items, occurrenceId)
        ? sameZoneKeep.items[occurrenceId]
        : undefined;
      if (was?.deliverAt === deliverIso) continue;
    }
    items.push({
      occurrenceId,
      deliverAt: deliverIso,
      plaintext: encodePushMessage({
        kind: 'sealed',
        id: r.id,
        title,
        ...(label === undefined ? {} : { body: label.trip }),
        at: new Date(at).toISOString(),
        zone: deviceZone,
      }),
    });
  }
  const dummy = encodePushMessage({ kind: 'dummy' });
  const grid = slot > 0 ? slot : MIN_MS;
  const taken = new Set(items.map((i) => i.occurrenceId));
  const count = sealedQueueSize(items.length) - items.length;
  // The last sync's dummies still in (now + horizon, now + 2·horizon] on the grid stay as they are;
  // any over the count are dropped at random, any short are drawn fresh.
  const kept: SealedItem[] = [];
  if (sameZoneKeep !== null) {
    const dummyHash = contentHash(dummy);
    for (const [id, v] of Object.entries(sameZoneKeep.items)) {
      const t = Date.parse(v.deliverAt);
      if (v.hash !== dummyHash || taken.has(id)) continue;
      if (!(t > end && t <= end + SEALED_HORIZON_MS && t % grid === 0)) continue;
      kept.push({ occurrenceId: id, deliverAt: v.deliverAt, plaintext: dummy });
    }
    kept.sort((a, b) => (a.occurrenceId < b.occurrenceId ? -1 : 1));
    while (kept.length > count)
      kept.splice(Math.min(kept.length - 1, Math.floor(random() * kept.length)), 1);
  }
  for (const k of kept) {
    taken.add(k.occurrenceId);
    items.push(k);
  }
  for (let i = kept.length; i < count; i += 1) {
    const nonce = Array.from({ length: SEALED_ID_LENGTH }, () =>
      B64U.charAt(Math.min(63, Math.floor(random() * 64))),
    ).join('');
    // Keyed like a real id, so a dummy's id has the same shape; the index keeps them distinct.
    let id = await sealedOccurrenceId(opts.secret, `\u0000dummy\u0000${nonce}\u0000${String(i)}`);
    for (let k = 0; taken.has(id); k += 1) {
      id = await sealedOccurrenceId(
        opts.secret,
        `\u0000dummy\u0000${nonce}\u0000${String(i)}.${String(k)}`,
      );
    }
    taken.add(id);
    items.push({
      occurrenceId: id,
      deliverAt: new Date(dummyTime(end, end + SEALED_HORIZON_MS, grid, random())).toISOString(),
      plaintext: dummy,
    });
  }
  return items.sort((a, b) =>
    a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
  );
}

/** A short, synchronous content hash (cyrb53, hex); kept on the device, never sent. */
function contentHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/**
 * The map the device keeps after syncing `items` for `zone`: no plaintext, only time and hash.
 * With `carry`, the entries of `carry.prev` (same zone) absent from `items` whose `deliverAt` is in
 * `(now - horizon, now]` stay too: put already and not deleted (`diffSealedQueue` given now), so
 * the next plan still knows them and leaves them out (review R2-C5a). Older ones drop off.
 */
export function syncedQueueOf(
  zone: string,
  items: readonly SealedItem[],
  carry?: { prev: SyncedQueue | null; nowMs: number },
): SyncedQueue {
  const out: SyncedQueue['items'] = {};
  const prev = carry?.prev ?? null;
  if (carry !== undefined && prev !== null && prev.zone === zone) {
    for (const [id, v] of Object.entries(prev.items)) {
      const t = Date.parse(v.deliverAt);
      if (t <= carry.nowMs && t > carry.nowMs - SEALED_HORIZON_MS) out[id] = v;
    }
  }
  for (const i of items)
    out[i.occurrenceId] = { deliverAt: i.deliverAt, hash: contentHash(i.plaintext) };
  return { zone, items: out };
}

/**
 * What to send to move the sender's queue from `prev` to `next`: the whole plan (replace) with no
 * previous sync or after a zone change; else the new and changed items (time or content) to put
 * and the gone ids to delete. Given `nowMs`, a gone id whose synced `deliverAt` is at or before it
 * is not deleted: the sender has sent it or may still be retrying it, which a DELETE would cancel
 * (review R2-C5a).
 */
export function diffSealedQueue(
  prev: SyncedQueue | null,
  next: readonly SealedItem[],
  zone: string,
  nowMs?: number,
): SealedQueueDiff {
  if (prev === null || prev.zone !== zone) return { kind: 'replace', items: [...next] };
  const put = next.filter((i) => {
    const was = Object.hasOwn(prev.items, i.occurrenceId) ? prev.items[i.occurrenceId] : undefined;
    return (
      was === undefined || was.deliverAt !== i.deliverAt || was.hash !== contentHash(i.plaintext)
    );
  });
  const keep = new Set(next.map((i) => i.occurrenceId));
  const gone = Object.entries(prev.items).filter(
    ([id, v]) => !keep.has(id) && (nowMs === undefined || Date.parse(v.deliverAt) > nowMs),
  );
  return { kind: 'delta', put, delete: gone.map(([id]) => id) };
}

/** `reminders.digest_times` as minutes of the day, deduplicated; entries not `HH:MM` dropped. */
function digestMinutes(settings: Readonly<Record<string, unknown>> | undefined): number[] {
  const raw = settings?.['reminders.digest_times'];
  const list: unknown[] = Array.isArray(raw) ? raw : ['08:00'];
  const out = new Set<number>();
  for (const v of list) {
    const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(v) : null;
    if (m === null) continue;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h <= 23 && mi <= 59) out.add(h * 60 + mi);
  }
  return [...out];
}

/**
 * The digest schedule to post: the UTC instants of each `reminders.digest_times` local time in
 * `deviceZone`, on each day, within `(now, now + SEALED_HORIZON_MS]`, sorted; `[]` unless
 * `reminders.layers.digest` is true. A local time a spring-forward gap skips is skipped that
 * day; one a fall-back overlap repeats is its first (earlier) instant.
 */
export function digestInstants(opts: {
  nowMs: number;
  deviceZone: string;
  settings?: Readonly<Record<string, unknown>> | undefined;
}): string[] {
  if (opts.settings?.['reminders.layers.digest'] !== true) return [];
  const minutes = digestMinutes(opts.settings);
  const { nowMs, deviceZone: zone } = opts;
  const end = nowMs + SEALED_HORIZON_MS;
  const first = Date.parse(`${tripDay(nowMs, zone)}T00:00:00Z`);
  const last = Date.parse(`${tripDay(end, zone)}T00:00:00Z`);
  const out: number[] = [];
  for (let day = first; day <= last; day += DAY_MS) {
    const d = new Date(day);
    const midnight = utcMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    for (const m of minutes) {
      const wall = midnight + m * MIN_MS;
      const t = wallToInstant(zone, wall);
      if (wallMsAt(t, zone) !== wall) continue; // in a spring-forward gap
      if (t > nowMs && t <= end) out.push(t);
    }
  }
  return out.sort((a, b) => a - b).map((t) => new Date(t).toISOString());
}
