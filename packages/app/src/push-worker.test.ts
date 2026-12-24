/**
 * The service worker's push, pushsubscriptionchange and notificationclick handlers, as pure
 * functions over injected parts (plan v0.2 C22b; DESIGN-v25 §14.1 "the service worker calls
 * showNotification on every push it handles"; residue C22b-03, C22b-12, C22b-14, C22b-18).
 * `sw.ts` wires them to the events; face C (`tests/e2e/push-doorbell.spec.ts`) runs them for real.
 *
 * Contract (`./push-worker.ts`):
 *
 *   BUNDLE_UPDATED_MESSAGE = 'trip:bundle-updated'
 *   handlePush(data: string | null, {refreshBundle, tellPages, showNotification}) -> Promise<void>
 *     data-updated (core's decodePushMessage): refreshBundle(), then
 *       tellPages({type: BUNDLE_UPDATED_MESSAGE}), then
 *       showNotification('trip updated', {tag: 'data-updated'}), shown even when the refresh fails;
 *     anything else (no data, undecodable, unknown kind):
 *       showNotification('trip', {body: 'Open the app', tag: 'trip-push'});
 *     never rejects.
 *   C28 (chunk 49; spec `.ai/reports/49-sealed-queue-spec.md` calls 3, 9, 10, 11) adds to the deps
 *     deviceZone(): string, syncSealed(opts?: {replace?: boolean}): Promise<unknown> (the
 *     sealed-sync run; `replace: true` forces a whole-queue replace) and
 *     digestToday(): Promise<{count: number; titles: string[]}> (today's due reminders in the
 *     device zone, from local data), and handles three more kinds, each with exactly one
 *     notification:
 *     sealed: showNotification(title, {tag: id, body}); when its zone is not deviceZone() the
 *       body carries a line saying it was set for another time zone, and then
 *       syncSealed({replace: true});
 *     dummy: one neutral notification, then syncSealed();
 *     digest: showNotification(…, {tag: 'digest'}) with the count and the first titles, or a
 *       "nothing due" text; this supersedes C22b's generic 'trip'/'Open the app' for a digest.
 *   handleSubscriptionChange's deps gain an optional `schedule` ({nowMs, deviceZone, settings}),
 *     passed to registerSubscription: the POST's digest is core's digestInstants under it.
 *   handleSubscriptionChange({newSubscription?, oldSubscription?}, {pushManager, config, joinPush, fetch, kv})
 *     -> Promise<void>: takes newSubscription, or subscribes again ({userVisibleOnly: true} with the
 *     old subscription's applicationServerKey, else the join code's vapidPublicKey), POSTs it to
 *     v1/subscribe with the join code's token (through core's callPushSender) and stores kv
 *     pushSub; never rejects.
 *   handleNotificationClick({clients: {matchAll(opts), openWindow(url)}, scopeUrl}) -> Promise<void>:
 *     focuses an open window, else opens scopeUrl; never rejects.
 */
import crypto from 'node:crypto';
import { digestInstants } from '@trip/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as worker from './push-worker.js';

// ---------- the contract, read off the module ----------

interface NotificationOpts {
  body?: string;
  tag?: string;
}
interface PushDeps {
  refreshBundle(): Promise<unknown>;
  tellPages(message: { type: string }): Promise<void>;
  showNotification(title: string, options: NotificationOpts): Promise<void>;
  deviceZone(): string;
  syncSealed(opts?: { replace?: boolean }): Promise<unknown>;
  digestToday(): Promise<{ count: number; titles: string[] }>;
}
interface SubscribeOpts {
  userVisibleOnly: boolean;
  applicationServerKey: string | ArrayBuffer | ArrayBufferView;
}
interface Sub {
  endpoint: string;
  options?: { applicationServerKey: ArrayBuffer | null; userVisibleOnly: boolean };
  toJSON(): unknown;
  unsubscribe(): Promise<boolean>;
}
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface ChangeDeps {
  pushManager: { subscribe(opts: SubscribeOpts): Promise<Sub> };
  config: () => Promise<{ push?: { senderUrl: string } }>;
  joinPush: () => Promise<{ senderUrl: string; vapidPublicKey: string; token: string } | null>;
  fetch: Fetch;
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
}
interface WindowLike {
  url: string;
  focus(): Promise<unknown>;
}
interface ClickDeps {
  clients: {
    matchAll(opts: { type: 'window'; includeUncontrolled: boolean }): Promise<WindowLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
  scopeUrl: string;
}

function exported(name: string): unknown {
  const value = (worker as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`push-worker.ts does not export ${name} yet`);
  return value;
}
const movedLine = (zone: string): string => (exported('movedLine') as (z: string) => string)(zone);
const handlePush = (data: string | null, deps: PushDeps): Promise<void> =>
  (exported('handlePush') as (d: string | null, p: PushDeps) => Promise<void>)(data, deps);
const handleSubscriptionChange = (
  event: { newSubscription?: Sub | null; oldSubscription?: Sub | null },
  deps: ChangeDeps,
): Promise<void> =>
  (exported('handleSubscriptionChange') as (e: unknown, d: ChangeDeps) => Promise<void>)(
    event,
    deps,
  );
const handleNotificationClick = (deps: ClickDeps): Promise<void> =>
  (exported('handleNotificationClick') as (d: ClickDeps) => Promise<void>)(deps);

// ---------- push (C22b-12) ----------

/** Push deps recording every call, in order, into `log`. */
function pushDeps(
  over: {
    refresh?: () => Promise<unknown>;
    tell?: () => Promise<void>;
    show?: () => Promise<void>;
    zone?: string;
    sync?: () => Promise<unknown>;
    today?: () => Promise<{ count: number; titles: string[] }>;
  } = {},
): {
  deps: PushDeps;
  log: string[];
  shown: [string, NotificationOpts][];
  told: unknown[];
  synced: ({ replace?: boolean } | undefined)[];
} {
  const log: string[] = [];
  const shown: [string, NotificationOpts][] = [];
  const told: unknown[] = [];
  const synced: ({ replace?: boolean } | undefined)[] = [];
  return {
    log,
    shown,
    told,
    synced,
    deps: {
      deviceZone: () => over.zone ?? 'UTC',
      syncSealed: (opts) => {
        log.push('sync');
        synced.push(opts);
        return over.sync?.() ?? Promise.resolve();
      },
      digestToday: () => {
        log.push('today');
        return over.today?.() ?? Promise.resolve({ count: 0, titles: [] });
      },
      refreshBundle: async () => {
        log.push('refresh:start');
        try {
          return await (over.refresh?.() ?? Promise.resolve());
        } finally {
          log.push('refresh:end');
        }
      },
      tellPages: (message) => {
        log.push('tell');
        told.push(message);
        return over.tell?.() ?? Promise.resolve();
      },
      showNotification: (title, options) => {
        log.push('show');
        shown.push([title, options]);
        return over.show?.() ?? Promise.resolve();
      },
    },
  };
}

const DATA_UPDATED = '{"kind":"data-updated"}';

describe('handlePush: every push shows a notification (C22b-12; DESIGN-v25 §14.1)', () => {
  it("BUNDLE_UPDATED_MESSAGE is 'trip:bundle-updated'", () => {
    expect(exported('BUNDLE_UPDATED_MESSAGE')).toBe('trip:bundle-updated');
  });

  it('data-updated: refreshes the bundle, then tells the pages, then shows the notification', async () => {
    const p = pushDeps();
    await handlePush(DATA_UPDATED, p.deps);
    expect(p.log).toEqual(['refresh:start', 'refresh:end', 'tell', 'show']);
  });

  it("data-updated: tells the pages {type: 'trip:bundle-updated'}", async () => {
    const p = pushDeps();
    await handlePush(DATA_UPDATED, p.deps);
    expect(p.told).toEqual([{ type: 'trip:bundle-updated' }]);
  });

  it("data-updated: shows one notification, 'trip updated' with tag 'data-updated'", async () => {
    const p = pushDeps();
    await handlePush(DATA_UPDATED, p.deps);
    expect(p.shown).toHaveLength(1);
    expect(p.shown[0]?.[0]).toBe('trip updated');
    expect(p.shown[0]?.[1].tag).toBe('data-updated');
  });

  it("data-updated with a refresh that rejects: still shows 'trip updated' and resolves", async () => {
    const p = pushDeps({ refresh: () => Promise.reject(new TypeError('Failed to fetch')) });
    await expect(handlePush(DATA_UPDATED, p.deps)).resolves.toBeUndefined();
    expect(p.shown.map(([title, o]) => [title, o.tag])).toEqual([['trip updated', 'data-updated']]);
  });

  describe('a refresh that never settles (C22b round 1, COR-03)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    it("still shows 'trip updated' once PUSH_REFRESH_LIMIT_MS passes", async () => {
      vi.useFakeTimers();
      const limit = exported('PUSH_REFRESH_LIMIT_MS') as number;
      expect(limit).toBe(10_000);
      const p = pushDeps({ refresh: () => new Promise(() => undefined) });
      const done = handlePush(DATA_UPDATED, p.deps);
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(p.shown).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await expect(done).resolves.toBeUndefined();
      expect(p.shown.map(([title, o]) => [title, o.tag])).toEqual([
        ['trip updated', 'data-updated'],
      ]);
      expect(p.told).toEqual([{ type: 'trip:bundle-updated' }]);
    });
  });

  it("data-updated with tellPages rejecting: still shows 'trip updated' and resolves", async () => {
    const p = pushDeps({ tell: () => Promise.reject(new Error('no clients')) });
    await expect(handlePush(DATA_UPDATED, p.deps)).resolves.toBeUndefined();
    expect(p.shown.map(([title]) => title)).toEqual(['trip updated']);
  });

  it('never rejects, even when showNotification rejects (a rejection would fail the push event)', async () => {
    const p = pushDeps({ show: () => Promise.reject(new TypeError('no permission')) });
    await expect(handlePush(DATA_UPDATED, p.deps)).resolves.toBeUndefined();
    await expect(handlePush(null, p.deps)).resolves.toBeUndefined();
  });

  it.each([
    ['no data', null],
    ['empty data', ''],
    ['not JSON', 'not json'],
    ['an empty object', '{}'],
    ['a sealed kind missing its fields', '{"kind":"sealed"}'],
    ['an unknown kind', '{"kind":"reminder"}'],
    ['data-updated with an extra key (strict decode)', '{"kind":"data-updated","x":1}'],
    ['a JSON string', '"data-updated"'],
  ])(
    "%s: shows 'trip' {body: 'Open the app', tag: 'trip-push'} and fetches nothing",
    async (_what, data) => {
      const p = pushDeps();
      await handlePush(data, p.deps);
      expect(p.shown).toEqual([
        ['trip', expect.objectContaining({ body: 'Open the app', tag: 'trip-push' })],
      ]);
      expect(p.log).not.toContain('refresh:start');
    },
  );
});

// ---------- C28: sealed, dummy and digest pushes (spec calls 3, 9, 10, 11) ----------

const REMINDER_ID = '2026-11-harbor-visit.pills.2026-11-08T20:00';
const sealedPush = (zone: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: 'sealed',
    id: REMINDER_ID,
    title: 'Take pills',
    body: 'Harbor visit',
    at: '2026-11-08T19:45:00.000Z',
    zone,
    ...extra,
  });
const textOf = ([title, o]: [string, NotificationOpts]): string => `${title}\n${o.body ?? ''}`;

describe('handlePush: a sealed reminder (calls 9, 10)', () => {
  it("shows the reminder's title, tagged with its DueReminder.id", async () => {
    const p = pushDeps({ zone: 'UTC' });
    await handlePush(sealedPush('UTC'), p.deps);
    expect(p.shown).toHaveLength(1);
    expect(p.shown[0]?.[0]).toBe('Take pills');
    expect(p.shown[0]?.[1].tag).toBe(REMINDER_ID);
  });

  it('carries its body (the trip name) in the notification', async () => {
    const p = pushDeps({ zone: 'UTC' });
    await handlePush(sealedPush('UTC'), p.deps);
    expect(p.shown[0]?.[1].body).toContain('Harbor visit');
  });

  it('in its own zone: no whole-queue replace', async () => {
    const p = pushDeps({ zone: 'UTC' });
    await handlePush(sealedPush('UTC'), p.deps);
    expect(p.synced.filter((o) => o?.replace === true)).toEqual([]);
  });

  it('set for another zone: still its title and tag, with a line about the other time zone', async () => {
    const same = pushDeps({ zone: 'Asia/Tokyo' });
    await handlePush(sealedPush('Asia/Tokyo'), same.deps);
    const old = pushDeps({ zone: 'Asia/Tokyo' });
    await handlePush(sealedPush('Asia/Kolkata'), old.deps);
    expect(old.shown).toHaveLength(1);
    expect(old.shown[0]?.[0]).toBe('Take pills');
    expect(old.shown[0]?.[1].tag).toBe(REMINDER_ID);
    expect(old.shown[0]?.[1].body).not.toBe(same.shown[0]?.[1].body);
    expect(old.shown[0]?.[1].body ?? '').toContain('Set for Kolkata time');
    expect(old.shown[0]?.[1].body ?? '').not.toContain('Asia/');
  });

  it('names the city of the other zone, underscores as spaces (UX-05)', () => {
    expect(movedLine('America/New_York')).toBe(
      'Set for New York time, so it may be off. Open the app to update it.',
    );
    expect(movedLine('UTC')).toContain('Set for UTC time');
  });

  it('set for another zone: then replaces the whole queue (syncSealed({replace: true}))', async () => {
    const p = pushDeps({ zone: 'Asia/Tokyo' });
    await handlePush(sealedPush('Asia/Kolkata'), p.deps);
    expect(p.synced).toContainEqual(expect.objectContaining({ replace: true }));
    expect(p.log.indexOf('show')).toBeLessThan(p.log.lastIndexOf('sync'));
  });

  it('set for another zone with the resync rejecting: still one notification, resolves', async () => {
    const p = pushDeps({ zone: 'Asia/Tokyo', sync: () => Promise.reject(new Error('offline')) });
    await expect(handlePush(sealedPush('Asia/Kolkata'), p.deps)).resolves.toBeUndefined();
    expect(p.shown).toHaveLength(1);
    expect(p.shown[0]?.[1].tag).toBe(REMINDER_ID);
  });

  it('a sealed payload with an extra key (strict decode) falls to the generic notification', async () => {
    const p = pushDeps();
    await handlePush(sealedPush('UTC', { trip: 'x' }), p.deps);
    expect(p.shown).toEqual([['trip', expect.objectContaining({ tag: 'trip-push' })]]);
  });
});

describe('handlePush: a dummy (call 3)', () => {
  it('shows exactly one neutral notification', async () => {
    const p = pushDeps();
    await handlePush('{"kind":"dummy"}', p.deps);
    expect(p.shown).toHaveLength(1);
    expect(textOf(p.shown[0] as [string, NotificationOpts])).not.toMatch(/pills|harbor/i);
  });

  it('is not shown as the generic push nor as data-updated', async () => {
    const p = pushDeps();
    await handlePush('{"kind":"dummy"}', p.deps);
    expect(p.shown[0]?.[1].tag).not.toBe('trip-push');
    expect(p.shown[0]?.[1].tag).not.toBe('data-updated');
  });

  it('resyncs the sealed queue', async () => {
    const p = pushDeps();
    await handlePush('{"kind":"dummy"}', p.deps);
    expect(p.synced).toHaveLength(1);
  });

  it('with the resync rejecting: still one notification, resolves', async () => {
    const p = pushDeps({ sync: () => Promise.reject(new Error('offline')) });
    await expect(handlePush('{"kind":"dummy"}', p.deps)).resolves.toBeUndefined();
    expect(p.shown).toHaveLength(1);
  });
});

describe("handlePush: a digest shows today's items from local data (call 11; supersedes C22b's generic digest)", () => {
  it("tag 'digest'", async () => {
    const p = pushDeps({
      today: () => Promise.resolve({ count: 2, titles: ['Stretch', 'Take pills'] }),
    });
    await handlePush('{"kind":"digest"}', p.deps);
    expect(p.shown).toHaveLength(1);
    expect(p.shown[0]?.[1].tag).toBe('digest');
  });

  it('reads local data (digestToday), not the network bundle refresh', async () => {
    const p = pushDeps();
    await handlePush('{"kind":"digest"}', p.deps);
    expect(p.log).toContain('today');
  });

  it('with items: the count and the first titles', async () => {
    const p = pushDeps({
      today: () => Promise.resolve({ count: 5, titles: ['Stretch', 'Take pills', 'Buy a SIM'] }),
    });
    await handlePush('{"kind":"digest"}', p.deps);
    const text = textOf(p.shown[0] as [string, NotificationOpts]);
    expect(text).toContain('5');
    expect(text).toContain('Stretch');
    expect(text).toContain('Take pills');
  });

  it('with nothing due: says nothing is due', async () => {
    const p = pushDeps({ today: () => Promise.resolve({ count: 0, titles: [] }) });
    await handlePush('{"kind":"digest"}', p.deps);
    expect(p.shown).toHaveLength(1);
    expect(textOf(p.shown[0] as [string, NotificationOpts])).toMatch(/nothing/i);
    expect(p.shown[0]?.[1].tag).toBe('digest');
  });

  it("is no longer C22b's generic 'trip' / 'Open the app'", async () => {
    const p = pushDeps({ today: () => Promise.resolve({ count: 1, titles: ['Stretch'] }) });
    await handlePush('{"kind":"digest"}', p.deps);
    expect(p.shown[0]?.[1].tag).not.toBe('trip-push');
    expect(p.shown[0]?.[1].body).not.toBe('Open the app');
  });

  it('with local data unreadable (digestToday rejects): still one notification, tag digest', async () => {
    const p = pushDeps({ today: () => Promise.reject(new Error('IndexedDB blocked')) });
    await expect(handlePush('{"kind":"digest"}', p.deps)).resolves.toBeUndefined();
    expect(p.shown).toHaveLength(1);
    expect(p.shown[0]?.[1].tag).toBe('digest');
  });
});

describe('handlePush: every push shows exactly one notification (DESIGN-v25 §14.1)', () => {
  it.each([
    ['data-updated', DATA_UPDATED],
    ['digest', '{"kind":"digest"}'],
    ['dummy', '{"kind":"dummy"}'],
    ['sealed, same zone', sealedPush('UTC')],
    ['sealed, another zone', sealedPush('Asia/Kolkata')],
    ['junk', 'not json'],
    ['no data', null],
  ])('%s', async (_what, data) => {
    const p = pushDeps({ zone: 'UTC' });
    await handlePush(data, p.deps);
    expect(p.shown).toHaveLength(1);
  });
});

// ---------- pushsubscriptionchange (C22b-14, C22b-18) ----------

const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const SENDER = 'https://push.example.org';
const TOKEN = b64u(32);
const SUB = crypto.createHash('sha256').update('worker').digest('base64url');
function vapidPublicKey(): string {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64url');
}
const VAPID = vapidPublicKey();
const JOIN_PUSH = { senderUrl: SENDER, vapidPublicKey: VAPID, token: TOKEN };

function fakeSub(applicationServerKey: ArrayBuffer | null = null): Sub {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const endpoint = `https://push.example.net/send/${b64u(8)}`;
  const json = {
    endpoint,
    expirationTime: null,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: b64u(16) },
  };
  return {
    endpoint,
    options: { applicationServerKey, userVisibleOnly: true },
    toJSON: () => json,
    unsubscribe: () => Promise.resolve(true),
  };
}

function keyBytes(key: SubscribeOpts['applicationServerKey']): Buffer {
  if (typeof key === 'string') return Buffer.from(key, 'base64url');
  if (key instanceof ArrayBuffer) return Buffer.from(key);
  return Buffer.from(key.buffer, key.byteOffset, key.byteLength);
}

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}
function changeDeps(
  over: {
    joinPush?: ChangeDeps['joinPush'];
    config?: { push?: { senderUrl: string } };
    fetchReply?: () => Promise<Response>;
    subscribeRejects?: boolean;
  } = {},
): {
  deps: ChangeDeps;
  seen: Seen[];
  subscribeCalls: SubscribeOpts[];
  made: Sub[];
  kv: Map<string, unknown>;
} {
  const seen: Seen[] = [];
  const subscribeCalls: SubscribeOpts[] = [];
  const made: Sub[] = [];
  const kv = new Map<string, unknown>([['notifications', true]]);
  return {
    seen,
    subscribeCalls,
    made,
    kv,
    deps: {
      pushManager: {
        subscribe: (opts) => {
          subscribeCalls.push(opts);
          if (over.subscribeRejects === true) return Promise.reject(new Error('subscribe failed'));
          const s = fakeSub();
          made.push(s);
          return Promise.resolve(s);
        },
      },
      config: () => Promise.resolve(over.config ?? { push: { senderUrl: SENDER } }),
      joinPush: over.joinPush ?? (() => Promise.resolve(JOIN_PUSH)),
      fetch: async (url, init) => {
        const raw = init?.body;
        seen.push({
          url,
          method: (init?.method ?? 'GET').toUpperCase(),
          headers: new Headers(init?.headers),
          body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw,
        });
        return over.fetchReply === undefined
          ? new Response(JSON.stringify({ sub: SUB }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          : over.fetchReply();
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
}

const endpointSent = (s: Seen | undefined): unknown =>
  (s?.body as { subscription?: { endpoint?: unknown } } | undefined)?.subscription?.endpoint;

describe('handleSubscriptionChange: the worker re-POSTs the new subscription (C22b-14)', () => {
  it('with event.newSubscription: POSTs it to <senderUrl>/v1/subscribe with Bearer <token> and digest []; no subscribe', async () => {
    const c = changeDeps();
    const fresh = fakeSub();
    await handleSubscriptionChange({ newSubscription: fresh, oldSubscription: fakeSub() }, c.deps);
    expect(c.subscribeCalls).toEqual([]);
    expect(c.seen).toHaveLength(1);
    expect(c.seen[0]?.url).toBe(`${SENDER}/v1/subscribe`);
    expect(c.seen[0]?.method).toBe('POST');
    expect(c.seen[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(endpointSent(c.seen[0])).toBe(fresh.endpoint);
    expect((c.seen[0]?.body as { digest?: unknown }).digest).toEqual([]);
  });

  it('with a schedule whose digest layer is on: posts digestInstants, not [] (C28 call 11)', async () => {
    const c = changeDeps();
    const settings = { 'reminders.layers.digest': true, 'reminders.digest_times': ['08:00'] };
    const nowMs = Date.UTC(2026, 10, 7, 12);
    const deps = {
      ...c.deps,
      schedule: {
        nowMs: () => nowMs,
        deviceZone: () => 'Asia/Tokyo',
        settings: () => Promise.resolve(settings),
      },
    };
    await handleSubscriptionChange({ newSubscription: fakeSub() }, deps);
    const want = digestInstants({ nowMs, deviceZone: 'Asia/Tokyo', settings });
    expect(want.length).toBeGreaterThan(0);
    expect((c.seen[0]?.body as { digest?: unknown }).digest).toEqual(want);
  });

  it("stores the sender's sub as kv pushSub", async () => {
    const c = changeDeps();
    await handleSubscriptionChange({ newSubscription: fakeSub() }, c.deps);
    expect(c.kv.get('pushSub')).toBe(SUB);
  });

  it("no newSubscription: subscribes again with userVisibleOnly and the old subscription's key, then POSTs that one", async () => {
    const c = changeDeps();
    const oldKey = Buffer.from(vapidPublicKey(), 'base64url');
    const oldKeyBuffer = oldKey.buffer.slice(
      oldKey.byteOffset,
      oldKey.byteOffset + oldKey.byteLength,
    );
    await handleSubscriptionChange({ oldSubscription: fakeSub(oldKeyBuffer) }, c.deps);
    expect(c.subscribeCalls).toHaveLength(1);
    expect(c.subscribeCalls[0]?.userVisibleOnly).toBe(true);
    const sent = c.subscribeCalls[0];
    expect(sent === undefined ? null : keyBytes(sent.applicationServerKey)).toEqual(oldKey);
    expect(endpointSent(c.seen[0])).toBe(c.made[0]?.endpoint);
  });

  it("neither subscription on the event (a synthetic event): subscribes with the join code's vapidPublicKey", async () => {
    const c = changeDeps();
    await handleSubscriptionChange({}, c.deps);
    expect(c.subscribeCalls).toHaveLength(1);
    const sent = c.subscribeCalls[0];
    expect(sent === undefined ? null : keyBytes(sent.applicationServerKey)).toEqual(
      Buffer.from(VAPID, 'base64url'),
    );
    expect(c.seen).toHaveLength(1);
    expect(endpointSent(c.seen[0])).toBe(c.made[0]?.endpoint);
  });

  it('no join code push block: subscribes to nothing, sends nothing, resolves', async () => {
    const c = changeDeps({ joinPush: () => Promise.resolve(null) });
    await expect(handleSubscriptionChange({}, c.deps)).resolves.toBeUndefined();
    expect(c.subscribeCalls).toEqual([]);
    expect(c.seen).toEqual([]);
  });

  // C22b round 1, SEC-01: only to the sender config.json names now.
  it.each([
    ['config.json has dropped push', {}],
    [
      'config.json names another sender origin',
      { push: { senderUrl: 'https://other.example.org' } },
    ],
    ['config.json names the same host on another port', { push: { senderUrl: `${SENDER}:8443` } }],
  ])('%s: subscribes to nothing, sends nothing, resolves', async (_what, config) => {
    const c = changeDeps({ config });
    await expect(
      handleSubscriptionChange({ newSubscription: fakeSub() }, c.deps),
    ).resolves.toBeUndefined();
    await expect(handleSubscriptionChange({}, c.deps)).resolves.toBeUndefined();
    expect(c.subscribeCalls).toEqual([]);
    expect(c.seen).toEqual([]);
  });

  it("config.json's senderUrl with a path or trailing slash is the same sender (by origin)", async () => {
    const c = changeDeps({ config: { push: { senderUrl: `${SENDER}/` } } });
    await handleSubscriptionChange({ newSubscription: fakeSub() }, c.deps);
    expect(c.seen).toHaveLength(1);
  });

  it('subscribe rejecting: sends nothing and resolves', async () => {
    const c = changeDeps({ subscribeRejects: true });
    await expect(handleSubscriptionChange({}, c.deps)).resolves.toBeUndefined();
    expect(c.seen).toEqual([]);
  });

  it.each([
    ['unreachable', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['401', () => Promise.resolve(new Response('{}', { status: 401 }))],
  ])('the POST failing (%s): resolves and leaves kv pushSub unset', async (_what, fetchReply) => {
    const c = changeDeps({ fetchReply });
    await expect(
      handleSubscriptionChange({ newSubscription: fakeSub() }, c.deps),
    ).resolves.toBeUndefined();
    expect(c.kv.has('pushSub')).toBe(false);
  });
});

// ---------- notificationclick (C22b-14) ----------

function clickDeps(
  windows: WindowLike[],
  openRejects = false,
): {
  deps: ClickDeps;
  opened: string[];
  asked: unknown[];
} {
  const opened: string[] = [];
  const asked: unknown[] = [];
  return {
    opened,
    asked,
    deps: {
      scopeUrl: 'http://127.0.0.1:4173/',
      clients: {
        matchAll: (opts) => {
          asked.push(opts);
          return Promise.resolve(windows);
        },
        openWindow: (url) => {
          opened.push(url);
          return openRejects ? Promise.reject(new Error('not allowed')) : Promise.resolve(null);
        },
      },
    },
  };
}
function windowLike(url: string): WindowLike & { focused: number } {
  const w = {
    url,
    focused: 0,
    focus: () => {
      w.focused += 1;
      return Promise.resolve(w);
    },
  };
  return w;
}

describe('handleNotificationClick: focus an open window, else open the scope root (C22b-14)', () => {
  it('an open window: focuses it and opens none', async () => {
    const win = windowLike('http://127.0.0.1:4173/#/');
    const c = clickDeps([win]);
    await handleNotificationClick(c.deps);
    expect(win.focused).toBe(1);
    expect(c.opened).toEqual([]);
  });

  it('asks for window clients, uncontrolled ones included', async () => {
    const c = clickDeps([]);
    await handleNotificationClick(c.deps);
    expect(c.asked).toEqual([{ type: 'window', includeUncontrolled: true }]);
  });

  it('no open window: opens the scope root', async () => {
    const c = clickDeps([]);
    await handleNotificationClick(c.deps);
    expect(c.opened).toEqual(['http://127.0.0.1:4173/']);
  });

  it('never rejects, even when openWindow rejects', async () => {
    const c = clickDeps([], true);
    await expect(handleNotificationClick(c.deps)).resolves.toBeUndefined();
  });
});
