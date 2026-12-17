/**
 * The push sender's routes, payloads and Web Push crypto, defined once in `core` (plan v0.2 C22a;
 * DESIGN-v25 §14.1; residue R7-08, C22a-01, C22a-02, C22a-05, C22a-09).
 *
 *   PUSH_SENDER_ROUTES: [{name, method, path, credential: 'token' | 'operator', testOnly}]
 *   matchPushRoute(method, path, {testMode?}) -> {ok: true, name, params} | {ok: false, status}
 *   decodeSubscribeRequest / decodeQueueItemRequest / decodeQueueReplaceRequest /
 *   decodeTokenRequest / decodeNotifyRequest / decodeClockRequest /
 *   decodeSubscribeResponse / decodeNotifyResponse / decodeVersionResponse
 *     (value: unknown) -> {ok: true, value} | {ok: false, reason}
 *   isOccurrenceId(text), pushSubscriptionId(endpoint) -> base64url SHA-256
 *   PUSH_CIPHERTEXT_MAX_BYTES = 4096, PUSH_QUEUE_MAX_ITEMS = 1000, PUSH_BODY_MAX_BYTES = 65536,
 *   PUSH_TOKEN_MIN_LENGTH
 *   encryptPushMessage({p256dh, auth}, plaintext, {padTo?}) -> RFC 8291 aes128gcm body
 *   vapidPublicKey(privateKey) -> base64url uncompressed P-256 point
 *   vapidAuthorization({endpoint, privateKey, subject, nowMs}) -> 'vapid t=<jwt>, k=<public key>'
 *
 * The crypto is checked from outside with `node:crypto`, as `tests/scripts/phone-check-push.mjs`
 * checks spike 3's `lib/push.mjs`.
 */
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

type Obj = Record<string, unknown>;
type Decoded = { ok: true; value: unknown } | { ok: false; reason: string };
type Decoder = (value: unknown) => Decoded;
interface Route {
  name: string;
  method: string;
  path: string;
  credential: string;
  testOnly: boolean;
}
type Matched =
  { ok: true; name: string; params: Record<string, string> } | { ok: false; status: number };

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const decoder = (name: string): Decoder => exported(name) as Decoder;
const num = (name: string): number => exported(name) as number;

const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const hmac = (k: Buffer, d: Buffer): Buffer => crypto.createHmac('sha256', k).update(d).digest();

/** A browser-like receiver: a P-256 key pair and a 16-byte auth secret. */
function receiver(): { ua: crypto.ECDH; auth: Buffer; keys: { p256dh: string; auth: string } } {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ua,
    auth,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: auth.toString('base64url') },
  };
}

/** RFC 8291 / RFC 8188 decryption, independent of the module (as phone-check-push.mjs). */
function decrypt(
  body: Buffer,
  ua: crypto.ECDH,
  auth: Buffer,
): { text: string; rs: number; idLength: number } {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idLength = body[20] ?? 0;
  const asPub = body.subarray(21, 21 + idLength);
  const ct = body.subarray(21 + idLength);
  const uaPub = ua.getPublicKey();
  const prkKey = hmac(auth, ua.computeSecret(asPub));
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]);
  const prk = hmac(salt, hmac(prkKey, info));
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const rec = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = rec.length - 1;
  while (end >= 0 && rec[end] === 0) end--;
  if (rec[end] !== 2) throw new Error('no last-record delimiter');
  return { text: rec.subarray(0, end).toString(), rs, idLength };
}

const encrypt = async (
  keys: { p256dh: string; auth: string },
  text: string,
  opts?: { padTo?: number },
): Promise<Buffer> => {
  const fn = exported('encryptPushMessage') as (
    k: { p256dh: string; auth: string },
    t: string,
    o?: { padTo?: number },
  ) => Promise<Uint8Array>;
  return Buffer.from(await fn(keys, text, opts));
};

/** A VAPID key pair from node:crypto: the raw `d` and the raw uncompressed public point. */
function vapidPair(): { d: string; pub: string; publicKey: crypto.KeyObject } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
  return { d: jwk.d ?? '', pub: raw.toString('base64url'), publicKey };
}

const ENDPOINT = 'https://push.example.org/send/abc123';
const TOKEN = b64u(32);
const UTC = '2026-12-17T09:00:00.000Z';

// ---------- the route table ----------

describe('PUSH_SENDER_ROUTES: one table of every route (C22a-01, C22a-07)', () => {
  const routes = (): Route[] => exported('PUSH_SENDER_ROUTES') as Route[];

  it('lists exactly the eight routes, each with its method, path and credential kind', () => {
    const table = routes().map(({ name, method, path, credential, testOnly }) => ({
      name,
      method,
      path,
      credential,
      testOnly,
    }));
    expect(table).toEqual(
      expect.arrayContaining([
        {
          name: 'subscribe',
          method: 'POST',
          path: 'v1/subscribe',
          credential: 'token',
          testOnly: false,
        },
        {
          name: 'queuePut',
          method: 'PUT',
          path: 'v1/subscriptions/:sub/queue/:occurrenceId',
          credential: 'token',
          testOnly: false,
        },
        {
          name: 'queueDelete',
          method: 'DELETE',
          path: 'v1/subscriptions/:sub/queue/:occurrenceId',
          credential: 'token',
          testOnly: false,
        },
        {
          name: 'queueReplace',
          method: 'PUT',
          path: 'v1/subscriptions/:sub/queue',
          credential: 'token',
          testOnly: false,
        },
        {
          name: 'notify',
          method: 'POST',
          path: 'v1/notify',
          credential: 'operator',
          testOnly: false,
        },
        {
          name: 'tokens',
          method: 'POST',
          path: 'v1/tokens',
          credential: 'operator',
          testOnly: false,
        },
        {
          name: 'version',
          method: 'GET',
          path: 'v1/version',
          credential: 'operator',
          testOnly: false,
        },
        {
          name: 'testClock',
          method: 'POST',
          path: 'v1/test/clock',
          credential: 'operator',
          testOnly: true,
        },
      ]),
    );
    expect(table).toHaveLength(8);
  });

  it('flags only the test-clock route as test-only', () => {
    expect(
      routes()
        .filter((r) => r.testOnly)
        .map((r) => r.name),
    ).toEqual(['testClock']);
  });

  it('every path sits under v1/ and is relative (no leading slash)', () => {
    for (const r of routes()) expect(r.path).toMatch(/^v1\//);
  });
});

describe('matchPushRoute: path and method to a route (C22a-02)', () => {
  const match = (method: string, path: string, opts?: { testMode?: boolean }): Matched =>
    (exported('matchPushRoute') as (m: string, p: string, o?: { testMode?: boolean }) => Matched)(
      method,
      path,
      opts,
    );

  it('matches a queue put and extracts sub and occurrenceId', () => {
    expect(match('PUT', 'v1/subscriptions/abc_DEF-1/queue/occ-1')).toEqual({
      ok: true,
      name: 'queuePut',
      params: { sub: 'abc_DEF-1', occurrenceId: 'occ-1' },
    });
  });

  it('tells the whole-queue replace apart from the per-item put', () => {
    const m = match('PUT', 'v1/subscriptions/abc/queue');
    expect(m.ok && m.name).toBe('queueReplace');
  });

  it('an unknown path is 404', () => {
    expect(match('GET', 'v1/nope')).toEqual({ ok: false, status: 404 });
  });

  it('a known path with the wrong method is 405', () => {
    expect(match('GET', 'v1/notify')).toEqual({ ok: false, status: 405 });
  });

  it('the test-clock route is 404 without test mode and matched with it', () => {
    expect(match('POST', 'v1/test/clock')).toEqual({ ok: false, status: 404 });
    const m = match('POST', 'v1/test/clock', { testMode: true });
    expect(m.ok && m.name).toBe('testClock');
  });
});

// ---------- the decoders ----------

describe('limits (C22a-01, C22a-02)', () => {
  it('ciphertext ≤ 4096 bytes, ≤ 1000 queue items, 64 KiB body, tokens at least 32 bytes', () => {
    expect(num('PUSH_CIPHERTEXT_MAX_BYTES')).toBe(4096);
    expect(num('PUSH_QUEUE_MAX_ITEMS')).toBe(1000);
    expect(num('PUSH_BODY_MAX_BYTES')).toBe(65536);
    const min = num('PUSH_TOKEN_MIN_LENGTH');
    expect(min).toBeGreaterThan(16);
    expect(min).toBeLessThanOrEqual(43);
  });
});

describe('isOccurrenceId: [A-Za-z0-9_-]{1,128} (C22a-01)', () => {
  const is = (s: string): boolean => (exported('isOccurrenceId') as (t: string) => boolean)(s);
  it('accepts opaque ids up to 128 characters', () => {
    expect(is('a')).toBe(true);
    expect(is('occ_2026-12-17_A')).toBe(true);
    expect(is('x'.repeat(128))).toBe(true);
  });
  it('refuses empty, too long, and any character outside the set', () => {
    for (const bad of ['', 'x'.repeat(129), 'has space', 'a/b', 'a.b', 'é', 'a%2F']) {
      expect(is(bad), bad).toBe(false);
    }
  });
});

describe('decodeSubscribeRequest (C22a-01)', () => {
  const dec = (v: unknown): Decoded => decoder('decodeSubscribeRequest')(v);
  const r = receiver();
  const good = (): Obj => ({
    subscription: { endpoint: ENDPOINT, keys: { ...r.keys } },
    digest: [UTC],
  });

  it('accepts the documented shape, with and without digest instants', () => {
    expect(dec(good()).ok).toBe(true);
    expect(dec({ ...good(), digest: [] }).ok).toBe(true);
  });
  it('refuses an extra key at the top, in subscription and in keys', () => {
    expect(dec({ ...good(), extra: 1 }).ok).toBe(false);
    const g = good();
    expect(dec({ ...g, subscription: { ...(g['subscription'] as Obj), other: null } }).ok).toBe(
      false,
    );
    expect(
      dec({ ...g, subscription: { endpoint: ENDPOINT, keys: { ...r.keys, other: 'x' } } }).ok,
    ).toBe(false);
  });
  it('refuses a missing endpoint, a non-URL endpoint and missing keys', () => {
    expect(dec({ subscription: { keys: { ...r.keys } }, digest: [] }).ok).toBe(false);
    expect(
      dec({ subscription: { endpoint: 'not a url', keys: { ...r.keys } }, digest: [] }).ok,
    ).toBe(false);
    expect(dec({ subscription: { endpoint: ENDPOINT }, digest: [] }).ok).toBe(false);
  });
  it('accepts the browser’s PushSubscription.toJSON() shape: expirationTime null or a number, dropped', () => {
    for (const expirationTime of [null, 1_800_000_000_000]) {
      const g = good();
      const out = dec({ ...g, subscription: { ...(g['subscription'] as Obj), expirationTime } });
      expect(out.ok, String(expirationTime)).toBe(true);
      if (out.ok) {
        expect(out.value).toEqual({
          subscription: { endpoint: ENDPOINT, keys: { ...r.keys } },
          digest: [UTC],
        });
      }
    }
  });
  it('refuses an expirationTime that is neither null nor a number', () => {
    for (const expirationTime of ['soon', true, {}]) {
      const g = good();
      expect(
        dec({ ...g, subscription: { ...(g['subscription'] as Obj), expirationTime } }).ok,
      ).toBe(false);
    }
  });
  it('refuses a 65-byte p256dh that is not an uncompressed point (no 0x04 prefix)', () => {
    const raw = Buffer.from(r.keys.p256dh, 'base64url');
    for (const prefix of [0x03, 0x05, 0x07]) {
      raw[0] = prefix;
      const keys = { ...r.keys, p256dh: raw.toString('base64url') };
      expect(
        dec({ ...good(), subscription: { endpoint: ENDPOINT, keys } }).ok,
        String(prefix),
      ).toBe(false);
    }
  });
  it('refuses a digest instant that is not ISO-8601 UTC', () => {
    for (const bad of ['2026-12-17T09:00:00+01:00', '2026-12-17T09:00:00', '09:00', 'tomorrow']) {
      expect(dec({ ...good(), digest: [bad] }).ok, bad).toBe(false);
    }
  });
});

describe('decodeQueueItemRequest: {deliverAt, ciphertext} (C22a-01)', () => {
  const dec = (v: unknown): Decoded => decoder('decodeQueueItemRequest')(v);

  it('accepts a UTC deliverAt (with or without milliseconds) and base64url ciphertext', () => {
    expect(dec({ deliverAt: UTC, ciphertext: b64u(200) }).ok).toBe(true);
    expect(dec({ deliverAt: '2026-12-17T09:00:00Z', ciphertext: b64u(200) }).ok).toBe(true);
  });
  it('accepts ciphertext of exactly 4096 bytes and refuses 4097', () => {
    expect(dec({ deliverAt: UTC, ciphertext: b64u(4096) }).ok).toBe(true);
    expect(dec({ deliverAt: UTC, ciphertext: b64u(4097) }).ok).toBe(false);
  });
  it('refuses ciphertext that is not unpadded base64url, or empty', () => {
    expect(dec({ deliverAt: UTC, ciphertext: 'ab+/cd==' }).ok).toBe(false);
    expect(dec({ deliverAt: UTC, ciphertext: '' }).ok).toBe(false);
  });
  it('refuses a non-UTC or invalid deliverAt', () => {
    for (const bad of [
      '2026-12-17T09:00:00+01:00',
      '2026-12-17T09:00:00',
      '2026-13-40T00:00:00Z',
      'soon',
    ]) {
      expect(dec({ deliverAt: bad, ciphertext: b64u(10) }).ok, bad).toBe(false);
    }
  });
  it('refuses an extra key (the occurrence id rides in the path)', () => {
    expect(dec({ deliverAt: UTC, ciphertext: b64u(10), occurrenceId: 'a' }).ok).toBe(false);
  });
  it('a refusal reason never carries the ciphertext', () => {
    const ct = b64u(4097);
    const out = dec({ deliverAt: UTC, ciphertext: ct });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).not.toContain(ct.slice(0, 32));
  });
});

describe('decodeQueueReplaceRequest: {items: [{occurrenceId, deliverAt, ciphertext}]} (C22a-01)', () => {
  const dec = (v: unknown): Decoded => decoder('decodeQueueReplaceRequest')(v);
  const item = (occurrenceId: string): Obj => ({
    occurrenceId,
    deliverAt: UTC,
    ciphertext: b64u(64),
  });

  it('accepts the documented shape, and an empty list (clears the queue)', () => {
    expect(dec({ items: [item('a'), item('b-2')] }).ok).toBe(true);
    expect(dec({ items: [] }).ok).toBe(true);
  });
  it('refuses a bad occurrence id in any item', () => {
    for (const bad of ['', 'a b', 'a/b', 'x'.repeat(129)]) {
      expect(dec({ items: [item('ok'), item(bad)] }).ok, bad).toBe(false);
    }
  });
  it('refuses an extra key in an item and at the top', () => {
    expect(dec({ items: [{ ...item('a'), zone: 'UTC' }] }).ok).toBe(false);
    expect(dec({ items: [], replace: true }).ok).toBe(false);
  });
  it('refuses oversize ciphertext and a non-UTC deliverAt in an item', () => {
    expect(dec({ items: [{ ...item('a'), ciphertext: b64u(4097) }] }).ok).toBe(false);
    expect(dec({ items: [{ ...item('a'), deliverAt: '2026-12-17T10:00:00+01:00' }] }).ok).toBe(
      false,
    );
  });
  it('refuses a duplicate occurrence id', () => {
    expect(dec({ items: [item('a'), item('a')] }).ok).toBe(false);
  });
});

describe('decodeTokenRequest: {token, pairing?} (C22a-05)', () => {
  const dec = (v: unknown): Decoded => decoder('decodeTokenRequest')(v);

  it('accepts a 32-byte base64url token, with or without a pairing slot', () => {
    expect(dec({ token: TOKEN }).ok).toBe(true);
    expect(dec({ token: TOKEN, pairing: 'default' }).ok).toBe(true);
  });
  it('refuses a token shorter than the minimum', () => {
    const min = num('PUSH_TOKEN_MIN_LENGTH');
    expect(dec({ token: TOKEN.slice(0, min - 1) }).ok).toBe(false);
    expect(dec({ token: 'short' }).ok).toBe(false);
  });
  it('refuses an extra key', () => {
    expect(dec({ token: TOKEN, user: 'x' }).ok).toBe(false);
  });
  it('a refusal reason never carries the token', () => {
    const t = TOKEN.slice(0, 10);
    const out = dec({ token: t });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).not.toContain(t);
  });
});

describe('decodeNotifyRequest and decodeClockRequest (C22a-01, C22a-07)', () => {
  it('notify takes {} and refuses any key', () => {
    expect(decoder('decodeNotifyRequest')({}).ok).toBe(true);
    expect(decoder('decodeNotifyRequest')({ kind: 'digest' }).ok).toBe(false);
  });
  it('the clock takes {advanceMs} or {nowMs}, not both, not negative, nothing else', () => {
    const dec = decoder('decodeClockRequest');
    expect(dec({ advanceMs: 60_000 }).ok).toBe(true);
    expect(dec({ nowMs: Date.parse(UTC) }).ok).toBe(true);
    expect(dec({ advanceMs: 1, nowMs: 1 }).ok).toBe(false);
    expect(dec({ advanceMs: -1 }).ok).toBe(false);
    expect(dec({ advanceMs: '60000' }).ok).toBe(false);
    expect(dec({}).ok).toBe(false);
    expect(dec({ advanceMs: 1, extra: 1 }).ok).toBe(false);
  });
});

describe('response decoders: {sub}, {sent, coalesced}, {sha} (C22a-01, C22a-10)', () => {
  it('subscribe → {sub}', () => {
    expect(decoder('decodeSubscribeResponse')({ sub: b64u(32) }).ok).toBe(true);
    expect(decoder('decodeSubscribeResponse')({ sub: b64u(32), extra: 1 }).ok).toBe(false);
  });
  it('notify → {sent, coalesced}', () => {
    expect(decoder('decodeNotifyResponse')({ sent: 1, coalesced: false }).ok).toBe(true);
    expect(decoder('decodeNotifyResponse')({ sent: 1 }).ok).toBe(false);
    expect(decoder('decodeNotifyResponse')({ sent: 1, coalesced: false, x: 1 }).ok).toBe(false);
  });
  it('version → {sha}: the full 40 hex characters, or null when unknown', () => {
    const dec = decoder('decodeVersionResponse');
    expect(dec({ sha: 'a'.repeat(40) }).ok).toBe(true);
    expect(dec({ sha: null }).ok).toBe(true);
    expect(dec({ sha: 'a'.repeat(7) }).ok).toBe(false);
    expect(dec({ sha: 'a'.repeat(40), version: 1 }).ok).toBe(false);
  });
});

describe('pushSubscriptionId: base64url SHA-256 of the endpoint (C22a-01)', () => {
  it('equals node:crypto’s digest of the endpoint', async () => {
    const fn = exported('pushSubscriptionId') as (e: string) => Promise<string>;
    expect(await fn(ENDPOINT)).toBe(
      crypto.createHash('sha256').update(ENDPOINT).digest('base64url'),
    );
  });
});

describe('isPushPublicKey: p256dh is an uncompressed point on P-256 (C22a-01)', () => {
  const is = (k: string): Promise<boolean> =>
    (exported('isPushPublicKey') as (t: string) => Promise<boolean>)(k);

  it('accepts a real receiver’s key', async () => {
    expect(await is(receiver().keys.p256dh)).toBe(true);
  });
  it('refuses a 0x04-prefixed 65-byte value off the curve', async () => {
    const off = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]);
    expect(await is(off.toString('base64url'))).toBe(false);
  });
  it('refuses another prefix, another length, and non-base64url', async () => {
    const raw = Buffer.from(receiver().keys.p256dh, 'base64url');
    raw[0] = 0x02;
    expect(await is(raw.toString('base64url'))).toBe(false);
    expect(await is(b64u(33))).toBe(false);
    expect(await is('not base64url!')).toBe(false);
  });
});

describe('PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN (SEC-5)', () => {
  it('caps one token at 32 subscriptions', () => {
    expect(num('PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN')).toBe(32);
  });
});

// ---------- RFC 8291 ----------

describe('encryptPushMessage: RFC 8291 aes128gcm (C22a-09)', () => {
  it('round-trips through an independent node:crypto decryption', async () => {
    const r = receiver();
    const msg = JSON.stringify({ kind: 'data-updated' });
    const body = await encrypt(r.keys, msg, { padTo: 256 });
    const out = decrypt(body, r.ua, r.auth);
    expect(out.text).toBe(msg);
    expect(out.idLength).toBe(65);
    expect(out.rs).toBe(4096);
  });

  it('each call uses a fresh salt and sender key', async () => {
    const r = receiver();
    const a = await encrypt(r.keys, 'x', { padTo: 64 });
    const b = await encrypt(r.keys, 'x', { padTo: 64 });
    expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
    expect(a.subarray(21, 86).equals(b.subarray(21, 86))).toBe(false);
  });

  it('pads to a fixed size: different short plaintexts give the same body length', async () => {
    const r = receiver();
    const texts = ['{"kind":"digest"}', '{"kind":"data-updated"}', 'a'];
    const explicit = await Promise.all(texts.map((t) => encrypt(r.keys, t, { padTo: 256 })));
    expect(new Set(explicit.map((b) => b.length)).size).toBe(1);
    // header 21 + key 65 + padded record 256 + tag 16
    expect(explicit[0]?.length).toBe(21 + 65 + 256 + 16);
    const byDefault = await Promise.all(texts.map((t) => encrypt(r.keys, t)));
    expect(new Set(byDefault.map((b) => b.length)).size).toBe(1);
  });

  it('the largest encryptable body is exactly 4096 bytes and passes decodeQueueItemRequest; one byte more is refused', async () => {
    const r = receiver();
    // header 21 + key 65 + record (plaintext + delimiter) + tag 16 = 4096
    const most = 4096 - 21 - 65 - 16 - 1;
    const body = await encrypt(r.keys, 'a'.repeat(most), { padTo: 0 });
    expect(body.length).toBe(4096);
    expect(decrypt(body, r.ua, r.auth).text).toBe('a'.repeat(most));
    const item = decoder('decodeQueueItemRequest')({
      deliverAt: UTC,
      ciphertext: body.toString('base64url'),
    });
    expect(item.ok).toBe(true);
    await expect(encrypt(r.keys, 'a'.repeat(most + 1), { padTo: 0 })).rejects.toThrow();
    await expect(encrypt(r.keys, 'a', { padTo: most + 2 })).rejects.toThrow();
  });

  it('fails to decrypt with another receiver’s keys', async () => {
    const r = receiver();
    const other = receiver();
    const body = await encrypt(r.keys, 'secret', { padTo: 64 });
    expect(() => decrypt(body, other.ua, other.auth)).toThrow();
  });
});

// ---------- VAPID ----------

describe('vapidPublicKey: the public point derived from the private d (C22a-03)', () => {
  it('equals node:crypto’s public key for the same pair', async () => {
    const fn = exported('vapidPublicKey') as (d: string) => Promise<string>;
    for (let i = 0; i < 3; i++) {
      const p = vapidPair();
      expect(await fn(p.d)).toBe(p.pub);
    }
  });
  it('refuses something that is not a 32-byte scalar', async () => {
    const fn = exported('vapidPublicKey') as (d: string) => Promise<string>;
    await expect(fn(b64u(16))).rejects.toThrow();
  });
});

describe('vapidAuthorization: an ES256 JWT for the endpoint’s origin (C22a-09)', () => {
  const header = (o: {
    endpoint: string;
    privateKey: string;
    subject: string;
    nowMs: number;
  }): Promise<string> => (exported('vapidAuthorization') as (x: typeof o) => Promise<string>)(o);
  const NOW = Date.parse('2026-12-17T08:00:00Z');
  const SUBJECT = 'mailto:sender@example.org';

  async function parsed(p = vapidPair(), endpoint = ENDPOINT) {
    const value = await header({ endpoint, privateKey: p.d, subject: SUBJECT, nowMs: NOW });
    const m = /^vapid t=([^,\s]+), k=([A-Za-z0-9_-]+)$/.exec(value);
    if (m === null) throw new Error(`not a vapid header: ${value.slice(0, 20)}`);
    const [h = '', pl = '', s = ''] = (m[1] ?? '').split('.');
    return {
      p,
      k: m[2],
      h: JSON.parse(Buffer.from(h, 'base64url').toString()) as Obj,
      claims: JSON.parse(Buffer.from(pl, 'base64url').toString()) as Obj,
      verified: crypto.verify(
        'sha256',
        Buffer.from(`${h}.${pl}`),
        { key: p.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(s, 'base64url'),
      ),
    };
  }

  it('the signature verifies with the derived public key, and k is that key', async () => {
    const out = await parsed();
    expect(out.verified).toBe(true);
    expect(out.k).toBe(out.p.pub);
    expect(out.h).toEqual({ typ: 'JWT', alg: 'ES256' });
  });

  it('aud is the endpoint’s origin, sub the subject', async () => {
    const out = await parsed(vapidPair(), 'https://push.example.org:8443/a/b?c=d');
    expect(out.claims['aud']).toBe('https://push.example.org:8443');
    expect(out.claims['sub']).toBe(SUBJECT);
  });

  it('exp is after now and at most 12 hours past it', async () => {
    const { claims } = await parsed();
    const exp = claims['exp'] as number;
    expect(Number.isInteger(exp)).toBe(true);
    expect(exp).toBeGreaterThan(NOW / 1000);
    expect(exp).toBeLessThanOrEqual(NOW / 1000 + 12 * 3600);
  });

  it('does not verify against another key', async () => {
    const out = await parsed();
    const other = vapidPair();
    const value = await header({
      endpoint: ENDPOINT,
      privateKey: out.p.d,
      subject: SUBJECT,
      nowMs: NOW,
    });
    const t = /t=([^,\s]+)/.exec(value)?.[1] ?? '';
    const [h = '', pl = '', s = ''] = t.split('.');
    expect(
      crypto.verify(
        'sha256',
        Buffer.from(`${h}.${pl}`),
        { key: other.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(s, 'base64url'),
      ),
    ).toBe(false);
  });
});
