/**
 * Face A: `trip push`'s "data updated" notify (plan v0.2 C22b acceptance: "`trip push` -> one
 * notify in the delivery log"; DESIGN-v25 §12.3, §14.1; residue C22b-04, -05, -06, -21, -22).
 *
 * After a successful publish, with `config.json`'s `push.senderUrl` set, `trip push` POSTs
 * `v1/notify` with the operator credential from `push-operator.json` (no "changed?" check: the
 * sender coalesces). `--json` gains `notify: {sent, coalesced}`; the text form gains one line.
 * No `push` configured: `notify: null`, exit 0, no extra text. With `push.senderUrl` set, a missing
 * operator file exits 1 `push-operator`; a refusing or unreachable sender exits 1 `notify-error`;
 * both say the bundle was published (`--json`: `{error, published: {version, ...}}`). No output
 * carries the operator credential.
 *
 * A real local Mosquitto (as `push.cli.test.ts`), an in-process sender in test mode with a
 * recording fake push service (R7P-03), `trip push` through `cli.run` with the real `fetch`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as core from '@trip/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startMosquitto, type Mosquitto } from '../../../tests/support/mosquitto.js';
import { startPushEndpoint, type PushEndpoint } from '../../../tests/support/push-endpoint.js';
import {
  OPERATOR,
  VAPID,
  b64u,
  deadUrl,
  deliveryLog,
  registerToken,
  startTestSender,
  subscribeDevice,
  waitFor,
  writeOperatorFile,
  type Device,
  type TestSender,
} from '../../../tests/support/push-sender-cli.js';
import {
  bareWithMain,
  cleanTemp,
  cloneOf,
  commitBundle,
  errorOf,
  isolateGit,
  jsonOut,
  pairedConfig,
  sleep,
  tempDir,
  type Paired,
  type RunCli,
} from '../../../tests/support/relay.js';
import { demoFiles } from './demo.js';
import * as cli from './index.js';
import { processIo } from './pair.js';

const run: RunCli = (argv) =>
  (cli.run as (a: string[], io: unknown) => ReturnType<RunCli>)(argv, processIo);

// ---------- the retained bundle, as push.cli.test.ts reads it ----------

type Channel = 'bundle' | 'ops' | 'ack';
interface TransportLike {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  on(channel: Channel, cb: (msg: unknown) => void): () => void;
  disconnect(): void;
}
async function retainedBundle(paired: Paired, ms = 3000): Promise<unknown[]> {
  const C = (core as unknown as { MqttTransport: new (o: unknown) => TransportLike }).MqttTransport;
  const { connect } = await import('mqtt');
  const t = new C({ connect, device: '01JC000000000000000000PA01' });
  await t.connect(paired.room, { key: paired.key, creds: paired.relay });
  const got: unknown[] = [];
  t.on('bundle', (m) => got.push(m));
  const end = Date.now() + ms;
  while (got.length === 0 && Date.now() < end) await sleep(25);
  t.disconnect();
  return got;
}

// ---------- fixtures ----------

const AT = '2026-11-01T00:00:00Z';
const DATA_MAIN = { '~demo/README.md': 'the demo user\n' };

let builtText: string | undefined;
/** A real `trip build` of the demo data: the bundle text CI would commit (built once). */
async function builtBundle(): Promise<string> {
  if (builtText !== undefined) return builtText;
  const data = tempDir('trip-c22b-data-');
  const DEMO = demoFiles(1, Date.parse(AT));
  for (const [path, doc] of Object.entries(DEMO)) {
    mkdirSync(dirname(join(data, path)), { recursive: true });
    writeFileSync(join(data, path), `${JSON.stringify(doc, null, 2)}\n`);
  }
  const out = join(tempDir('trip-c22b-out-'), 'bundle.json');
  const res = await run(['build', '--json', '--out', out, '--at', AT, data]);
  if (res.code !== 0) throw new Error(`trip build failed: ${res.stdout}${res.stderr}`);
  builtText = readFileSync(out, 'utf8');
  return builtText;
}

let broker: Mosquitto | undefined;
let brokerError: unknown;
const b = (): Mosquitto => {
  if (broker === undefined)
    throw brokerError instanceof Error ? brokerError : new Error('no broker');
  return broker;
};
let fake: PushEndpoint;
let restoreGit: () => void;
const senders: TestSender[] = [];
const ownDirs: string[] = [];

beforeAll(async () => {
  restoreGit = isolateGit();
  fake = await startPushEndpoint();
  try {
    broker = await startMosquitto();
  } catch (err) {
    brokerError = err;
  }
});
afterEach(async () => {
  for (const s of senders.splice(0)) await s.close();
  cleanTemp();
});
afterAll(async () => {
  await broker?.stop();
  await fake.close();
  for (const d of ownDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  restoreGit();
});

async function sender(): Promise<TestSender> {
  const d = mkdtempSync(join(tmpdir(), 'trip-c22b-notify-'));
  ownDirs.push(d);
  const s = await startTestSender(join(d, 'state'));
  senders.push(s);
  return s;
}

interface Setup {
  paired: Paired;
  data: string;
  version: string;
  bundle: unknown;
}
/**
 * A relay pairing (pairedConfig), then `config.json` gains `push` naming `senderUrl` (and the
 * run's VAPID key), and the operator file is written unless `operator: null`.
 */
async function setup(opts: { senderUrl?: string; operator?: string | null } = {}): Promise<Setup> {
  const paired = await pairedConfig(run, b().wsUrl);
  if (opts.senderUrl !== undefined) {
    writeFileSync(
      join(paired.configDir, 'config.json'),
      JSON.stringify({
        relay: { url: b().wsUrl },
        push: { senderUrl: opts.senderUrl, vapidPublicKey: VAPID.pub },
      }),
    );
  }
  if (opts.operator !== null) writeOperatorFile(paired.configDir, opts.operator ?? OPERATOR);
  const bare = bareWithMain(DATA_MAIN);
  const text = await builtBundle();
  commitBundle(bare, text);
  const bundle = JSON.parse(text) as { version: string };
  return { paired, data: cloneOf(bare), version: bundle.version, bundle };
}
async function subscribed(s: TestSender): Promise<Device> {
  const token = b64u(32);
  await registerToken(s.base, token);
  return subscribeDevice(s.base, fake, token);
}
const pushJson = (st: Setup): ReturnType<RunCli> =>
  run(['push', '--json', '--config-dir', st.paired.configDir, st.data]);
const pushText = (st: Setup): ReturnType<RunCli> =>
  run(['push', '--config-dir', st.paired.configDir, st.data]);

// ---------- tests ----------

describe('trip push notifies the push sender after publishing (C22b-04, C22b-21)', () => {
  it('one data-updated line in the delivery log for the subscribed device; --json notify {sent: 1, coalesced: false}', async () => {
    const s = await sender();
    const dev = await subscribed(s);
    const st = await setup({ senderUrl: s.base });
    const res = await pushJson(st);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const out = jsonOut(res);
    expect(out['ok']).toBe(true);
    expect(out['version']).toBe(st.version);
    expect(out['notify']).toEqual({ sent: 1, coalesced: false });
    await waitFor(() => deliveryLog(s.stateDir).some((l) => l.sub === dev.sub));
    await sleep(200);
    const lines = deliveryLog(s.stateDir).filter((l) => l.sub === dev.sub);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe('data-updated');
    expect(fake.to(dev.name)).toHaveLength(1);
    expect(await retainedBundle(st.paired)).toEqual([st.bundle]);
  }, 60_000);

  it('notifies on every push, no "changed?" check: a second push in the window is coalesced by the sender', async () => {
    const s = await sender();
    const dev = await subscribed(s);
    const st = await setup({ senderUrl: s.base });
    expect((await pushJson(st)).code).toBe(0);
    const second = await pushJson(st);
    expect(second.code, second.stdout + second.stderr).toBe(0);
    expect(jsonOut(second)['notify']).toEqual({ sent: 0, coalesced: true });
    await sleep(200);
    expect(deliveryLog(s.stateDir).filter((l) => l.sub === dev.sub)).toHaveLength(1);
  }, 60_000);

  it('the text form adds exactly one line to the publish line', async () => {
    const s = await sender();
    await subscribed(s);
    const st = await setup({ senderUrl: s.base });
    const res = await pushText(st);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const lines = res.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(`published bundle ${st.version}`);
  }, 60_000);
});

describe('trip push without push configured (C22b-05)', () => {
  it('config.json with no push block: exit 0, notify null, the sender never called', async () => {
    const s = await sender();
    const dev = await subscribed(s);
    const st = await setup({ operator: null });
    const res = await pushJson(st);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const out = jsonOut(res);
    expect(out).toHaveProperty('notify');
    expect(out['notify']).toBeNull();
    await sleep(200);
    expect(deliveryLog(s.stateDir).filter((l) => l.sub === dev.sub)).toEqual([]);
  }, 60_000);

  it('text form: the publish line only, no extra text', async () => {
    const st = await setup({ operator: null });
    const res = await pushText(st);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(res.stdout.trimEnd().split('\n')).toHaveLength(1);
    expect(res.stderr).toBe('');
  }, 60_000);
});

describe('trip push when the notify fails: exit 1, the bundle still published (C22b-06)', () => {
  it('push.senderUrl set, no push-operator.json: exit 1 push-operator, published.version, the bundle retained', async () => {
    const s = await sender();
    const st = await setup({ senderUrl: s.base, operator: null });
    const res = await pushJson(st);
    expect(res.code, res.stdout + res.stderr).toBe(1);
    const out = jsonOut(res);
    expect(errorOf(out)?.['code']).toBe('push-operator');
    expect(typeof errorOf(out)?.['message']).toBe('string');
    expect((out['published'] as Record<string, unknown> | undefined)?.['version']).toBe(st.version);
    expect(await retainedBundle(st.paired)).toEqual([st.bundle]);
  }, 60_000);

  it('the sender refuses the operator credential (401): exit 1 notify-error, published.version', async () => {
    const s = await sender();
    const dev = await subscribed(s);
    const st = await setup({ senderUrl: s.base, operator: b64u(32) });
    const res = await pushJson(st);
    expect(res.code, res.stdout + res.stderr).toBe(1);
    const out = jsonOut(res);
    expect(errorOf(out)?.['code']).toBe('notify-error');
    expect((out['published'] as Record<string, unknown> | undefined)?.['version']).toBe(st.version);
    expect(await retainedBundle(st.paired)).toEqual([st.bundle]);
    await sleep(200);
    expect(deliveryLog(s.stateDir).filter((l) => l.sub === dev.sub)).toEqual([]);
  }, 60_000);

  it('the sender unreachable: exit 1 notify-error, published.version', async () => {
    const st = await setup({ senderUrl: await deadUrl() });
    const res = await pushJson(st);
    expect(res.code, res.stdout + res.stderr).toBe(1);
    const out = jsonOut(res);
    expect(errorOf(out)?.['code']).toBe('notify-error');
    expect((out['published'] as Record<string, unknown> | undefined)?.['version']).toBe(st.version);
    expect(await retainedBundle(st.paired)).toEqual([st.bundle]);
  }, 60_000);

  it('text form: exit 1, the message on stderr says the bundle was published', async () => {
    const st = await setup({ senderUrl: await deadUrl() });
    const res = await pushText(st);
    expect(res.code).toBe(1);
    expect(res.stderr).toMatch(/published/i);
    expect(res.stderr).toContain(st.version);
  }, 60_000);
});

describe('trip push: the operator credential never in any output (C22b-22)', () => {
  it('success and every failure, text and --json: neither the operator credential nor a wrong one appears', async () => {
    const s = await sender();
    await subscribed(s);
    const wrong = b64u(32);
    const outputs: string[] = [];
    const ok = await setup({ senderUrl: s.base });
    for (const r of [await pushJson(ok), await pushText(ok)]) outputs.push(r.stdout + r.stderr);
    const refused = await setup({ senderUrl: s.base, operator: wrong });
    for (const r of [await pushJson(refused), await pushText(refused)]) {
      expect(r.code).toBe(1);
      outputs.push(r.stdout + r.stderr);
    }
    const dead = await setup({ senderUrl: await deadUrl() });
    for (const r of [await pushJson(dead), await pushText(dead)]) {
      expect(r.code).toBe(1);
      outputs.push(r.stdout + r.stderr);
    }
    expect(outputs).toHaveLength(6);
    for (const text of outputs) {
      expect(text).not.toContain(OPERATOR);
      expect(text).not.toContain(wrong);
    }
  }, 120_000);
});
