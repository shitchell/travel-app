/**
 * The PAT QR payload (plan v0.1 C15; DESIGN §11.4 "PAT handoff"; design:D109): `trippat1:` + raw
 * JSON `{v: 1, token, expires}`, `expires` the token's expiry date (`YYYY-MM-DD`) or `null` when
 * GitHub sent none. Pure, in core, so the CLI's encoder and the app's pairing screen share it
 * (travel-app:P24).
 *
 *   encodePatPayload({token, expires}): string
 *   decodePatPayload(text): {ok: true, payload: {v: 1, token, expires}} | {ok: false, reason}
 *
 * The decoder refuses a wrong prefix, a wrong `v`, a missing or non-string token, a token that
 * isn't 1-255 visible ASCII characters (SEC-1: it goes into an Authorization header), a malformed
 * `expires`, and anything after the prefix that isn't a JSON object. Tokens here are synthetic and
 * match no credential pattern (residue R4-11).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

interface PatPayload {
  v: 1;
  token: string;
  expires: string | null;
}
type Decoded = { ok: true; payload: PatPayload } | { ok: false; reason: string };
interface PatApi {
  PAT_PAYLOAD_PREFIX: string;
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
  decodePatPayload: (text: string) => Decoded;
}

/** The core API under test; fails with a clear message until core exports it. */
function api(): PatApi {
  const c = core as unknown as Partial<PatApi>;
  if (
    typeof c.encodePatPayload !== 'function' ||
    typeof c.decodePatPayload !== 'function' ||
    typeof c.PAT_PAYLOAD_PREFIX !== 'string'
  ) {
    throw new Error(
      '@trip/core does not export PAT_PAYLOAD_PREFIX, encodePatPayload, decodePatPayload yet',
    );
  }
  return c as PatApi;
}

const TOKEN = 'not-a-real-token-c15-core';
const PREFIX = 'trippat1:';

/** `trippat1:` + the given JSON body, hand-built so the decoder is tested apart from the encoder. */
const raw = (body: unknown): string => `${PREFIX}${JSON.stringify(body)}`;

describe('PAT_PAYLOAD_PREFIX', () => {
  it('is trippat1: (DESIGN §11.4)', () => {
    expect(api().PAT_PAYLOAD_PREFIX).toBe(PREFIX);
  });
});

describe('encodePatPayload', () => {
  it('writes trippat1: followed by raw JSON {v: 1, token, expires} with a date expiry', () => {
    const text = api().encodePatPayload({ token: TOKEN, expires: '2027-03-01' });
    expect(text.startsWith(PREFIX)).toBe(true);
    expect(JSON.parse(text.slice(PREFIX.length))).toEqual({
      v: 1,
      token: TOKEN,
      expires: '2027-03-01',
    });
  });

  it('writes expires as JSON null, not omitted, when there is no expiry', () => {
    const text = api().encodePatPayload({ token: TOKEN, expires: null });
    const body = JSON.parse(text.slice(PREFIX.length)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['expires', 'token', 'v']);
    expect(body['expires']).toBeNull();
  });

  it('carries the JSON raw (the token readable in the text), not base64 or another encoding', () => {
    const text = api().encodePatPayload({ token: TOKEN, expires: null });
    expect(text).toContain(`"token":"${TOKEN}"`);
  });
});

/** Any token decode accepts: 1-255 visible ASCII characters (0x21-0x7e), no whitespace. */
const visibleToken = fc
  .array(fc.integer({ min: 0x21, max: 0x7e }), { minLength: 1, maxLength: 255 })
  .map((codes) => String.fromCharCode(...codes));

describe('decodePatPayload: accepts', () => {
  it('a payload with a YYYY-MM-DD expiry', () => {
    expect(api().decodePatPayload(raw({ v: 1, token: TOKEN, expires: '2027-03-01' }))).toEqual({
      ok: true,
      payload: { v: 1, token: TOKEN, expires: '2027-03-01' },
    });
  });

  it('a payload with expires null', () => {
    expect(api().decodePatPayload(raw({ v: 1, token: TOKEN, expires: null }))).toEqual({
      ok: true,
      payload: { v: 1, token: TOKEN, expires: null },
    });
  });

  it('round-trips: decode(encode(x)) is x for any token and expiry (property)', () => {
    const { encodePatPayload, decodePatPayload } = api();
    const date = fc
      .date({ min: new Date(Date.UTC(2000, 0, 1)), max: new Date(Date.UTC(2099, 11, 31)) })
      .filter((d) => !Number.isNaN(d.getTime()))
      .map((d) => d.toISOString().slice(0, 10));
    fc.assert(
      fc.property(visibleToken, fc.option(date, { nil: null }), (token, expires) => {
        const out = decodePatPayload(encodePatPayload({ token, expires }));
        expect(out).toEqual({ ok: true, payload: { v: 1, token, expires } });
      }),
    );
  });
});

describe('decodePatPayload: refuses a wrong prefix', () => {
  const body = { v: 1, token: TOKEN, expires: null };
  it.each([
    ['no prefix (bare JSON)', JSON.stringify(body)],
    ['a later version prefix', `trippat2:${JSON.stringify(body)}`],
    ['the prefix in another case', `TRIPPAT1:${JSON.stringify(body)}`],
    ['the prefix without its colon', `trippat1${JSON.stringify(body)}`],
    ['leading text before the prefix', ` trippat1:${JSON.stringify(body)}`],
  ])('%s', (_name, text) => {
    expect(api().decodePatPayload(text).ok).toBe(false);
  });
});

describe('decodePatPayload: refuses a body that is not a JSON object', () => {
  it.each([
    ['not JSON', `${PREFIX}{v:1,`],
    ['empty after the prefix', PREFIX],
    ['a JSON array', raw([1, TOKEN, null])],
    ['a JSON string', raw(TOKEN)],
    ['JSON null', raw(null)],
  ])('%s', (_name, text) => {
    expect(api().decodePatPayload(text).ok).toBe(false);
  });
});

describe('decodePatPayload: refuses a wrong v', () => {
  it.each([
    ['v 2', { v: 2, token: TOKEN, expires: null }],
    ['v 0', { v: 0, token: TOKEN, expires: null }],
    ['v as the string "1"', { v: '1', token: TOKEN, expires: null }],
    ['v missing', { token: TOKEN, expires: null }],
  ])('%s', (_name, body) => {
    expect(api().decodePatPayload(raw(body)).ok).toBe(false);
  });
});

describe('decodePatPayload: refuses a missing or non-string token', () => {
  it.each([
    ['token missing', { v: 1, expires: null }],
    ['token a number', { v: 1, token: 12345, expires: null }],
    ['token null', { v: 1, token: null, expires: null }],
    ['token an object', { v: 1, token: { value: TOKEN }, expires: null }],
  ])('%s', (_name, body) => {
    expect(api().decodePatPayload(raw(body)).ok).toBe(false);
  });
});

describe('decodePatPayload: refuses a token outside visible ASCII or over 255 characters (SEC-1)', () => {
  it.each([
    ['an empty token', ''],
    ['a space inside', 'not-a-real token'],
    ['a leading space', ' not-a-real-token'],
    ['a tab', 'not-a-real\ttoken'],
    ['a line feed', 'not-a-real\ntoken'],
    ['a carriage return', 'not-a-real\rtoken'],
    ['a NUL', 'not-a-real\u0000token'],
    ['DEL', 'not-a-real\u007ftoken'],
    ['a non-ASCII letter', 'not-a-r\u00e9al-token'],
    ['an emoji', 'not-a-real-token-\u{1f511}'],
    ['256 characters', 'x'.repeat(256)],
  ])('%s', (_name, token) => {
    const out = api().decodePatPayload(raw({ v: 1, token, expires: null }));
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason.length).toBeGreaterThan(0);
    if (token !== '') expect(out.reason).not.toContain(token);
  });

  it('accepts exactly 255 visible characters, and every visible ASCII character', () => {
    const long = 'x'.repeat(255);
    expect(api().decodePatPayload(raw({ v: 1, token: long, expires: null }))).toEqual({
      ok: true,
      payload: { v: 1, token: long, expires: null },
    });
    const all = String.fromCharCode(...Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => 0x21 + i));
    expect(api().decodePatPayload(raw({ v: 1, token: all, expires: null })).ok).toBe(true);
  });

  it('isPatToken is the same rule, for the CLI to check stdin with', () => {
    const isPatToken = (core as unknown as { isPatToken?: (t: string) => boolean }).isPatToken;
    expect(typeof isPatToken).toBe('function');
    if (isPatToken === undefined) return;
    expect([TOKEN, 'x'.repeat(255)].map(isPatToken)).toEqual([true, true]);
    expect(['', 'a b', 'a\nb', 'x'.repeat(256), 'caf\u00e9'].map(isPatToken)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('decodePatPayload: refuses a malformed expires', () => {
  it.each([
    ['a date-time, not a date', '2027-03-01T00:00:00Z'],
    ['GitHub header form, not a date', '2027-03-01 00:00:00 UTC'],
    ['unpadded month and day', '2027-3-1'],
    ['month 13', '2027-13-01'],
    ['day 30 of February', '2027-02-30'],
    ['an empty string', ''],
    ['a number', 20270301],
    ['false', false],
  ])('%s', (_name, expires) => {
    expect(api().decodePatPayload(raw({ v: 1, token: TOKEN, expires })).ok).toBe(false);
  });

  it('expires missing (the design says a date or null, so absent is not null)', () => {
    expect(api().decodePatPayload(raw({ v: 1, token: TOKEN })).ok).toBe(false);
  });
});

describe('decodePatPayload: a refusal', () => {
  it('carries a non-empty reason and never the token', () => {
    const out = api().decodePatPayload(raw({ v: 2, token: TOKEN, expires: null }));
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason.length).toBeGreaterThan(0);
    expect(out.reason).not.toContain(TOKEN);
  });
});
