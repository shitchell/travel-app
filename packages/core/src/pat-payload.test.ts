/**
 * The PAT QR payload (plan v0.1 C15; DESIGN §11.4 "PAT handoff"; design:D109): `trippat1:` + raw
 * JSON `{v: 1, token, expires}`, `expires` the token's expiry date (`YYYY-MM-DD`) or `null` when
 * GitHub sent none. Pure, in core, so the CLI's encoder and the app's pairing screen share it
 * (travel-app:P24).
 *
 *   encodePatPayload({token, expires}): string
 *   decodePatPayload(text): {ok: true, payload: {v: 1, token, expires}} | {ok: false, reason}
 *
 * The decoder refuses a wrong prefix, a wrong `v`, a missing or non-string token and a malformed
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
      fc.property(fc.string({ minLength: 1 }), fc.option(date, { nil: null }), (token, expires) => {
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
