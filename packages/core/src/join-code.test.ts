/**
 * The join code, its host check and the room's topics (plan v0.2 C19; DESIGN §10 "Overrides may
 * only name allowlisted hosts", §12.3, §12.4; design:D87, design:D116, design:D117; residue R7-10;
 * spec `.ai/reports/35-join-code-crypto-spec.md` H1, H2, H6, H8).
 *
 *   JOIN_CODE_PREFIX = 'trip1:'
 *   encodeJoinCode(code) -> 'trip1:' + raw JSON
 *   decodeJoinCode(text, {allowlist?}) -> {ok: true, code} | {ok: false, reason}
 *   checkJoinCodeHosts(code, allowlist) -> {ok: true} | {ok: false, reason}
 *   toOrigin(hostOrUrl), buildAllowlist(config, plugins)   (moved from the app's deploy)
 *   DEFAULT_TOPIC_ROOT = 'trip'; roomTopics(code, configTopicRoot?) -> {bundle, ops, ack}
 *
 * A code is `{v: 1, room, key, relay?: {url, topicRoot?, user, pass}, source?, push?: {senderUrl,
 * vapidPublicKey, token}}`; room = 16 bytes base64url (22 chars), key = 32 bytes base64url (43
 * chars). Decoding is strict, and a reason never carries the key or the relay pass.
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

type Obj = Record<string, unknown>;
type Decoded = { ok: true; code: Obj } | { ok: false; reason: string };
type Checked = { ok: true } | { ok: false; reason: string };
interface AllowlistEntry {
  origin: string;
  key: string;
}
interface Topics {
  bundle: string;
  ops: string;
  ack: string;
}

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const encodeJoinCode = (code: Obj): string =>
  (exported('encodeJoinCode') as (c: Obj) => string)(code);
const decodeJoinCode = (text: string, opts?: { allowlist?: AllowlistEntry[] }): Decoded =>
  (exported('decodeJoinCode') as (t: string, o?: unknown) => Decoded)(text, opts);
const checkJoinCodeHosts = (code: Obj, allowlist: AllowlistEntry[]): Checked =>
  (exported('checkJoinCodeHosts') as (c: Obj, a: AllowlistEntry[]) => Checked)(code, allowlist);
const toOrigin = (hostOrUrl: string): string =>
  (exported('toOrigin') as (h: string) => string)(hostOrUrl);
const buildAllowlist = (config: Obj): AllowlistEntry[] =>
  (exported('buildAllowlist') as (c: Obj, p: unknown[]) => AllowlistEntry[])(config, []);
const roomTopics = (code: Obj, configTopicRoot?: string): Topics =>
  (exported('roomTopics') as (c: Obj, r?: string) => Topics)(code, configTopicRoot);

// ---------- synthetic values ----------

const bytes = (n: number, from: number): Buffer =>
  Buffer.from(Array.from({ length: n }, (_, i) => (from + i) % 256));
const ROOM = bytes(16, 17).toString('base64url'); // 22 chars
const KEY = bytes(32, 1).toString('base64url'); // 43 chars
const PASS = 'relay-pass-SYNTHETIC-7f3a';
const TOKEN = 'sender-token-SYNTHETIC-91c2';

const MIN: Obj = { v: 1, room: ROOM, key: KEY };
const RELAY = {
  url: 'wss://relay.example.org:8884/mqtt',
  topicRoot: 'trips-demo',
  user: 'demo-user',
  pass: PASS,
};
const PUSH = {
  senderUrl: 'https://push.example.org/v1',
  vapidPublicKey: bytes(65, 4).toString('base64url'),
  token: TOKEN,
};
const FULL: Obj = {
  v: 1,
  relay: RELAY,
  room: ROOM,
  key: KEY,
  source: { kind: 'github', repo: 'example-owner/example-data', branch: 'main' },
  push: PUSH,
};

const without = (o: Obj, ...keys: string[]): Obj =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const raw = (doc: unknown): string => `trip1:${JSON.stringify(doc)}`;
const refused = (r: Decoded): string => {
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.reason;
};

/** §10's message, with X = host[:port]. */
const denial = (hostPort: string): string =>
  `this deployment doesn't allow host ${hostPort}; ask its operator to add it to extraHosts`;

const config = (over: Obj = {}): Obj => ({ v: 1, seeders: {}, ...over });

// ---------- tests ----------

describe('JOIN_CODE_PREFIX (H8)', () => {
  it("is 'trip1:'", () => {
    expect(exported('JOIN_CODE_PREFIX')).toBe('trip1:');
  });
});

describe('encodeJoinCode / decodeJoinCode: round trip (H1; DESIGN §12.4)', () => {
  it('a minimal code (v, room, key) round-trips', () => {
    const r = decodeJoinCode(encodeJoinCode(MIN));
    expect(r).toEqual({ ok: true, code: MIN });
  });

  it('a code with every field round-trips', () => {
    const r = decodeJoinCode(encodeJoinCode(FULL));
    expect(r).toEqual({ ok: true, code: FULL });
  });

  it("is 'trip1:' followed by raw JSON of the code (no base64)", () => {
    const text = encodeJoinCode(FULL);
    expect(text.startsWith('trip1:')).toBe(true);
    expect(JSON.parse(text.slice('trip1:'.length))).toEqual(FULL);
  });

  it('relay without topicRoot is valid', () => {
    const relay = without(RELAY, 'topicRoot');
    const code = { ...MIN, relay };
    expect(decodeJoinCode(raw(code))).toEqual({ ok: true, code });
  });

  it('a realistic full code stays near the ~400-character QR estimate (under 512)', () => {
    expect(encodeJoinCode(FULL).length).toBeLessThan(512);
  });
});

describe('decodeJoinCode: strict denials (H1)', () => {
  it('refuses a wrong prefix', () => {
    expect(refused(decodeJoinCode(`trip2:${JSON.stringify(MIN)}`))).toMatch(/trip1:/);
    refused(decodeJoinCode(`trippat1:${JSON.stringify(MIN)}`));
    refused(decodeJoinCode(JSON.stringify(MIN)));
  });

  it('refuses v other than the number 1', () => {
    refused(decodeJoinCode(raw({ ...MIN, v: 2 })));
    refused(decodeJoinCode(raw({ ...MIN, v: '1' })));
    refused(decodeJoinCode(raw(without(MIN, 'v'))));
  });

  it('refuses an unknown top-level key', () => {
    refused(decodeJoinCode(raw({ ...MIN, pat: 'x' })));
  });

  it('refuses an unknown key inside relay or push', () => {
    refused(decodeJoinCode(raw({ ...MIN, relay: { ...RELAY, extra: 1 } })));
    refused(decodeJoinCode(raw({ ...MIN, push: { ...PUSH, extra: 1 } })));
  });

  it('refuses a missing room or key', () => {
    refused(decodeJoinCode(raw({ v: 1, key: KEY })));
    refused(decodeJoinCode(raw({ v: 1, room: ROOM })));
  });

  it('refuses a room that is not 22 base64url characters', () => {
    refused(decodeJoinCode(raw({ ...MIN, room: ROOM.slice(1) })));
    refused(decodeJoinCode(raw({ ...MIN, room: `${ROOM}A` })));
    refused(decodeJoinCode(raw({ ...MIN, room: `${ROOM.slice(1)}/` })));
    refused(decodeJoinCode(raw({ ...MIN, room: `${ROOM.slice(1)}+` })));
    refused(decodeJoinCode(raw({ ...MIN, room: `${ROOM.slice(1)}#` })));
  });

  it('refuses a key that is not 43 base64url characters', () => {
    refused(decodeJoinCode(raw({ ...MIN, key: KEY.slice(1) })));
    refused(decodeJoinCode(raw({ ...MIN, key: `${KEY}A` })));
    refused(decodeJoinCode(raw({ ...MIN, key: `${KEY.slice(1)}+` })));
    refused(decodeJoinCode(raw({ ...MIN, key: `${KEY.slice(1)}=` })));
  });

  it('refuses a relay missing url, user or pass', () => {
    for (const field of ['url', 'user', 'pass']) {
      const relay = Object.fromEntries(Object.entries(RELAY).filter(([k]) => k !== field));
      refused(decodeJoinCode(raw({ ...MIN, relay })));
    }
  });

  it('refuses a push missing senderUrl, vapidPublicKey or token', () => {
    for (const field of ['senderUrl', 'vapidPublicKey', 'token']) {
      const push = Object.fromEntries(Object.entries(PUSH).filter(([k]) => k !== field));
      refused(decodeJoinCode(raw({ ...MIN, push })));
    }
  });

  it('refuses non-JSON after the prefix', () => {
    refused(decodeJoinCode('trip1:{not json'));
    refused(decodeJoinCode('trip1:'));
  });

  it('refuses JSON that is not an object', () => {
    refused(decodeJoinCode('trip1:[1]'));
    refused(decodeJoinCode('trip1:null'));
    refused(decodeJoinCode('trip1:"x"'));
  });
});

describe('decodeJoinCode: a reason never carries the key or the relay pass (H1; CR1)', () => {
  const cases: [string, string][] = [
    ['unknown key', raw({ ...FULL, extra: 1 })],
    ['v 2', raw({ ...FULL, v: 2 })],
    ['bad room', raw({ ...FULL, room: 'short' })],
    ['key one short', raw({ ...FULL, key: KEY.slice(1) })],
    ['key with +', raw({ ...FULL, key: `${KEY.slice(1)}+` })],
    ['relay missing user', raw({ ...FULL, relay: { url: RELAY.url, pass: PASS } })],
    ['relay pass not a string', raw({ ...FULL, relay: { ...RELAY, pass: [PASS] } })],
    [
      'push missing token',
      raw({ ...FULL, push: { senderUrl: PUSH.senderUrl, vapidPublicKey: 'x' } }),
    ],
    ['truncated JSON', `trip1:${JSON.stringify(FULL).slice(0, -2)}`],
  ];
  for (const [name, text] of cases) {
    it(`${name}: refused, and the reason names neither secret`, () => {
      const reason = refused(decodeJoinCode(text));
      expect(reason.length).toBeGreaterThan(0);
      expect(reason).not.toContain(KEY);
      expect(reason).not.toContain(KEY.slice(1));
      expect(reason).not.toContain(PASS);
      expect(reason).not.toContain(TOKEN);
    });
  }

  it('a host denial names the host, never the key or pass', () => {
    const reason = refused(
      decodeJoinCode(encodeJoinCode(FULL), { allowlist: buildAllowlist(config()) }),
    );
    expect(reason).not.toContain(KEY);
    expect(reason).not.toContain(PASS);
  });
});

describe('toOrigin and buildAllowlist from core (H6; moved from the app deploy)', () => {
  it('toOrigin keeps a given scheme and port, drops a path, and makes a bare host https', () => {
    expect(toOrigin('wss://relay.example.org:8884/mqtt')).toBe('wss://relay.example.org:8884');
    expect(toOrigin('relay.example.org')).toBe('https://relay.example.org');
  });

  it('toOrigin refuses a wildcard or a CSP metacharacter, naming the value', () => {
    expect(() => toOrigin('*.example.org')).toThrow(/\*\.example\.org/);
    expect(() => toOrigin('relay.example.org;')).toThrow(/relay\.example\.org;/);
  });

  it('buildAllowlist holds self, the github API, the relay, the push sender and extraHosts', () => {
    const origins = buildAllowlist(
      config({
        relay: { url: 'wss://relay.example.org/mqtt' },
        push: { senderUrl: 'https://push.example.org/v1' },
        extraHosts: ['extra.example.net'],
      }),
    ).map((e) => e.origin);
    expect(origins).toEqual(
      expect.arrayContaining([
        "'self'",
        'https://api.github.com',
        'wss://relay.example.org',
        'https://push.example.org',
        'https://extra.example.net',
      ]),
    );
  });
});

describe('checkJoinCodeHosts: overrides only name allowlisted hosts (H6; DESIGN §10, §12.4; R7-10)', () => {
  const RELAY_CODE: Obj = { ...MIN, relay: { ...RELAY, url: 'wss://relay.example.org/mqtt' } };

  it("a relay host outside the allowlist is rejected with §10's message naming the host", () => {
    expect(checkJoinCodeHosts(RELAY_CODE, buildAllowlist(config()))).toEqual({
      ok: false,
      reason: denial('relay.example.org'),
    });
  });

  it("a push senderUrl host outside the allowlist is rejected with §10's message", () => {
    const code = { ...MIN, push: PUSH };
    expect(checkJoinCodeHosts(code, buildAllowlist(config()))).toEqual({
      ok: false,
      reason: denial('push.example.org'),
    });
  });

  it('the message names host:port when the URL carries a port', () => {
    const code = { ...MIN, relay: RELAY }; // wss://relay.example.org:8884/mqtt
    expect(checkJoinCodeHosts(code, buildAllowlist(config()))).toEqual({
      ok: false,
      reason: denial('relay.example.org:8884'),
    });
  });

  it('a relay matching config relay.url is admitted', () => {
    const allowlist = buildAllowlist(config({ relay: { url: 'wss://relay.example.org/other' } }));
    expect(checkJoinCodeHosts(RELAY_CODE, allowlist)).toEqual({ ok: true });
  });

  it('an allowlisted https host (a bare extraHosts entry) admits a wss relay on it', () => {
    const allowlist = buildAllowlist(config({ extraHosts: ['relay.example.org'] }));
    expect(checkJoinCodeHosts(RELAY_CODE, allowlist)).toEqual({ ok: true });
  });

  it('an allowlisted http host admits a ws relay on it', () => {
    const allowlist = buildAllowlist(config({ extraHosts: ['http://relay.example.org'] }));
    const code = { ...MIN, relay: { ...RELAY, url: 'ws://relay.example.org/mqtt' } };
    expect(checkJoinCodeHosts(code, allowlist)).toEqual({ ok: true });
  });

  it('an allowlisted https host does not admit a plain ws relay (no downgrade, as the CSP)', () => {
    const allowlist = buildAllowlist(config({ extraHosts: ['relay.example.org'] }));
    const code = { ...MIN, relay: { ...RELAY, url: 'ws://relay.example.org/mqtt' } };
    expect(checkJoinCodeHosts(code, allowlist).ok).toBe(false);
  });

  it('a port mismatch is rejected, naming the code’s host:port', () => {
    const allowlist = buildAllowlist(
      config({ relay: { url: 'wss://relay.example.org:8884/mqtt' } }),
    );
    const code = { ...MIN, relay: { ...RELAY, url: 'wss://relay.example.org:9001/mqtt' } };
    expect(checkJoinCodeHosts(code, allowlist)).toEqual({
      ok: false,
      reason: denial('relay.example.org:9001'),
    });
  });

  it('a host that only shares a suffix with an allowlisted one is rejected', () => {
    const allowlist = buildAllowlist(config({ extraHosts: ['example.org'] }));
    expect(checkJoinCodeHosts(RELAY_CODE, allowlist)).toEqual({
      ok: false,
      reason: denial('relay.example.org'),
    });
  });

  it('a code with neither relay nor push passes any allowlist', () => {
    expect(checkJoinCodeHosts(MIN, buildAllowlist(config()))).toEqual({ ok: true });
  });

  it('both hosts allowlisted: the full code passes', () => {
    const allowlist = buildAllowlist(
      config({ extraHosts: ['relay.example.org:8884', 'push.example.org'] }),
    );
    expect(checkJoinCodeHosts(FULL, allowlist)).toEqual({ ok: true });
  });
});

describe('checkJoinCodeHosts: a reason names the field, never the URL (C19 fix SEC-1; H1)', () => {
  const SECRET = 'userinfo-pass-SYNTHETIC-3b8e';
  const admitsRelay = (): AllowlistEntry[] =>
    buildAllowlist(config({ extraHosts: ['relay.example.org', 'push.example.org'] }));

  it('an unparseable relay url: the reason names relay.url and carries no part of the url', () => {
    const code = { ...MIN, relay: { ...RELAY, url: `wss://example.org:${SECRET}@[bad` } };
    const r = checkJoinCodeHosts(code, admitsRelay());
    expect(r.ok).toBe(false);
    const reason = r.ok ? '' : r.reason;
    expect(reason).toContain('relay.url');
    expect(reason).not.toContain(SECRET);
    expect(reason).not.toContain('[bad');
  });

  it('an unparseable push senderUrl: the reason names push.senderUrl, no url', () => {
    const code = { ...MIN, push: { ...PUSH, senderUrl: `https://example.org:${SECRET}@[bad` } };
    const r = checkJoinCodeHosts(code, admitsRelay());
    expect(r.ok).toBe(false);
    const reason = r.ok ? '' : r.reason;
    expect(reason).toContain('push.senderUrl');
    expect(reason).not.toContain(SECRET);
  });

  it('a relay url with userinfo on an allowlisted host is refused outright, naming relay.url', () => {
    const code = { ...MIN, relay: { ...RELAY, url: `wss://u:${SECRET}@relay.example.org/mqtt` } };
    const r = checkJoinCodeHosts(code, admitsRelay());
    expect(r.ok).toBe(false);
    const reason = r.ok ? '' : r.reason;
    expect(reason).toContain('relay.url');
    expect(reason).not.toContain(SECRET);
  });

  it('a push senderUrl with a bare username on an allowlisted host is refused too', () => {
    const code = { ...MIN, push: { ...PUSH, senderUrl: 'https://someone@push.example.org/v1' } };
    const r = checkJoinCodeHosts(code, admitsRelay());
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.reason).toContain('push.senderUrl');
  });

  it('the decoder refuses userinfo in a relay or push url, the secret not in the reason', () => {
    for (const code of [
      { ...MIN, relay: { ...RELAY, url: `wss://u:${SECRET}@relay.example.org/mqtt` } },
      { ...MIN, push: { ...PUSH, senderUrl: `https://u:${SECRET}@push.example.org/v1` } },
    ]) {
      expect(refused(decodeJoinCode(raw(code)))).not.toContain(SECRET);
    }
  });
});

describe('encodeJoinCode: canonical key order, so decode then encode is byte-identical (C19 fix)', () => {
  it('encode(decode(encode(FULL))) is the same string, topicRoot included', () => {
    const text = encodeJoinCode(FULL);
    const r = decodeJoinCode(text);
    if (!r.ok) throw new Error(r.reason);
    expect(encodeJoinCode(r.code)).toBe(text);
  });

  it('the same code with its keys in another order encodes to the same string', () => {
    const shuffled: Obj = {
      push: { token: TOKEN, vapidPublicKey: PUSH.vapidPublicKey, senderUrl: PUSH.senderUrl },
      key: KEY,
      source: { branch: 'main', repo: 'example-owner/example-data', kind: 'github' },
      room: ROOM,
      relay: { pass: PASS, user: RELAY.user, topicRoot: RELAY.topicRoot, url: RELAY.url },
      v: 1,
    };
    expect(encodeJoinCode(shuffled)).toBe(encodeJoinCode(FULL));
  });

  it('a raw code with relay keys out of order decodes and re-encodes in canonical order', () => {
    const text = raw({
      v: 1,
      relay: { url: RELAY.url, user: RELAY.user, pass: PASS, topicRoot: RELAY.topicRoot },
      room: ROOM,
      key: KEY,
    });
    const r = decodeJoinCode(text);
    if (!r.ok) throw new Error(r.reason);
    expect(encodeJoinCode(r.code)).toBe(encodeJoinCode({ ...MIN, relay: RELAY }));
    expect(Object.keys(r.code['relay'] as Obj)).toEqual(['url', 'topicRoot', 'user', 'pass']);
  });
});

describe('decodeJoinCode with an allowlist: parse, then check hosts (H6)', () => {
  it("refuses a well-formed code whose relay host is not allowlisted, with §10's message", () => {
    const r = decodeJoinCode(encodeJoinCode({ ...MIN, relay: RELAY }), {
      allowlist: buildAllowlist(config()),
    });
    expect(r).toEqual({ ok: false, reason: denial('relay.example.org:8884') });
  });

  it('admits the same code when its hosts are allowlisted', () => {
    const code = { ...MIN, relay: RELAY };
    const r = decodeJoinCode(encodeJoinCode(code), {
      allowlist: buildAllowlist(config({ relay: { url: RELAY.url } })),
    });
    expect(r).toEqual({ ok: true, code });
  });
});

describe('roomTopics: <topicRoot>/<room>/{bundle,ops,ack} (H2; DESIGN §12.3)', () => {
  it("DEFAULT_TOPIC_ROOT is 'trip'", () => {
    expect(exported('DEFAULT_TOPIC_ROOT')).toBe('trip');
  });

  it("uses the join code's relay.topicRoot first", () => {
    expect(roomTopics({ ...MIN, relay: RELAY }, 'from-config')).toEqual({
      bundle: `trips-demo/${ROOM}/bundle`,
      ops: `trips-demo/${ROOM}/ops`,
      ack: `trips-demo/${ROOM}/ack`,
    });
  });

  it("falls back to the config's topicRoot when the code has none", () => {
    const relay = without(RELAY, 'topicRoot');
    expect(roomTopics({ ...MIN, relay }, 'from-config').ops).toBe(`from-config/${ROOM}/ops`);
    expect(roomTopics(MIN, 'from-config').bundle).toBe(`from-config/${ROOM}/bundle`);
  });

  it("falls back to 'trip' when neither the code nor the config has one", () => {
    expect(roomTopics(MIN)).toEqual({
      bundle: `trip/${ROOM}/bundle`,
      ops: `trip/${ROOM}/ops`,
      ack: `trip/${ROOM}/ack`,
    });
  });
});
