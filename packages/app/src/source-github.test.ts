/**
 * `fetchDefaultBranch` (residue R6-01): the repo's `default_branch` from its metadata, where
 * pairing sends ops; `main` when the read fails or the reply names none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchDefaultBranch, type GithubSource } from './source-github.js';

const SRC: GithubSource = {
  kind: 'github',
  owner: 'demo-owner',
  repo: 'demo-data',
  branch: 'main',
  bundleBranch: 'bundle',
  user: '~demo',
};
const TOKEN = 'not-a-real-token-c15-unit';

function answer(status: number, body: unknown): ReturnType<typeof vi.fn> {
  const fn = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  // The test build's flag, defined by vite; the root unit run doesn't define it.
  vi.stubGlobal('__TRIP_TEST__', false);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchDefaultBranch', () => {
  it("is the metadata's default_branch on a 200, read from the repo with the token", async () => {
    const fn = answer(200, { name: 'demo-data', default_branch: 'trunk' });
    expect(await fetchDefaultBranch(SRC, TOKEN)).toBe('trunk');
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/repos\/demo-owner\/demo-data$/);
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TOKEN}`);
  });

  it.each([401, 403, 404, 500])('is main on a %i', async (status) => {
    answer(status, { default_branch: 'trunk' });
    expect(await fetchDefaultBranch(SRC, TOKEN)).toBe('main');
  });

  it.each([
    ['no default_branch', {}],
    ['an empty default_branch', { default_branch: '' }],
    ['a non-string default_branch', { default_branch: 7 }],
    ['a non-object body', ['trunk']],
  ])('is main for a 200 with %s', async (_what, body) => {
    answer(200, body);
    expect(await fetchDefaultBranch(SRC, TOKEN)).toBe('main');
  });

  it('is main when the request throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('network down'))),
    );
    expect(await fetchDefaultBranch(SRC, TOKEN)).toBe('main');
  });
});
