/**
 * The `Doorbell` seam's Web Push implementation (plan v0.2 C22b; DESIGN-v25 §12.3 (3), §12.6,
 * §14.1; design:D212; residue C22b-10, C22b-11, C22b-15, C22b-16, C22b-22, C22b-23, C22b-24).
 *
 * Contract (`./platform.ts`):
 *
 *   webPushDoorbell({pushManager, permission, config, joinPush, fetch, kv}) -> Doorbell
 *     pushManager?  {getSubscription(): Promise<Sub | null>, subscribe(opts): Promise<Sub>}
 *                   (absent: the browser has no Push API -> 'unsupported')
 *     permission?   {state(): 'default' | 'granted' | 'denied', request(): Promise<same>}
 *                   (absent: no Notification API -> 'unsupported')
 *     config        the RuntimeConfig, `push?: {senderUrl, vapidPublicKey?}`
 *     joinPush      () => Promise<the stored join code's push block {senderUrl, vapidPublicKey,
 *                   token} | null>
 *     fetch         injected; every call to the sender goes through core's `callPushSender`
 *     kv            {get(key), set(key, value)}; keys `notifications` (boolean) and `pushSub`
 *   Doorbell: state(), enable(), resync() -> Promise<DoorbellStatus>; disable() -> Promise<void>
 *   DoorbellStatus = {state: 'unavailable' | 'unsupported' | 'denied' | 'off' | 'on' | 'error',
 *                     reason?: 'unauthorized' | 'unreachable' | 'refused' | 'subscribe-failed'}
 *   doorbellStatusText(status) -> the Notifications row's and diagnostics' wording
 *
 * Everything is injected, so no browser is needed: fakes record each call.
 */
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as platform from './platform.js';

// ---------- the contract, read off the module (it fails at run time until it exists) ----------

type Permission = 'default' | 'granted' | 'denied';
type State = 'unavailable' | 'unsupported' | 'denied' | 'off' | 'on' | 'error';
type Reason = 'unauthorized' | 'unreachable' | 'refused' | 'subscribe-failed';
interface DoorbellStatus {
  state: State;
  reason?: Reason;
}
interface Doorbell {
  state(): Promise<DoorbellStatus>;
  enable(): Promise<DoorbellStatus>;
  disable(): Promise<void>;
  resync(): Promise<DoorbellStatus>;
}
interface SubscribeOpts {
  userVisibleOnly: boolean;
  applicationServerKey: string | ArrayBuffer | ArrayBufferView;
}
interface Sub {
  endpoint: string;
  options?: { applicationServerKey: ArrayBuffer | null };
  toJSON(): unknown;
  unsubscribe(): Promise<boolean>;
}
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface Parts {
  pushManager?: {
    getSubscription(): Promise<Sub | null>;
    subscribe(opts: SubscribeOpts): Promise<Sub>;
  };
  permission?: { state(): Permission; request(): Promise<Permission> };
  config: { push?: { senderUrl: string; vapidPublicKey?: string } };
  joinPush: () => Promise<{ senderUrl: string; vapidPublicKey: string; token: string } | null>;
  fetch: Fetch;
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  /** Review PS3: run by disable() before it unsubscribes (the sealed queue and digest cleared). */
  beforeDisable?: () => Promise<unknown>;
}

function exported(name: string): unknown {
  const value = (platform as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`platform.ts does not export ${name} yet`);
  return value;
}
const webPushDoorbell = (parts: Parts): Doorbell =>
  (exported('webPushDoorbell') as (p: Parts) => Doorbell)(parts);
const doorbellStatusText = (status: DoorbellStatus): string =>
  (exported('doorbellStatusText') as (s: DoorbellStatus) => string)(status);

// ---------- synthetic secrets and fakes ----------

const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const SENDER = 'https://push.example.org';
const TOKEN = b64u(32);
const SUB = crypto.createHash('sha256').update('doorbell').digest('base64url');
function vapidPublicKey(): string {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64url');
}
const VAPID = vapidPublicKey();
const JOIN_PUSH = { senderUrl: SENDER, vapidPublicKey: VAPID, token: TOKEN };

/** A browser-like subscription on `endpoint`, with a real P-256 point and a 16-byte secret. */
function fakeSub(endpoint = `https://push.example.net/send/${b64u(8)}`): Sub & {
  unsubscribed: boolean;
} {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const json = {
    endpoint,
    expirationTime: null,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: b64u(16) },
  };
  const sub = {
    endpoint,
    unsubscribed: false,
    toJSON: () => json,
    unsubscribe: () => {
      sub.unsubscribed = true;
      return Promise.resolve(true);
    },
  };
  return sub;
}

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}
const reply = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

interface World {
  parts: Parts;
  kv: Map<string, unknown>;
  seen: Seen[];
  subscribeCalls: SubscribeOpts[];
  permissionRequests: number;
  /** The subscription `getSubscription()` answers (null: none). */
  current: (Sub & { unsubscribed: boolean }) | null;
  /** What `subscribe()` resolves (a fresh one each call unless set). */
  next: () => Sub & { unsubscribed: boolean };
}

/** Every part in its "everything works" form; `over` replaces any of them. */
function world(
  over: {
    permission?: Permission;
    requestAnswer?: Permission;
    noPushManager?: boolean;
    noPermission?: boolean;
    config?: Parts['config'];
    joinPush?: Parts['joinPush'];
    fetchReply?: () => Response | Promise<Response>;
    subscribeRejects?: boolean;
    kv?: Record<string, unknown>;
  } = {},
): World {
  const kv = new Map<string, unknown>(Object.entries(over.kv ?? {}));
  const seen: Seen[] = [];
  const subscribeCalls: SubscribeOpts[] = [];
  let permission: Permission = over.permission ?? 'default';
  const w: World = {
    kv,
    seen,
    subscribeCalls,
    permissionRequests: 0,
    current: null,
    next: () => fakeSub(),
    parts: {
      config: over.config ?? { push: { senderUrl: SENDER, vapidPublicKey: VAPID } },
      joinPush: over.joinPush ?? (() => Promise.resolve(JOIN_PUSH)),
      fetch: async (url, init) => {
        const raw = init?.body;
        seen.push({
          url,
          method: (init?.method ?? 'GET').toUpperCase(),
          headers: new Headers(init?.headers),
          body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw,
        });
        return over.fetchReply === undefined ? reply(200, { sub: SUB }) : over.fetchReply();
      },
      kv: {
        get: (key) => Promise.resolve(kv.get(key)),
        set: (key, value) => {
          kv.set(key, value);
          return Promise.resolve();
        },
      },
    },
  };
  if (over.noPushManager !== true) {
    w.parts.pushManager = {
      getSubscription: () => Promise.resolve(w.current),
      subscribe: (opts) => {
        subscribeCalls.push(opts);
        if (over.subscribeRejects === true) {
          return Promise.reject(new DOMException('push service error', 'AbortError'));
        }
        w.current = w.next();
        return Promise.resolve(w.current);
      },
    };
  }
  if (over.noPermission !== true) {
    w.parts.permission = {
      state: () => permission,
      request: () => {
        w.permissionRequests += 1;
        permission = over.requestAnswer ?? 'granted';
        return Promise.resolve(permission);
      },
    };
  }
  return w;
}

/** The bytes of an `applicationServerKey` however it was passed (base64url text or a buffer). */
function keyBytes(key: SubscribeOpts['applicationServerKey']): Buffer {
  if (typeof key === 'string') return Buffer.from(key, 'base64url');
  if (key instanceof ArrayBuffer) return Buffer.from(key);
  return Buffer.from(key.buffer, key.byteOffset, key.byteLength);
}

/** kv as an enabled, granted device would hold it. */
const ON = { notifications: true };

// ---------- enable (C22b-10, C22b-16) ----------

describe('enable(): from a user gesture, asks, subscribes, POSTs, stores (C22b-10)', () => {
  it('asks for notification permission exactly once', async () => {
    const w = world();
    await webPushDoorbell(w.parts).enable();
    expect(w.permissionRequests).toBe(1);
  });

  it("subscribes once with userVisibleOnly: true and the join code's vapidPublicKey", async () => {
    const w = world();
    await webPushDoorbell(w.parts).enable();
    expect(w.subscribeCalls).toHaveLength(1);
    const opts = w.subscribeCalls[0];
    expect(opts?.userVisibleOnly).toBe(true);
    expect(opts === undefined ? null : keyBytes(opts.applicationServerKey)).toEqual(
      Buffer.from(VAPID, 'base64url'),
    );
  });

  it('POSTs {subscription: toJSON(), digest: []} to <senderUrl>/v1/subscribe with Bearer <token>', async () => {
    const w = world();
    await webPushDoorbell(w.parts).enable();
    expect(w.seen).toHaveLength(1);
    const call = w.seen[0];
    expect(call?.url).toBe(`${SENDER}/v1/subscribe`);
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    const body = call?.body as { subscription: { endpoint: string; keys: unknown }; digest: [] };
    const sent = (w.current?.toJSON() ?? {}) as { endpoint: string; keys: unknown };
    expect(body.digest).toEqual([]);
    expect(body.subscription.endpoint).toBe(sent.endpoint);
    expect(body.subscription.keys).toEqual(sent.keys);
  });

  it("stores the sender's sub as kv pushSub and kv notifications true, and resolves {state: 'on'}", async () => {
    const w = world();
    const status = await webPushDoorbell(w.parts).enable();
    expect(status).toEqual({ state: 'on' });
    expect(w.kv.get('pushSub')).toBe(SUB);
    expect(w.kv.get('notifications')).toBe(true);
  });

  it('writes no kv key but notifications and pushSub (the token is never stored again)', async () => {
    const w = world();
    await webPushDoorbell(w.parts).enable();
    expect([...w.kv.keys()].sort()).toEqual(['notifications', 'pushSub']);
    expect(JSON.stringify([...w.kv.values()])).not.toContain(TOKEN);
  });

  it("permission refused: {state: 'denied'}; nothing subscribed or sent", async () => {
    const w = world({ requestAnswer: 'denied' });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'denied' });
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
  });

  it("config.json without push: {state: 'unavailable'}; no permission asked, nothing subscribed or sent", async () => {
    const w = world({ config: {} });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'unavailable' });
    expect(w.permissionRequests).toBe(0);
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
  });

  it("a join code without a push block: {state: 'unavailable'}; no permission asked, nothing sent", async () => {
    const w = world({ joinPush: () => Promise.resolve(null) });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'unavailable' });
    expect(w.permissionRequests).toBe(0);
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
  });

  it("no Push API (no pushManager): {state: 'unsupported'}; no permission asked", async () => {
    const w = world({ noPushManager: true });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'unsupported' });
    expect(w.permissionRequests).toBe(0);
    expect(w.seen).toEqual([]);
  });

  it("no Notification API (no permission part): {state: 'unsupported'}", async () => {
    const w = world({ noPermission: true });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'unsupported' });
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
  });

  it("subscribe() rejecting: {state: 'error', reason: 'subscribe-failed'}; nothing sent (C22b-16)", async () => {
    const w = world({ subscribeRejects: true });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({
      state: 'error',
      reason: 'subscribe-failed',
    });
    expect(w.seen).toEqual([]);
  });

  it("the sender answering 401 (a rotated token): {state: 'error', reason: 'unauthorized'}; no pushSub", async () => {
    const w = world({ fetchReply: () => reply(401, { error: 'unauthorized' }) });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({
      state: 'error',
      reason: 'unauthorized',
    });
    expect(w.kv.has('pushSub')).toBe(false);
  });

  it("the sender unreachable (fetch rejects): {state: 'error', reason: 'unreachable'}", async () => {
    const w = world({ fetchReply: () => Promise.reject(new TypeError('Failed to fetch')) });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({
      state: 'error',
      reason: 'unreachable',
    });
  });

  it("the sender answering 400: {state: 'error', reason: 'refused'}", async () => {
    const w = world({ fetchReply: () => reply(400, { error: 'bad body' }) });
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'error', reason: 'refused' });
  });

  it('a failed POST keeps kv notifications true, so the next start retries (C22b-16)', async () => {
    const w = world({ fetchReply: () => reply(401, { error: 'unauthorized' }) });
    await webPushDoorbell(w.parts).enable();
    expect(w.kv.get('notifications')).toBe(true);
  });

  it('a failure is tried once: no retry loop (C22b-16)', async () => {
    const w = world({ fetchReply: () => Promise.reject(new TypeError('Failed to fetch')) });
    await webPushDoorbell(w.parts).enable();
    expect(w.seen).toHaveLength(1);
  });
});

// ---------- resync (C22b-11) ----------

describe('resync(): holds a subscription only with push configured, a push block, kv on and permission granted (C22b-11)', () => {
  it('all four hold, a subscription exists: reuses it (no subscribe), POSTs it, stores pushSub, resolves on', async () => {
    const w = world({ permission: 'granted', kv: ON });
    w.current = fakeSub();
    const held = w.current;
    const status = await webPushDoorbell(w.parts).resync();
    expect(status).toEqual({ state: 'on' });
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toHaveLength(1);
    expect((w.seen[0]?.body as { subscription: { endpoint: string } }).subscription.endpoint).toBe(
      held.endpoint,
    );
    expect(w.kv.get('pushSub')).toBe(SUB);
  });

  it("all four hold, no subscription yet: subscribes with the join code's key, then POSTs", async () => {
    const w = world({ permission: 'granted', kv: ON });
    expect(await webPushDoorbell(w.parts).resync()).toEqual({ state: 'on' });
    expect(w.subscribeCalls).toHaveLength(1);
    expect(w.subscribeCalls[0]?.userVisibleOnly).toBe(true);
    expect(w.seen).toHaveLength(1);
  });

  it('never asks for permission (it runs at start, with no user gesture)', async () => {
    const w = world({ permission: 'default', kv: ON });
    await webPushDoorbell(w.parts).resync();
    expect(w.permissionRequests).toBe(0);
  });

  it.each([
    ['kv notifications false', { permission: 'granted' as const, kv: { notifications: false } }],
    ['kv notifications never set', { permission: 'granted' as const, kv: {} }],
    ['config.json without push', { permission: 'granted' as const, kv: ON, config: {} }],
    [
      'a join code without a push block',
      { permission: 'granted' as const, kv: ON, joinPush: () => Promise.resolve(null) },
    ],
    ['permission not yet granted (default)', { permission: 'default' as const, kv: ON }],
    ['permission denied', { permission: 'denied' as const, kv: ON }],
  ])('%s: nothing subscribed, nothing sent, and not on', async (_what, over) => {
    const w = world(over);
    const status = await webPushDoorbell(w.parts).resync();
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
    expect(status.state).not.toBe('on');
  });

  it.each([
    [
      'kv notifications false',
      'off',
      { permission: 'granted' as const, kv: { notifications: false } },
    ],
    [
      'config.json without push',
      'unavailable',
      { permission: 'granted' as const, kv: ON, config: {} },
    ],
    [
      'a join code without a push block',
      'unavailable',
      { permission: 'granted' as const, kv: ON, joinPush: () => Promise.resolve(null) },
    ],
    ['permission denied', 'denied', { permission: 'denied' as const, kv: ON }],
  ])('%s: resolves {state: %s}', async (_what, state, over) => {
    const w = world(over);
    expect(await webPushDoorbell(w.parts).resync()).toEqual({ state });
  });

  it("a 401 on resync (the token was rotated by a re-pair): {state: 'error', reason: 'unauthorized'}, sent once", async () => {
    const w = world({
      permission: 'granted',
      kv: ON,
      fetchReply: () => reply(401, { error: 'unauthorized' }),
    });
    expect(await webPushDoorbell(w.parts).resync()).toEqual({
      state: 'error',
      reason: 'unauthorized',
    });
    expect(w.seen).toHaveLength(1);
  });

  it('a resync after a failed enable heals it: the next start POSTs again and is on', async () => {
    let fail = true;
    const w = world({
      fetchReply: () => (fail ? reply(401, { error: 'unauthorized' }) : reply(200, { sub: SUB })),
    });
    const bell = webPushDoorbell(w.parts);
    await bell.enable();
    fail = false;
    expect(await bell.resync()).toEqual({ state: 'on' });
    expect(w.kv.get('pushSub')).toBe(SUB);
  });
});

// ---------- disable (C22b-23) ----------

describe('disable(): unsubscribes in the browser and turns kv off; no sender route (C22b-23)', () => {
  it('calls unsubscribe() on the held subscription and sets kv notifications false', async () => {
    const w = world({ permission: 'granted', kv: { notifications: true, pushSub: SUB } });
    w.current = fakeSub();
    const held = w.current;
    await expect(webPushDoorbell(w.parts).disable()).resolves.toBeUndefined();
    expect(held.unsubscribed).toBe(true);
    expect(w.kv.get('notifications')).toBe(false);
  });

  it('sends nothing to the sender', async () => {
    const w = world({ permission: 'granted', kv: ON });
    w.current = fakeSub();
    await webPushDoorbell(w.parts).disable();
    expect(w.seen).toEqual([]);
  });

  it('with no subscription held: still sets kv notifications false and resolves', async () => {
    const w = world({ permission: 'granted', kv: ON });
    await webPushDoorbell(w.parts).disable();
    expect(w.kv.get('notifications')).toBe(false);
  });

  it('after disable, state() is off and resync() holds none', async () => {
    const w = world({ permission: 'granted', kv: ON });
    w.current = fakeSub();
    const bell = webPushDoorbell(w.parts);
    await bell.disable();
    w.current = null;
    expect(await bell.state()).toEqual({ state: 'off' });
    expect(await bell.resync()).toEqual({ state: 'off' });
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
  });

  it('runs beforeDisable (review PS3) while the subscription is still held, then unsubscribes', async () => {
    const w = world({ permission: 'granted', kv: ON });
    w.current = fakeSub();
    const held = w.current;
    const order: string[] = [];
    w.parts.beforeDisable = () => {
      order.push(held.unsubscribed ? 'after' : 'before');
      return Promise.resolve();
    };
    await webPushDoorbell(w.parts).disable();
    expect(order).toEqual(['before']);
    expect(held.unsubscribed).toBe(true);
  });

  it('a rejecting beforeDisable: still unsubscribes and turns kv off', async () => {
    const w = world({ permission: 'granted', kv: ON });
    w.current = fakeSub();
    const held = w.current;
    w.parts.beforeDisable = () => Promise.reject(new Error('sender down'));
    await webPushDoorbell(w.parts).disable();
    expect(held.unsubscribed).toBe(true);
    expect(w.kv.get('notifications')).toBe(false);
  });

  // Review R2-PS3a: a sealed sync queued behind the clear must see notifications off.
  it('kv notifications is already false while beforeDisable runs', async () => {
    const w = world({ permission: 'granted', kv: ON });
    w.current = fakeSub();
    const seen: unknown[] = [];
    w.parts.beforeDisable = () => {
      seen.push(w.kv.get('notifications'));
      return Promise.resolve();
    };
    await webPushDoorbell(w.parts).disable();
    expect(seen).toEqual([false]);
    expect(w.kv.get('notifications')).toBe(false);
  });

  it('no subscription held: beforeDisable is not run', async () => {
    const w = world({ permission: 'granted', kv: ON });
    let ran = false;
    w.parts.beforeDisable = () => {
      ran = true;
      return Promise.resolve();
    };
    await webPushDoorbell(w.parts).disable();
    expect(ran).toBe(false);
  });
});

// ---------- state ----------

describe('state(): reads, never asks, subscribes or sends (C22b-10)', () => {
  it.each([
    [
      'config.json without push',
      'unavailable',
      { permission: 'granted' as const, kv: ON, config: {} },
    ],
    [
      'a join code without a push block',
      'unavailable',
      { permission: 'granted' as const, kv: ON, joinPush: () => Promise.resolve(null) },
    ],
    [
      'no pushManager',
      'unsupported',
      { permission: 'granted' as const, kv: ON, noPushManager: true },
    ],
    ['no Notification API', 'unsupported', { kv: ON, noPermission: true }],
    ['permission denied', 'denied', { permission: 'denied' as const, kv: ON }],
    [
      'kv notifications false',
      'off',
      { permission: 'granted' as const, kv: { notifications: false } },
    ],
  ])('%s: {state: %s}', async (_what, state, over) => {
    const w = world(over);
    expect(await webPushDoorbell(w.parts).state()).toEqual({ state });
    expect(w.permissionRequests).toBe(0);
    expect(w.subscribeCalls).toEqual([]);
    expect(w.seen).toEqual([]);
  });

  it('kv on, permission granted and a subscription held: {state: on}', async () => {
    const w = world({ permission: 'granted', kv: { notifications: true, pushSub: SUB } });
    w.current = fakeSub();
    expect(await webPushDoorbell(w.parts).state()).toEqual({ state: 'on' });
    expect(w.seen).toEqual([]);
  });
});

// ---------- the wording (C22b-15, C22b-24) ----------

describe("doorbellStatusText: the Notifications row's and diagnostics' words (C22b-15, C22b-24)", () => {
  it('unauthorized says re-pair', () => {
    expect(doorbellStatusText({ state: 'error', reason: 'unauthorized' })).toMatch(/re-pair/i);
  });
  it('denied says blocked in browser settings', () => {
    expect(doorbellStatusText({ state: 'denied' })).toMatch(/blocked in (the )?browser settings/i);
  });
  it('unsupported says not supported', () => {
    expect(doorbellStatusText({ state: 'unsupported' })).toMatch(/not supported/i);
  });
  it("unreachable says couldn't reach the push server", () => {
    expect(doorbellStatusText({ state: 'error', reason: 'unreachable' })).toMatch(
      /couldn['’]t reach the push server/i,
    );
  });
  it('on says on', () => {
    expect(doorbellStatusText({ state: 'on' })).toMatch(/\bon\b/i);
  });
  it('unauthorized and unreachable read differently (the cause is visible)', () => {
    expect(doorbellStatusText({ state: 'error', reason: 'unauthorized' })).not.toBe(
      doorbellStatusText({ state: 'error', reason: 'unreachable' }),
    );
  });
  it.each([
    { state: 'unavailable' },
    { state: 'off' },
    { state: 'error', reason: 'refused' },
    { state: 'error', reason: 'subscribe-failed' },
    { state: 'error' },
  ] as DoorbellStatus[])('%o has non-empty text', (status) => {
    expect(doorbellStatusText(status).trim()).not.toBe('');
  });
});

// ---------- hygiene (C22b-22) ----------

describe('no status or text carries the push sender token or the endpoint (C22b-22)', () => {
  const scenarios: [string, Parameters<typeof world>[0]][] = [
    ['on', {}],
    ['401', { fetchReply: () => reply(401, { error: `bad token ${TOKEN}` }) }],
    ['unreachable', { fetchReply: () => Promise.reject(new TypeError(`fetch ${TOKEN} failed`)) }],
    ['refused', { fetchReply: () => reply(400, { error: TOKEN }) }],
    ['subscribe failed', { subscribeRejects: true }],
  ];
  it.each(scenarios)('%s: enable() and resync() statuses and their text', async (_what, over) => {
    const w = world(over);
    const endpoint = `https://push.example.net/send/${b64u(12)}`;
    w.next = () => fakeSub(endpoint);
    const bell = webPushDoorbell(w.parts);
    const statuses = [await bell.enable(), await bell.resync(), await bell.state()];
    const text = JSON.stringify(statuses) + statuses.map(doorbellStatusText).join('\n');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(endpoint);
  });
});

// ---------- C22b round 1 ----------

const askInGesture = (p: Parts['permission']): Promise<Permission | undefined> =>
  (exported('askInGesture') as (p: Parts['permission']) => Promise<Permission | undefined>)(p);
interface Calls {
  status(): Promise<DoorbellStatus>;
  resync(): Promise<DoorbellStatus | undefined>;
  enable(): Promise<DoorbellStatus>;
  disable(): Promise<DoorbellStatus>;
  forget(): void;
  settled(): Promise<void>;
}
const doorbellCalls = (make: () => Promise<Doorbell>): Calls =>
  (exported('doorbellCalls') as (m: () => Promise<Doorbell>) => Calls)(make);

/** `sub` bound to `key`, as the browser reports it in `options`. */
function onKey(key: string): Sub & { unsubscribed: boolean } {
  const sub = fakeSub();
  const bytes = Buffer.from(key, 'base64url');
  sub.options = {
    applicationServerKey: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  };
  return sub;
}

describe('SEC-01: only the sender config.json names gets the subscription (C22b round 1)', () => {
  const other = (senderUrl: string): Parameters<typeof world>[0] => ({
    joinPush: () => Promise.resolve({ ...JOIN_PUSH, senderUrl }),
  });
  it.each([
    ['another allowlisted host', 'https://api.github.com'],
    ['the same host on another port', `${SENDER}:8443`],
    ['the same host over http', SENDER.replace('https:', 'http:')],
    ['not a URL', 'push sender'],
  ])(
    "a join code naming %s: enable() and resync() are 'unavailable'; nothing asked or sent",
    async (_what, senderUrl) => {
      const w = world({ ...other(senderUrl), kv: ON });
      const bell = webPushDoorbell(w.parts);
      expect(await bell.enable()).toEqual({ state: 'unavailable' });
      expect(await bell.resync()).toEqual({ state: 'unavailable' });
      expect(await bell.state()).toEqual({ state: 'unavailable' });
      expect(w.permissionRequests).toBe(0);
      expect(w.subscribeCalls).toEqual([]);
      expect(w.seen).toEqual([]);
    },
  );
  it('a join code naming the configured origin with a path is the same sender', async () => {
    const w = world(other(`${SENDER}/`));
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'on' });
    expect(w.seen).toHaveLength(1);
  });
});

describe('COR-02: a held subscription on another VAPID key is replaced (C22b round 1)', () => {
  it("resync(): unsubscribes the old one, subscribes on the join code's key, POSTs the new one", async () => {
    const w = world({ permission: 'granted', kv: ON });
    const old = onKey(vapidPublicKey());
    w.current = old;
    expect(await webPushDoorbell(w.parts).resync()).toEqual({ state: 'on' });
    expect(old.unsubscribed).toBe(true);
    expect(w.subscribeCalls).toHaveLength(1);
    const opts = w.subscribeCalls[0];
    if (opts === undefined) throw new Error('no subscribe call');
    expect(keyBytes(opts.applicationServerKey).toString('base64url')).toBe(VAPID);
    const sent = (w.seen[0]?.body as { subscription: { endpoint: string } }).subscription.endpoint;
    expect(sent).not.toBe(old.endpoint);
    const now = w.current as Sub | null;
    expect(sent).toBe(now?.endpoint);
  });
  it('enable(): the same replacement', async () => {
    const w = world();
    const old = onKey(vapidPublicKey());
    w.current = old;
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'on' });
    expect(old.unsubscribed).toBe(true);
    expect(w.subscribeCalls).toHaveLength(1);
  });
  it("a held subscription on the join code's key is reused", async () => {
    const w = world({ permission: 'granted', kv: ON });
    const held = onKey(VAPID);
    w.current = held;
    expect(await webPushDoorbell(w.parts).resync()).toEqual({ state: 'on' });
    expect(held.unsubscribed).toBe(false);
    expect(w.subscribeCalls).toEqual([]);
  });
  it("unsubscribe() rejecting: {state: 'error', reason: 'subscribe-failed'}; nothing sent", async () => {
    const w = world({ permission: 'granted', kv: ON });
    const old = onKey(vapidPublicKey());
    old.unsubscribe = () => Promise.reject(new Error('unsubscribe failed'));
    w.current = old;
    expect(await webPushDoorbell(w.parts).resync()).toEqual({
      state: 'error',
      reason: 'subscribe-failed',
    });
    expect(w.seen).toEqual([]);
  });
});

describe('askInGesture: the permission prompt before any await (C22b round 1, gesture note)', () => {
  it("asks synchronously while permission is 'default' (before the returned promise settles)", async () => {
    const w = world();
    const asked = askInGesture(w.parts.permission);
    expect(w.permissionRequests).toBe(1);
    expect(await asked).toBe('granted');
  });
  it.each(['granted', 'denied'] as const)('%s already: asks nothing', async (permission) => {
    const w = world({ permission });
    expect(await askInGesture(w.parts.permission)).toBe(permission);
    expect(w.permissionRequests).toBe(0);
  });
  it('no Notification API: resolves undefined', async () => {
    expect(await askInGesture(undefined)).toBeUndefined();
  });
  it('request() rejecting or throwing: resolves undefined', async () => {
    const reject = {
      state: () => 'default' as const,
      request: () => Promise.reject(new Error('x')),
    };
    const thrower = {
      state: () => 'default' as const,
      request: (): Promise<Permission> => {
        throw new Error('x');
      },
    };
    expect(await askInGesture(reject)).toBeUndefined();
    expect(await askInGesture(thrower)).toBeUndefined();
  });
  it('then enable() asks nothing more and is on', async () => {
    const w = world();
    await askInGesture(w.parts.permission);
    expect(await webPushDoorbell(w.parts).enable()).toEqual({ state: 'on' });
    expect(w.permissionRequests).toBe(1);
  });
});

/** A Doorbell whose calls each wait for the test to settle them. */
function heldBell(): {
  make: () => Promise<Doorbell>;
  pending: { method: string; settle: (s: DoorbellStatus) => void }[];
  stateAnswer: { value: DoorbellStatus };
} {
  const pending: { method: string; settle: (s: DoorbellStatus) => void }[] = [];
  const stateAnswer = { value: { state: 'off' } as DoorbellStatus };
  const wait = (method: string): Promise<DoorbellStatus> =>
    new Promise((resolve) => pending.push({ method, settle: resolve }));
  const bell: Doorbell = {
    state: () => Promise.resolve(stateAnswer.value),
    enable: () => wait('enable'),
    resync: () => wait('resync'),
    disable: () => Promise.resolve(),
  };
  return { make: () => Promise.resolve(bell), pending, stateAnswer };
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('doorbellCalls: overlapping Doorbell calls keep the latest (C22b round 1, COR-01, UX-04)', () => {
  it("a slow resync settling 'off' after a later enable() settled 'on' leaves the status on", async () => {
    const b = heldBell();
    const calls = doorbellCalls(b.make);
    const resync = calls.resync();
    const enable = calls.enable();
    await tick();
    const [r, e] = b.pending;
    expect([r?.method, e?.method]).toEqual(['resync', 'enable']);
    e?.settle({ state: 'on' });
    expect(await enable).toEqual({ state: 'on' });
    r?.settle({ state: 'off' });
    await resync;
    expect(await calls.status()).toEqual({ state: 'on' });
  });

  it('status() waits for a resync in flight (a re-pair re-POSTing) and answers its result', async () => {
    const b = heldBell();
    b.stateAnswer.value = { state: 'on' };
    const calls = doorbellCalls(b.make);
    calls.forget();
    void calls.resync();
    let answered: DoorbellStatus | undefined;
    const status = calls.status().then((s) => (answered = s));
    await tick();
    expect(answered).toBeUndefined();
    b.pending[0]?.settle({ state: 'error', reason: 'unauthorized' });
    await status;
    expect(answered).toEqual({ state: 'error', reason: 'unauthorized' });
  });

  it("with nothing kept and nothing in flight, status() is the Doorbell's state()", async () => {
    const b = heldBell();
    b.stateAnswer.value = { state: 'denied' };
    expect(await doorbellCalls(b.make).status()).toEqual({ state: 'denied' });
  });

  it("forget() drops the kept status and an older call's late result", async () => {
    const b = heldBell();
    const calls = doorbellCalls(b.make);
    const enable = calls.enable();
    await tick();
    calls.forget();
    b.pending[0]?.settle({ state: 'error', reason: 'refused' });
    await enable;
    b.stateAnswer.value = { state: 'off' };
    expect(await calls.status()).toEqual({ state: 'off' });
  });

  it('disable() answers the state after it, and a resync rejecting resolves undefined', async () => {
    const calls = doorbellCalls(() => Promise.reject(new Error('no registration')));
    expect(await calls.resync()).toBeUndefined();
    const b = heldBell();
    b.stateAnswer.value = { state: 'off' };
    expect(await doorbellCalls(b.make).disable()).toEqual({ state: 'off' });
  });
});

describe('a resync that never settles is waited for at most DOORBELL_WAIT_LIMIT_MS (C22b round 2, COR-01)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("status() answers the Doorbell's state() once the limit passes", async () => {
    vi.useFakeTimers();
    const limit = exported('DOORBELL_WAIT_LIMIT_MS') as number;
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(10_000);
    const b = heldBell();
    b.stateAnswer.value = { state: 'on' };
    const calls = doorbellCalls(b.make);
    calls.forget();
    void calls.resync();
    let answered: DoorbellStatus | undefined;
    const status = calls.status().then((s) => (answered = s));
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await status;
    expect(answered).toEqual({ state: 'on' });
  });

  it('settled() (what storing a join code waits on) completes once the limit passes', async () => {
    vi.useFakeTimers();
    const limit = exported('DOORBELL_WAIT_LIMIT_MS') as number;
    const b = heldBell();
    const calls = doorbellCalls(b.make);
    void calls.resync();
    let done = false;
    const settled = calls.settled().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(done).toBe(true);
  });

  it('settled() completes as soon as the resync does', async () => {
    const b = heldBell();
    const calls = doorbellCalls(b.make);
    void calls.resync();
    const settled = calls.settled();
    await tick();
    b.pending[0]?.settle({ state: 'on' });
    await settled;
    expect(await calls.status()).toEqual({ state: 'on' });
  });
});

describe('the wording, round 1 (C22b round 1, UX-02, UX-03, UX-06)', () => {
  it('off says how to turn it on', () => {
    expect(doorbellStatusText({ state: 'off' })).toBe(
      'Off: turn on to get a notification on this device when the trip data changes',
    );
  });
  it("unavailable says notifications aren't set up for this trip", () => {
    expect(doorbellStatusText({ state: 'unavailable' })).toBe(
      "Notifications aren't set up for this trip",
    );
  });
  it('denied says to allow notifications for this site, then tap Turn on', () => {
    expect(doorbellStatusText({ state: 'denied' })).toMatch(
      /allow notifications for this site .*then tap Turn on/i,
    );
  });
  it('unauthorized says to paste a new join code from whoever set up the trip', () => {
    expect(doorbellStatusText({ state: 'error', reason: 'unauthorized' })).toMatch(
      /paste a new join code from whoever set up the trip/i,
    );
  });
  it.each(['unreachable', 'refused', 'subscribe-failed'] as const)(
    '%s retries next time the app opens',
    (reason) => {
      const text = doorbellStatusText({ state: 'error', reason });
      expect(text).toMatch(/next time the app opens/);
      expect(text).not.toMatch(/next start/);
    },
  );
});
