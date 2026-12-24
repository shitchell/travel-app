/**
 * Chunk 49 (plan-v0.2 C28), the device half of the sealed queue and the content-free digest
 * (spec `.ai/reports/49-sealed-queue-spec.md` calls 4, 7, 8, 11, 13; DESIGN-v25 §14.1 "The sealed
 * queue", "Digest times").
 *
 * Contract this file pins:
 *
 * `packages/app/src/sealed-sync.ts` (new; no DOM, no `node:`, so the page and the service worker
 * both run it; every part injected):
 *
 *   SEALED_SECRET_KEY = 'sealedSecret'   // kv: the per-subscription opaque-id secret (call 4)
 *   syncSealedQueue(deps: {
 *     fetch: PushFetch;                    // every sender call goes through core's callPushSender
 *     kv: { get(key): Promise<unknown>; set(key, value): Promise<void> };
 *                                          // reads 'pushSub'; keeps the secret, the last-synced
 *                                          // map and the zone it last synced for
 *     joinPush(): Promise<{ senderUrl; vapidPublicKey; token } | null>;
 *     subscription(): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } } | null>;
 *                                          // the held subscription's toJSON()
 *     nowMs(): number;
 *     deviceZone(): string;
 *     load(): Promise<LoadOk | null>;
 *     settings(): Promise<Readonly<Record<string, unknown>>>;   // resolved, by full key
 *     homeTz?: string; builtinTasks?: Record<string, unknown>;
 *     random?: () => number;              // handed to planSealedQueue (dummy times and ids)
 *   }): Promise<{ ok: boolean }>          // never rejects
 *     - first sync (no last-synced map), a zone change, a subscription (pushSub) change: one
 *       queue replace (PUT v1/subscriptions/:sub/queue) with the whole plan;
 *     - else PUT v1/subscriptions/:sub/queue/:id per new or changed item, DELETE per gone id,
 *       nothing when nothing changed;
 *     - sealed layer turned off after a sync: one replace with `items: []`;
 *     - a zone change also re-posts v1/subscribe with `digest` = core's digestInstants in the new
 *       zone;
 *     - every item encrypted (core's encryptPushMessage, padTo SEALED_PAD_TO) to the
 *       subscription's keys; ids are core's sealedOccurrenceId under the kv secret;
 *     - the last-synced map and zone are written to kv only after the sender accepted the calls.
 *
 * `platform.ts` `registerSubscription(parts, push, sub)`: `parts` gains an optional
 *   `schedule: { nowMs(): number; deviceZone(): string; settings(): Promise<Record<string, unknown>> }`;
 *   with it the POST's `digest` is `digestInstants({nowMs, deviceZone, settings})` (so `[]` with
 *   the digest layer off); without it `[]` as before.
 *
 * `view.ts` `deviceZone()`: the test bridge's zone override (`@trip/test-bridge`
 *   `setZoneOverride(scope, zone | null)`, read with `zoneOverride(scope)`) on `globalThis` when
 *   set, else `Intl`'s zone (call 13).
 *
 * The data is the synthetic reminders fixture of core's `sealed-queue.test.ts`.
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEALED_PAD_TO, decodePushMessage, digestInstants, load, memorySource } from '@trip/core';
import type { LoadOk } from '@trip/core';
import * as bridge from '@trip/test-bridge';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { registerSubscription } from './platform.js';
import { deviceZone } from './view.js';

type Obj = Record<string, unknown>;

// ---------- the module under test, loaded lazily so each describe fails on its own ----------

interface SyncDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  joinPush(): Promise<{ senderUrl: string; vapidPublicKey: string; token: string } | null>;
  subscription(): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } } | null>;
  nowMs(): number;
  deviceZone(): string;
  load(): Promise<LoadOk | null>;
  settings(): Promise<Readonly<Obj>>;
  random?: () => number;
  /** Runs one whole sync under a lock (the page's and the worker's runs one at a time). */
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
}

const MODULE = './sealed-sync.js';
async function sealedSync(): Promise<Obj> {
  try {
    return (await import(/* @vite-ignore */ MODULE)) as Obj;
  } catch {
    throw new Error('packages/app/src/sealed-sync.ts does not exist yet');
  }
}
async function syncSealedQueue(deps: SyncDeps): Promise<{ ok: boolean }> {
  const fn = (await sealedSync())['syncSealedQueue'];
  if (typeof fn !== 'function') throw new Error('sealed-sync.ts does not export syncSealedQueue');
  return (fn as (d: SyncDeps) => Promise<{ ok: boolean }>)(deps);
}

// ---------- the fixture (as core's sealed-queue.test.ts) ----------

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Obj;

const TRIP = '2026-11-harbor-visit';
const NOW = Date.UTC(2026, 10, 7, 12);
const rid = (task: string, occurrence: string): string => `${TRIP}.${task}.${occurrence}`;
const PILLS_8 = rid('pills', '2026-11-08T20:00');
const PILLS_7 = rid('pills', '2026-11-07T20:00');
const STRETCH_8 = rid('stretch', '2026-11-08T09:00');
const REAL = [PILLS_7, PILLS_8, STRETCH_8].sort();
const TITLES = ['Take pills', 'Take pills late', 'Stretch'];

function tasks(pills8: Obj = {}): Obj[] {
  return [
    { id: 'ferry', text: 'Confirm ferry tickets', due: '2026-11-06T14:00' },
    {
      id: 'pills',
      text: 'Take pills',
      repeat: 'FREQ=DAILY;BYHOUR=20',
      overrides: {
        '2026-11-06T20:00': { skip: true },
        '2026-11-07T20:00': { at: '2026-11-07T21:30', text: 'Take pills late' },
        ...pills8,
      },
    },
    { id: 'stretch', text: 'Stretch', repeat: 'FREQ=DAILY;BYHOUR=9' },
    { id: 'sim', text: 'Buy a SIM', remind_near: { location: 'example.market' } },
  ];
}

async function fixtureLoad(opts: { pills8?: Obj; tickPills8?: boolean } = {}): Promise<LoadOk> {
  const ticks: Obj = {
    task: {
      stretch: { _: { '2026-11-07T09:00': { done: true } } },
      ...(opts.tickPills8 === true ? { pills: { _: { '2026-11-08T20:00': { done: true } } } } : {}),
    },
  };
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
  };
  const user = {
    [`trips/${TRIP}.json`]: {
      $schema: 'urn:trip:schema:trips',
      [TRIP]: {
        name: 'Harbor visit',
        start: '2026-11-06',
        end: '2026-11-08',
        legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-08' }],
        tasks: tasks(opts.pills8),
      },
    },
    'state/ticks.json': { $schema: 'urn:trip:schema:ticks', [TRIP]: ticks },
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

let base: LoadOk;
let moved: LoadOk;
let ticked: LoadOk;
beforeAll(async () => {
  base = await fixtureLoad();
  moved = await fixtureLoad({ pills8: { '2026-11-08T20:00': { at: '2026-11-08T22:00' } } });
  ticked = await fixtureLoad({ tickPills8: true });
});

// ---------- the fake sender and device ----------

const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const SENDER = 'https://push.example.org';
const TOKEN = b64u(32);
const SUB_A = crypto.createHash('sha256').update('device-a').digest('base64url');
const SUB_B = crypto.createHash('sha256').update('device-b').digest('base64url');

interface Seen {
  method: string;
  path: string;
  raw: string;
  body: unknown;
}
type Route = 'subscribe' | 'replace' | 'put' | 'delete' | 'other';
function routeOf(s: Seen): Route {
  if (s.method === 'POST' && s.path === '/v1/subscribe') return 'subscribe';
  if (/^\/v1\/subscriptions\/[^/]+\/queue$/.test(s.path) && s.method === 'PUT') return 'replace';
  if (/^\/v1\/subscriptions\/[^/]+\/queue\/[^/]+$/.test(s.path)) {
    if (s.method === 'PUT') return 'put';
    if (s.method === 'DELETE') return 'delete';
  }
  return 'other';
}
const lastSegment = (s: Seen): string => s.path.split('/').pop() ?? '';

interface Device {
  deps: SyncDeps;
  seen: Seen[];
  kv: Map<string, unknown>;
  /** The sender's queue as the calls left it: opaque id -> {deliverAt, ciphertext}. */
  queue: Map<string, { deliverAt: string; ciphertext: string }>;
  /** Decrypts a ciphertext the device sent, with the subscription's private key. */
  open(ciphertext: string): string;
  set(over: Partial<State>): void;
  /** Makes the sender answer every call with this status (null: normal). */
  failWith(status: number | 'throw' | null): void;
}
interface State {
  zone: string;
  settings: Obj;
  data: LoadOk;
  nowMs: number;
}

const ON: Obj = { 'reminders.layers.sealed': true };

function device(initial: Partial<State> = {}): Device {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const subJson = {
    endpoint: `https://push.example.net/send/${b64u(8)}`,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: auth.toString('base64url') },
  };
  const state: State = { zone: 'UTC', settings: ON, data: base, nowMs: NOW, ...initial };
  const seen: Seen[] = [];
  const kv = new Map<string, unknown>([
    ['notifications', true],
    ['pushSub', SUB_A],
  ]);
  const queue = new Map<string, { deliverAt: string; ciphertext: string }>();
  let fail: number | 'throw' | null = null;
  const apply = (s: Seen): void => {
    const r = routeOf(s);
    if (r === 'replace') {
      queue.clear();
      for (const i of (
        s.body as { items: { occurrenceId: string; deliverAt: string; ciphertext: string }[] }
      ).items)
        queue.set(i.occurrenceId, { deliverAt: i.deliverAt, ciphertext: i.ciphertext });
    } else if (r === 'put') {
      queue.set(lastSegment(s), s.body as { deliverAt: string; ciphertext: string });
    } else if (r === 'delete') {
      queue.delete(lastSegment(s));
    }
  };
  return {
    seen,
    kv,
    queue,
    open: (ciphertext) => decrypt(Buffer.from(ciphertext, 'base64url'), ua, auth),
    set: (over) => Object.assign(state, over),
    failWith: (status) => {
      fail = status;
    },
    deps: {
      fetch: async (url, init) => {
        await Promise.resolve();
        const raw = typeof init?.body === 'string' ? init.body : '';
        const s: Seen = {
          method: (init?.method ?? 'GET').toUpperCase(),
          path: new URL(url).pathname,
          raw: `${url} ${raw}`,
          body: raw === '' ? undefined : (JSON.parse(raw) as unknown),
        };
        seen.push(s);
        if (fail === 'throw') throw new TypeError('Failed to fetch');
        if (fail !== null) return new Response('{}', { status: fail });
        apply(s);
        if (routeOf(s) === 'subscribe') {
          return new Response(JSON.stringify({ sub: kv.get('pushSub') }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(null, { status: 204 });
      },
      kv: {
        get: (key) => Promise.resolve(kv.get(key)),
        set: (key, value) => {
          kv.set(key, structuredClone(value));
          return Promise.resolve();
        },
      },
      joinPush: () =>
        Promise.resolve({ senderUrl: SENDER, vapidPublicKey: b64u(65), token: TOKEN }),
      subscription: () => Promise.resolve(subJson),
      nowMs: () => state.nowMs,
      deviceZone: () => state.zone,
      load: () => Promise.resolve(state.data),
      settings: () => Promise.resolve(state.settings),
      random: () => 0.25,
    },
  };
}

const hmac = (k: Buffer, d: Buffer): Buffer => crypto.createHmac('sha256', k).update(d).digest();
/** RFC 8291 decrypt (aes128gcm, one record), as `reminders.cli.test.ts`. */
function decrypt(body: Buffer, ua: crypto.ECDH, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLength = body[20] ?? 0;
  const asPub = body.subarray(21, 21 + idLength);
  const ct = body.subarray(21 + idLength);
  const info = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    ua.getPublicKey(),
    asPub,
    Buffer.from([1]),
  ]);
  const prk = hmac(salt, hmac(hmac(auth, ua.computeSecret(asPub)), info));
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const dec = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  dec.setAuthTag(ct.subarray(ct.length - 16));
  const rec = Buffer.concat([dec.update(ct.subarray(0, ct.length - 16)), dec.final()]);
  let end = rec.length - 1;
  while (end >= 0 && rec[end] === 0) end--;
  if (rec[end] !== 2) throw new Error('no last-record delimiter');
  return rec.subarray(0, end).toString();
}

interface Sealed {
  kind: 'sealed';
  id: string;
  title: string;
  at: string;
  zone: string;
}
/** The queue at the sender, decrypted: real reminders by DueReminder.id, and the dummy count. */
function readQueue(d: Device): {
  real: Map<string, { opaque: string; msg: Sealed }>;
  dummies: number;
} {
  const real = new Map<string, { opaque: string; msg: Sealed }>();
  let dummies = 0;
  for (const [opaque, item] of d.queue) {
    const msg = decodePushMessage(d.open(item.ciphertext));
    if (msg?.kind === 'sealed') real.set(msg.id, { opaque, msg: msg });
    else if (msg?.kind === 'dummy') dummies += 1;
    else throw new Error('a queued item decrypts to neither sealed nor dummy');
  }
  return { real, dummies };
}
const queueCalls = (seen: Seen[]): Seen[] =>
  seen.filter((s) => ['replace', 'put', 'delete'].includes(routeOf(s)));
const routes = (seen: Seen[]): Route[] => seen.map(routeOf);

/** A device that has done its first sync; its record of calls cleared. */
async function synced(initial: Partial<State> = {}): Promise<Device> {
  const d = device(initial);
  const res = await syncSealedQueue(d.deps);
  expect(res.ok).toBe(true);
  d.seen.length = 0;
  return d;
}

// ---------- call 7: put / delete / replace ----------

describe('syncSealedQueue: the first sync replaces the queue (call 7)', () => {
  it('sends exactly one queue call, a replace to v1/subscriptions/<pushSub>/queue', async () => {
    const d = device();
    const res = await syncSealedQueue(d.deps);
    expect(res.ok).toBe(true);
    const q = queueCalls(d.seen);
    expect(routes(q)).toEqual(['replace']);
    expect(q[0]?.path).toBe(`/v1/subscriptions/${SUB_A}/queue`);
  });

  it("sends the join code's token as Bearer (through core's client)", async () => {
    const d = device();
    let auth: string | null = null;
    const inner = d.deps.fetch;
    d.deps.fetch = (url, init) => {
      auth = new Headers(init?.headers).get('authorization');
      return inner(url, init);
    };
    await syncSealedQueue(d.deps);
    expect(auth).toBe(`Bearer ${TOKEN}`);
  });

  it('the replaced queue holds the three due reminders plus dummies to 16 items', async () => {
    const d = device();
    await syncSealedQueue(d.deps);
    const { real, dummies } = readQueue(d);
    expect([...real.keys()].sort()).toEqual(REAL);
    expect(real.size + dummies).toBe(16);
  });

  it('each real item decrypts to its title and the zone it was computed in', async () => {
    const d = device();
    await syncSealedQueue(d.deps);
    const { real } = readQueue(d);
    expect(real.get(STRETCH_8)?.msg.title).toBe('Stretch');
    expect(real.get(PILLS_7)?.msg.title).toBe('Take pills late');
    for (const { msg } of real.values()) expect(msg.zone).toBe('UTC');
  });
});

describe('syncSealedQueue: later syncs send only the delta (call 7)', () => {
  it('nothing changed: sends nothing', async () => {
    const d = await synced();
    const res = await syncSealedQueue(d.deps);
    expect(res.ok).toBe(true);
    expect(d.seen).toEqual([]);
  });

  // Review PS2: a real random source (a new draw every run) must not make every paint churn the
  // dummies; the fixed `random` of `device()` would hide that.
  const dummyIdsOf = (d: Device): string[] =>
    [...d.queue]
      .filter(([, i]) => decodePushMessage(d.open(i.ciphertext))?.kind === 'dummy')
      .map(([id]) => id)
      .sort();

  it('nothing changed, with the CSPRNG: the second sync sends no queue call at all', async () => {
    const d = device();
    delete d.deps.random;
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    d.seen.length = 0;
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    expect(queueCalls(d.seen)).toEqual([]);
    expect(d.seen).toEqual([]);
  });

  it('a ticked reminder, with the CSPRNG: still 16 items, every untouched dummy keeps its id', async () => {
    const d = device();
    delete d.deps.random;
    await syncSealedQueue(d.deps);
    const before = dummyIdsOf(d);
    d.seen.length = 0;
    d.set({ data: ticked });
    await syncSealedQueue(d.deps);
    const { real, dummies } = readQueue(d);
    expect(real.size + dummies).toBe(16);
    const after = dummyIdsOf(d);
    expect(after).toHaveLength(before.length + 1);
    for (const id of before) expect(after).toContain(id);
    expect(routes(queueCalls(d.seen)).sort()).toEqual(['delete', 'put']);
  });

  it('one reminder moved: one PUT of that reminder, nothing else', async () => {
    const d = await synced();
    const before = readQueue(d).real.get(PILLS_8)?.opaque;
    d.set({ data: moved });
    await syncSealedQueue(d.deps);
    expect(routes(d.seen)).toEqual(['put']);
    expect(lastSegment(d.seen[0] as Seen)).toBe(before);
    const after = readQueue(d).real.get(PILLS_8);
    expect(after?.opaque).toBe(before);
    expect(after?.msg.at).toBe('2026-11-08T21:45:00.000Z');
  });

  it("a ticked reminder: one DELETE, of that reminder's opaque id; no replace", async () => {
    const d = await synced();
    const gone = readQueue(d).real.get(PILLS_8)?.opaque;
    d.set({ data: ticked });
    await syncSealedQueue(d.deps);
    const deletes = d.seen.filter((s) => routeOf(s) === 'delete');
    expect(deletes.map(lastSegment)).toEqual([gone]);
    expect(routes(d.seen)).not.toContain('replace');
  });

  it('a ticked reminder: whatever else is PUT is a dummy, and the queue stays 16 items', async () => {
    const d = await synced();
    d.set({ data: ticked });
    await syncSealedQueue(d.deps);
    for (const s of d.seen.filter((x) => routeOf(x) === 'put')) {
      const body = s.body as { ciphertext: string };
      expect(decodePushMessage(d.open(body.ciphertext))).toEqual({ kind: 'dummy' });
    }
    const { real, dummies } = readQueue(d);
    expect([...real.keys()].sort()).toEqual([PILLS_7, STRETCH_8].sort());
    expect(real.size + dummies).toBe(16);
  });

  it('the sealed layer turned off: one replace with items []', async () => {
    const d = await synced();
    d.set({ settings: { 'reminders.layers.sealed': false } });
    await syncSealedQueue(d.deps);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
    expect(d.seen.find((s) => routeOf(s) === 'replace')?.body).toEqual({ items: [] });
    expect(d.queue.size).toBe(0);
  });

  it('a subscription change (kv pushSub): the old sub emptied, then one replace to the new sub', async () => {
    const d = await synced();
    d.kv.set('pushSub', SUB_B);
    await syncSealedQueue(d.deps);
    const q = queueCalls(d.seen);
    expect(routes(q)).toEqual(['replace', 'replace']);
    expect(q[0]?.path).toBe(`/v1/subscriptions/${SUB_A}/queue`);
    expect(q[0]?.body).toEqual({ items: [] });
    expect(q[1]?.path).toBe(`/v1/subscriptions/${SUB_B}/queue`);
    expect((q[1]?.body as { items: unknown[] }).items).toHaveLength(16);
  });

  it("a subscription change: emptying the old sub's queue failing doesn't stop the new sub's sync", async () => {
    const d = await synced();
    d.kv.set('pushSub', SUB_B);
    const send = d.deps.fetch;
    d.deps.fetch = async (url, init) => {
      if (new URL(url).pathname.includes(`/${SUB_A}/`)) throw new TypeError('Failed to fetch');
      return send(url, init);
    };
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    const q = queueCalls(d.seen);
    expect(q.at(-1)?.path).toBe(`/v1/subscriptions/${SUB_B}/queue`);
    expect((d.kv.get('sealedSync') as { sub: string }).sub).toBe(SUB_B);
  });

  it('a subscription change with no queue synced (sealed off): nothing sent to the old sub', async () => {
    const d = await synced({ settings: { 'reminders.layers.digest': true } });
    d.kv.set('pushSub', SUB_B);
    await syncSealedQueue(d.deps);
    expect(d.seen.some((s) => s.path.includes(`/${SUB_A}/`))).toBe(false);
  });
});

// ---------- call 8: the zone change ----------

describe('syncSealedQueue: a zone change (call 8)', () => {
  it('replaces the whole queue: one queue call, a replace', async () => {
    const d = await synced();
    d.set({ zone: 'Asia/Tokyo' });
    await syncSealedQueue(d.deps);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
  });

  it('the replaced items carry the new zone', async () => {
    const d = await synced();
    d.set({ zone: 'Asia/Tokyo' });
    await syncSealedQueue(d.deps);
    const { real } = readQueue(d);
    expect(real.size).toBeGreaterThan(0);
    for (const { msg } of real.values()) expect(msg.zone).toBe('Asia/Tokyo');
  });

  it('re-posts v1/subscribe with the digest instants of the new zone', async () => {
    const settings = { ...ON, 'reminders.layers.digest': true };
    const d = await synced({ settings });
    d.set({ zone: 'Asia/Tokyo' });
    await syncSealedQueue(d.deps);
    const posts = d.seen.filter((s) => routeOf(s) === 'subscribe');
    expect(posts).toHaveLength(1);
    const body = posts[0]?.body as { subscription: { endpoint: string }; digest: string[] };
    const want = digestInstants({ nowMs: NOW, deviceZone: 'Asia/Tokyo', settings });
    expect(want.length).toBeGreaterThan(0);
    expect(body.digest).toEqual(want);
    expect(body.digest).not.toEqual(digestInstants({ nowMs: NOW, deviceZone: 'UTC', settings }));
    expect(body.subscription.endpoint).toBe((await d.deps.subscription())?.endpoint);
  });

  it('with only the digest layer on, a zone change still re-posts the digest', async () => {
    const settings = { 'reminders.layers.digest': true };
    const d = await synced({ settings });
    d.set({ zone: 'America/New_York' });
    await syncSealedQueue(d.deps);
    const post = d.seen.find((s) => routeOf(s) === 'subscribe');
    expect((post?.body as { digest?: unknown } | undefined)?.digest).toEqual(
      digestInstants({ nowMs: NOW, deviceZone: 'America/New_York', settings }),
    );
  });

  it('once synced in the new zone, the next sync sends nothing', async () => {
    const d = await synced();
    d.set({ zone: 'Asia/Tokyo' });
    await syncSealedQueue(d.deps);
    d.seen.length = 0;
    await syncSealedQueue(d.deps);
    expect(d.seen).toEqual([]);
  });
});

// ---------- after success only ----------

describe('syncSealedQueue: kv is written after success only (call 7)', () => {
  it.each([
    ['a 400', 400],
    ['a 409', 409],
    ['a 401', 401],
  ] as const)('a delta refused (%s): resolves ok false, kv unchanged', async (_what, status) => {
    const d = await synced();
    const snapshot = structuredClone(new Map(d.kv));
    d.set({ data: moved });
    d.failWith(status);
    const res = await syncSealedQueue(d.deps);
    expect(res.ok).toBe(false);
    expect(new Map(d.kv)).toEqual(snapshot);
  });

  // Review C2: a thrown fetch may have reached the sender (applied, the reply lost), so it is not
  // a definite refusal: the record is left unsettled (was: kv unchanged), and the next run
  // replaces.
  it('a delta whose call may have landed (an unreachable sender): ok false, the record unsettled, the next sync replaces', async () => {
    const d = await synced();
    const secret = d.kv.get('sealedSecret');
    d.set({ data: moved });
    d.failWith('throw');
    expect((await syncSealedQueue(d.deps)).ok).toBe(false);
    expect((d.kv.get('sealedSync') as { unsettled?: boolean }).unsettled).toBe(true);
    expect(d.kv.get('sealedSecret')).toBe(secret);
    d.failWith(null);
    d.seen.length = 0;
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
  });

  it('a failed first replace: the next sync replaces again', async () => {
    const d = device();
    d.failWith(503);
    expect((await syncSealedQueue(d.deps)).ok).toBe(false);
    d.failWith(null);
    d.seen.length = 0;
    await syncSealedQueue(d.deps);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
  });

  it('a failed zone-change replace: the next sync replaces again (the zone was not stored)', async () => {
    const d = await synced();
    d.set({ zone: 'Asia/Tokyo' });
    d.failWith(500);
    await syncSealedQueue(d.deps);
    d.failWith(null);
    d.seen.length = 0;
    await syncSealedQueue(d.deps);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
  });

  // Review R2-C2a: a 5xx (a gateway's 502/503/504 above all) may come after the write landed.
  it.each([500, 502, 503, 504])(
    'a delta answered %i: ok false, the record unsettled, the next sync replaces',
    async (status) => {
      const d = await synced();
      d.set({ data: moved });
      d.failWith(status);
      expect((await syncSealedQueue(d.deps)).ok).toBe(false);
      expect((d.kv.get('sealedSync') as { unsettled?: boolean }).unsettled).toBe(true);
      d.failWith(null);
      d.seen.length = 0;
      expect((await syncSealedQueue(d.deps)).ok).toBe(true);
      expect(routes(queueCalls(d.seen))).toEqual(['replace']);
    },
  );

  it('a failed delta (refused, 4xx): the next sync sends the same change again', async () => {
    const d = await synced();
    d.set({ data: moved });
    d.failWith(409);
    await syncSealedQueue(d.deps);
    d.failWith(null);
    d.seen.length = 0;
    await syncSealedQueue(d.deps);
    expect(routes(d.seen)).toEqual(['put']);
  });
});

describe('syncSealedQueue: a part-landed or cut-off run is replaced whole (unsettled)', () => {
  it('a delta refused after a call landed: the record is unsettled, the next sync replaces', async () => {
    const d = await synced();
    d.set({ data: ticked });
    const send = d.deps.fetch;
    let queueCallsSoFar = 0;
    d.deps.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (/\/queue(\/|$)/.test(path) && ++queueCallsSoFar === 2) {
        return new Response('{}', { status: 500 });
      }
      return send(url, init);
    };
    expect((await syncSealedQueue(d.deps)).ok).toBe(false);
    expect(queueCallsSoFar).toBeGreaterThanOrEqual(2);
    expect((d.kv.get('sealedSync') as { unsettled?: boolean }).unsettled).toBe(true);
    d.deps.fetch = send;
    d.seen.length = 0;
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
    const { real, dummies } = readQueue(d);
    expect([...real.keys()].sort()).toEqual([PILLS_7, STRETCH_8].sort());
    expect(real.size + dummies).toBe(16);
    expect((d.kv.get('sealedSync') as { unsettled?: boolean }).unsettled).toBeUndefined();
  });

  it('a stored record marked unsettled (a run cut off mid-sync): the next sync replaces', async () => {
    const d = await synced();
    d.kv.set('sealedSync', { ...(d.kv.get('sealedSync') as object), unsettled: true });
    await syncSealedQueue(d.deps);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
  });
});

describe('syncSealedQueue: nothing to sync to', () => {
  it.each([
    ['no join code push block', (d: Device) => (d.deps.joinPush = () => Promise.resolve(null))],
    ['no subscription', (d: Device) => (d.deps.subscription = () => Promise.resolve(null))],
    ['no pushSub in kv', (d: Device) => d.kv.delete('pushSub')],
  ])('%s: sends nothing and resolves', async (_what, strip) => {
    const d = device();
    strip(d);
    await expect(syncSealedQueue(d.deps)).resolves.toBeDefined();
    expect(d.seen).toEqual([]);
  });
});

// ---------- call 4, 14: what the sender sees ----------

describe('syncSealedQueue: the sender sees ciphertext only (calls 4, 5)', () => {
  /** Every request of a first sync, a move, a tick and a zone change, as sent (URL and body). */
  async function everything(): Promise<Device> {
    const d = device({ settings: { ...ON, 'reminders.layers.digest': true } });
    await syncSealedQueue(d.deps);
    d.set({ data: moved });
    await syncSealedQueue(d.deps);
    d.set({ data: ticked });
    await syncSealedQueue(d.deps);
    d.set({ zone: 'Asia/Tokyo' });
    await syncSealedQueue(d.deps);
    return d;
  }

  it('no URL or body carries a DueReminder.id, the trip id, a Task id or a title', async () => {
    const d = await everything();
    expect(d.seen.length).toBeGreaterThan(0);
    const all = d.seen.map((s) => s.raw).join('\n');
    for (const leak of [...REAL, TRIP, 'harbor', 'pills', 'stretch', ...TITLES, 'Harbor visit'])
      expect(all).not.toContain(leak);
  });

  it('every queued id is 22 base64url characters', async () => {
    const d = await everything();
    for (const id of d.queue.keys()) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('every queue body is exactly {deliverAt, ciphertext} (replace items add occurrenceId)', async () => {
    const d = await everything();
    for (const s of d.seen) {
      if (routeOf(s) === 'put')
        expect(Object.keys(s.body as Obj).sort()).toEqual(['ciphertext', 'deliverAt']);
      if (routeOf(s) === 'replace') {
        for (const i of (s.body as { items: Obj[] }).items)
          expect(Object.keys(i).sort()).toEqual(['ciphertext', 'deliverAt', 'occurrenceId']);
      }
    }
  });

  it('every ciphertext, real or dummy, is one size (padTo SEALED_PAD_TO)', async () => {
    const d = await everything();
    const sizes = new Set(
      [...d.queue.values()].map((i) => Buffer.from(i.ciphertext, 'base64url').length),
    );
    expect(sizes).toEqual(new Set([21 + 65 + SEALED_PAD_TO + 16]));
  });
});

describe('syncSealedQueue: the opaque-id secret (call 4)', () => {
  it('is created on the first sync and kept in kv under SEALED_SECRET_KEY', async () => {
    const mod = await sealedSync();
    expect(mod['SEALED_SECRET_KEY']).toBe('sealedSecret');
    const d = device();
    expect(d.kv.has('sealedSecret')).toBe(false);
    await syncSealedQueue(d.deps);
    expect(d.kv.get('sealedSecret')).toBeDefined();
  });

  it('is kept across syncs: the same value, and the same opaque id for the same reminder', async () => {
    const d = device();
    await syncSealedQueue(d.deps);
    const secret = structuredClone(d.kv.get('sealedSecret'));
    const id = readQueue(d).real.get(STRETCH_8)?.opaque;
    d.set({ zone: 'Asia/Tokyo' });
    await syncSealedQueue(d.deps);
    expect(d.kv.get('sealedSecret')).toEqual(secret);
    expect(readQueue(d).real.get(STRETCH_8)?.opaque).toBe(id);
  });

  it('is random per device: two devices give the same reminder different opaque ids', async () => {
    const a = device();
    const b = device();
    await syncSealedQueue(a.deps);
    await syncSealedQueue(b.deps);
    const idA = readQueue(a).real.get(STRETCH_8)?.opaque;
    expect(idA).toBeDefined();
    expect(readQueue(b).real.get(STRETCH_8)?.opaque).not.toBe(idA);
  });
});

// ---------- call 11: the digest posted on subscribe ----------

describe('registerSubscription posts the digest schedule (call 11)', () => {
  function parts(settings: Obj | undefined): {
    fetch: SyncDeps['fetch'];
    kv: SyncDeps['kv'];
    schedule?: { nowMs(): number; deviceZone(): string; settings(): Promise<Obj> };
    posted: unknown[];
  } {
    const posted: unknown[] = [];
    return {
      posted,
      fetch: (_url, init) => {
        posted.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as unknown);
        return Promise.resolve(
          new Response(JSON.stringify({ sub: SUB_A }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
      kv: { get: () => Promise.resolve(undefined), set: () => Promise.resolve() },
      ...(settings === undefined
        ? {}
        : {
            schedule: {
              nowMs: () => NOW,
              deviceZone: () => 'Asia/Tokyo',
              settings: () => Promise.resolve(settings),
            },
          }),
    };
  }
  const sub = () => {
    const ua = crypto.createECDH('prime256v1');
    ua.generateKeys();
    const json = {
      endpoint: `https://push.example.net/send/${b64u(8)}`,
      keys: { p256dh: ua.getPublicKey('base64url'), auth: b64u(16) },
    };
    return {
      endpoint: json.endpoint,
      toJSON: () => json,
      unsubscribe: () => Promise.resolve(true),
    };
  };
  const PUSH = { senderUrl: SENDER, vapidPublicKey: b64u(65), token: TOKEN };
  const digestOf = (p: { posted: unknown[] }): unknown =>
    (p.posted[0] as { digest?: unknown } | undefined)?.digest;

  it('digest layer on: posts digestInstants in the device zone', async () => {
    const settings = {
      'reminders.layers.digest': true,
      'reminders.digest_times': ['08:00', '18:30'],
    };
    const p = parts(settings);
    await registerSubscription(p, PUSH, sub());
    const want = digestInstants({ nowMs: NOW, deviceZone: 'Asia/Tokyo', settings });
    expect(want.length).toBeGreaterThan(0);
    expect(digestOf(p)).toEqual(want);
  });

  it('digest layer off: posts digest []', async () => {
    const p = parts({ 'reminders.layers.digest': false });
    await registerSubscription(p, PUSH, sub());
    expect(digestOf(p)).toEqual([]);
  });

  it('no schedule given: posts digest [] (as before)', async () => {
    const p = parts(undefined);
    await registerSubscription(p, PUSH, sub());
    expect(digestOf(p)).toEqual([]);
  });
});

// ---------- call 13: the app's zone seam ----------

describe("view.ts deviceZone() honours the test bridge's zone override (call 13)", () => {
  type SetZone = (scope: object, zone: string | null) => void;
  const setZoneOverride = (zone: string | null): void => {
    const fn = (bridge as unknown as Obj)['setZoneOverride'];
    if (typeof fn !== 'function')
      throw new Error('@trip/test-bridge does not export setZoneOverride');
    (fn as SetZone)(globalThis, zone);
  };
  afterEach(() => {
    const fn = (bridge as unknown as Obj)['setZoneOverride'];
    if (typeof fn === 'function') (fn as SetZone)(globalThis, null);
  });

  it('returns the override while one is set', () => {
    setZoneOverride('Pacific/Chatham');
    expect(deviceZone()).toBe('Pacific/Chatham');
  });

  it("returns Intl's zone once the override is cleared", () => {
    setZoneOverride('Pacific/Chatham');
    setZoneOverride(null);
    expect(deviceZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('syncSealedQueue: the replace option (the service worker, calls 3, 9)', () => {
  it('sends the whole queue as one replace though nothing changed since the last sync', async () => {
    const d = await synced();
    const fn = (await sealedSync())['syncSealedQueue'] as (
      deps: SyncDeps,
      opts?: { replace?: boolean },
    ) => Promise<{ ok: boolean }>;
    const res = await fn(d.deps, { replace: true });
    expect(res.ok).toBe(true);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
    expect(readQueue(d).real.size).toBe(REAL.length);
  });
});

// ---------- review C1: one sync at a time, across the page and the service worker ----------

/** A lock as navigator.locks gives one name: each run waits for the one before. */
function mutex(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  };
}

describe('syncSealedQueue: runs under the injected lock (review C1)', () => {
  it('two first syncs at once: one replace; the record, secret and sender queue agree', async () => {
    const d = device();
    d.deps.lock = mutex();
    const [a, b] = await Promise.all([syncSealedQueue(d.deps), syncSealedQueue(d.deps)]);
    expect(a.ok && b.ok).toBe(true);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
    const rec = d.kv.get('sealedSync') as { queue: { items: Record<string, unknown> } };
    expect(Object.keys(rec.queue.items).sort()).toEqual([...d.queue.keys()].sort());
  });

  it('a delta and a replace at once: the sender ends with exactly the recorded queue', async () => {
    const d = await synced();
    d.deps.lock = mutex();
    d.set({ data: ticked });
    const fn = (await sealedSync())['syncSealedQueue'] as (
      deps: SyncDeps,
      opts?: { replace?: boolean },
    ) => Promise<{ ok: boolean }>;
    await Promise.all([fn(d.deps), fn(d.deps, { replace: true })]);
    const rec = d.kv.get('sealedSync') as { queue: { items: Record<string, unknown> } };
    expect(Object.keys(rec.queue.items).sort()).toEqual([...d.queue.keys()].sort());
    expect(d.queue.size).toBe(16);
  });
});

describe('sealedLock: navigator.locks when there, else unlocked (review C1)', () => {
  type SealedLock = (locks: unknown) => <T>(work: () => Promise<T>) => Promise<T>;
  it('requests SEALED_SYNC_LOCK and runs the work inside it', async () => {
    const mod = await sealedSync();
    const names: string[] = [];
    const locks = {
      request: <T>(name: string, cb: () => Promise<T>): Promise<T> => {
        names.push(name);
        return cb();
      },
    };
    const res = await (mod['sealedLock'] as SealedLock)(locks)(() => Promise.resolve(7));
    expect(res).toBe(7);
    expect(names).toEqual([mod['SEALED_SYNC_LOCK']]);
    expect(typeof mod['SEALED_SYNC_LOCK']).toBe('string');
  });

  it('with no lock manager, runs the work as is', async () => {
    const mod = await sealedSync();
    expect(await (mod['sealedLock'] as SealedLock)(undefined)(() => Promise.resolve('x'))).toBe(
      'x',
    );
  });
});

// ---------- review PS3: notifications turned off clear the sender's queue and digest ----------

describe('clearSealedQueue: empties the queue and the digest at the sender (review PS3)', () => {
  type Clear = (deps: SyncDeps) => Promise<{ ok: boolean }>;
  const clear = async (deps: SyncDeps): Promise<{ ok: boolean }> =>
    ((await sealedSync())['clearSealedQueue'] as Clear)(deps);

  it('sends a replace with items [] and a subscribe with digest []; the record is dropped', async () => {
    const d = await synced({ settings: { ...ON, 'reminders.layers.digest': true } });
    expect((await clear(d.deps)).ok).toBe(true);
    const replace = d.seen.find((s) => routeOf(s) === 'replace');
    expect(replace?.path).toBe(`/v1/subscriptions/${SUB_A}/queue`);
    expect(replace?.body).toEqual({ items: [] });
    expect((d.seen.find((s) => routeOf(s) === 'subscribe')?.body as Obj)['digest']).toEqual([]);
    expect(d.queue.size).toBe(0);
    expect(d.kv.get('sealedSync') ?? null).toBeNull();
  });

  it('then turned on again: the next sync replaces the whole queue', async () => {
    const d = await synced();
    await clear(d.deps);
    d.seen.length = 0;
    await syncSealedQueue(d.deps);
    expect(routes(queueCalls(d.seen))).toEqual(['replace']);
    expect(d.queue.size).toBe(16);
  });

  it('a failing sender: resolves ok false, never rejects, and the record is left unsettled', async () => {
    const d = await synced();
    d.failWith('throw');
    expect((await clear(d.deps)).ok).toBe(false);
    expect((d.kv.get('sealedSync') as { unsettled?: boolean }).unsettled).toBe(true);
  });

  it('nothing paired (no pushSub): sends nothing', async () => {
    const d = device();
    d.kv.delete('pushSub');
    expect((await clear(d.deps)).ok).toBe(true);
    expect(d.seen).toEqual([]);
  });

  // Review R2-PS3a: a sync queued on the lock behind the clear runs after it; it must see
  // notifications off (disable() sets that first) and send nothing, though the subscription is
  // still held.
  it('a sync queued behind the clear, notifications off: sends nothing after the clear', async () => {
    const d = await synced({ settings: { ...ON, 'reminders.layers.digest': true } });
    d.deps.lock = mutex();
    d.kv.set('notifications', false);
    const [cleared, sync] = await Promise.all([clear(d.deps), syncSealedQueue(d.deps)]);
    expect(cleared.ok && sync.ok).toBe(true);
    expect(routes(d.seen)).toEqual(['replace', 'subscribe']);
    expect(d.queue.size).toBe(0);
    expect(d.kv.get('sealedSync') ?? null).toBeNull();
  });
});

// ---------- review R2-C5a: a slot-rounded reminder past its deliverAt ----------

describe('syncSealedQueue: a slot-rounded reminder past its deliverAt (review R2-C5a)', () => {
  const SLOT60: Obj = { ...ON, 'reminders.layers.slot_minutes': 60 };
  // Take pills late reminds 21:15Z, delivered at 21:00Z.
  const BEFORE = Date.UTC(2026, 10, 7, 20, 55);
  const AFTER = Date.UTC(2026, 10, 7, 21, 5);

  it('first synced inside its slot: queued, the sender sends it at once', async () => {
    const d = device({ settings: SLOT60, nowMs: AFTER });
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    expect(readQueue(d).real.get(PILLS_7)?.msg.title).toBe('Take pills late');
  });

  it('put before its deliverAt: later syncs neither put it again nor delete it', async () => {
    const d = await synced({ settings: SLOT60, nowMs: BEFORE });
    const opaque = readQueue(d).real.get(PILLS_7)?.opaque;
    expect(opaque).toBeDefined();
    d.set({ nowMs: AFTER });
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    d.set({ nowMs: Date.UTC(2026, 10, 7, 21, 10) });
    expect((await syncSealedQueue(d.deps)).ok).toBe(true);
    const touched = queueCalls(d.seen).filter((s) => lastSegment(s) === opaque);
    expect(touched).toEqual([]);
    expect(routes(queueCalls(d.seen))).not.toContain('replace');
    expect(d.queue.has(opaque as string)).toBe(true);
  });
});
