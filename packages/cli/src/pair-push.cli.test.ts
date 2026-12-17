/**
 * Face A: `trip pair` registers (and on re-pairing rotates) the push sender token (plan v0.2 C22b
 * acceptance: "`trip pair` then a re-pair -> the old token is refused"; DESIGN-v25 §12.4, §14.1,
 * §11.4; residue C22b-07, -08, -09, -21, -22).
 *
 * When `config.json` has `push.senderUrl` and `push.vapidPublicKey`, bare `trip pair` mints a
 * 32-byte base64url token, `POST v1/tokens {token}` (slot `default`) with the operator credential
 * from `push-operator.json`, and only on success adds `push: {senderUrl, vapidPublicKey, token}`
 * to the code, writes `pairing.json` and prints. Any failure (no operator file: `push-operator`;
 * 401 or unreachable: `push-register`) exits 1 and writes nothing, the old `pairing.json` left
 * byte for byte. `senderUrl` without `vapidPublicKey`: `push-config`. `trip pair --json` stays
 * `{v, joinCode}`; the token rides only inside the code; no output carries the operator
 * credential.
 *
 * Against an in-process sender in test mode (R7P-03), through `cli.run` with the real `fetch`.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@trip/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startPushEndpoint, type PushEndpoint } from '../../../tests/support/push-endpoint.js';
import {
  OPERATOR,
  VAPID,
  b64u,
  deadUrl,
  startTestSender,
  storeText,
  subscribeDevice,
  trySubscribe,
  writeOperatorFile,
  type TestSender,
} from '../../../tests/support/push-sender-cli.js';
import * as cli from './index.js';
import { processIo } from './pair.js';

type Obj = Record<string, unknown>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface Result {
  code: number;
  stdout: string;
  stderr: string;
}
interface Io {
  stdin: () => Promise<string>;
  fetch: Fetch;
  columns?: number;
}
const run = (argv: string[], io: Io = processIo): Promise<Result> =>
  (cli.run as unknown as (a: string[], i: Io) => Promise<Result>)(argv, io);

/** The real fetch, recording every URL it is asked for. */
function recordingIo(): { io: Io; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    io: {
      stdin: () => Promise.resolve(''),
      fetch: (url, init) => {
        calls.push(url);
        return fetch(url, init);
      },
    },
  };
}

const dirs: string[] = [];
const senders: TestSender[] = [];
let fake: PushEndpoint;
beforeAll(async () => {
  fake = await startPushEndpoint();
});
afterEach(async () => {
  for (const s of senders.splice(0)) await s.close();
});
afterAll(async () => {
  await fake.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
async function sender(): Promise<TestSender> {
  const s = await startTestSender(join(tmp('trip-c22b-pair-sender-'), 'state'));
  senders.push(s);
  return s;
}

/** A config dir whose `config.json` has `push` (and the operator file unless `operator: null`). */
function configDir(push: Obj | undefined, opts: { operator?: string | null } = {}): string {
  const dir = tmp('trip-c22b-pair-');
  writeFileSync(join(dir, 'config.json'), JSON.stringify(push === undefined ? {} : { push }));
  if (opts.operator !== null) writeOperatorFile(dir, opts.operator ?? OPERATOR);
  return dir;
}
const pushConfig = (senderUrl: string): Obj => ({ senderUrl, vapidPublicKey: VAPID.pub });
function setConfig(dir: string, push: Obj): void {
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ push }));
}

const pairJson = (dir: string, io?: Io): Promise<Result> =>
  run(['pair', '--config-dir', dir, '--json'], io);
const pairText = (dir: string, io?: Io): Promise<Result> => run(['pair', '--config-dir', dir], io);

interface Decoded {
  joinCode: string;
  code: Obj;
}
function decodeOut(out: Result): Decoded {
  expect(out.code, out.stdout + out.stderr).toBe(0);
  const doc = JSON.parse(out.stdout) as Obj;
  const decode = (
    core as unknown as {
      decodeJoinCode: (t: string) => { ok: true; code: Obj } | { ok: false; reason: string };
    }
  ).decodeJoinCode;
  const decoded = decode(String(doc['joinCode']));
  if (!decoded.ok) throw new Error(`the printed join code does not decode: ${decoded.reason}`);
  return { joinCode: String(doc['joinCode']), code: decoded.code };
}
const tokenOf = (code: Obj): string => String((code['push'] as Obj | undefined)?.['token']);
const errorCode = (out: Result): unknown =>
  ((JSON.parse(out.stdout) as Obj)['error'] as Obj | undefined)?.['code'];
const pairingText = (dir: string): string => readFileSync(join(dir, 'pairing.json'), 'utf8');

// ---------- tests ----------

describe('trip pair with push configured: the code carries a registered push sender token (C22b-07, C22b-08)', () => {
  it('the code has push {senderUrl, vapidPublicKey, token}; the token is 32 bytes base64url', async () => {
    const s = await sender();
    const dir = configDir(pushConfig(s.base));
    const { code } = decodeOut(await pairJson(dir));
    const push = code['push'] as Obj | undefined;
    expect(push).toBeDefined();
    expect(Object.keys(push ?? {}).sort()).toEqual(['senderUrl', 'token', 'vapidPublicKey']);
    expect(push?.['senderUrl']).toBe(s.base);
    expect(push?.['vapidPublicKey']).toBe(VAPID.pub);
    expect(tokenOf(code)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('the sender knows the token: it subscribes (200)', async () => {
    const s = await sender();
    const dir = configDir(pushConfig(s.base));
    const { code } = decodeOut(await pairJson(dir));
    const { status } = await trySubscribe(s.base, fake, tokenOf(code));
    expect(status).toBe(200);
  });

  it('--json prints exactly {v, joinCode}; pairing.json is the code object, push block included', async () => {
    const s = await sender();
    const dir = configDir(pushConfig(s.base));
    const out = await pairJson(dir);
    const { code } = decodeOut(out);
    expect(Object.keys(JSON.parse(out.stdout) as Obj).sort()).toEqual(['joinCode', 'v']);
    expect(code).toHaveProperty('push');
    expect(JSON.parse(pairingText(dir))).toEqual(code);
  });

  it('no new secret file: no file in the config dir but pairing.json holds the token', async () => {
    const s = await sender();
    const dir = configDir(pushConfig(s.base));
    const { code } = decodeOut(await pairJson(dir));
    const token = tokenOf(code);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const name of readdirSync(dir)) {
      if (name === 'pairing.json') continue;
      expect(readFileSync(join(dir, name), 'utf8'), name).not.toContain(token);
    }
  });

  it('text mode pairs too: exit 0, and the sender knows the token pairing.json holds', async () => {
    const s = await sender();
    const dir = configDir(pushConfig(s.base));
    const out = await pairText(dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    const token = tokenOf(JSON.parse(pairingText(dir)) as Obj);
    expect((await trySubscribe(s.base, fake, token)).status).toBe(200);
  });
});

describe('re-pair rotates the push sender token (C22b-09; C22a-05)', () => {
  it('pair, token A subscribes; pair again: A is 401 on v1/subscribe, its subscription gone from the store; B subscribes', async () => {
    const s = await sender();
    const dir = configDir(pushConfig(s.base));
    const a = tokenOf(decodeOut(await pairJson(dir)).code);
    const devA = await subscribeDevice(s.base, fake, a);
    expect(storeText(s.stateDir)).toContain(devA.sub);

    const b = tokenOf(decodeOut(await pairJson(dir)).code);
    expect(b).not.toBe(a);
    expect((await trySubscribe(s.base, fake, a)).status).toBe(401);
    expect(storeText(s.stateDir)).not.toContain(devA.sub);
    expect(storeText(s.stateDir)).not.toContain(devA.endpoint);
    expect((await trySubscribe(s.base, fake, b)).status).toBe(200);
  });
});

describe('trip pair: a failed registration writes nothing (C22b-07)', () => {
  /** A dir paired once against `s`, then broken by `breakIt`; returns the old pairing and token. */
  async function pairedThenBroken(
    s: TestSender,
    breakIt: (dir: string) => Promise<void> | void,
  ): Promise<{ dir: string; before: string; oldToken: string }> {
    const dir = configDir(pushConfig(s.base));
    const oldToken = tokenOf(decodeOut(await pairJson(dir)).code);
    const before = pairingText(dir);
    await breakIt(dir);
    return { dir, before, oldToken };
  }

  it('no push-operator.json: exit 1 push-operator, pairing.json unchanged byte for byte, the old token still works', async () => {
    const s = await sender();
    const { dir, before, oldToken } = await pairedThenBroken(s, (d) => {
      rmSync(join(d, 'push-operator.json'));
    });
    const out = await pairJson(dir);
    expect(out.code).toBe(1);
    expect(errorCode(out)).toBe('push-operator');
    expect(pairingText(dir)).toBe(before);
    expect((await trySubscribe(s.base, fake, oldToken)).status).toBe(200);
  });

  it('the sender refuses the operator credential (401): exit 1 push-register, pairing.json unchanged, the old token still works', async () => {
    const s = await sender();
    const { dir, before, oldToken } = await pairedThenBroken(s, (d) => {
      writeOperatorFile(d, b64u(32));
    });
    const out = await pairJson(dir);
    expect(out.code).toBe(1);
    expect(errorCode(out)).toBe('push-register');
    expect(pairingText(dir)).toBe(before);
    expect((await trySubscribe(s.base, fake, oldToken)).status).toBe(200);
  });

  it('the sender unreachable: exit 1 push-register, pairing.json unchanged', async () => {
    const s = await sender();
    const dead = await deadUrl();
    const { dir, before } = await pairedThenBroken(s, (d) => {
      setConfig(d, pushConfig(dead));
    });
    const out = await pairJson(dir);
    expect(out.code).toBe(1);
    expect(errorCode(out)).toBe('push-register');
    expect(pairingText(dir)).toBe(before);
  });

  it('a first pair that fails to register writes no pairing.json and prints no join code', async () => {
    const dir = configDir(pushConfig(await deadUrl()));
    const out = await pairJson(dir);
    expect(out.code).toBe(1);
    expect(errorCode(out)).toBe('push-register');
    expect(JSON.parse(out.stdout) as Obj).not.toHaveProperty('joinCode');
    expect(existsSync(join(dir, 'pairing.json'))).toBe(false);
  });

  it('text mode failure: exit 1, the message on stderr, no QR on stdout', async () => {
    const dir = configDir(pushConfig(await deadUrl()));
    const out = await pairText(dir);
    expect(out.code).toBe(1);
    expect(out.stderr).not.toBe('');
    expect(out.stdout).not.toMatch(/[█▀▄]/);
  });
});

describe('trip pair: senderUrl without vapidPublicKey is refused (C22b-07)', () => {
  it('exit 1 push-config, no call to the sender, no pairing.json', async () => {
    const s = await sender();
    const dir = configDir({ senderUrl: s.base });
    const { io, calls } = recordingIo();
    const out = await pairJson(dir, io);
    expect(out.code).toBe(1);
    expect(errorCode(out)).toBe('push-config');
    expect(calls).toEqual([]);
    expect(existsSync(join(dir, 'pairing.json'))).toBe(false);
  });

  it('no push block in config.json: no call to the network and no push block in the code (as before C22b)', async () => {
    const dir = configDir(undefined, { operator: null });
    const { io, calls } = recordingIo();
    const { code } = decodeOut(await pairJson(dir, io));
    expect(code).not.toHaveProperty('push');
    expect(calls).toEqual([]);
  });
});

describe('trip pair: no output carries the operator credential; the token only inside joinCode (C22b-22)', () => {
  it('success and failures, text and --json', async () => {
    const s = await sender();
    const wrong = b64u(32);
    const outputs: string[] = [];
    const tokens: string[] = [];

    const ok = configDir(pushConfig(s.base));
    const json = await pairJson(ok);
    tokens.push(tokenOf(decodeOut(json).code));
    // The token rides inside joinCode only: the output without it carries no token.
    const rest = json.stdout.replace(
      JSON.stringify((JSON.parse(json.stdout) as Obj)['joinCode']),
      '',
    );
    outputs.push(rest + json.stderr);
    const text = await pairText(ok);
    expect(text.code, text.stdout + text.stderr).toBe(0);
    tokens.push(tokenOf(JSON.parse(pairingText(ok)) as Obj));
    outputs.push(text.stdout + text.stderr);

    const refused = configDir(pushConfig(s.base), { operator: wrong });
    for (const r of [await pairJson(refused), await pairText(refused)]) {
      expect(r.code).toBe(1);
      outputs.push(r.stdout + r.stderr);
    }
    const dead = configDir(pushConfig(await deadUrl()));
    for (const r of [await pairJson(dead), await pairText(dead)]) {
      expect(r.code).toBe(1);
      outputs.push(r.stdout + r.stderr);
    }
    expect(outputs).toHaveLength(6);
    for (const out of outputs) {
      expect(out).not.toContain(OPERATOR);
      expect(out).not.toContain(wrong);
      for (const t of tokens) expect(out).not.toContain(t);
    }
  });
});
