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
