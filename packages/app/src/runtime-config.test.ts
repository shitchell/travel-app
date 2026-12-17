/**
 * The page's read of `config.json` (C16-R10): a valid `source` becomes the pairing prefill;
 * anything else is the empty config. The served file is proven in tests/e2e/deploy-runtime.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { loadRuntimeConfig, parseRuntimeConfig, prefillOf } from './runtime-config.js';

const SOURCE = { kind: 'github', repo: 'someone/travel-data', branch: 'bundle' } as const;

describe('parseRuntimeConfig', () => {
  it('keeps a valid source beside the other blocks', () => {
    expect(parseRuntimeConfig({ v: 1, source: SOURCE, seeders: {} })).toEqual({ source: SOURCE });
  });
  it('is empty with no source', () => {
    expect(parseRuntimeConfig({ v: 1, seeders: {} })).toEqual({});
  });
  it.each([
    ['not an object', []],
    ['null', null],
    ['an unknown top-level key', { source: SOURCE, extra: true }],
    ['another version', { v: 2, source: SOURCE }],
    ['another kind', { source: { ...SOURCE, kind: 'gitlab' } }],
    ['a repo that is not owner/repo', { source: { ...SOURCE, repo: 'travel-data' } }],
    ['an empty branch', { source: { ...SOURCE, branch: '' } }],
    ['a missing branch', { source: { kind: 'github', repo: SOURCE.repo } }],
    ['an unknown source key', { source: { ...SOURCE, token: 'x' } }],
  ])('refuses the whole file on %s', (_what, raw) => {
    expect(parseRuntimeConfig(raw)).toEqual({});
  });
});

describe('loadRuntimeConfig', () => {
  const answer = (status: number, body: string) => () =>
    Promise.resolve(new Response(body, { status }));

  it('fetches ./config.json, relative to the page', async () => {
    const asked: unknown[] = [];
    await loadRuntimeConfig((input) => {
      asked.push(input);
      return Promise.resolve(new Response('{}'));
    });
    expect(asked).toEqual(['./config.json']);
  });
  it('reads the source of a served config', async () => {
    expect(await loadRuntimeConfig(answer(200, JSON.stringify({ source: SOURCE })))).toEqual({
      source: SOURCE,
    });
  });
  it.each([
    ['a 404', answer(404, 'not found')],
    ['not JSON', answer(200, '{"source": ')],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
  ])('is the empty config on %s', async (_what, fetchFn) => {
    expect(await loadRuntimeConfig(fetchFn)).toEqual({});
  });
});

describe('prefillOf', () => {
  it("maps source to the pairing form's repo and bundle branch", () => {
    expect(prefillOf({ source: SOURCE })).toEqual({
      repo: 'someone/travel-data',
      bundleBranch: 'bundle',
    });
    expect(prefillOf({})).toBeUndefined();
  });
});

/**
 * C22b: the page reads `config.json`'s `push` (plan v0.2 C22b; residue C22b-11): `RuntimeConfig`
 * gains `push?: {senderUrl, vapidPublicKey?}` (`schema/deploy-config.json`'s `push`), kept with or
 * without a `source`; a malformed `push` refuses the whole file, as a malformed `source` does.
 */
describe('parseRuntimeConfig: push (C22b-11)', () => {
  const SENDER = 'https://push.example.org';
  const KEY =
    'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';

  it('keeps push {senderUrl, vapidPublicKey} beside source', () => {
    expect(
      parseRuntimeConfig({
        v: 1,
        source: SOURCE,
        push: { senderUrl: SENDER, vapidPublicKey: KEY },
      }),
    ).toEqual({ source: SOURCE, push: { senderUrl: SENDER, vapidPublicKey: KEY } });
  });

  it('keeps push with no source', () => {
    expect(parseRuntimeConfig({ v: 1, push: { senderUrl: SENDER, vapidPublicKey: KEY } })).toEqual({
      push: { senderUrl: SENDER, vapidPublicKey: KEY },
    });
  });

  it('keeps push with senderUrl alone (vapidPublicKey is optional)', () => {
    expect(parseRuntimeConfig({ source: SOURCE, push: { senderUrl: SENDER } })).toEqual({
      source: SOURCE,
      push: { senderUrl: SENDER },
    });
  });

  it('an http senderUrl on loopback (the test sender) is kept', () => {
    expect(parseRuntimeConfig({ push: { senderUrl: 'http://127.0.0.1:8123' } })).toEqual({
      push: { senderUrl: 'http://127.0.0.1:8123' },
    });
  });

  it.each([
    ['push not an object', { source: SOURCE, push: 'yes' }],
    [
      'a senderUrl that is not http(s)',
      { source: SOURCE, push: { senderUrl: 'ftp://push.example.org' } },
    ],
    ['a senderUrl that is not text', { source: SOURCE, push: { senderUrl: 7 } }],
    [
      'a vapidPublicKey that is not base64url',
      { source: SOURCE, push: { senderUrl: SENDER, vapidPublicKey: 'a b' } },
    ],
    ['an unknown push key', { source: SOURCE, push: { senderUrl: SENDER, token: 'x' } }],
  ])('refuses the whole file on %s', (_what, raw) => {
    expect(parseRuntimeConfig(raw)).toEqual({});
  });

  it('loadRuntimeConfig reads push from the served file', async () => {
    const served = JSON.stringify({ push: { senderUrl: SENDER, vapidPublicKey: KEY } });
    expect(await loadRuntimeConfig(() => Promise.resolve(new Response(served)))).toEqual({
      push: { senderUrl: SENDER, vapidPublicKey: KEY },
    });
  });
});
