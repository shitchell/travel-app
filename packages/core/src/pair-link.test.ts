/**
 * The pairing link (issue #25, spec Part A item 1; rulings R1, R3): a link the phone's camera can
 * open, `<app url>#/pair/<encodeURIComponent(trippat1: payload)>`, and one reader for whatever the
 * pairing screen is handed (a `trippat1:` code, a pairing link, or a raw GitHub token).
 *
 *   PAIR_LINK_FRAGMENT = '#/pair/'
 *   pairLink(appUrl, payload): string          throws on a URL that isn't https (or http on
 *                                              localhost/127.0.0.1); the message never holds the
 *                                              payload
 *   pairTextFromLink(text): string | null      the decoded rest after `#/pair/`, or null
 *   decodePairingText(text): PatPayloadDecoded a code, a link (one level only) or a raw PAT
 *
 * Tokens are synthetic and shorter than real ones, so no secrets pattern matches (residue R4-11).
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

interface PatPayload {
  v: 1;
  token: string;
  expires: string | null;
}
type Decoded = { ok: true; payload: PatPayload } | { ok: false; reason: string };
interface PairLinkApi {
  PAIR_LINK_FRAGMENT: string;
  pairLink: (appUrl: string, payload: string) => string;
  pairTextFromLink: (text: string) => string | null;
  decodePairingText: (text: string) => Decoded;
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
}

/** The core API under test; fails with a clear message until core exports it. */
function api(): PairLinkApi {
  const c = core as unknown as Partial<PairLinkApi>;
  if (
    typeof c.pairLink !== 'function' ||
    typeof c.pairTextFromLink !== 'function' ||
    typeof c.decodePairingText !== 'function' ||
    typeof c.PAIR_LINK_FRAGMENT !== 'string'
  ) {
    throw new Error(
      '@trip/core does not export PAIR_LINK_FRAGMENT, pairLink, pairTextFromLink, decodePairingText yet',
    );
  }
  return c as PairLinkApi;
}

const TOKEN = 'not-a-real-token-25-link';
const FG_PAT = 'github_pat_demo_test_1';
const CLASSIC_PAT = 'ghp_demo_test_1';
const APP = 'https://example.org/trip/';

const payload = (expires: string | null = '2027-03-01'): string =>
  api().encodePatPayload({ token: TOKEN, expires });

/** The error `fn` throws (fails the test when it doesn't throw). */
function thrown(fn: () => unknown): Error {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    return e as Error;
  }
  throw new Error('expected a throw, got none');
}

describe('PAIR_LINK_FRAGMENT', () => {
  it('is #/pair/', () => {
    expect(api().PAIR_LINK_FRAGMENT).toBe('#/pair/');
  });
});

describe('pairLink', () => {
  it('is the app URL + #/pair/ + encodeURIComponent(payload)', () => {
    const p = payload();
    expect(api().pairLink(APP, p)).toBe(`${APP}#/pair/${encodeURIComponent(p)}`);
  });

  it("drops the app URL's own fragment", () => {
    const p = payload();
    expect(api().pairLink(`${APP}#/today`, p)).toBe(`${APP}#/pair/${encodeURIComponent(p)}`);
  });

  it.each([
    ['http on localhost', 'http://localhost:5173/'],
    ['http on 127.0.0.1', 'http://127.0.0.1:4173/app/'],
  ])('accepts %s (tests)', (_n, url) => {
    const p = payload();
    expect(api().pairLink(url, p)).toBe(`${url}#/pair/${encodeURIComponent(p)}`);
  });

  it.each([
    ['http on another host', 'http://example.org/trip/'],
    ['ftp', 'ftp://example.org/trip/'],
    ['file', 'file:///tmp/trip/'],
    ['javascript', 'javascript:alert(1)'],
    ['not a URL', 'not a url'],
    ['empty', ''],
  ])('refuses %s with an Error whose message never holds the payload or token', (_n, url) => {
    const p = payload();
    const err = thrown(() => api().pairLink(url, p));
    expect(err.message.length).toBeGreaterThan(0);
    expect(err.message).not.toContain(TOKEN);
    expect(err.message).not.toContain(p);
    expect(err.message).not.toContain(encodeURIComponent(p));
  });
});

describe('pairTextFromLink', () => {
  it('reads back the payload pairLink wrote (round trip)', () => {
    const p = payload();
    expect(api().pairTextFromLink(api().pairLink(APP, p))).toBe(p);
  });

  it.each([
    ['a trippat1: code', () => payload()],
    ['plain text', () => 'hello there'],
    ['a URL with another fragment', () => `${APP}#/today`],
    ['a URL with no fragment', () => APP],
    ['a non-http URL with a pairing fragment', () => `ftp://example.org/#/pair/abc`],
    ['an empty rest after #/pair/', () => `${APP}#/pair/`],
    ['bad percent-encoding', () => `${APP}#/pair/trippat1%3A%E0%A4%A`],
    ['a lone percent sign', () => `${APP}#/pair/%`],
  ])('is null for %s', (_n, text) => {
    expect(api().pairTextFromLink(text())).toBeNull();
  });
});

describe('decodePairingText: what it accepts', () => {
  it('a trippat1: code gives its token and expiry', () => {
    expect(api().decodePairingText(payload())).toEqual({
      ok: true,
      payload: { v: 1, token: TOKEN, expires: '2027-03-01' },
    });
  });

  it.each([
    ['a dated expiry', '2027-03-01'],
    ['no expiry', null],
  ])('a pairing link round trips to the token and expiry (%s)', (_n, expires) => {
    const link = api().pairLink(APP, payload(expires));
    expect(api().decodePairingText(link)).toEqual({
      ok: true,
      payload: { v: 1, token: TOKEN, expires },
    });
  });

  it('trims surrounding whitespace (a paste) before reading', () => {
    const link = api().pairLink(APP, payload());
    expect(api().decodePairingText(`  ${link}\n`)).toMatchObject({
      ok: true,
      payload: { token: TOKEN },
    });
    expect(api().decodePairingText(`\t${FG_PAT} \n`)).toMatchObject({
      ok: true,
      payload: { token: FG_PAT, expires: null },
    });
  });

  it('a raw fine-grained token (github_pat_) is a token with expires null', () => {
    expect(api().decodePairingText(FG_PAT)).toEqual({
      ok: true,
      payload: { v: 1, token: FG_PAT, expires: null },
    });
  });

  it('a raw classic token (ghp_) is a token with expires null', () => {
    expect(api().decodePairingText(CLASSIC_PAT)).toEqual({
      ok: true,
      payload: { v: 1, token: CLASSIC_PAT, expires: null },
    });
  });

  it('a pairing link holding a raw token gives that token with expires null', () => {
    const link = `${APP}#/pair/${encodeURIComponent(FG_PAT)}`;
    expect(api().decodePairingText(link)).toEqual({
      ok: true,
      payload: { v: 1, token: FG_PAT, expires: null },
    });
  });
});

describe('decodePairingText: what it refuses, never quoting the input', () => {
  const linkInLink = (): string =>
    api().pairLink(APP, api().pairLink('https://example.net/other/', payload()));

  it.each([
    ['a raw token with whitespace inside', () => 'github_pat_demo test_1', 'demo test_1'],
    ['a raw token with a line break inside', () => 'ghp_demo\ntest_1', 'ghp_demo'],
    ['a string with neither prefix', () => 'demo_test_token_1', 'demo_test_token_1'],
    ['a token-like string with the wrong prefix', () => 'gho_demo_test_1', 'gho_demo_test_1'],
    ['a raw token over 255 characters', () => `github_pat_${'x'.repeat(250)}`, 'x'.repeat(40)],
    ['a link inside a link', linkInLink, TOKEN],
    ['a link whose payload is garbage', () => `${APP}#/pair/not-a-code-${TOKEN}`, TOKEN],
    ['a link with bad percent-encoding', () => `${APP}#/pair/${TOKEN}%E0%A4%A`, TOKEN],
    ['a link with an empty rest', () => `${APP}#/pair/`, ''],
    ['empty text', () => '', ''],
    ['only whitespace', () => ' \n\t ', ''],
  ])('%s', (_n, text, secret) => {
    const got = api().decodePairingText(text());
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.reason.length).toBeGreaterThan(0);
    if (secret !== '') expect(got.reason).not.toContain(secret);
    expect(got.reason).not.toContain(TOKEN);
  });

  it('a link inside a link is refused even though the inner link holds a valid code', () => {
    const inner = api().pairLink('https://example.net/other/', payload());
    expect(api().decodePairingText(inner).ok).toBe(true); // the inner link alone is fine
    expect(api().decodePairingText(api().pairLink(APP, inner)).ok).toBe(false);
  });

  it('no refusal reason ever contains the token it was handed', () => {
    const tokens = ['github_pat_demo test_1', 'ghp_demo\ttest_1', 'zz_demo_test_1'];
    for (const t of tokens) {
      for (const text of [t, `${APP}#/pair/${encodeURIComponent(t)}`]) {
        const got = api().decodePairingText(text);
        expect(got.ok).toBe(false);
        if (!got.ok) {
          expect(got.reason).not.toContain(t);
          expect(got.reason).not.toContain(t.trim().split(/\s/)[0] ?? t);
        }
      }
    }
  });
});
