/**
 * The push sender's one client, in `core` (plan v0.2 C22b; DESIGN-v25 §14.1; residue R7-08's
 * client half, C22b-01, C22b-02, C22b-03, C22b-22).
 *
 *   pushRouteUrl(senderUrl, name, params?) -> string
 *     `new URL(route.path with params filled, senderUrl + '/' unless it ends in '/')`; throws on
 *     an unknown route, a missing parameter or an ill-formed one (never fetching anything).
 *   callPushSender(fetch, {senderUrl, credential, route, params?, body?})
 *     -> {ok: true, value} | {ok: false, kind: 'unauthorized' | 'refused' | 'unreachable' |
 *        'bad-reply', status?}
 *     checks `body` with the route's request decoder before any call; sends it as JSON with
 *     `Authorization: Bearer <credential>` and `content-type: application/json`; decodes the
 *     reply with the route's response decoder (`value` null for a route answering 204).
 *   PushMessage = {kind: 'data-updated'} | {kind: 'digest'}
 *   encodePushMessage(message) -> '{"kind":"…"}'   (the bytes the sender encrypts today)
 *   decodePushMessage(text) -> PushMessage | null  (strict)
 *
 * `fetch` is injected: a recording fake answers each test.
 */
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

type Obj = Record<string, unknown>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type CallResult =
  | { ok: true; value: unknown }
  | { ok: false; kind: 'unauthorized' | 'refused' | 'unreachable' | 'bad-reply'; status?: number };
interface CallOpts {
  senderUrl: string;
  credential: string;
  route: string;
  params?: Record<string, string>;
  body?: unknown;
}
type PushMessage = { kind: 'data-updated' } | { kind: 'digest' };

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const pushRouteUrl = (senderUrl: string, name: string, params?: Record<string, string>): string =>
  (exported('pushRouteUrl') as (s: string, n: string, p?: Record<string, string>) => string)(
    senderUrl,
    name,
    params,
  );
const callPushSender = (fetch: Fetch, opts: CallOpts): Promise<CallResult> =>
  (exported('callPushSender') as (f: Fetch, o: CallOpts) => Promise<CallResult>)(fetch, opts);
const encodePushMessage = (m: PushMessage): string =>
  (exported('encodePushMessage') as (m: PushMessage) => string)(m);
const decodePushMessage = (text: string): PushMessage | null =>
  (exported('decodePushMessage') as (t: string) => PushMessage | null)(text);

const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const SENDER = 'https://push.example.org';
const TOKEN = b64u(32);
const OPERATOR = b64u(32);
const SUB = crypto.createHash('sha256').update('x').digest('base64url');

/** A browser-like subscription's `toJSON()`, with a real P-256 point and a 16-byte secret. */
function subscriptionJson(endpoint = 'https://push.example.net/send/abc'): Obj {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return {
    endpoint,
    expirationTime: null,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: b64u(16) },
  };
}

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}
/** A fetch answering every call with `reply()`, recording each call. */
function fakeFetch(reply: () => Response | Promise<Response>): { fetch: Fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch: Fetch = async (url, init) => {
    const body = init?.body;
    seen.push({
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: new Headers(init?.headers),
      body: typeof body === 'string' ? body : body == null ? null : '<non-string body>',
    });
    return reply();
  };
  return { fetch, seen };
}
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---------- pushRouteUrl ----------

describe('pushRouteUrl: senderUrl joined with a route path (C22b-01, C22b-02)', () => {
  it('a senderUrl without a trailing slash gets one: https://push.example.org + v1/subscribe', () => {
    expect(pushRouteUrl(SENDER, 'subscribe')).toBe('https://push.example.org/v1/subscribe');
  });

  it('a senderUrl with a trailing slash is not doubled', () => {
    expect(pushRouteUrl(`${SENDER}/`, 'notify')).toBe('https://push.example.org/v1/notify');
  });

  it('a senderUrl with a port keeps it', () => {
    expect(pushRouteUrl('http://127.0.0.1:8123', 'tokens')).toBe('http://127.0.0.1:8123/v1/tokens');
  });

  it('a senderUrl carrying a path keeps the path (the proxy strips it, C22b-02)', () => {
    expect(pushRouteUrl('https://example.org/push', 'version')).toBe(
      'https://example.org/push/v1/version',
    );
    expect(pushRouteUrl('https://example.org/push/', 'version')).toBe(
      'https://example.org/push/v1/version',
    );
  });

  it('fills :sub and :occurrenceId', () => {
    expect(pushRouteUrl(SENDER, 'queuePut', { sub: SUB, occurrenceId: 'occ-1' })).toBe(
      `https://push.example.org/v1/subscriptions/${SUB}/queue/occ-1`,
    );
    expect(pushRouteUrl(SENDER, 'queueReplace', { sub: SUB })).toBe(
      `https://push.example.org/v1/subscriptions/${SUB}/queue`,
    );
  });

  it('every route in PUSH_SENDER_ROUTES builds a URL its own matcher maps back to it', () => {
    const routes = exported('PUSH_SENDER_ROUTES') as readonly { name: string; method: string }[];
    const match = exported('matchPushRoute') as (
      m: string,
      p: string,
      o: { testMode: boolean },
    ) => { ok: boolean; name?: string };
    for (const route of routes) {
      const url = new URL(pushRouteUrl(SENDER, route.name, { sub: SUB, occurrenceId: 'occ-1' }));
      const got = match(route.method, url.pathname.replace(/^\/+/, ''), { testMode: true });
      expect(got, route.name).toMatchObject({ ok: true, name: route.name });
    }
  });

  it('refuses a missing parameter', () => {
    exported('pushRouteUrl'); // the refusal must come from the function, not its absence
    expect(() => pushRouteUrl(SENDER, 'queuePut', { sub: SUB })).toThrow();
    expect(() => pushRouteUrl(SENDER, 'queueReplace')).toThrow();
  });

  it.each(['a/b', '..', '.', 'x y', '', '%2F', 'occ?x=1', 'occ#frag'])(
    'refuses an ill-formed parameter %j rather than encode it into another path',
    (bad) => {
      exported('pushRouteUrl'); // the refusal must come from the function, not its absence
      expect(() => pushRouteUrl(SENDER, 'queueDelete', { sub: SUB, occurrenceId: bad })).toThrow();
      expect(() => pushRouteUrl(SENDER, 'queueReplace', { sub: bad })).toThrow();
    },
  );

  it('refuses a route name the table does not have', () => {
    exported('pushRouteUrl'); // the refusal must come from the function, not its absence
    expect(() => pushRouteUrl(SENDER, 'unsubscribe')).toThrow();
  });

  it('refuses a senderUrl that is not http(s)', () => {
    exported('pushRouteUrl'); // the refusal must come from the function, not its absence
    expect(() => pushRouteUrl('ftp://push.example.org', 'notify')).toThrow();
    expect(() => pushRouteUrl('not a url', 'notify')).toThrow();
  });
});

// ---------- callPushSender: the request ----------

describe('callPushSender: the request it sends (C22b-01)', () => {
  it('POSTs subscribe to the route URL with Bearer <credential> and content-type application/json', async () => {
    const { fetch, seen } = fakeFetch(() => json(200, { sub: SUB }));
    const body = { subscription: subscriptionJson(), digest: [] };
    await callPushSender(fetch, { senderUrl: SENDER, credential: TOKEN, route: 'subscribe', body });
    expect(seen).toHaveLength(1);
    const [call] = seen;
    expect(call?.url).toBe('https://push.example.org/v1/subscribe');
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers.get('content-type')).toMatch(/^application\/json/);
  });

  it('the sent body is JSON the route request decoder accepts, carrying the subscription', async () => {
    const { fetch, seen } = fakeFetch(() => json(200, { sub: SUB }));
    const sub = subscriptionJson();
    await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: TOKEN,
      route: 'subscribe',
      body: { subscription: sub, digest: [] },
    });
    const sent = JSON.parse(seen[0]?.body ?? 'null') as unknown;
    const decode = exported('decodeSubscribeRequest') as (v: unknown) => { ok: boolean };
    expect(decode(sent).ok).toBe(true);
    expect((sent as { subscription: Obj }).subscription['endpoint']).toBe(sub['endpoint']);
  });

  it('a body the route request decoder refuses is never sent: no fetch, ok false', async () => {
    const { fetch, seen } = fakeFetch(() => json(200, { sub: SUB }));
    const res = await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: TOKEN,
      route: 'subscribe',
      body: { subscription: { endpoint: 'https://push.example.net/x' }, digest: [] },
    });
    expect(seen).toHaveLength(0);
    expect(res.ok).toBe(false);
  });

  it('a tokens body with a short token is refused before any call', async () => {
    const { fetch, seen } = fakeFetch(() => new Response(null, { status: 204 }));
    const res = await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: OPERATOR,
      route: 'tokens',
      body: { token: 'short' },
    });
    expect(seen).toHaveLength(0);
    expect(res.ok).toBe(false);
  });

  it('notify sends {} with the operator credential', async () => {
    const { fetch, seen } = fakeFetch(() => json(200, { sent: 1, coalesced: false }));
    await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: OPERATOR,
      route: 'notify',
      body: {},
    });
    expect(seen[0]?.url).toBe('https://push.example.org/v1/notify');
    expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${OPERATOR}`);
    expect(JSON.parse(seen[0]?.body ?? 'null')).toEqual({});
  });

  it('GET version sends no body', async () => {
    const { fetch, seen } = fakeFetch(() => json(200, { sha: null }));
    await callPushSender(fetch, { senderUrl: SENDER, credential: OPERATOR, route: 'version' });
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.body).toBeNull();
  });

  it('queueDelete fills its params into the URL and uses DELETE', async () => {
    const { fetch, seen } = fakeFetch(() => new Response(null, { status: 204 }));
    await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: TOKEN,
      route: 'queueDelete',
      params: { sub: SUB, occurrenceId: 'occ-1' },
    });
    expect(seen[0]?.method).toBe('DELETE');
    expect(seen[0]?.url).toBe(`https://push.example.org/v1/subscriptions/${SUB}/queue/occ-1`);
  });
});

// ---------- callPushSender: the reply ----------

describe('callPushSender: the reply, decoded or a typed failure (C22b-01)', () => {
  const subscribe = (fetch: Fetch): Promise<CallResult> =>
    callPushSender(fetch, {
      senderUrl: SENDER,
      credential: TOKEN,
      route: 'subscribe',
      body: { subscription: subscriptionJson(), digest: [] },
    });

  it('200 with a valid body: {ok: true, value} as the response decoder gives it', async () => {
    const { fetch } = fakeFetch(() => json(200, { sub: SUB }));
    expect(await subscribe(fetch)).toEqual({ ok: true, value: { sub: SUB } });
  });

  it('notify 200: {ok: true, value: {sent, coalesced}}', async () => {
    const { fetch } = fakeFetch(() => json(200, { sent: 2, coalesced: false }));
    const res = await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: OPERATOR,
      route: 'notify',
      body: {},
    });
    expect(res).toEqual({ ok: true, value: { sent: 2, coalesced: false } });
  });

  it('a 204 route (tokens): {ok: true, value: null}', async () => {
    const { fetch } = fakeFetch(() => new Response(null, { status: 204 }));
    const res = await callPushSender(fetch, {
      senderUrl: SENDER,
      credential: OPERATOR,
      route: 'tokens',
      body: { token: TOKEN },
    });
    expect(res).toEqual({ ok: true, value: null });
  });

  it('401: kind unauthorized, status 401', async () => {
    const { fetch } = fakeFetch(() => json(401, { error: 'unauthorized' }));
    expect(await subscribe(fetch)).toEqual({ ok: false, kind: 'unauthorized', status: 401 });
  });

  it.each([400, 403, 404, 405, 413])('%i: kind refused, with the status', async (status) => {
    const { fetch } = fakeFetch(() => json(status, { error: 'no' }));
    expect(await subscribe(fetch)).toEqual({ ok: false, kind: 'refused', status });
  });

  it('a fetch that rejects: kind unreachable, no status', async () => {
    const res = await subscribe(() => Promise.reject(new TypeError('fetch failed')));
    expect(res).toEqual({ ok: false, kind: 'unreachable' });
  });

  it('200 whose body is not JSON: kind bad-reply, status 200', async () => {
    const { fetch } = fakeFetch(() => new Response('<html>proxy</html>', { status: 200 }));
    expect(await subscribe(fetch)).toEqual({ ok: false, kind: 'bad-reply', status: 200 });
  });

  it('200 whose JSON the response decoder refuses: kind bad-reply, status 200', async () => {
    const { fetch } = fakeFetch(() => json(200, { sub: 'short', extra: 1 }));
    expect(await subscribe(fetch)).toEqual({ ok: false, kind: 'bad-reply', status: 200 });
  });

  it('never resolves with the credential anywhere in the result, even when fetch throws it (C22b-22)', async () => {
    const results = [
      await subscribe(() => Promise.reject(new TypeError(`Invalid header "Bearer ${TOKEN}"`))),
      await subscribe(fakeFetch(() => json(401, { error: TOKEN })).fetch),
      await subscribe(fakeFetch(() => new Response(TOKEN, { status: 200 })).fetch),
    ];
    for (const res of results) expect(JSON.stringify(res)).not.toContain(TOKEN);
  });

  it('never rejects: a fetch that throws synchronously is unreachable', async () => {
    const res = await subscribe(() => {
      throw new Error('boom');
    });
    expect(res).toEqual({ ok: false, kind: 'unreachable' });
  });
});

// ---------- push message kinds ----------

describe('PushMessage: one shape for the sender and the service worker (C22b-03)', () => {
  it('encodes data-updated as the exact bytes the sender sends today', () => {
    expect(encodePushMessage({ kind: 'data-updated' })).toBe('{"kind":"data-updated"}');
    expect(encodePushMessage({ kind: 'digest' })).toBe('{"kind":"digest"}');
  });

  it('decode(encode(m)) is m for both kinds', () => {
    for (const m of [{ kind: 'data-updated' }, { kind: 'digest' }] as const) {
      expect(decodePushMessage(encodePushMessage(m))).toEqual(m);
    }
  });

  it.each([
    '',
    'not json',
    'null',
    '[]',
    '"data-updated"',
    '{}',
    '{"kind":1}',
    '{"kind":"sealed"}',
    '{"kind":"other"}',
    '{"kind":"data-updated","extra":true}',
    '{"Kind":"data-updated"}',
  ])('decodes %j to null (strict)', (text) => {
    expect(decodePushMessage(text)).toBeNull();
  });
});
