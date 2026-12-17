/**
 * The push sender's contract from both of its clients (plan v0.2 C22b acceptance: "the `core`
 * contract tests exercised from both the app's client and the CLI"; residue R7-08's detection,
 * its client half; C22b-01, C22b-19, C22b-20).
 *
 * One table of `{route, credential, body, expected}` runs against a real local sender
 * (`startSender`, test mode; R7P-03) through each client's own call site:
 *
 *   CLI  `packages/cli/src/push-client.ts`
 *          notifySender(fetch, {senderUrl, credential})              -> CallResult  (trip push)
 *          registerPushToken(fetch, {senderUrl, credential, token})  -> CallResult  (trip pair)
 *   app  `packages/app/src/push-client.ts` (pure, `fetch` injected; imported by relative path)
 *          postSubscription(fetch, {senderUrl, token}, subscriptionJson, digest = []) -> CallResult
 *
 * `CallResult` is core's `callPushSender` result: `{ok: true, value}` (204 -> `value: null`) or
 * `{ok: false, kind: 'unauthorized' | 'refused' | 'unreachable' | 'bad-reply', status?}`.
 *
 * Then the cross-credential matrix (C22b-19): one case per entry of `PUSH_SENDER_ROUTES` (test mode
 * on, so `testClock` counts), each presenting the other kind's valid credential, real params and a
 * valid body, the URL built with core's `pushRouteUrl`; each expects 401 with
 * `WWW-Authenticate: Bearer`. A guard checks the cases run equal the table.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@trip/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPushEndpoint, type PushEndpoint } from '../../../tests/support/push-endpoint.js';
import {
  OPERATOR,
  b64u,
  deadUrl,
  deliveryLog,
  http,
  registerToken,
  startTestSender,
  storeText,
  subIdOf,
  subscribeDevice,
  subscriptionJson,
  trySubscribe,
  waitFor,
  type TestSender,
} from '../../../tests/support/push-sender-cli.js';

type Obj = Record<string, unknown>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type CallResult =
  | { ok: true; value: unknown }
  | { ok: false; kind: 'unauthorized' | 'refused' | 'unreachable' | 'bad-reply'; status?: number };

// ---------- the two clients, loaded at call time so a missing one fails only its own cases ----------

interface CliClient {
  notifySender: (fetch: Fetch, o: { senderUrl: string; credential: string }) => Promise<CallResult>;
  registerPushToken: (
    fetch: Fetch,
    o: { senderUrl: string; credential: string; token: string },
  ) => Promise<CallResult>;
}
interface AppClient {
  postSubscription: (
    fetch: Fetch,
    o: { senderUrl: string; token: string },
    subscription: unknown,
    digest?: string[],
  ) => Promise<CallResult>;
}
async function cliClient(): Promise<CliClient> {
  const m = (await import('./push-client.js')) as unknown as Partial<CliClient>;
  if (typeof m.notifySender !== 'function' || typeof m.registerPushToken !== 'function') {
    throw new Error(
      'packages/cli/src/push-client.ts does not export notifySender, registerPushToken yet',
    );
  }
  return m as CliClient;
}
async function appClient(): Promise<AppClient> {
  const m = (await import('../../app/src/push-client.js')) as unknown as Partial<AppClient>;
  if (typeof m.postSubscription !== 'function') {
    throw new Error('packages/app/src/push-client.ts does not export postSubscription yet');
  }
  return m as AppClient;
}
function exportedCore(name: string): unknown {
  const value = (core as unknown as Obj)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
}
const pushRouteUrl = (senderUrl: string, name: string, params?: Record<string, string>): string =>
  (exportedCore('pushRouteUrl') as (s: string, n: string, p?: Record<string, string>) => string)(
    senderUrl,
    name,
    params,
  );

/** The real `fetch`, counting the calls that reached it. */
function countingFetch(): { fetch: Fetch; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push(url);
      return fetch(url, init);
    },
  };
}

// ---------- the sender and the fake ----------

const dirs: string[] = [];
let fake: PushEndpoint;
let sender: TestSender;
let dead: string;
/** A token registered in its own slot, so other cases' rotations leave it alone. */
let liveToken: string;

beforeAll(async () => {
  fake = await startPushEndpoint();
  const d = mkdtempSync(join(tmpdir(), 'trip-c22b-contract-'));
  dirs.push(d);
  sender = await startTestSender(join(d, 'state'));
  dead = await deadUrl();
  liveToken = b64u(32);
  await registerToken(sender.base, liveToken, 'contract-live');
});
afterAll(async () => {
  await sender.close();
  await fake.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ---------- the contract table (C22b-20) ----------

type Cred = 'operator' | 'token' | 'unknown';
type Url = 'sender' | 'dead';
interface Row {
  name: string;
  route: 'subscribe' | 'notify' | 'tokens';
  credential: Cred;
  url?: Url;
  /** A body the route's request decoder refuses: no request may leave the client. */
  badBody?: boolean;
  expected:
    | { ok: true }
    | {
        ok: false;
        kind: 'unauthorized' | 'refused' | 'unreachable' | 'bad-reply';
        status?: number;
      };
}

const TABLE: readonly Row[] = [
  { name: 'the token subscribes', route: 'subscribe', credential: 'token', expected: { ok: true } },
  {
    name: 'the operator credential is refused',
    route: 'subscribe',
    credential: 'operator',
    expected: { ok: false, kind: 'unauthorized', status: 401 },
  },
  {
    name: 'an unknown token is refused',
    route: 'subscribe',
    credential: 'unknown',
    expected: { ok: false, kind: 'unauthorized', status: 401 },
  },
  {
    name: 'an unreachable sender',
    route: 'subscribe',
    credential: 'token',
    url: 'dead',
    expected: { ok: false, kind: 'unreachable' },
  },
  {
    name: 'a subscription without keys is never sent',
    route: 'subscribe',
    credential: 'token',
    badBody: true,
    expected: { ok: false, kind: 'refused' },
  },
  {
    name: 'the operator notifies',
    route: 'notify',
    credential: 'operator',
    expected: { ok: true },
  },
  {
    name: 'a push sender token is refused',
    route: 'notify',
    credential: 'token',
    expected: { ok: false, kind: 'unauthorized', status: 401 },
  },
  {
    name: 'an unknown operator credential is refused',
    route: 'notify',
    credential: 'unknown',
    expected: { ok: false, kind: 'unauthorized', status: 401 },
  },
  {
    name: 'an unreachable sender',
    route: 'notify',
    credential: 'operator',
    url: 'dead',
    expected: { ok: false, kind: 'unreachable' },
  },
  {
    name: 'the operator registers a token',
    route: 'tokens',
    credential: 'operator',
    expected: { ok: true },
  },
  {
    name: 'a push sender token is refused',
    route: 'tokens',
    credential: 'token',
    expected: { ok: false, kind: 'unauthorized', status: 401 },
  },
  {
    name: 'an unknown operator credential is refused',
    route: 'tokens',
    credential: 'unknown',
    expected: { ok: false, kind: 'unauthorized', status: 401 },
  },
  {
    name: 'an unreachable sender',
    route: 'tokens',
    credential: 'operator',
    url: 'dead',
    expected: { ok: false, kind: 'unreachable' },
  },
  {
    name: 'a short token is never sent',
    route: 'tokens',
    credential: 'operator',
    badBody: true,
    expected: { ok: false, kind: 'refused' },
  },
];

const credentialOf = (c: Cred): string =>
  c === 'operator' ? OPERATOR : c === 'token' ? liveToken : b64u(32);

/** Runs one row through the client that calls its route; returns the result and the calls made. */
async function viaClient(row: Row): Promise<{ res: CallResult; calls: string[]; extra: Obj }> {
  const senderUrl = row.url === 'dead' ? dead : sender.base;
  const credential = credentialOf(row.credential);
  const { fetch, calls } = countingFetch();
  const extra: Obj = {};
  let res: CallResult;
  switch (row.route) {
    case 'subscribe': {
      const app = await appClient();
      const s = subscriptionJson(fake, `contract-${b64u(6)}`);
      extra['endpoint'] = s.endpoint;
      const body = row.badBody === true ? { endpoint: s.endpoint, expirationTime: null } : s;
      res = await app.postSubscription(fetch, { senderUrl, token: credential }, body);
      break;
    }
    case 'notify': {
      const c = await cliClient();
      res = await c.notifySender(fetch, { senderUrl, credential });
      break;
    }
    case 'tokens': {
      const c = await cliClient();
      // Its own slot is `default` (C22b-07): the token minted here is checked by subscribing.
      const token = row.badBody === true ? 'short' : b64u(32);
      extra['token'] = token;
      res = await c.registerPushToken(fetch, { senderUrl, credential, token });
      break;
    }
  }
  return { res, calls, extra };
}

describe('the contract table, through each client (C22b-20; R7-08)', () => {
  it('names the CLI call sites for notify and tokens and the app call site for subscribe', async () => {
    const c = await cliClient();
    const a = await appClient();
    expect(typeof c.notifySender).toBe('function');
    expect(typeof c.registerPushToken).toBe('function');
    expect(typeof a.postSubscription).toBe('function');
  });

  it.each(
    TABLE.map(
      (row) =>
        [`${row.route} (${row.route === 'subscribe' ? 'app' : 'CLI'}): ${row.name}`, row] as const,
    ),
  )('%s', async (_label, row) => {
    const { res, calls, extra } = await viaClient(row);
    if (row.expected.ok) {
      expect(res.ok, JSON.stringify(res)).toBe(true);
    } else if (row.badBody === true) {
      // Refused before the network: the request decoder said no.
      expect(res.ok).toBe(false);
      expect(calls).toEqual([]);
    } else {
      expect(res).toEqual(row.expected);
    }
    if (row.badBody !== true && row.url !== 'dead') expect(calls).toHaveLength(1);

    // What the success means on the sender's side.
    if (row.expected.ok && row.route === 'subscribe') {
      const endpoint = String(extra['endpoint']);
      expect(res).toEqual({ ok: true, value: { sub: subIdOf(endpoint) } });
      expect(storeText(sender.stateDir)).toContain(endpoint);
    }
    if (row.expected.ok && row.route === 'tokens') {
      expect(res).toEqual({ ok: true, value: null });
      // The token the CLI registered is one the app's client can subscribe with.
      const app = await appClient();
      const s = subscriptionJson(fake, `contract-registered-${b64u(6)}`);
      const sub = await app.postSubscription(
        countingFetch().fetch,
        { senderUrl: sender.base, token: String(extra['token']) },
        s,
      );
      expect(sub).toEqual({ ok: true, value: { sub: subIdOf(s.endpoint) } });
    }
    if (row.expected.ok && row.route === 'notify') {
      expect(res.ok && typeof res.value === 'object' && res.value !== null).toBe(true);
      const v = (res as { value: Obj }).value;
      expect(Object.keys(v).sort()).toEqual(['coalesced', 'sent']);
      expect(typeof v['sent']).toBe('number');
      expect(typeof v['coalesced']).toBe('boolean');
    }
    if (!res.ok && row.credential !== 'unknown') {
      // No result carries a credential (C22b-22).
      expect(JSON.stringify(res)).not.toContain(OPERATOR);
      expect(JSON.stringify(res)).not.toContain(liveToken);
    }
  });

  it('notify through the CLI client: the first sends to the subscribed device, the next in the window is coalesced', async () => {
    const d = mkdtempSync(join(tmpdir(), 'trip-c22b-contract-notify-'));
    dirs.push(d);
    const own = await startTestSender(join(d, 'state'));
    try {
      const token = b64u(32);
      await registerToken(own.base, token);
      const dev = await subscribeDevice(own.base, fake, token);
      const c = await cliClient();
      const first = await c.notifySender(countingFetch().fetch, {
        senderUrl: own.base,
        credential: OPERATOR,
      });
      expect(first).toEqual({ ok: true, value: { sent: 1, coalesced: false } });
      const second = await c.notifySender(countingFetch().fetch, {
        senderUrl: own.base,
        credential: OPERATOR,
      });
      expect(second).toEqual({ ok: true, value: { sent: 0, coalesced: true } });
      await waitFor(() => deliveryLog(own.stateDir).length > 0);
      const lines = deliveryLog(own.stateDir).filter(
        (l) => l.kind === 'data-updated' && l.sub === dev.sub,
      );
      expect(lines).toHaveLength(1);
    } finally {
      await own.close();
    }
  });

  it('registerPushToken through the CLI client rotates slot default: the old token is refused after', async () => {
    const d = mkdtempSync(join(tmpdir(), 'trip-c22b-contract-rotate-'));
    dirs.push(d);
    const own = await startTestSender(join(d, 'state'));
    try {
      const c = await cliClient();
      const a = b64u(32);
      const b = b64u(32);
      expect(
        await c.registerPushToken(countingFetch().fetch, {
          senderUrl: own.base,
          credential: OPERATOR,
          token: a,
        }),
      ).toEqual({ ok: true, value: null });
      expect((await trySubscribe(own.base, fake, a)).status).toBe(200);
      expect(
        await c.registerPushToken(countingFetch().fetch, {
          senderUrl: own.base,
          credential: OPERATOR,
          token: b,
        }),
      ).toEqual({ ok: true, value: null });
      expect((await trySubscribe(own.base, fake, a)).status).toBe(401);
      expect((await trySubscribe(own.base, fake, b)).status).toBe(200);
    } finally {
      await own.close();
    }
  });

  it('postSubscription sends digest [] by default and the digest it is given', async () => {
    const app = await appClient();
    const seen: unknown[] = [];
    const recording: Fetch = (url, init) => {
      seen.push(typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null);
      return fetch(url, init);
    };
    const s = subscriptionJson(fake, `contract-digest-${b64u(6)}`);
    const res = await app.postSubscription(
      recording,
      { senderUrl: sender.base, token: liveToken },
      s,
    );
    expect(res.ok).toBe(true);
    expect((seen[0] as Obj)['digest']).toEqual([]);
    expect(((seen[0] as Obj)['subscription'] as Obj)['endpoint']).toBe(s.endpoint);

    const digest = ['2099-01-01T08:00:00Z'];
    const again = await app.postSubscription(
      recording,
      { senderUrl: sender.base, token: liveToken },
      subscriptionJson(fake, `contract-digest-${b64u(6)}`),
      digest,
    );
    expect(again.ok).toBe(true);
    expect((seen[1] as Obj)['digest']).toEqual(digest);
  });
});

// ---------- the cross-credential matrix (C22b-19) ----------

const OCC = 'occ-1';
/** A valid body per route name; a route added later falls back to `{}` (401 comes first). */
function validBody(name: string, fresh: () => unknown): unknown {
  switch (name) {
    case 'subscribe':
      return fresh();
    case 'queuePut':
      return { deliverAt: '2099-01-01T00:00:00Z', ciphertext: b64u(64) };
    case 'queueDelete':
    case 'version':
      return undefined;
    case 'queueReplace':
      return { items: [] };
    case 'notify':
      return {};
    case 'tokens':
      return { token: b64u(32) };
    case 'testClock':
      return { advanceMs: 1 };
    default:
      return {};
  }
}

describe('cross-credential refusal, one case per route (C22b-19; C22a-02)', () => {
  const routes = core.PUSH_SENDER_ROUTES;
  const ran = new Set<string>();
  let sub = '';

  beforeAll(async () => {
    const dev = await subscribeDevice(sender.base, fake, liveToken);
    sub = dev.sub;
  });

  it('the table under test includes the test-only route (test mode is on)', () => {
    expect(routes.some((r) => r.testOnly)).toBe(true);
  });

  it.each(routes.map((r) => [`${r.method} ${r.path} (${r.name})`, r] as const))(
    '%s: the other kind of credential is refused, 401 Bearer',
    async (_label, route) => {
      const other = route.credential === 'token' ? OPERATOR : liveToken;
      const params: Record<string, string> = {};
      if (route.path.includes(':sub')) params['sub'] = sub;
      if (route.path.includes(':occurrenceId')) params['occurrenceId'] = OCC;
      const url = pushRouteUrl(sender.base, route.name, params);
      expect(url.startsWith(`${sender.base}/`)).toBe(true);
      const body = validBody(route.name, () => {
        const s = subscriptionJson(fake, `matrix-${b64u(6)}`);
        return { subscription: { endpoint: s.endpoint, keys: s.keys }, digest: [] };
      });
      const res = await http(sender.base, route.method, url, {
        cred: other,
        ...(body === undefined ? {} : { body }),
      });
      expect(res.status, res.text).toBe(401);
      expect(String(res.headers['www-authenticate'])).toMatch(/^Bearer/);
      ran.add(route.name);
    },
  );

  it('guard: one case ran for every route in PUSH_SENDER_ROUTES, no more, no fewer', () => {
    expect([...ran].sort()).toEqual(routes.map((r) => r.name).sort());
    expect(ran.size).toBe(routes.length);
  });
});
