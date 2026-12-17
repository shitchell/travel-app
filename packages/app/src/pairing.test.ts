/**
 * The pairing screen's pure parts (plan v0.1 C15; DESIGN §10.1): the `owner/repo` field and the
 * users offered after the first fetch; chunk 25 (spec Part B): the link intake's split, the token
 * status text, the Advanced section's open state, auto-connect (R4) and the sole user. The screen
 * itself is proven in tests/e2e/pairing.spec.ts.
 */
import * as core from '@trip/core';
import { describe, expect, it } from 'vitest';
import * as pairing from './pairing.js';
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

/*
 * Plan v0.2 C20 (spec H16; DESIGN §12.4 "Hosts in a join code must be allowlisted", §10
 * "Overrides may only name allowlisted hosts"; R7-10's UI half): the one pairing screen routes
 * scanned or pasted text by prefix, `trip1:` to a join code and everything else to the PAT
 * intake as before, and decodes a join code with the runtime allowlist, refusing with core's
 * reason verbatim. The interface these tests fix (the implementer builds to it):
 * - `pairingTextKind(text): 'join-code' | 'pat'`: `trip1:` after trimming a paste's whitespace;
 * - `takeJoinCode(text, allowlist): {ok: true, code} | {ok: false, message}`: core's
 *   `decodeJoinCode(text.trim(), {allowlist})`, its `reason` shown as the `message`.
 * The screen is proven in tests/e2e/pairing-join-code.spec.ts.
 */
describe('C20 H16: join codes on the pairing screen', () => {
  type JoinCodeLike = Record<string, unknown>;
  type Taken = { ok: true; code: JoinCodeLike } | { ok: false; message: string };
  interface JoinCodePairing {
    pairingTextKind: (text: string) => 'join-code' | 'pat';
    takeJoinCode: (text: string, allowlist: readonly core.AllowlistEntry[]) => Taken;
  }
  const api = (): JoinCodePairing => {
    const mod = pairing as unknown as Partial<JoinCodePairing>;
    if (typeof mod.pairingTextKind !== 'function' || typeof mod.takeJoinCode !== 'function') {
      throw new Error('./pairing.js does not export pairingTextKind and takeJoinCode yet');
    }
    return mod as JoinCodePairing;
  };

  /** Synthetic room (16 bytes) and key (32 bytes), base64url; never a real pairing's. */
  const ROOM = 'ICAgICAgICAgICAgICAgIA';
  const KEY = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';
  const RELAY_PASS = 'not-a-real-pass-c20';
  const PUSH_TOKEN = 'not-a-real-push-token-c20';
  /** §10's message for the relay host, written out (DESIGN §10; core `hostNotAllowed`). */
  const RELAY_REFUSED =
    "this deployment doesn't allow host relay.example.org; ask its operator to add it to extraHosts";

  const relayless = { v: 1, room: ROOM, key: KEY } as const;
  const withRelay = {
    v: 1,
    relay: { url: 'ws://relay.example.org', user: 'demo-relay', pass: RELAY_PASS },
    room: ROOM,
    key: KEY,
  } as const;
  /** The empty config's allowlist ('self' and the GitHub API only). */
  const EMPTY = core.buildAllowlist({ seeders: {} }, []);
  /** A config that adds the relay host through extraHosts. */
  const WITH_RELAY_HOST = core.buildAllowlist(
    { seeders: {}, extraHosts: ['ws://relay.example.org'] },
    [],
  );

  describe('pairingTextKind: routing by prefix', () => {
    it('a trip1: code is a join code', () => {
      expect(api().pairingTextKind(core.encodeJoinCode(relayless))).toBe('join-code');
    });
    it("a trip1: code with a paste's surrounding whitespace is still a join code", () => {
      expect(api().pairingTextKind(`  ${core.encodeJoinCode(withRelay)}\n`)).toBe('join-code');
    });
    it("a damaged trip1: text is still routed to the join code (so its refusal is the join code's)", () => {
      expect(api().pairingTextKind('trip1:{"v":1')).toBe('join-code');
    });
    it.each([
      [
        'a trippat1: pairing code',
        core.encodePatPayload({ token: 'not-a-real-token-c20', expires: null }),
      ],
      ['a raw github_pat_ token', 'github_pat_demo_test_c20'],
      ['a pairing link', 'https://app.example.org/#/pair/trippat1%3A%7B%7D'],
      ['text that is neither', 'hello'],
      ['the empty string', ''],
    ])('%s goes to the PAT intake, as today', (_, text) => {
      expect(api().pairingTextKind(text)).toBe('pat');
    });
  });

  describe('takeJoinCode: decoded with the runtime allowlist', () => {
    it('a relay-less code is taken under the empty config, the code as core decodes it', () => {
      const res = api().takeJoinCode(core.encodeJoinCode(relayless), EMPTY);
      expect(res).toEqual({ ok: true, code: relayless });
    });
    it('a code whose relay the allowlist admits (extraHosts) is taken', () => {
      const res = api().takeJoinCode(core.encodeJoinCode(withRelay), WITH_RELAY_HOST);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.code).toEqual(withRelay);
    });
    it("a code whose relay host isn't allowlisted is refused with §10's message, verbatim", () => {
      expect(api().takeJoinCode(core.encodeJoinCode(withRelay), EMPTY)).toEqual({
        ok: false,
        message: RELAY_REFUSED,
      });
    });
    it("a push sender host that isn't allowlisted is refused with §10's message naming it", () => {
      const code = {
        ...relayless,
        push: {
          senderUrl: 'https://push.example.org',
          vapidPublicKey: 'BAAAAAAAAAAA',
          token: PUSH_TOKEN,
        },
      };
      expect(api().takeJoinCode(core.encodeJoinCode(code), WITH_RELAY_HOST)).toEqual({
        ok: false,
        message:
          "this deployment doesn't allow host push.example.org; ask its operator to add it to extraHosts",
      });
    });
    it('a damaged join code is refused with core\'s reason, not the PAT intake\'s "not a GitHub token"', () => {
      const res = api().takeJoinCode('trip1:{"v":1', EMPTY);
      expect(res).toEqual({ ok: false, message: 'the code after the prefix is not JSON' });
    });
    it("the paste's surrounding whitespace is trimmed before decoding", () => {
      const res = api().takeJoinCode(`\n ${core.encodeJoinCode(relayless)}  `, EMPTY);
      expect(res).toEqual({ ok: true, code: relayless });
    });
    it('a refusal never carries the key, the relay password or the push token', () => {
      const texts = [
        core.encodeJoinCode(withRelay),
        core.encodeJoinCode({ ...withRelay, relay: { ...withRelay.relay, url: 'not a url' } }),
        `trip1:${JSON.stringify({ ...withRelay, extra: 1 })}`,
      ];
      for (const text of texts) {
        const res = api().takeJoinCode(text, EMPTY);
        expect(res.ok, text).toBe(false);
        if (res.ok) continue;
        expect(res.message.length).toBeGreaterThan(0);
        for (const secret of [KEY, RELAY_PASS, PUSH_TOKEN])
          expect(res.message).not.toContain(secret);
      }
    });
  });
});

/**
 * C20 fix round 1 (review C20-SEC-1, C20-UX3, C20-UX4): what the screen does with a join code
 * once core has decoded it.
 * - `joinConfirmText({viaLink, replaces})`: null when the code is stored at once (typed or
 *   scanned, none stored yet); otherwise the prompt asking the user to confirm. A code from a
 *   pairing link is never stored on its own (R4), nor one that would replace a stored code.
 * - `joinedStatus(paired)`: the status once a code is saved, naming the next step.
 * - `joinRefusal(reason)`: §10's allowlist message verbatim (H16); any other reason in the
 *   user's words, never core's field paths.
 */
describe('C20 fix round 1: join code confirmation, next step and refusal wording', () => {
  const { joinConfirmText, joinedStatus, joinRefusal } = pairing;

  describe('joinConfirmText (C20-SEC-1)', () => {
    it('a typed or scanned code with none stored is stored at once', () => {
      expect(joinConfirmText({ viaLink: false, replaces: false })).toBeNull();
    });
    it.each([
      ['from a link, none stored', { viaLink: true, replaces: false }],
      ['typed over a stored code', { viaLink: false, replaces: true }],
      ['from a link over a stored code', { viaLink: true, replaces: true }],
    ])('a code %s asks first', (_, input) => {
      const text = joinConfirmText(input);
      expect(text).not.toBeNull();
      expect(text?.length ?? 0).toBeGreaterThan(0);
    });
    it('a code that replaces a stored one says so', () => {
      expect(joinConfirmText({ viaLink: false, replaces: true })).toContain('replace');
      expect(joinConfirmText({ viaLink: true, replaces: true })).toContain('replace');
    });
    it('a code from a link asks the user to trust its sender', () => {
      expect(joinConfirmText({ viaLink: true, replaces: false })).toContain('link');
    });
  });

  describe('joinedStatus (C20-UX3)', () => {
    it('an unpaired device is told the GitHub token comes next', () => {
      expect(joinedStatus(false)).toContain('GitHub token');
    });
    it('a paired device is told it will get live updates', () => {
      expect(joinedStatus(true)).toContain('live updates');
      expect(joinedStatus(true)).not.toContain('GitHub token');
    });
  });

  describe('joinRefusal (C20-UX4)', () => {
    const allowlistMessage = core.hostNotAllowed('relay.example.org');
    it("§10's allowlist message is shown verbatim", () => {
      expect(joinRefusal(allowlistMessage)).toBe(allowlistMessage);
    });
    it.each([
      'the code after the prefix is not JSON',
      'relay.url must be a ws(s) or http(s) URL',
      'source.repo must be <owner>/<name>',
      'join code has an unknown key "extra"',
      'room must be 16 bytes in base64url (22 characters)',
      'unsupported join code version: v must be the number 1',
    ])('core\'s "%s" is told in the user\'s words', (reason) => {
      const text = joinRefusal(reason);
      expect(text).not.toBe(reason);
      expect(text).toMatch(/^[A-Z]/);
      for (const dev of ['relay.', 'source.', 'base64url', 'JSON', 'prefix', 'must be'])
        expect(text).not.toContain(dev);
    });
    it('a message that only looks like the allowlist one is not passed through', () => {
      const forged =
        "this deployment doesn't allow host a b; ask its operator to add it to extraHosts";
      expect(joinRefusal(forged)).not.toBe(forged);
    });
  });
});

/**
 * C20 fix round 2 (review SEC-R2-1): a slow join code take from an earlier link can't overwrite
 * a later one's prompt, and the prompt names the relay host it would save (never the room key,
 * the relay password or user).
 * - `joinRelayHost(code)`: the relay URL's host, or null for a relay-less code.
 * - `joinConfirmText({viaLink, replaces, relayHost})`: the prompt, naming the host.
 * - `joinOutcome(text, link, joinCode?)`: what a taken join code leads to: refused, a prompt to
 *   confirm, or stored at once.
 * - `latestOnly(fn, apply)`: `run` applies a call's result only while it is the latest call;
 *   `cancel` drops every call in flight.
 */
describe('C20 fix round 2: the latest join code wins and its prompt names the relay host', () => {
  const { joinConfirmText, joinOutcome, joinRelayHost, latestOnly } = pairing;

  const ROOM = 'ICAgICAgICAgICAgICAgIA';
  const KEY = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';
  const KEY_2 = 'IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI';
  const RELAY_PASS = 'not-a-real-pass-c20-r2';
  const RELAY_USER = 'demo-relay-user';
  const relayAt = (url: string, key = KEY): core.JoinCode => ({
    v: 1,
    relay: { url, user: RELAY_USER, pass: RELAY_PASS },
    room: ROOM,
    key,
  });
  const ALLOW_BOTH = core.buildAllowlist(
    { seeders: {}, extraHosts: ['wss://relay-a.example.org', 'wss://relay-b.example.org'] },
    [],
  );

  /** A promise resolved from outside. */
  function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  describe('joinRelayHost', () => {
    it("is the relay URL's host", () => {
      expect(joinRelayHost(relayAt('wss://relay-a.example.org/mqtt'))).toBe('relay-a.example.org');
    });
    it('keeps a port and never carries user info', () => {
      expect(joinRelayHost(relayAt('wss://u:p@relay-a.example.org:8884/mqtt'))).toBe(
        'relay-a.example.org:8884',
      );
    });
    it('is null for a relay-less code', () => {
      expect(joinRelayHost({ v: 1, room: ROOM, key: KEY })).toBeNull();
    });
  });

  describe('joinConfirmText names the relay host', () => {
    it.each([
      { viaLink: true, replaces: false },
      { viaLink: false, replaces: true },
      { viaLink: true, replaces: true },
    ])('%o', (input) => {
      expect(joinConfirmText({ ...input, relayHost: 'relay-a.example.org' })).toContain(
        'relay-a.example.org',
      );
    });
    it('a code stored at once has no prompt, relay or not', () => {
      expect(
        joinConfirmText({ viaLink: false, replaces: false, relayHost: 'relay-a.example.org' }),
      ).toBeNull();
    });
  });

  describe('joinOutcome', () => {
    it("a linked code's prompt names its relay host, never the key, room, relay user or password", async () => {
      const out = await joinOutcome(
        core.encodeJoinCode(relayAt('wss://relay-a.example.org')),
        true,
        {
          allowlist: () => Promise.resolve(ALLOW_BOTH),
          store: () => Promise.resolve(),
          stored: () => Promise.resolve(false),
        },
      );
      expect(out.kind).toBe('confirm');
      if (out.kind !== 'confirm') return;
      expect(out.prompt).toContain('relay-a.example.org');
      for (const secret of [KEY, ROOM, RELAY_PASS, RELAY_USER])
        expect(out.prompt).not.toContain(secret);
    });
    it('a typed code with none stored is stored at once', async () => {
      const code = relayAt('wss://relay-a.example.org');
      const out = await joinOutcome(core.encodeJoinCode(code), false, {
        allowlist: () => Promise.resolve(ALLOW_BOTH),
        store: () => Promise.resolve(),
        stored: () => Promise.resolve(false),
      });
      expect(out).toEqual({ kind: 'store', code });
    });
    it('a refused code is refused in the screen words', async () => {
      const out = await joinOutcome('trip1:{"v":1', true, undefined);
      expect(out.kind).toBe('refused');
    });
  });

  describe('latestOnly (SEC-R2-1)', () => {
    it('two join code takes with the first resolving last: the later code’s prompt stands', async () => {
      const first = deferred<readonly core.AllowlistEntry[]>();
      const second = deferred<readonly core.AllowlistEntry[]>();
      const pending = [first, second];
      const hooks = {
        allowlist: () => pending.shift()?.promise ?? Promise.resolve(ALLOW_BOTH),
        store: () => Promise.resolve(),
        stored: () => Promise.resolve(false),
      };
      const applied: string[] = [];
      const take = latestOnly(
        (text: string, link: boolean) => joinOutcome(text, link, hooks),
        (out) => {
          applied.push(out.kind === 'confirm' ? out.prompt : out.kind);
        },
      );
      const a = take.run(core.encodeJoinCode(relayAt('wss://relay-a.example.org')), true);
      const b = take.run(core.encodeJoinCode(relayAt('wss://relay-b.example.org', KEY_2)), true);
      second.resolve(ALLOW_BOTH);
      await b;
      first.resolve(ALLOW_BOTH);
      await a;
      expect(applied).toHaveLength(1);
      expect(applied[0]).toContain('relay-b.example.org');
      expect(applied[0]).not.toContain('relay-a.example.org');
    });
    it('cancel drops a call in flight', async () => {
      const gate = deferred<number>();
      const applied: number[] = [];
      const run = latestOnly(
        () => gate.promise,
        (n: number) => {
          applied.push(n);
        },
      );
      const p = run.run();
      run.cancel();
      gate.resolve(1);
      await p;
      expect(applied).toEqual([]);
    });
    it('a sole call is applied', async () => {
      const applied: number[] = [];
      const run = latestOnly(
        (n: number) => Promise.resolve(n),
        (n) => {
          applied.push(n);
        },
      );
      await run.run(7);
      expect(applied).toEqual([7]);
    });
  });
});

describe('C22b round 1: the Notifications group (UX-02, UX-03)', () => {
  const buttons = (status: Parameters<typeof pairing.notificationButtons>[0]): string[] =>
    pairing.notificationButtons(status).map((b) => `${b.label}:${b.turn}`);
  it("on: 'Turn off' only", () => {
    expect(buttons({ state: 'on' })).toEqual(['Turn off:off']);
  });
  it.each(['unauthorized', 'unreachable', 'refused', 'subscribe-failed', undefined] as const)(
    "an error (%s), with notifications still switched on: 'Try again' then 'Turn off'",
    (reason) => {
      const status =
        reason === undefined ? { state: 'error' as const } : { state: 'error' as const, reason };
      expect(buttons(status)).toEqual(['Try again:on', 'Turn off:off']);
    },
  );
  it.each(['off', 'denied', 'unavailable', 'unsupported'] as const)("%s: 'Turn on'", (state) => {
    expect(buttons({ state })).toEqual(['Turn on:on']);
  });
});
