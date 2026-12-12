/**
 * The pairing screen's pure parts (plan v0.1 C15; DESIGN §10.1): the `owner/repo` field and the
 * users offered after the first fetch; chunk 25 (spec Part B): the link intake's split, the token
 * status text, the Advanced section's open state, auto-connect (R4) and the sole user. The screen
 * itself is proven in tests/e2e/pairing.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  advancedOpen,
  autoConnect,
  connectSafely,
  connectStep,
  parseRepo,
  soleUser,
  splitPairLink,
  tokenStatus,
  usersOf,
} from './pairing.js';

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

/** Synthetic tokens, shorter than real ones (residue R4-11). */
const LINK_TOKEN = 'github_pat_demo_test_25';
const LINK_PAYLOAD = `trippat1:${JSON.stringify({ v: 1, token: LINK_TOKEN, expires: '2027-01-31' })}`;

describe('splitPairLink: the link intake (spec Part B.1, R1)', () => {
  const base = 'http://127.0.0.1:4173/app/?x=1';

  it('takes the percent-decoded text after #/pair/ and gives the same path and search with #/pair', () => {
    const res = splitPairLink(`${base}#/pair/${encodeURIComponent(LINK_PAYLOAD)}`);
    expect(res).toEqual({ text: LINK_PAYLOAD, cleanUrl: '/app/?x=1#/pair' });
  });

  it('the clean URL never holds the token', () => {
    const res = splitPairLink(`${base}#/pair/${encodeURIComponent(LINK_PAYLOAD)}`);
    expect(res?.cleanUrl).not.toContain(LINK_TOKEN);
    expect(res?.cleanUrl).not.toContain('trippat1');
  });

  it.each([`${base}#/pair`, `${base}#/`, base, `${base}#/pairing/x`])(
    'is null for a URL that is not a pairing link: %s',
    (href) => {
      expect(splitPairLink(href)).toBeNull();
    },
  );

  it.each([`${base}#/pair/`, `${base}#/pair/%E0%A4%A`])(
    'still strips a pairing link with an empty or badly encoded rest, holding no text: %s',
    (href) => {
      expect(splitPairLink(href)).toEqual({ text: null, cleanUrl: '/app/?x=1#/pair' });
    },
  );
});

describe('tokenStatus: the status line once a token is taken (spec Part B.2)', () => {
  it('names the expiry date', () => {
    expect(tokenStatus('2027-01-31')).toBe('Token ready (expires 2027-01-31)');
  });
  it('says expiry unknown for a raw token (R3)', () => {
    expect(tokenStatus(null)).toBe('Token ready (expiry unknown)');
  });
});

describe('advancedOpen: the "Advanced: data repo and branch" section (spec Part B.2)', () => {
  it('is open with no prefill (no config.json source)', () => {
    expect(advancedOpen(undefined)).toBe(true);
  });
  it('is closed when the repo and the branch are both prefilled', () => {
    expect(advancedOpen({ repo: 'demo-owner/demo-data', bundleBranch: 'bundle' })).toBe(false);
  });
  it.each([
    { repo: '', bundleBranch: 'bundle' },
    { repo: 'demo-owner/demo-data', bundleBranch: '' },
    { repo: ' ', bundleBranch: ' ' },
  ])('is open when a prefill is missing one of them: %j', (prefill) => {
    expect(advancedOpen(prefill)).toBe(true);
  });
});

describe('autoConnect: whether taking a token starts Connect at once (spec Part B.2, R4)', () => {
  const full = { repo: 'demo-owner/demo-data', bundleBranch: 'bundle' };

  it('connects at once with both fields filled, on an unpaired device, by link', () => {
    expect(autoConnect({ ...full, viaLink: true, paired: false })).toBe(true);
  });
  it('connects at once with both fields filled, by paste or scan, on an unpaired device', () => {
    expect(autoConnect({ ...full, viaLink: false, paired: false })).toBe(true);
  });
  it.each([
    { repo: '', bundleBranch: 'bundle' },
    { repo: 'demo-owner/demo-data', bundleBranch: '' },
    { repo: '  ', bundleBranch: 'bundle' },
  ])('waits for Connect when a field is empty: %j', (fields) => {
    expect(autoConnect({ ...fields, viaLink: true, paired: false })).toBe(false);
  });
  it('R4: never auto-connects a link on a device already paired', () => {
    expect(autoConnect({ ...full, viaLink: true, paired: true })).toBe(false);
  });
});

describe('soleUser: the pick made for the user (spec Part B.2)', () => {
  it('is the one user when there is exactly one', () => {
    expect(soleUser([{ id: '~demo', name: 'Demo' }])).toEqual({ id: '~demo', name: 'Demo' });
  });
  it('is null with two or more users (the screen asks "Who are you?")', () => {
    expect(
      soleUser([
        { id: '~demo', name: 'Demo' },
        { id: '~sample', name: 'Sample' },
      ]),
    ).toBeNull();
  });
  it('is null with no users', () => {
    expect(soleUser([])).toBeNull();
  });
});

describe('connectStep: what Connect does (review UX-1)', () => {
  it('connects with the token held, whatever the field holds', () => {
    expect(connectStep(true, '')).toBe('connect');
    expect(connectStep(true, 'github_pat_x')).toBe('connect');
  });
  it('takes the text pasted but not taken yet, as "Use token" does', () => {
    expect(connectStep(false, 'github_pat_x')).toBe('take');
  });
  it('asks for a token when none is held and the field is blank', () => {
    expect(connectStep(false, '')).toBe('ask');
    expect(connectStep(false, '   ')).toBe('ask');
  });
});
