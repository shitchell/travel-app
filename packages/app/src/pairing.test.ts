/**
 * The pairing screen's pure parts (plan v0.1 C15; DESIGN §10.1): the `owner/repo` field and the
 * users offered after the first fetch. The screen itself is proven in tests/e2e/pairing.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { parseRepo, usersOf } from './pairing.js';

describe('parseRepo', () => {
  it('splits owner/repo, trimming the ends', () => {
    expect(parseRepo(' demo-owner/demo-data ')).toEqual({ owner: 'demo-owner', repo: 'demo-data' });
  });
  it.each(['', 'demo-owner', 'a/b/c', '/repo', 'owner/', 'own er/repo'])('refuses %j', (text) => {
    expect(parseRepo(text)).toBeNull();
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
