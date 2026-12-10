/**
 * The pairing screen's pure parts (plan v0.1 C15; DESIGN §10.1): the `owner/repo` field and the
 * users offered after the first fetch. The screen itself is proven in tests/e2e/pairing.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { connectSafely, parseRepo, usersOf } from './pairing.js';

describe('parseRepo', () => {
  it('splits owner/repo, trimming the ends', () => {
    expect(parseRepo(' demo-owner/demo-data ')).toEqual({ owner: 'demo-owner', repo: 'demo-data' });
  });
  it.each(['', 'demo-owner', 'a/b/c', '/repo', 'owner/', 'own er/repo'])('refuses %j', (text) => {
    expect(parseRepo(text)).toBeNull();
  });
  it.each(['./repo', '../repo', 'owner/.', 'owner/..', '.../repo', '../..'])(
    'refuses a segment made only of dots: %j (SEC-4)',
    (text) => {
      expect(parseRepo(text)).toBeNull();
    },
  );
  it('keeps names that only contain dots among other characters', () => {
    expect(parseRepo('demo.owner/.github')).toEqual({ owner: 'demo.owner', repo: '.github' });
  });
});

describe('connectSafely: a connect that throws (SEC-1)', () => {
  const TOKEN = 'not-a-real-token-c15-throw';
  const input = { repo: 'demo-owner/demo-data', bundleBranch: 'bundle', token: TOKEN };

  it('is refused with a message, never the token, instead of rejecting', async () => {
    const res = await connectSafely(input, () =>
      Promise.reject(new TypeError(`Invalid header value: "Bearer ${TOKEN}"`)),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.message.length).toBeGreaterThan(0);
    expect(res.message).not.toContain(TOKEN);
  });

  it("passes connect's own answer through", async () => {
    const answer = { ok: false as const, message: 'Enter the bundle branch.' };
    expect(await connectSafely(input, () => Promise.resolve(answer))).toBe(answer);
  });
});

describe('usersOf', () => {
  it('offers each user record by name, sorted by id, falling back to the id', () => {
    expect(
      usersOf({
        users: { '~sample': { name: 'Sample' }, '~demo': { name: 'Demo' }, '~anon': {} },
      }),
    ).toEqual([
      { id: '~anon', name: '~anon' },
      { id: '~demo', name: 'Demo' },
      { id: '~sample', name: 'Sample' },
    ]);
  });
  it('offers nothing with no users collection', () => {
    expect(usersOf({})).toEqual([]);
  });
});
