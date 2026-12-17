/**
 * Face A: `trip push` (plan v0.2 C20; DESIGN §12.3 "trip push", §10 bundle size, §12.4; residue
 * R7-02's MQTT half, deviation D2-22; spec H3, H10, H11).
 *
 *   trip push [--json] [--config-dir <dir>] <data dir>
 *
 * `git fetch origin bundle`, `git show origin/bundle:bundle.json` in the data checkout: the latest
 * `bundle`-branch commit (CI's build, never a local `trip build`). Over the budget on the padded
 * size (`paddedSize(bytes) > 8388608`) it refuses with `bundle-too-large` (exit 1, the same error
 * object as `trip build`: code, bytes, limit, paddedBytes, message) before connecting. Otherwise it
 * publishes the bundle (parsed, as the `msg`) retained at QoS 1 on the room's bundle topic and
 * prints `{ok, version, bytes, paddedBytes, topic}`. It reads `pairing.json` (refused when
 * group/other-readable), re-checks it against `config.json`'s allowlist, and takes the topics
 * from `roomTopics`. No pairing → `not-paired`; no relay block → `no-relay` (exit 1). It never
 * prints the room key or the relay pass.
 *
 * Against a real local Mosquitto (`tests/support/mosquitto.ts`) and real bare repos.
 */
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import * as core from '@trip/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startMosquitto, type Mosquitto } from '../../../tests/support/mosquitto.js';
import {
  CLI_DEVICE,
  RELAY_PASS,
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
  type RunCli,
} from '../../../tests/support/relay.js';
import { demoFiles } from './demo.js';
import * as cli from './index.js';
import { processIo } from './pair.js';

const run: RunCli = (argv) =>
  (cli.run as (a: string[], io: unknown) => ReturnType<RunCli>)(argv, processIo);

// ---------- the transport a stand-in phone reads the retained bundle with ----------

type Channel = 'bundle' | 'ops' | 'ack';
interface TransportLike {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  publish(channel: Channel, msg: unknown, opts?: { retain?: boolean }): Promise<void>;
  on(channel: Channel, cb: (msg: unknown) => void): () => void;
  disconnect(): void;
}
async function phoneTransport(): Promise<TransportLike> {
  const C = (core as unknown as { MqttTransport?: new (o: unknown) => TransportLike })
    .MqttTransport;
  if (C === undefined) throw new Error('@trip/core does not export MqttTransport yet');
  const { connect } = await import('mqtt');
  return new C({ connect, device: '01JC000000000000000000PA01' });
}

/** What the retained bundle topic holds for a fresh subscriber, within `ms`. */
async function retainedBundle(
  room: string,
  key: string,
  relayBlock: unknown,
  ms = 3000,
): Promise<unknown[]> {
  const t = await phoneTransport();
  await t.connect(room, { key, creds: relayBlock });
  const got: unknown[] = [];
  t.on('bundle', (m) => got.push(m));
  const end = Date.now() + ms;
  while (got.length === 0 && Date.now() < end) await sleep(25);
  t.disconnect();
  return got;
}

// ---------- fixtures ----------

const AT = '2026-11-01T00:00:00Z';
const AT_MS = Date.parse(AT);
const FAIL = 8388608;
const PHONE = '01JC000000000000000000PA01';

const DEMO = demoFiles(1, AT_MS) as Record<string, Record<string, unknown>>;
const demoTexts = (): Record<string, string> => {
  const files: Record<string, string> = {};
  for (const [path, doc] of Object.entries(DEMO)) files[path] = `${JSON.stringify(doc, null, 2)}\n`;
  return files;
};
const UP_PATH = Object.keys(DEMO).find(
  (p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'),
);
if (UP_PATH === undefined) throw new Error('the demo has no upcoming trip');
const UP = UP_PATH.slice('~demo/trips/'.length, -'.json'.length);
const TICK_KEY = { trip: UP, item: { type: 'task', id: 'example-task' } };
const opId = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

/** One op line, as build.cli.test.ts writes them (C19's oversized bundle is built from these). */
function opLine(n: number, value: unknown): string {
  const hlc = `${new Date(Date.parse('2026-10-31T12:00:00Z') + n * 1000).toISOString()}/0000/${PHONE}`;
  return `${JSON.stringify({
    v: 1,
    id: opId(n),
    dev: PHONE,
    actor: '~demo',
    hlc,
    target: { collection: 'state/ticks', key: TICK_KEY },
    field: 'done',
    op: 'set',
    value,
  })}\n`;
}
const PHONE_FILE = `~demo/ops/${PHONE}/2026-10.jsonl`;
/** C19's construction (build.cli.test.ts `paddedOps`): `pads[i]` x's per op line. */
const paddedOps = (pads: readonly number[]): Record<string, string> => ({
  [PHONE_FILE]: pads.map((p, i) => opLine(i + 1, 'x'.repeat(p))).join(''),
});

function writeDir(files: Record<string, string>): string {
  const dir = tempDir('trip-c20-data-');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
function readAll(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) visit(full);
      else out[relative(dir, full).split(sep).join('/')] = readFileSync(full, 'utf8');
    }
  };
  visit(dir);
  return out;
}

/** A real `trip build` of the demo data dir: the bundle text CI would commit. */
async function builtBundle(extra: Record<string, string> = {}): Promise<string> {
  const out = join(tempDir('trip-c20-out-'), 'bundle.json');
  const res = await run([
    'build',
    '--json',
    '--out',
    out,
    '--at',
    AT,
    writeDir({ ...demoTexts(), ...extra }),
  ]);
  if (res.code !== 0) throw new Error(`trip build failed: ${res.stdout}${res.stderr}`);
  return readFileSync(out, 'utf8');
}

/**
 * C19's oversized bundle (build.cli.test.ts, "an unpadded bundle in (8388576, 8388608] fails"):
 * the same data dir construction, unpadded bytes FAIL - 8, assembled exactly as `trip build`
 * assembles it (core `assembleBundle` over every file's text), which `trip build` refuses.
 */
async function oversizedBundle(): Promise<{ text: string; bytes: number; dir: string }> {
  const target = FAIL - 8;
  const count = 4000;
  const probeOut = join(tempDir('trip-c20-out-'), 'probe.json');
  const probe = await run([
    'build',
    '--json',
    '--out',
    probeOut,
    '--at',
    AT,
    writeDir({ ...demoTexts(), ...paddedOps(Array<number>(count).fill(1)) }),
  ]);
  const probeOutJson = jsonOut(probe);
  if (probe.code !== 0) throw new Error(`the probe build failed: ${probe.stdout}`);
  const extra = target - (probeOutJson['bytes'] as number);
  const each = Math.floor(extra / count);
  const pads = Array.from(
    { length: count },
    (_, i) => 1 + each + (i === count - 1 ? extra - each * count : 0),
  );
  const dir = writeDir({ ...demoTexts(), ...paddedOps(pads) });
  const assemble = (
    core as unknown as {
      assembleBundle: (i: { files: Record<string, string>; schema: number; builtMs: number }) => {
        text: string;
        bytes: number;
      };
    }
  ).assembleBundle;
  const built = assemble({
    files: readAll(dir),
    schema: probeOutJson['schema'] as number,
    builtMs: AT_MS,
  });
  return { text: built.text, bytes: built.bytes, dir };
}

const DATA_MAIN = { '~demo/README.md': 'the demo user\n' };

// A broker that fails to start fails every test that uses it (never a skip), not the ones that
// refuse before connecting.
let broker: Mosquitto | undefined;
let brokerError: unknown;
const b = (): Mosquitto => {
  if (broker === undefined)
    throw brokerError instanceof Error ? brokerError : new Error('no broker');
  return broker;
};
let restoreGit: () => void;
beforeAll(async () => {
  restoreGit = isolateGit();
  try {
    broker = await startMosquitto();
  } catch (err) {
    brokerError = err;
  }
});
afterAll(async () => {
  await broker?.stop();
  restoreGit();
});
afterEach(() => {
  cleanTemp();
});

// ---------- tests ----------

describe('trip push: refusals before anything is published (H10)', () => {
  it('with no pairing.json in the config dir: exit 1, not-paired', async () => {
    const configDir = join(tempDir('trip-c20-config-'), 'trip');
    mkdirSync(configDir, { recursive: true });
    const data = cloneOf(bareWithMain(DATA_MAIN));
    const res = await run(['push', '--json', '--config-dir', configDir, data]);
    expect(res.code).toBe(1);
    expect(errorOf(jsonOut(res))?.['code']).toBe('not-paired');
  });

  it('with a pairing that has no relay block: exit 1, no-relay', async () => {
    const paired = await pairedConfig(run, undefined);
    const bare = bareWithMain(DATA_MAIN);
    commitBundle(bare, await builtBundle());
    const res = await run(['push', '--json', '--config-dir', paired.configDir, cloneOf(bare)]);
    expect(res.code).toBe(1);
    expect(errorOf(jsonOut(res))?.['code']).toBe('no-relay');
  });

  it('--schema-dir is where the deploy-config schema is read from (C21 F5): an empty dir is named', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const empty = tempDir('trip-c21-schema-');
    const bare = bareWithMain(DATA_MAIN);
    const res = await run([
      'push',
      '--json',
      '--config-dir',
      paired.configDir,
      '--schema-dir',
      empty,
      cloneOf(bare),
    ]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain(`the deploy-config schema can't be read from ${empty}`);
  });

  it('a pairing.json readable by group or others is refused (exit 1) without being used', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    chmodSync(join(paired.configDir, 'pairing.json'), 0o644);
    const bare = bareWithMain(DATA_MAIN);
    commitBundle(bare, await builtBundle());
    const res = await run(['push', '--json', '--config-dir', paired.configDir, cloneOf(bare)]);
    expect(res.code).toBe(1);
    expect(res.stdout + res.stderr).toContain('pairing.json');
    expect(await retainedBundle(paired.room, paired.key, paired.relay, 1000)).toEqual([]);
  }, 30_000);

  it("a pairing whose relay host the config's allowlist no longer admits is refused with §10's message", async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    // The deployment moved its relay: the stored pairing names a host the allowlist lacks.
    writeFileSync(
      join(paired.configDir, 'config.json'),
      JSON.stringify({ relay: { url: 'wss://relay.example.org/mqtt' } }),
    );
    const bare = bareWithMain(DATA_MAIN);
    commitBundle(bare, await builtBundle());
    const res = await run(['push', '--json', '--config-dir', paired.configDir, cloneOf(bare)]);
    expect(res.code).toBe(1);
    expect(res.stdout + res.stderr).toContain(
      `this deployment doesn't allow host 127.0.0.1:${String(b().wsPort)}; ask its operator to add it to extraHosts`,
    );
  });
});

describe('trip push: the budget on the padded size, the same verdict as git (H10; R7-02 MQTT half, D2-22)', () => {
  it("refuses C19's oversized bundle with bundle-too-large (bytes, limit, paddedBytes) before connecting; trip build refuses it too", async () => {
    const big = await oversizedBundle();
    // The construction hit C19's window: under the old unpadded limit, over it once padded.
    expect(big.bytes).toBeGreaterThan(FAIL - 32);
    expect(big.bytes).toBeLessThanOrEqual(FAIL);

    // The git half: trip build refuses the same data dir.
    const gitHalf = await run([
      'build',
      '--json',
      '--out',
      join(tempDir(), 'b.json'),
      '--at',
      AT,
      big.dir,
    ]);
    expect(gitHalf.code).toBe(1);
    expect(errorOf(jsonOut(gitHalf))?.['code']).toBe('bundle-too-large');

    // The MQTT half: trip push refuses the same bytes from the bundle branch.
    const paired = await pairedConfig(run, b().wsUrl);
    const bare = bareWithMain(DATA_MAIN);
    commitBundle(bare, big.text);
    const res = await run(['push', '--json', '--config-dir', paired.configDir, cloneOf(bare)]);
    expect(res.code, res.stdout.slice(0, 500)).toBe(1);
    const error = errorOf(jsonOut(res));
    expect(error?.['code']).toBe('bundle-too-large');
    expect(error?.['bytes']).toBe(big.bytes);
    expect(error?.['limit']).toBe(FAIL);
    expect(error?.['paddedBytes']).toBe(core.paddedSize(big.bytes));
    expect(error?.['paddedBytes']).toBe(2 * FAIL);
    expect(typeof error?.['message']).toBe('string');
    // Nothing reached the relay.
    expect(await retainedBundle(paired.room, paired.key, paired.relay, 1500)).toEqual([]);
  }, 240_000);
});

describe('trip push: publishes the latest bundle-branch commit retained (H3, H10)', () => {
  it('a fresh subscriber gets the bundle object; the output is {ok, version, bytes, paddedBytes, topic}', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const bare = bareWithMain(DATA_MAIN);
    const text = await builtBundle();
    commitBundle(bare, text);
    const res = await run(['push', '--json', '--config-dir', paired.configDir, cloneOf(bare)]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const out = jsonOut(res);
    const bundle = JSON.parse(text) as { version: string };
    const bytes = Buffer.byteLength(text);
    expect(out['ok']).toBe(true);
    expect(out['version']).toBe(bundle.version);
    expect(out['bytes']).toBe(bytes);
    expect(out['paddedBytes']).toBe(core.paddedSize(bytes));
    expect(out['topic']).toBe(`trip/${paired.room}/bundle`);
    expect(await retainedBundle(paired.room, paired.key, paired.relay)).toEqual([bundle]);
  }, 60_000);

  it("fetches first: a commit pushed to origin's bundle branch after the clone is the one published", async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const bare = bareWithMain(DATA_MAIN);
    commitBundle(bare, await builtBundle(), 'ci: bundle 1');
    const data = cloneOf(bare); // its origin/bundle is the first build
    const newer = await builtBundle({ [`~demo/ops/${PHONE}/2026-10.jsonl`]: opLine(1, true) });
    commitBundle(bare, newer, 'ci: bundle 2');
    const res = await run(['push', '--json', '--config-dir', paired.configDir, data]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const expected = JSON.parse(newer) as { version: string };
    expect(jsonOut(res)['version']).toBe(expected.version);
    expect(await retainedBundle(paired.room, paired.key, paired.relay)).toEqual([expected]);
  }, 60_000);

  it('a data checkout with no bundle branch on origin: exit 1, nothing published', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const res = await run([
      'push',
      '--json',
      '--config-dir',
      paired.configDir,
      cloneOf(bareWithMain(DATA_MAIN)),
    ]);
    expect(res.code).toBe(1);
    expect(errorOf(jsonOut(res))).toBeDefined();
    expect(await retainedBundle(paired.room, paired.key, paired.relay, 1000)).toEqual([]);
  }, 30_000);
});

describe("trip push with ops queued for the CLI's session (C20-COR-1)", () => {
  it('publishes and exits; the queued op still reaches the next trip pull', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const bare = bareWithMain(DATA_MAIN);
    const text = await builtBundle();
    commitBundle(bare, text);
    const data = cloneOf(bare);
    const pull = (): ReturnType<RunCli> =>
      run([
        'pull',
        '--json',
        '--config-dir',
        paired.configDir,
        '--at',
        AT,
        '--idle-ms',
        '800',
        data,
      ]);
    // The first pull makes the CLI's persistent session; the phone's op is queued for it.
    const first = await pull();
    expect(first.code, first.stdout + first.stderr).toBe(0);
    const queued = JSON.parse(opLine(1, true)) as Record<string, unknown>;
    const phone = await phoneTransport();
    await phone.connect(paired.room, { key: paired.key, creds: paired.relay });
    await phone.publish('ops', queued);
    phone.disconnect();
    await sleep(200);

    let timer: NodeJS.Timeout | undefined;
    const hung = new Promise<'hung'>((done) => {
      timer = setTimeout(() => {
        done('hung');
      }, 15_000);
    });
    const res = await Promise.race([
      run(['push', '--json', '--config-dir', paired.configDir, data]),
      hung,
    ]);
    clearTimeout(timer);
    expect(res).not.toBe('hung');
    if (res === 'hung') return;
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(await retainedBundle(paired.room, paired.key, paired.relay)).toEqual([JSON.parse(text)]);

    const next = await pull();
    expect(next.code, next.stdout + next.stderr).toBe(0);
    const out = jsonOut(next);
    expect(out['written']).toBe(1);
    const file = join(data, '~demo', 'ops', CLI_DEVICE, 'relayed-2026-11.jsonl');
    expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(queued)}\n`);
  }, 60_000);
});

describe('trip push: no secret in any output (H10; DESIGN §12.4)', () => {
  it('neither the room key nor the relay pass appears in text or --json output, success or refusal', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const bare = bareWithMain(DATA_MAIN);
    commitBundle(bare, await builtBundle());
    const data = cloneOf(bare);
    const outputs: string[] = [];
    for (const json of [true, false]) {
      const res = await run([
        'push',
        ...(json ? ['--json'] : []),
        '--config-dir',
        paired.configDir,
        data,
      ]);
      expect(res.code, res.stdout + res.stderr).toBe(0);
      outputs.push(res.stdout + res.stderr);
    }
    writeFileSync(
      join(paired.configDir, 'config.json'),
      JSON.stringify({ relay: { url: 'wss://relay.example.org/mqtt' } }),
    );
    const refused = await run(['push', '--config-dir', paired.configDir, data]);
    expect(refused.code).toBe(1);
    outputs.push(refused.stdout + refused.stderr);
    for (const text of outputs) {
      expect(text).not.toContain(paired.key);
      expect(text).not.toContain(RELAY_PASS);
    }
  }, 60_000);
});
