/**
 * The content-free digest and the sealed queue, `packages/core` half (chunk 49, plan-v0.2 C28;
 * DESIGN-v25 §14.1 "Reminder layers", "The sealed queue", "Digest times"; spec
 * `.ai/reports/49-sealed-queue-spec.md` calls 1-6, 11, 12; residue R7-07, R7P-04).
 *
 * The API this file pins (module `sealed-queue.ts`, re-exported from `index.ts`; the codec stays
 * in `push-sender.ts`):
 *
 *   SEALED_HORIZON_MS: number            // 14 days (R7P-04)
 *   SEALED_PAD_TO: number                // the one `padTo` of every sealed and dummy ciphertext
 *
 *   PushMessage gains
 *     { kind: 'sealed'; id: string; title: string; body?: string; at: string; zone: string }
 *     { kind: 'dummy' }
 *   encodePushMessage(m): string         // a sealed message's title (and body) are trimmed so the
 *                                        // UTF-8 encoding is at most SEALED_PAD_TO - 1 bytes
 *   decodePushMessage(text): PushMessage | null   // strict: exact keys, `at` a UTC instant
 *
 *   sealedOccurrenceId(secret: Uint8Array, id: string): Promise<string>
 *     // base64url(HMAC-SHA-256(secret, id)), first 22 characters
 *
 *   sealedQueueSize(real: number): number   // the next multiple of 16, at least 16
 *
 *   planSealedQueue(load: LoadOk, opts: {
 *     nowMs: number; deviceZone: string; homeTz?: string;
 *     settings?: Record<string, unknown>;   // resolved, by full key ('reminders.layers.sealed',
 *                                           // 'reminders.layers.slot_minutes', 'calendar.…')
 *     builtinTasks?: Record<string, unknown>;
 *     secret: Uint8Array;
 *     random?: () => number;                // [0, 1); drives dummy times and dummy ids
 *     keep?: SyncedQueue | null;            // the last sync: its dummies kept while still in range
 *   }): Promise<SealedItem[]>
 *   SealedItem = { occurrenceId: string; deliverAt: string /* UTC ISO *\/; plaintext: string }
 *     // plaintext = encodePushMessage(sealed | dummy); [] when the sealed layer is off
 *
 *   SyncedQueue = { zone: string; items: Record<occurrenceId, { deliverAt: string; hash: string }> }
 *   syncedQueueOf(zone: string, items: SealedItem[],
 *                 carry?: { prev: SyncedQueue | null; nowMs: number }): SyncedQueue
 *     // carry: prev's entries (same zone) absent from items, deliverAt in (now - horizon, now]
 *   diffSealedQueue(prev: SyncedQueue | null, next: SealedItem[], zone: string, nowMs?: number):
 *     // with nowMs, a gone id whose synced deliverAt is at or before nowMs is not deleted
 *     | { kind: 'replace'; items: SealedItem[] }
 *     | { kind: 'delta'; put: SealedItem[]; delete: string[] }
 *
 *   digestInstants(opts: { nowMs: number; deviceZone: string;
 *                          settings?: Record<string, unknown> }): string[]
 *     // sorted UTC ISO instants of each `reminders.digest_times` local HH:MM in deviceZone, over
 *     // (now, now + SEALED_HORIZON_MS]; [] when `reminders.layers.digest` is not true
 *
 *   toICS(load, { …, sealedQueue?: boolean })   // see also `ics.golden.test.ts`
 *
 * The reminders fixture (synthetic, as `reminders.test.ts`): trip `2026-11-harbor-visit`,
 * 2026-11-06..2026-11-08, one Leg at `example.harbor` (Asia/Kolkata); the device in UTC.
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as core from './index.js';
import {
  buildSettingsStack,
  createSettingsRegistry,
  isOccurrenceId,
  load,
  memorySource,
  resolveSetting,
  validateSettingsChange,
} from './index.js';
import type { LoadOk } from './index.js';

type Obj = Record<string, unknown>;
type Fn = (...args: unknown[]) => unknown;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Obj;

function exported(name: string): Fn {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as Fn;
}
function constant(name: string): number {
  const v = (core as unknown as Record<string, unknown>)[name];
  if (typeof v !== 'number') throw new Error(`@trip/core does not export ${name} yet`);
  return v;
}

const MIN = 60_000;
const DAY = 86_400_000;
const ms = (y: number, mo: number, d: number, h: number, mi = 0): number =>
  Date.UTC(y, mo - 1, d, h, mi);
const iso = (t: number): string => new Date(t).toISOString();

// ---------- 1. settings ----------

describe('reminders.* settings (call 1; R7-07)', () => {
  const fragment = (): Obj => {
    const rel = join('defaults', 'settings', 'reminders.json');
    let text: string;
    try {
      text = readFileSync(join(ROOT, rel), 'utf8');
    } catch {
      throw new Error(`${rel} does not exist yet`);
    }
    const doc = JSON.parse(text) as Obj;
    delete doc['$schema'];
    return doc;
  };
  const registry = () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('reminders', fragment());
    return reg;
  };
  const resolved = (key: string): unknown =>
    resolveSetting(buildSettingsStack({ registry: registry() }), key)?.value;

  it.each([
    ['reminders.layers.digest', false],
    ['reminders.layers.sealed', false],
    ['reminders.layers.slot_minutes', 0],
    ['reminders.digest_times', ['08:00']],
  ])('%s resolves to %j by default', (key, value) => {
    expect(resolved(key)).toEqual(value);
  });

  it.each([
    'reminders.layers.digest',
    'reminders.layers.sealed',
    'reminders.layers.slot_minutes',
    'reminders.digest_times',
  ])('%s is stored at built-in, user and device only (no trip level)', (key) => {
    expect([...(registry().get(key)?.levels ?? [])].sort()).toEqual(
      ['built-in', 'device', 'user'].sort(),
    );
  });

  it('a device-level value wins over the user level', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: {
        user: { 'reminders.layers.sealed': false },
        device: { 'reminders.layers.sealed': true },
      },
    });
    expect(resolveSetting(stack, 'reminders.layers.sealed')?.value).toBe(true);
  });

  it('slot_minutes refuses a negative count', () => {
    const codes = validateSettingsChange(registry(), 'user', {
      'reminders.layers.slot_minutes': -1,
    })
      .filter((p) => p.key === 'reminders.layers.slot_minutes')
      .map((p) => p.code);
    expect(codes.length).toBeGreaterThan(0);
  });

  it('every key sits in the "Notifications & calendar" section', () => {
    for (const key of Object.keys(fragment())) {
      expect(registry().get(key)?.section, key).toBe('Notifications & calendar');
    }
  });
});

// ---------- 2. the horizon ----------

describe('the horizon (call 2; R7P-04)', () => {
  it('SEALED_HORIZON_MS is 14 days', () => {
    expect(constant('SEALED_HORIZON_MS')).toBe(14 * DAY);
  });
});

// ---------- 5. the push message codec ----------

/** A real P-256 subscription key pair, as a browser makes one. */
function receiverKeys(): { p256dh: string; auth: string } {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return {
    p256dh: ua.getPublicKey('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

const encode = (m: unknown): string => exported('encodePushMessage')(m) as string;
const decode = (text: string): unknown => exported('decodePushMessage')(text);
const encrypt = async (plaintext: string, padTo: number): Promise<Uint8Array> =>
  (await exported('encryptPushMessage')(receiverKeys(), plaintext, { padTo })) as Uint8Array;
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

const SEALED = {
  kind: 'sealed',
  id: '2026-11-harbor-visit.stretch.2026-11-08T09:00',
  title: 'Stretch',
  body: 'Harbor visit',
  at: '2026-11-08T08:45:00.000Z',
  zone: 'UTC',
};

describe('PushMessage: the sealed kind (call 5)', () => {
  it('round-trips through encode and decode', () => {
    expect(decode(encode(SEALED))).toEqual(SEALED);
  });

  it('body is optional', () => {
    const noBody: Obj = { ...SEALED };
    delete noBody['body'];
    expect(decode(encode(noBody))).toEqual(noBody);
  });

  it.each([
    ['an extra key', { ...SEALED, extra: 1 }],
    ['no id', { ...SEALED, id: undefined }],
    ['no title', { ...SEALED, title: undefined }],
    ['no at', { ...SEALED, at: undefined }],
    ['no zone', { ...SEALED, zone: undefined }],
    ['a numeric title', { ...SEALED, title: 7 }],
    ['a numeric body', { ...SEALED, body: 7 }],
    ['at not a UTC instant', { ...SEALED, at: '2026-11-08T08:45' }],
    ['a numeric zone', { ...SEALED, zone: 0 }],
  ])('decode refuses %s', (_what, doc) => {
    expect(decode(JSON.stringify(doc))).toBeNull();
  });

  it('a very long title is trimmed: the encoding fits SEALED_PAD_TO with room for the delimiter', () => {
    const long = { ...SEALED, title: 'Stretch '.repeat(1000) };
    const text = encode(long);
    expect(bytes(text)).toBeLessThanOrEqual(constant('SEALED_PAD_TO') - 1);
    const back = decode(text) as typeof SEALED;
    expect(back.id).toBe(SEALED.id);
    expect(back.at).toBe(SEALED.at);
    expect(long.title.startsWith(back.title)).toBe(true);
    expect(back.title.length).toBeGreaterThan(0);
  });

  it('trimming a multi-byte title still decodes, as a prefix of the original', () => {
    const long = { ...SEALED, title: 'é🌅'.repeat(2000) };
    const text = encode(long);
    expect(bytes(text)).toBeLessThanOrEqual(constant('SEALED_PAD_TO') - 1);
    const back = decode(text) as typeof SEALED;
    expect(back).not.toBeNull();
    expect(long.title.startsWith(back.title)).toBe(true);
    expect(back.title).not.toMatch(/�/);
  });

  it('a very long body is trimmed too, so the encoding still fits', () => {
    const text = encode({ ...SEALED, title: 'T'.repeat(3000), body: 'B'.repeat(3000) });
    expect(bytes(text)).toBeLessThanOrEqual(constant('SEALED_PAD_TO') - 1);
    expect(decode(text)).not.toBeNull();
  });

  it('SEALED_PAD_TO keeps a sealed body under the 4096-byte cap', async () => {
    const pad = constant('SEALED_PAD_TO');
    const body = await encrypt(encode({ ...SEALED, title: 'x'.repeat(5000) }), pad);
    expect(body.length).toBeLessThanOrEqual(4096);
  });
});

describe('PushMessage: the dummy kind (call 3)', () => {
  it('is exactly {"kind":"dummy"} and round-trips', () => {
    expect(encode({ kind: 'dummy' })).toBe('{"kind":"dummy"}');
    expect(decode('{"kind":"dummy"}')).toEqual({ kind: 'dummy' });
  });

  it('decode refuses a dummy with any other key', () => {
    expect(decode('{"kind":"dummy","id":"x"}')).toBeNull();
  });
});

describe('sealed and dummy ciphertexts are one size (calls 3, 5)', () => {
  it('a short sealed, a trimmed long sealed and a dummy encrypt to the same length', async () => {
    const pad = constant('SEALED_PAD_TO');
    const lengths = await Promise.all([
      encrypt(encode(SEALED), pad),
      encrypt(encode({ ...SEALED, title: 'Stretch '.repeat(1000), body: 'b'.repeat(900) }), pad),
      encrypt(encode({ kind: 'dummy' }), pad),
    ]).then((bs) => bs.map((b) => b.length));
    // header 21 + key 65 + the padded record + the GCM tag 16
    expect(lengths).toEqual([21 + 65 + pad + 16, 21 + 65 + pad + 16, 21 + 65 + pad + 16]);
  });
});

// ---------- 4. the opaque occurrence id ----------

const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const OTHER_SECRET = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
const oid = async (secret: Uint8Array, id: string): Promise<string> =>
  (await exported('sealedOccurrenceId')(secret, id)) as string;
const expectedOid = (secret: Uint8Array, id: string): string =>
  crypto.createHmac('sha256', secret).update(id, 'utf8').digest('base64url').slice(0, 22);

describe('sealedOccurrenceId: what the sender sees instead of DueReminder.id (call 4)', () => {
  const ID = '2026-11-harbor-visit.pills.2026-11-08T20:00';

  it('is base64url HMAC-SHA-256(secret, id), cut to 22 characters', async () => {
    expect(await oid(SECRET, ID)).toBe(expectedOid(SECRET, ID));
  });

  it('is deterministic for one secret and id', async () => {
    expect(await oid(SECRET, ID)).toBe(await oid(SECRET, ID));
  });

  it('differs across secrets', async () => {
    expect(await oid(SECRET, ID)).not.toBe(await oid(OTHER_SECRET, ID));
  });

  it('differs across ids', async () => {
    expect(await oid(SECRET, ID)).not.toBe(await oid(SECRET, `${ID}x`));
  });

  it('is 22 characters and passes isOccurrenceId', async () => {
    const v = await oid(SECRET, ID);
    expect(v).toHaveLength(22);
    expect(isOccurrenceId(v)).toBe(true);
  });

  it('never contains the trip, the task or the date', async () => {
    const v = await oid(SECRET, ID);
    for (const part of ['2026', 'harbor', 'pills', ID]) expect(v).not.toContain(part);
  });
});

// ---------- the fixture ----------

const TRIP = '2026-11-harbor-visit';
const UTC = 'UTC';
/** Mid-trip, 2026-11-07 12:00Z. */
const NOW = ms(2026, 11, 7, 12);
const rid = (task: string, occurrence: string): string => `${TRIP}.${task}.${occurrence}`;

const TASKS: Obj[] = [
  { id: 'ferry', text: 'Confirm ferry tickets', due: '2026-11-06T14:00' },
  { id: 'bikes', text: 'Return rental bikes', due: '2026-11-07' },
  {
    id: 'pills',
    text: 'Take pills',
    repeat: 'FREQ=DAILY;BYHOUR=20',
    overrides: {
      '2026-11-06T20:00': { skip: true },
      '2026-11-07T20:00': { at: '2026-11-07T21:30', text: 'Take pills late' },
    },
  },
  { id: 'stretch', text: 'Stretch', repeat: 'FREQ=DAILY;BYHOUR=9' },
  { id: 'sim', text: 'Buy a SIM', remind_near: { location: 'example.market' } },
  {
    id: 'deck',
    text: 'Photograph the sunset',
    due: '2026-11-07T18:00',
    remind_near: { activity: 'demo.deck' },
  },
  { id: 'tickets', text: 'Print tickets', due: '2026-11-08T09:00' },
  { id: 'souvenirs', text: 'Buy souvenirs' },
];

const TICKS: Obj = {
  task: {
    tickets: { _: { _: { done: true } } },
    stretch: { _: { '2026-11-07T09:00': { done: true } } },
  },
};

async function fixtureLoad(): Promise<LoadOk> {
  const catalog = {
    'locations.json': {
      $schema: 'urn:trip:schema:locations',
      'example.harbor': { name: 'Harbor', tz: 'Asia/Kolkata', geo: { lat: 10, lon: -40 } },
      'example.market': {
        name: 'Market',
        tz: 'Asia/Kolkata',
        geo: { lat: 20, lon: 20, radius_m: 300 },
      },
    },
    'activities.json': {
      $schema: 'urn:trip:schema:activities',
      'demo.deck': { name: 'Sunset deck', geo: { lat: 10.012, lon: -40 } },
    },
  };
  const user = {
    [`trips/${TRIP}.json`]: {
      $schema: 'urn:trip:schema:trips',
      [TRIP]: {
        name: 'Harbor visit',
        start: '2026-11-06',
        end: '2026-11-08',
        legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-08' }],
        tasks: TASKS,
      },
    },
    'state/ticks.json': { $schema: 'urn:trip:schema:ticks', [TRIP]: TICKS },
  };
  const res = await load({
    builtin: readJson('defaults/manifest.json'),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      { root: '/~demo', source: memorySource(user) },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

let loaded: LoadOk;
beforeAll(async () => {
  loaded = await fixtureLoad();
});

// ---------- 2, 3, 6. the planner ----------

interface Item {
  occurrenceId: string;
  deliverAt: string;
  plaintext: string;
}
interface Sealed {
  kind: 'sealed';
  id: string;
  title: string;
  body?: string;
  at: string;
  zone: string;
}

/** A seeded [0, 1) source (mulberry32), so a plan is reproducible. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ON = { 'reminders.layers.sealed': true };

const plan = async (opts: Obj = {}): Promise<Item[]> =>
  (await exported('planSealedQueue')(loaded, {
    nowMs: NOW,
    deviceZone: UTC,
    settings: ON,
    secret: SECRET,
    random: seeded(7),
    ...opts,
  })) as Item[];

const sealedOf = (items: Item[]): { item: Item; msg: Sealed }[] =>
  items
    .map((item) => ({ item, msg: decode(item.plaintext) as Sealed | { kind: 'dummy' } | null }))
    .filter((x): x is { item: Item; msg: Sealed } => x.msg !== null && x.msg.kind === 'sealed');
const dummiesOf = (items: Item[]): Item[] =>
  items.filter((i) => (decode(i.plaintext) as { kind?: string } | null)?.kind === 'dummy');
const realIds = (items: Item[]): string[] =>
  sealedOf(items)
    .map((x) => x.msg.id)
    .sort();

/** What the fixture queues at NOW: the time-only, unticked, unskipped reminders after NOW. */
const EXPECTED_REAL = [
  rid('pills', '2026-11-07T20:00'), // moved to 21:30, reminds 21:15Z
  rid('pills', '2026-11-08T20:00'), // reminds 2026-11-08 19:45Z
  rid('stretch', '2026-11-08T09:00'), // reminds 2026-11-08 08:45Z
].sort();

describe('planSealedQueue: what is queued (calls 2, 6)', () => {
  it('exactly the time-only reminders in (now, now + horizon]', async () => {
    expect(realIds(await plan())).toEqual(EXPECTED_REAL);
  });

  it('never a time-and-location reminder (deck), though its time is ahead', async () => {
    const early = await plan({ nowMs: ms(2026, 11, 7, 6) });
    expect(realIds(early)).not.toContain(rid('deck', '2026-11-07T18:00'));
  });

  it('never a location-only reminder (sim)', async () => {
    expect(realIds(await plan()).some((id) => id.startsWith(`${TRIP}.sim.`))).toBe(false);
  });

  it('never a ticked one-off (tickets) nor a ticked occurrence (stretch 11-07)', async () => {
    const early = await plan({ nowMs: ms(2026, 11, 6, 0) });
    expect(realIds(early).some((id) => id.startsWith(`${TRIP}.tickets.`))).toBe(false);
    expect(realIds(early)).not.toContain(rid('stretch', '2026-11-07T09:00'));
    expect(realIds(early)).toContain(rid('stretch', '2026-11-06T09:00'));
  });

  it('never a skipped occurrence (pills 11-06)', async () => {
    const early = await plan({ nowMs: ms(2026, 11, 6, 0) });
    expect(realIds(early)).not.toContain(rid('pills', '2026-11-06T20:00'));
  });

  it('a reminder exactly at now is not queued; one millisecond earlier it is', async () => {
    const at = ms(2026, 11, 8, 8, 45); // stretch 11-08
    expect(realIds(await plan({ nowMs: at }))).not.toContain(rid('stretch', '2026-11-08T09:00'));
    expect(realIds(await plan({ nowMs: at - 1 }))).toContain(rid('stretch', '2026-11-08T09:00'));
  });

  it('a reminder exactly at now + horizon is queued; one millisecond later it is not', async () => {
    const at = ms(2026, 11, 8, 19, 45); // pills 11-08
    const H = constant('SEALED_HORIZON_MS');
    expect(realIds(await plan({ nowMs: at - H }))).toContain(rid('pills', '2026-11-08T20:00'));
    expect(realIds(await plan({ nowMs: at - H - 1 }))).not.toContain(
      rid('pills', '2026-11-08T20:00'),
    );
  });

  it('nothing at all when the sealed layer is off (the queue is replaced with [])', async () => {
    expect(await plan({ settings: {} })).toEqual([]);
    expect(await plan({ settings: { 'reminders.layers.sealed': false } })).toEqual([]);
  });
});

describe('planSealedQueue: each real item (calls 4, 5)', () => {
  it('its id is sealedOccurrenceId(secret, DueReminder.id), never the id itself', async () => {
    for (const { item, msg } of sealedOf(await plan())) {
      expect(item.occurrenceId).toBe(expectedOid(SECRET, msg.id));
      expect(item.occurrenceId).not.toContain(TRIP);
    }
  });

  it('its plaintext carries the DueReminder id, the Task text, the reminder instant and the zone', async () => {
    const one = sealedOf(await plan({ deviceZone: 'Asia/Tokyo' })).find(
      (x) => x.msg.id === rid('stretch', '2026-11-08T09:00'),
    );
    expect(one?.msg).toMatchObject({
      kind: 'sealed',
      id: rid('stretch', '2026-11-08T09:00'),
      title: 'Stretch',
      at: '2026-11-07T23:45:00.000Z', // a routine follows the device zone (design:D63)
      zone: 'Asia/Tokyo',
    });
  });

  it('with slot_minutes 0 it is delivered at its reminder instant', async () => {
    for (const { item, msg } of sealedOf(await plan())) expect(item.deliverAt).toBe(msg.at);
  });

  it('with slot_minutes 60 it is delivered at the start of its UTC hour, at stays exact', async () => {
    const items = sealedOf(
      await plan({ settings: { ...ON, 'reminders.layers.slot_minutes': 60 } }),
    );
    const byId = Object.fromEntries(items.map((x) => [x.msg.id, x]));
    expect(byId[rid('pills', '2026-11-07T20:00')]?.item.deliverAt).toBe(iso(ms(2026, 11, 7, 21)));
    expect(byId[rid('pills', '2026-11-07T20:00')]?.msg.at).toBe(iso(ms(2026, 11, 7, 21, 15)));
    expect(byId[rid('stretch', '2026-11-08T09:00')]?.item.deliverAt).toBe(iso(ms(2026, 11, 8, 8)));
  });

  it('with slot_minutes 7 it rounds down to an epoch-UTC multiple of 7 minutes, never later', async () => {
    const slot = 7 * MIN;
    const items = sealedOf(await plan({ settings: { ...ON, 'reminders.layers.slot_minutes': 7 } }));
    expect(items.length).toBe(EXPECTED_REAL.length);
    for (const { item, msg } of items) {
      const at = Date.parse(msg.at);
      expect(item.deliverAt).toBe(iso(Math.floor(at / slot) * slot));
      expect(Date.parse(item.deliverAt)).toBeLessThanOrEqual(at);
      expect(at - Date.parse(item.deliverAt)).toBeLessThan(slot);
    }
  });
});

describe('sealedQueueSize: dummies pad to the next multiple of 16, at least 16 (call 3)', () => {
  it.each([
    [0, 16],
    [1, 16],
    [15, 16],
    [16, 16],
    [17, 32],
    [32, 32],
    [33, 48],
  ])('%i real items make a queue of %i', (real, size) => {
    expect(exported('sealedQueueSize')(real)).toBe(size);
  });
});

describe('planSealedQueue: the dummies (call 3)', () => {
  it('pad the fixture’s 3 real items to 16', async () => {
    const items = await plan();
    expect(items).toHaveLength(16);
    expect(dummiesOf(items)).toHaveLength(16 - EXPECTED_REAL.length);
  });

  it('pad an empty plan to 16 while the layer is on', async () => {
    const after = await plan({ nowMs: ms(2026, 11, 9, 12) });
    expect(realIds(after)).toEqual([]);
    expect(after).toHaveLength(16);
  });

  it('deliver in (now + horizon, now + 2·horizon]', async () => {
    const H = constant('SEALED_HORIZON_MS');
    for (const d of dummiesOf(await plan())) {
      const t = Date.parse(d.deliverAt);
      expect(t).toBeGreaterThan(NOW + H);
      expect(t).toBeLessThanOrEqual(NOW + 2 * H);
    }
  });

  it('stay in range at the random source’s extremes (0 and just under 1)', async () => {
    const H = constant('SEALED_HORIZON_MS');
    for (const r of [0, 1 - Number.EPSILON]) {
      for (const d of dummiesOf(await plan({ random: () => r }))) {
        const t = Date.parse(d.deliverAt);
        expect(t, String(r)).toBeGreaterThan(NOW + H);
        expect(t, String(r)).toBeLessThanOrEqual(NOW + 2 * H);
      }
    }
  });

  it('re-draw from the sync’s now: a later sync moves every dummy past its own now + horizon', async () => {
    const later = NOW + 5 * DAY;
    const H = constant('SEALED_HORIZON_MS');
    for (const d of dummiesOf(await plan({ nowMs: later }))) {
      expect(Date.parse(d.deliverAt)).toBeGreaterThan(later + H);
    }
  });

  it('have ids of the real ids’ shape (22 characters, isOccurrenceId), all distinct', async () => {
    const items = await plan();
    for (const d of dummiesOf(items)) {
      expect(d.occurrenceId).toHaveLength(22);
      expect(isOccurrenceId(d.occurrenceId)).toBe(true);
    }
    expect(new Set(items.map((i) => i.occurrenceId)).size).toBe(items.length);
  });

  it('come from the injected random source: the same seed gives the same plan', async () => {
    expect(await plan({ random: seeded(42) })).toEqual(await plan({ random: seeded(42) }));
  });

  it('every plaintext, real or dummy, fits SEALED_PAD_TO', async () => {
    for (const i of await plan()) {
      expect(bytes(i.plaintext)).toBeLessThanOrEqual(constant('SEALED_PAD_TO') - 1);
    }
  });
});

// ---------- 7 (pure half). the diff ----------

type Diff = { kind: 'replace'; items: Item[] } | { kind: 'delta'; put: Item[]; delete: string[] };

const item = (id: string, at: string, text = 'x'): Item => ({
  occurrenceId: id,
  deliverAt: at,
  plaintext: encode({ ...SEALED, title: text, at }),
});
const synced = (zone: string, items: Item[]): unknown => exported('syncedQueueOf')(zone, items);
const diff = (prev: unknown, next: Item[], zone: string): Diff =>
  exported('diffSealedQueue')(prev, next, zone) as Diff;
const ids = (list: Item[]): string[] => list.map((i) => i.occurrenceId).sort();

describe('diffSealedQueue: last-synced map to the next plan (call 7)', () => {
  const A = item('aaaaaaaaaaaaaaaaaaaaaa', '2026-11-08T08:45:00.000Z', 'A');
  const B = item('bbbbbbbbbbbbbbbbbbbbbb', '2026-11-08T19:45:00.000Z', 'B');
  const C = item('cccccccccccccccccccccc', '2026-11-09T08:45:00.000Z', 'C');

  it('no previous map: replace with the whole plan', () => {
    expect(diff(null, [A, B], UTC)).toEqual({ kind: 'replace', items: [A, B] });
  });

  it('a zone change: replace with the whole plan', () => {
    expect(diff(synced(UTC, [A, B]), [A, B], 'Asia/Tokyo')).toEqual({
      kind: 'replace',
      items: [A, B],
    });
  });

  it('nothing changed: an empty delta', () => {
    expect(diff(synced(UTC, [A, B]), [A, B], UTC)).toEqual({ kind: 'delta', put: [], delete: [] });
  });

  it('a new item is put, a gone item deleted', () => {
    const d = diff(synced(UTC, [A, B]), [A, C], UTC);
    expect(d.kind).toBe('delta');
    if (d.kind !== 'delta') return;
    expect(ids(d.put)).toEqual([C.occurrenceId]);
    expect(d.delete).toEqual([B.occurrenceId]);
  });

  it('a moved deliverAt is put again', () => {
    const moved = item(A.occurrenceId, '2026-11-08T09:45:00.000Z', 'A');
    const d = diff(synced(UTC, [A, B]), [moved, B], UTC);
    expect(d).toEqual({ kind: 'delta', put: [moved], delete: [] });
  });

  it('changed content at the same time is put again (the content hash)', () => {
    const renamed = item(A.occurrenceId, A.deliverAt, 'A renamed');
    const d = diff(synced(UTC, [A, B]), [renamed, B], UTC);
    expect(d).toEqual({ kind: 'delta', put: [renamed], delete: [] });
  });

  it('the synced map holds no plaintext: only deliverAt and a hash per opaque id', () => {
    const map = synced(UTC, [A]) as { zone: string; items: Record<string, Obj> };
    expect(map.zone).toBe(UTC);
    expect(Object.keys(map.items)).toEqual([A.occurrenceId]);
    expect(Object.keys(map.items[A.occurrenceId] ?? {}).sort()).toEqual(['deliverAt', 'hash']);
    expect(JSON.stringify(map)).not.toContain(SEALED.id);
  });
});

// ---------- 3, 7. keeping the synced dummies (review PS2) ----------

const dummyIds = (items: Item[]): string[] => dummiesOf(items).map((i) => i.occurrenceId);

describe('planSealedQueue: `keep` reuses the last-synced dummies (call 3; review PS2)', () => {
  it('unchanged data with a different random source: the same plan, an empty delta', async () => {
    const first = await plan({ random: seeded(1) });
    const prev = synced(UTC, first);
    const again = await plan({ random: seeded(2), keep: prev });
    expect(again).toEqual(first);
    expect(diff(prev, again, UTC)).toEqual({ kind: 'delta', put: [], delete: [] });
  });

  it('without keep a different random source draws different dummies (the old behaviour)', async () => {
    const a = dummyIds(await plan({ random: seeded(1) }));
    const b = dummyIds(await plan({ random: seeded(2) }));
    expect(a.filter((id) => b.includes(id))).toEqual([]);
  });

  it('a later sync redraws only the dummies at or before its now + horizon; all stay in range', async () => {
    const H = constant('SEALED_HORIZON_MS');
    const first = await plan({ random: seeded(1) });
    const later = NOW + 5 * DAY;
    const next = await plan({ nowMs: later, random: seeded(2), keep: synced(UTC, first) });
    const stays = dummiesOf(first).filter((d) => Date.parse(d.deliverAt) > later + H);
    expect(stays.length).toBeGreaterThan(0);
    expect(stays.length).toBeLessThan(dummiesOf(first).length);
    const nextDummies = dummiesOf(next);
    for (const d of stays) expect(nextDummies).toContainEqual(d);
    expect(next).toHaveLength(16);
    for (const d of nextDummies) {
      const t = Date.parse(d.deliverAt);
      expect(t).toBeGreaterThan(later + H);
      expect(t).toBeLessThanOrEqual(later + 2 * H);
    }
  });

  it('a real item gone: one dummy added, every kept dummy unchanged', async () => {
    const first = await plan({ random: seeded(1) });
    // 21:20Z: pills 11-07 (21:15Z) is past; still within the first sync's dummies' range.
    const now = ms(2026, 11, 7, 21, 20);
    const next = await plan({ nowMs: now, random: seeded(2), keep: synced(UTC, first) });
    expect(realIds(next)).toHaveLength(EXPECTED_REAL.length - 1);
    expect(next).toHaveLength(16);
    const H = constant('SEALED_HORIZON_MS');
    const before = dummiesOf(first).filter((d) => Date.parse(d.deliverAt) > now + H);
    const after = dummiesOf(next);
    expect(after).toHaveLength(dummiesOf(first).length + 1);
    expect(before.length).toBeGreaterThan(0);
    for (const d of before) expect(after).toContainEqual(d);
  });

  it('more real items: dummies dropped to keep 16, the rest unchanged', async () => {
    const after = await plan({ nowMs: ms(2026, 11, 9, 12), random: seeded(1) });
    expect(realIds(after)).toEqual([]);
    const next = await plan({ random: seeded(2), keep: synced(UTC, after) });
    expect(next).toHaveLength(16);
    expect(realIds(next)).toEqual(EXPECTED_REAL);
    const kept = dummyIds(next);
    expect(kept).toHaveLength(16 - EXPECTED_REAL.length);
    const old = dummyIds(after);
    for (const id of kept) expect(old).toContain(id);
  });

  it('a keep from another zone is ignored: fresh dummies', async () => {
    const first = await plan({ random: seeded(1) });
    const next = await plan({ random: seeded(2), keep: synced('Asia/Tokyo', first) });
    expect(dummyIds(next).filter((id) => dummyIds(first).includes(id))).toEqual([]);
  });

  it('a kept dummy off the current slot grid is redrawn', async () => {
    const first = await plan({ random: seeded(1) });
    const slotted = { ...ON, 'reminders.layers.slot_minutes': 7 };
    const next = await plan({ settings: slotted, random: seeded(2), keep: synced(UTC, first) });
    for (const d of dummiesOf(next)) expect(Date.parse(d.deliverAt) % (7 * MIN)).toBe(0);
    const offGrid = dummiesOf(first).filter((d) => Date.parse(d.deliverAt) % (7 * MIN) !== 0);
    for (const d of offGrid) expect(dummyIds(next)).not.toContain(d.occurrenceId);
  });
});

describe('planSealedQueue: a slot-rounded item past its deliverAt (review C5, R2-C5a)', () => {
  const SLOT60 = { ...ON, 'reminders.layers.slot_minutes': 60 };
  // pills 11-07 reminds 21:15Z, delivered at 21:00Z.
  const PILLS = rid('pills', '2026-11-07T20:00');
  const AFTER = ms(2026, 11, 7, 21, 5);
  const BEFORE = ms(2026, 11, 7, 20, 55);
  const diffAt = (prev: unknown, next: Item[], zone: string, nowMs: number): Diff =>
    exported('diffSealedQueue')(prev, next, zone, nowMs) as Diff;
  const carried = (zone: string, items: Item[], prev: unknown, nowMs: number): unknown =>
    exported('syncedQueueOf')(zone, items, { prev, nowMs });

  it('a new reminder whose rounded deliverAt is already past is queued (never put before)', async () => {
    // Added at 21:05Z for 21:15Z: deliverAt 21:00Z is past, but nothing was ever put.
    const fresh = await plan({ settings: SLOT60, nowMs: AFTER });
    expect(realIds(fresh)).toContain(PILLS);
    const id = await oid(SECRET, PILLS);
    const pills = fresh.find((i) => i.occurrenceId === id);
    expect(pills?.deliverAt).toBe(iso(ms(2026, 11, 7, 21)));
    // A last sync that holds other items, not this one, queues it too.
    const other = await plan({ settings: SLOT60, nowMs: ms(2026, 11, 7, 22) });
    const later = await plan({ settings: SLOT60, nowMs: AFTER, keep: synced(UTC, other) });
    expect(realIds(later)).toContain(PILLS);
  });

  it('left out once now reaches its deliverAt only when the last sync put it at that deliverAt', async () => {
    const prev = synced(UTC, await plan({ settings: SLOT60, nowMs: BEFORE }));
    expect(realIds(await plan({ settings: SLOT60, nowMs: AFTER, keep: prev }))).not.toContain(
      PILLS,
    );
    const atSlot = ms(2026, 11, 7, 21);
    expect(realIds(await plan({ settings: SLOT60, nowMs: atSlot, keep: prev }))).not.toContain(
      PILLS,
    );
    // Before its deliverAt it stays in the plan.
    expect(realIds(await plan({ settings: SLOT60, nowMs: BEFORE, keep: prev }))).toContain(PILLS);
    // Kept at another deliverAt (it moved): queued again.
    const id = await oid(SECRET, PILLS);
    const moved = prev as { zone: string; items: Record<string, { deliverAt: string }> };
    const items = {
      ...moved.items,
      [id]: { ...moved.items[id], deliverAt: iso(ms(2026, 11, 7, 20)) },
    };
    const movedPrev = { ...moved, items };
    expect(realIds(await plan({ settings: SLOT60, nowMs: AFTER, keep: movedPrev }))).toContain(
      PILLS,
    );
    // Kept from another zone: ignored, queued.
    expect(
      realIds(
        await plan({ settings: SLOT60, nowMs: AFTER, keep: { ...moved, zone: 'Asia/Tokyo' } }),
      ),
    ).toContain(PILLS);
  });

  it('a kept one past its deliverAt is neither put nor deleted, even with stale content', async () => {
    const id = await oid(SECRET, PILLS);
    const prev = await plan({ settings: SLOT60, nowMs: BEFORE });
    expect(prev.map((i) => i.occurrenceId)).toContain(id);
    // A rename changes every real item's hash: the synced map below says "old content".
    const stale = synced(UTC, prev) as { zone: string; items: Record<string, { hash: string }> };
    for (const v of Object.values(stale.items)) v.hash = 'stale';
    const next = await plan({ settings: SLOT60, nowMs: AFTER, keep: stale });
    const delta = diffAt(stale, next, UTC, AFTER);
    expect(delta.kind).toBe('delta');
    if (delta.kind !== 'delta') return;
    expect(delta.put.map((i) => i.occurrenceId)).not.toContain(id);
    expect(delta.delete).not.toContain(id);
  });

  it('a gone item still ahead is deleted; one past its deliverAt is left alone', () => {
    const A = item('aaaaaaaaaaaaaaaaaaaaaa', iso(ms(2026, 11, 7, 21)), 'A');
    const B = item('bbbbbbbbbbbbbbbbbbbbbb', iso(ms(2026, 11, 8, 8)), 'B');
    const d = diffAt(synced(UTC, [A, B]), [], UTC, AFTER);
    expect(d).toEqual({ kind: 'delta', put: [], delete: [B.occurrenceId] });
  });

  it('the synced map carries a left-out item, so the sync after leaves it out too', async () => {
    const id = await oid(SECRET, PILLS);
    const first = await plan({ settings: SLOT60, nowMs: BEFORE });
    const prev = synced(UTC, first);
    const next = await plan({ settings: SLOT60, nowMs: AFTER, keep: prev });
    const map = carried(UTC, next, prev, AFTER) as { items: Record<string, unknown> };
    expect(Object.keys(map.items)).toContain(id);
    const third = ms(2026, 11, 7, 21, 10);
    const again = await plan({ settings: SLOT60, nowMs: third, keep: map });
    expect(realIds(again)).not.toContain(PILLS);
    expect(diffAt(map, again, UTC, third)).toEqual({ kind: 'delta', put: [], delete: [] });
  });

  it('the carry drops an entry past its deliverAt by more than the horizon, and another zone', () => {
    const H = constant('SEALED_HORIZON_MS');
    const old = item('aaaaaaaaaaaaaaaaaaaaaa', iso(AFTER - H - MIN), 'A');
    const recent = item('bbbbbbbbbbbbbbbbbbbbbb', iso(AFTER - MIN), 'B');
    const prev = synced(UTC, [old, recent]);
    const map = carried(UTC, [], prev, AFTER) as { items: Record<string, unknown> };
    expect(Object.keys(map.items)).toEqual([recent.occurrenceId]);
    const tokyo = carried('Asia/Tokyo', [], prev, AFTER) as { items: Record<string, unknown> };
    expect(Object.keys(tokyo.items)).toEqual([]);
  });

  it('on a replace a past item is put again (a rare double within one slot, never a miss)', async () => {
    const id = await oid(SECRET, PILLS);
    const next = await plan({ settings: SLOT60, nowMs: AFTER, keep: null });
    const replaced = diffAt(null, next, UTC, AFTER);
    expect(replaced.kind === 'replace' && replaced.items.map((i) => i.occurrenceId)).toContain(id);
  });
});

// ---------- 11. digest instants ----------

const digest = (opts: Obj): string[] => exported('digestInstants')(opts) as string[];
const DIGEST_ON = { 'reminders.layers.digest': true };

describe('digestInstants (call 11)', () => {
  it('off (default): no instants', () => {
    expect(digest({ nowMs: NOW, deviceZone: UTC, settings: {} })).toEqual([]);
    expect(
      digest({
        nowMs: NOW,
        deviceZone: UTC,
        settings: { 'reminders.layers.digest': false, 'reminders.digest_times': ['08:00'] },
      }),
    ).toEqual([]);
  });

  it('one 08:00 a day in UTC over (now, now + 14 days]: 14 instants', () => {
    const out = digest({
      nowMs: NOW,
      deviceZone: UTC,
      settings: { ...DIGEST_ON, 'reminders.digest_times': ['08:00'] },
    });
    expect(out).toEqual(Array.from({ length: 14 }, (_, i) => iso(ms(2026, 11, 8, 8) + i * DAY)));
  });

  it('an instant exactly at now is out; one exactly at now + horizon is in', () => {
    const now = ms(2026, 11, 7, 8);
    const out = digest({
      nowMs: now,
      deviceZone: UTC,
      settings: { ...DIGEST_ON, 'reminders.digest_times': ['08:00'] },
    });
    expect(out[0]).toBe(iso(ms(2026, 11, 8, 8)));
    expect(out[out.length - 1]).toBe(iso(ms(2026, 11, 21, 8)));
    expect(out).toHaveLength(14);
  });

  it('several times a day come out sorted, in the device zone (Kolkata, +05:30)', () => {
    const out = digest({
      nowMs: NOW,
      deviceZone: 'Asia/Kolkata',
      settings: { ...DIGEST_ON, 'reminders.digest_times': ['20:00', '08:00'] },
    });
    // NOW is 17:30 in Kolkata: 20:00 today (14:30Z) is next, then 08:00 tomorrow (02:30Z).
    expect(out.slice(0, 3)).toEqual([
      '2026-11-07T14:30:00.000Z',
      '2026-11-08T02:30:00.000Z',
      '2026-11-08T14:30:00.000Z',
    ]);
    expect(out).toEqual([...out].sort());
    expect(out).toHaveLength(28);
  });

  it('follows the DST change (New York, 2026-11-01): 08:00 EDT then 08:00 EST', () => {
    const out = digest({
      nowMs: ms(2026, 10, 30, 13),
      deviceZone: 'America/New_York',
      settings: { ...DIGEST_ON, 'reminders.digest_times': ['08:00'] },
    });
    expect(out.slice(0, 3)).toEqual([
      '2026-10-31T12:00:00.000Z', // EDT, -04:00
      '2026-11-01T13:00:00.000Z', // EST, -05:00
      '2026-11-02T13:00:00.000Z',
    ]);
  });

  it('ignores entries that are not HH:MM', () => {
    const out = digest({
      nowMs: NOW,
      deviceZone: UTC,
      settings: { ...DIGEST_ON, 'reminders.digest_times': ['08:00', '25:00', 'noon', 7] },
    });
    expect(out).toHaveLength(14);
  });
});

// ---------- 12. toICS sealedQueue (the remind_near cases; the golden is ics.golden.test.ts) ----------

describe('toICS sealedQueue: only what the sealed queue covers loses its VALARM (call 12)', () => {
  const ics = (items: { kind: string; id: string }[], sealedQueue?: boolean): string =>
    exported('toICS')(loaded, {
      trip: TRIP,
      nowMs: NOW,
      deviceZone: UTC,
      items,
      ...(sealedQueue === undefined ? {} : { sealedQueue }),
    }) as string;
  const alarms = (text: string): number => text.split('BEGIN:VALARM').length - 1;

  it('a time-and-location Task (deck) keeps its VALARM: the queue does not carry it', () => {
    expect(alarms(ics([{ kind: 'task', id: 'deck' }], true))).toBe(1);
  });

  it('a time-only Task (ferry, already past: any horizon) loses its VALARM', () => {
    expect(alarms(ics([{ kind: 'task', id: 'ferry' }]))).toBe(1);
    expect(alarms(ics([{ kind: 'task', id: 'ferry' }], true))).toBe(0);
  });

  it('sealedQueue false is the default export, alarms intact', () => {
    const items = [
      { kind: 'task', id: 'ferry' },
      { kind: 'task', id: 'deck' },
    ];
    expect(ics(items, false)).toBe(ics(items));
    expect(alarms(ics(items, false))).toBe(2);
  });
});
