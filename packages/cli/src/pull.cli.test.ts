/**
 * Face A: `trip pull` (plan v0.2 C20; DESIGN §12.3 "trip pull", §11.4 relayed ops, §12.4; residue
 * R7P-07; spec H4, H8, H9, H10, H11, H17).
 *
 *   trip pull [--json] [--config-dir <dir>] [--at <iso>] [--idle-ms <n>] <data dir>
 *
 * It connects with the CLI's persistent session (clientId fixed per pairing, H5), subscribes to
 * the room's `ops` topic and drains until nothing arrives for `--idle-ms`. Each op goes, one JSON
 * line, into `<data dir>/<user dir>/ops/<cli device>/relayed-<yyyy-mm>.jsonl` (`<yyyy-mm>` from
 * `--at`), rolling to `relayed-<yyyy-mm>.<n>.jsonl` before 512 KB; an op id already in any
 * `relayed-*` file of that device dir is skipped. With more than one `~<user>` dir the op's actor
 * picks it; an op with no matching dir is reported, not written. Then it commits
 * (`chore(ops): relay <n> op(s) from the live relay`, a blank line, a body naming the files) and
 * pushes `HEAD:main`, rebasing and retrying on a non-fast-forward rejection only; a hook's refusal
 * is not retried (exit 1, the hook's output; R7P-07). After the commit it publishes `{ids}` on
 * `ack` (H4). It reads `pairing.json` as `trip push` does (H10) and never prints the room key or
 * the relay pass.
 *
 * Against a real local Mosquitto (`tests/support/mosquitto.ts`) and real bare repos. "While the
 * CLI is offline": a first `trip pull` makes the CLI's persistent session, a stand-in phone
 * (core's `MqttTransport`) publishes, then the next `trip pull` drains what the broker queued.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import * as core from '@trip/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startMosquitto, type Mosquitto } from '../../../tests/support/mosquitto.js';
import {
  CLI_DEVICE,
  RELAY_PASS,
  bareWithMain,
  cleanTemp,
  cloneOf,
  errorOf,
  git,
  isolateGit,
  jsonOut,
  pairedConfig,
  pushFromAnotherClone,
  sleep,
  tempDir,
  type Paired,
  type RunCli,
} from '../../../tests/support/relay.js';
import * as cli from './index.js';
import { processIo } from './pair.js';

const run: RunCli = (argv) =>
  (cli.run as (a: string[], io: unknown) => ReturnType<RunCli>)(argv, processIo);

// ---------- the stand-in phone ----------

type Channel = 'bundle' | 'ops' | 'ack';
interface TransportLike {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  publish(channel: Channel, msg: unknown, opts?: { retain?: boolean }): Promise<void>;
  on(channel: Channel, cb: (msg: unknown) => void): () => void;
  disconnect(): void;
}
const PHONE = '01JC000000000000000000PA01';

async function phoneTransport(): Promise<TransportLike> {
  const C = (core as unknown as { MqttTransport?: new (o: unknown) => TransportLike })
    .MqttTransport;
  if (C === undefined) throw new Error('@trip/core does not export MqttTransport yet');
  const { connect } = await import('mqtt');
  return new C({ connect, device: PHONE });
}

/** The phone publishes `ops` in order (QoS 1, each acknowledged by the broker), then leaves. */
async function phonePublishes(paired: Paired, ops: readonly unknown[]): Promise<void> {
  const t = await phoneTransport();
  await t.connect(paired.room, { key: paired.key, creds: paired.relay });
  for (const o of ops) await t.publish('ops', o);
  t.disconnect();
  await sleep(200);
}

/** The phone listens on `ack` while `body` runs; returns what it heard. */
async function phoneHearsAcks(paired: Paired, body: () => Promise<void>): Promise<unknown[]> {
  const t = await phoneTransport();
  await t.connect(paired.room, { key: paired.key, creds: paired.relay });
  const heard: unknown[] = [];
  t.on('ack', (m) => heard.push(m));
  await sleep(300);
  await body();
  const end = Date.now() + 3000;
  while (heard.length === 0 && Date.now() < end) await sleep(25);
  t.disconnect();
  return heard;
}

// ---------- fixtures ----------

const AT = '2026-11-15T12:00:00Z';
const MONTH = '2026-11';
const IDLE = '800';
const opId = (n: number): string => `01JF${String(n).padStart(22, '0')}`;

/** An op as the phone writes it (DESIGN §11.4), `pad` x's in its value. */
function op(n: number, actor = '~demo', pad = 0): Record<string, unknown> {
  const hlc = `${new Date(Date.parse('2026-11-10T12:00:00Z') + n * 1000).toISOString()}/0000/${PHONE}`;
  return {
    v: 1,
    id: opId(n),
    dev: PHONE,
    actor,
    hlc,
    target: {
      collection: 'state/ticks',
      key: { trip: 'example-trip', item: { type: 'task', id: `example-task-${String(n)}` } },
    },
    field: 'done',
    op: 'set',
    value: pad === 0 ? true : 'x'.repeat(pad),
  };
}
const line = (o: unknown): string => `${JSON.stringify(o)}\n`;

const relayDir = (user = '~demo'): string => `${user}/ops/${CLI_DEVICE}`;
const relayFile = (user = '~demo', month = MONTH): string =>
  `${relayDir(user)}/relayed-${month}.jsonl`;

const DATA_MAIN = { '~demo/README.md': 'the demo user\n' };

/** The parsed op lines of a file; asserts each is `\n`-terminated JSON. */
function opsIn(path: string): Record<string, unknown>[] {
  const text = readFileSync(path, 'utf8');
  expect(text.endsWith('\n'), `${path} ends with a newline`).toBe(true);
  return text
    .slice(0, -1)
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const pull = (paired: Paired, data: string, ...extra: string[]): ReturnType<RunCli> =>
  run([
    'pull',
    '--json',
    '--config-dir',
    paired.configDir,
    '--at',
    AT,
    '--idle-ms',
    IDLE,
    ...extra,
    data,
  ]);

/**
 * A paired CLI with a data clone whose first `trip pull` made its persistent session (so the
 * broker queues what the phone sends while it is gone).
 */
async function offlineCli(
  files: Record<string, string> = DATA_MAIN,
): Promise<{ paired: Paired; bare: string; data: string }> {
  const paired = await pairedConfig(run, b().wsUrl);
  const bare = bareWithMain(files);
  const data = cloneOf(bare);
  const first = await pull(paired, data);
  if (first.code !== 0)
    throw new Error(`the session-making trip pull failed: ${first.stdout}${first.stderr}`);
  return { paired, bare, data };
}

const originHead = (bare: string): string => git(bare, 'rev-parse', 'main');
const subjects = (repo: string, ref = 'HEAD'): string[] =>
  git(repo, 'log', '--format=%s', ref).split('\n');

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

// ---------- refusals (H8, H10) ----------

describe('trip pull: refusals before anything is read or written (H8, H10)', () => {
  it('with no pairing.json in the config dir: exit 1, not-paired', async () => {
    const configDir = join(tempDir('trip-c20-config-'), 'trip');
    mkdirSync(configDir, { recursive: true });
    const bare = bareWithMain(DATA_MAIN);
    const before = originHead(bare);
    const res = await run(['pull', '--json', '--config-dir', configDir, cloneOf(bare)]);
    expect(res.code).toBe(1);
    expect(errorOf(jsonOut(res))?.['code']).toBe('not-paired');
    expect(originHead(bare)).toBe(before);
  });

  it('with a pairing that has no relay block: exit 1, no-relay', async () => {
    const paired = await pairedConfig(run, undefined);
    const res = await run([
      'pull',
      '--json',
      '--config-dir',
      paired.configDir,
      cloneOf(bareWithMain(DATA_MAIN)),
    ]);
    expect(res.code).toBe(1);
    expect(errorOf(jsonOut(res))?.['code']).toBe('no-relay');
  });

  it('--schema-dir is where the deploy-config schema is read from (C21 F5): an empty dir is named', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const empty = tempDir('trip-c21-schema-');
    const bare = bareWithMain(DATA_MAIN);
    const before = originHead(bare);
    const res = await run([
      'pull',
      '--json',
      '--config-dir',
      paired.configDir,
      '--schema-dir',
      empty,
      cloneOf(bare),
    ]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain(`the deploy-config schema can't be read from ${empty}`);
    expect(originHead(bare)).toBe(before);
  });

  it('a pairing.json with mode 0640 (group-readable) is refused (exit 1), naming the file', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    chmodSync(join(paired.configDir, 'pairing.json'), 0o640);
    const bare = bareWithMain(DATA_MAIN);
    const before = originHead(bare);
    const res = await pull(paired, cloneOf(bare));
    expect(res.code).toBe(1);
    expect(res.stdout + res.stderr).toContain('pairing.json');
    expect(originHead(bare)).toBe(before);
  });

  it("a pairing whose relay host the config's allowlist no longer admits is refused with §10's message", async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    writeFileSync(
      join(paired.configDir, 'config.json'),
      JSON.stringify({ relay: { url: 'wss://relay.example.org/mqtt' } }),
    );
    const res = await pull(paired, cloneOf(bareWithMain(DATA_MAIN)));
    expect(res.code).toBe(1);
    expect(res.stdout + res.stderr).toContain(
      `this deployment doesn't allow host 127.0.0.1:${String(b().wsPort)}; ask its operator to add it to extraHosts`,
    );
  });
});

// ---------- draining into relayed files (H8, H17) ----------

describe('trip pull: what the phone sent while the CLI was offline lands in the relayed file (H8)', () => {
  it('with nothing queued: exit 0, no commit, no relayed file', async () => {
    const paired = await pairedConfig(run, b().wsUrl);
    const bare = bareWithMain(DATA_MAIN);
    const data = cloneOf(bare);
    const before = originHead(bare);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(git(data, 'rev-parse', 'HEAD')).toBe(before);
    expect(originHead(bare)).toBe(before);
    expect(existsSync(join(data, relayDir()))).toBe(false);
  }, 30_000);

  it('an op published while the CLI is offline is one line of relayed-<yyyy-mm>.jsonl, month from --at', async () => {
    const { paired, data } = await offlineCli();
    await phonePublishes(paired, [op(1)]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(readdirSync(join(data, relayDir()))).toEqual([`relayed-${MONTH}.jsonl`]);
    expect(opsIn(join(data, relayFile()))).toEqual([op(1)]);
  }, 60_000);

  it('H17: the same op id published twice (QoS 1) while offline, two pulls: exactly one line', async () => {
    const { paired, data } = await offlineCli();
    await phonePublishes(paired, [op(7), op(7)]);
    const first = await pull(paired, data);
    expect(first.code, first.stdout + first.stderr).toBe(0);
    const afterFirst = git(data, 'rev-parse', 'HEAD');
    // A forced re-send after the commit: the phone hadn't seen the ack yet.
    await phonePublishes(paired, [op(7)]);
    const second = await pull(paired, data);
    expect(second.code, second.stdout + second.stderr).toBe(0);
    expect(opsIn(join(data, relayFile()))).toEqual([op(7)]);
    expect(git(data, 'rev-parse', 'HEAD')).toBe(afterFirst);
  }, 60_000);

  it('keeps the order the phone published in (not id order)', async () => {
    const { paired, data } = await offlineCli();
    await phonePublishes(paired, [op(3), op(1), op(2)]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(opsIn(join(data, relayFile())).map((o) => o['id'])).toEqual([opId(3), opId(1), opId(2)]);
  }, 60_000);

  it('skips an op id already in a relayed file of an earlier month: no new file, no commit', async () => {
    const { paired, bare, data } = await offlineCli({
      ...DATA_MAIN,
      [relayFile('~demo', '2026-10')]: line(op(4)),
    });
    const before = originHead(bare);
    await phonePublishes(paired, [op(4)]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(existsSync(join(data, relayFile()))).toBe(false);
    expect(opsIn(join(data, relayFile('~demo', '2026-10')))).toEqual([op(4)]);
    expect(git(data, 'rev-parse', 'HEAD')).toBe(before);
    expect(originHead(bare)).toBe(before);
  }, 60_000);

  it('rolls to relayed-<yyyy-mm>.1.jsonl before the file reaches 512 KB', async () => {
    const LIMIT = 512 * 1024;
    // Existing ops filling the month's file to 1000 bytes under 512 KB.
    const target = LIMIT - 1000;
    let filler = '';
    for (let n = 100; Buffer.byteLength(filler) < target - 2000; n++)
      filler += line(op(n, '~demo', 600));
    const lastPad =
      target - Buffer.byteLength(filler) - Buffer.byteLength(line(op(99, '~demo', 1)));
    filler += line(op(99, '~demo', 1 + lastPad));
    expect(Buffer.byteLength(filler)).toBe(target);

    const { paired, data } = await offlineCli({ ...DATA_MAIN, [relayFile()]: filler });
    const small = op(1); // fits in the 1000 bytes left
    const big = op(2, '~demo', 900); // would pass 512 KB
    expect(Buffer.byteLength(line(small))).toBeLessThan(1000);
    expect(Buffer.byteLength(line(small)) + Buffer.byteLength(line(big))).toBeGreaterThan(1000);
    await phonePublishes(paired, [small, big]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const base = readFileSync(join(data, relayFile()), 'utf8');
    expect(base).toBe(filler + line(small));
    expect(Buffer.byteLength(base)).toBeLessThan(LIMIT);
    expect(opsIn(join(data, relayDir(), `relayed-${MONTH}.1.jsonl`))).toEqual([big]);
  }, 60_000);

  it("with two user dirs, the op's actor picks the dir", async () => {
    const { paired, data } = await offlineCli({
      ...DATA_MAIN,
      '~user/README.md': 'a second user\n',
    });
    await phonePublishes(paired, [op(1, '~user'), op(2, '~demo')]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(opsIn(join(data, relayFile('~user')))).toEqual([op(1, '~user')]);
    expect(opsIn(join(data, relayFile('~demo')))).toEqual([op(2, '~demo')]);
  }, 60_000);

  it('with two user dirs, an op whose actor has no dir is reported in the output and written nowhere', async () => {
    const { paired, data } = await offlineCli({
      ...DATA_MAIN,
      '~user/README.md': 'a second user\n',
    });
    await phonePublishes(paired, [op(5, '~name'), op(6, '~user')]);
    const res = await pull(paired, data);
    expect(res.stdout + res.stderr).toContain(opId(5));
    expect(existsSync(join(data, '~name'))).toBe(false);
    expect(opsIn(join(data, relayFile('~user')))).toEqual([op(6, '~user')]);
    expect(existsSync(join(data, relayFile('~demo')))).toBe(false);
    const tracked = git(data, 'ls-files');
    for (const path of tracked.split('\n')) {
      expect(readFileSync(join(data, path), 'utf8')).not.toContain(opId(5));
    }
  }, 60_000);

  it("writes nothing into the phone's own op dir", async () => {
    const phoneFile = `~demo/ops/${PHONE}/2026-11.jsonl`;
    const { paired, data } = await offlineCli({ ...DATA_MAIN, [phoneFile]: line(op(50)) });
    await phonePublishes(paired, [op(1)]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(readdirSync(join(data, `~demo/ops/${PHONE}`))).toEqual(['2026-11.jsonl']);
    expect(readFileSync(join(data, phoneFile), 'utf8')).toBe(line(op(50)));
    expect(git(data, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual([
      relayFile(),
    ]);
  }, 60_000);
});

// ---------- commit, push, ack (H4, H8, H9; R7P-07) ----------

describe('trip pull: commits and pushes the relayed ops (H8, H9; R7P-07)', () => {
  it("commits with 'chore(ops): relay <n> op(s) from the live relay', a body naming the file, accepted by travel-data's commit-msg, and pushes main", async () => {
    const { paired, bare, data } = await offlineCli();
    await phonePublishes(paired, [op(1), op(2)]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);

    const message = git(data, 'log', '-1', '--format=%B');
    const lines = message.split('\n');
    expect(lines[0]).toBe('chore(ops): relay 2 op(s) from the live relay');
    expect(lines[0]?.length).toBeLessThanOrEqual(100);
    expect(lines[1]).toBe('');
    expect(lines.slice(2).join('\n')).toContain(relayFile());

    const msgFile = join(tempDir('trip-c20-msg-'), 'COMMIT_EDITMSG');
    writeFileSync(msgFile, `${message}\n`);
    // Throws (failing the test) when travel-data's hook refuses the message.
    execFileSync('bash', ['tests/fixtures/travel-data/commit-msg', msgFile], {
      cwd: join(import.meta.dirname, '../../..'),
      stdio: 'pipe',
    });

    expect(originHead(bare)).toBe(git(data, 'rev-parse', 'HEAD'));
    expect(git(bare, 'show', `main:${relayFile()}`)).toBe(line(op(1)) + line(op(2)).trimEnd());
  }, 60_000);

  it('a remote main moved by another writer: rebases and pushes on top of it', async () => {
    const { paired, bare, data } = await offlineCli();
    const other = pushFromAnotherClone(
      bare,
      { '~demo/notes.md': 'another writer\n' },
      'docs: another writer moved main',
    );
    await phonePublishes(paired, [op(1)]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(subjects(data).slice(0, 3)).toEqual([
      'chore(ops): relay 1 op(s) from the live relay',
      'docs: another writer moved main',
      'chore: seed the data repo',
    ]);
    expect(git(data, 'rev-parse', 'HEAD~1')).toBe(other);
    expect(originHead(bare)).toBe(git(data, 'rev-parse', 'HEAD'));
    expect(git(bare, 'show', `main:${relayFile()}`)).toBe(line(op(1)).trimEnd());
  }, 60_000);

  it("a pre-push hook's refusal is not retried: the hook runs once, exit 1 with its output, origin unchanged", async () => {
    const { paired, bare, data } = await offlineCli();
    const counter = join(tempDir('trip-c20-hook-'), 'runs');
    const hook = join(data, '.git', 'hooks', 'pre-push');
    writeFileSync(
      hook,
      `#!/usr/bin/env bash\necho run >> '${counter}'\necho 'pre-push: refused by the example hook' >&2\nexit 1\n`,
    );
    chmodSync(hook, 0o755);
    const before = originHead(bare);
    await phonePublishes(paired, [op(1)]);
    const res = await pull(paired, data);
    expect(res.code).toBe(1);
    expect(res.stdout + res.stderr).toContain('pre-push: refused by the example hook');
    expect(readFileSync(counter, 'utf8')).toBe('run\n');
    expect(originHead(bare)).toBe(before);
    // The ops are durable in the local commit (H4).
    expect(subjects(data)[0]).toBe('chore(ops): relay 1 op(s) from the live relay');
    expect(opsIn(join(data, relayFile()))).toEqual([op(1)]);
  }, 60_000);
});

describe('trip pull: acknowledges committed ops on ack (H4)', () => {
  it('publishes {ids} on ack after the commit', async () => {
    const { paired, data } = await offlineCli();
    await phonePublishes(paired, [op(1), op(2)]);
    const heard = await phoneHearsAcks(paired, async () => {
      const res = await pull(paired, data);
      expect(res.code, res.stdout + res.stderr).toBe(0);
    });
    expect(heard).toEqual([{ ids: [opId(1), opId(2)] }]);
  }, 60_000);

  it('still acks ops committed locally when the push is refused by a hook', async () => {
    const { paired, data } = await offlineCli();
    const hook = join(data, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, '#!/usr/bin/env bash\nexit 1\n');
    chmodSync(hook, 0o755);
    await phonePublishes(paired, [op(3)]);
    const heard = await phoneHearsAcks(paired, async () => {
      const res = await pull(paired, data);
      expect(res.code).toBe(1);
    });
    expect(heard).toEqual([{ ids: [opId(3)] }]);
  }, 60_000);
});

/** `p`'s value, or `'hung'` when it hasn't returned within `ms`. */
async function within<T>(ms: number, p: Promise<T>): Promise<T | 'hung'> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<'hung'>((done) => {
    timer = setTimeout(() => {
      done('hung');
    }, ms);
  });
  try {
    return await Promise.race([p, hung]);
  } finally {
    clearTimeout(timer);
  }
}

describe('trip pull: an op arriving while the ack is in flight (C20-COR-2; H8)', () => {
  it('the run never hangs, and the late op is in the relayed file exactly once after the next pull', async () => {
    const { paired, data } = await offlineCli();
    await phonePublishes(paired, [op(1)]);
    const { connect } = await import('mqtt');
    // Every client the CLI makes is mqtt.js's own; the first publish on `ack` waits until the phone
    // has published another op (acknowledged by the broker), so it lands in the ack window.
    let injected = false;
    const lateConnect = (url: string, opts: never): unknown => {
      const client = connect(url, opts);
      const realPublish = client.publish.bind(client) as (...a: unknown[]) => unknown;
      (client as unknown as { publish: (...a: unknown[]) => unknown }).publish = (
        topic: unknown,
        ...rest: unknown[]
      ) => {
        if (!injected && typeof topic === 'string' && topic.endsWith('/ack')) {
          injected = true;
          void phonePublishes(paired, [op(2)])
            .then(() => sleep(300))
            .then(() => realPublish(topic, ...rest));
          return client;
        }
        return realPublish(topic, ...rest);
      };
      return client;
    };
    const io = { ...processIo, mqttConnect: lateConnect };
    const runWith = cli.run as (a: string[], io: unknown) => ReturnType<RunCli>;
    const args = ['pull', '--json', '--config-dir', paired.configDir, '--at', AT];
    const res = await within(20_000, runWith([...args, '--idle-ms', IDLE, data], io));
    expect(injected, 'the late op was published in the ack window').toBe(true);
    expect(res).not.toBe('hung');
    if (res === 'hung') return;
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(jsonOut(res)['acked']).toEqual([opId(1)]);

    const next = await pull(paired, data);
    expect(next.code, next.stdout + next.stderr).toBe(0);
    expect(opsIn(join(data, relayFile()))).toEqual([op(1), op(2)]);
    expect(git(data, 'show', `HEAD:${relayFile()}`)).toBe(line(op(1)) + line(op(2)).trimEnd());
  }, 60_000);
});

describe('trip pull: the ack connection drops before its PUBACK (C20R2-COR-1)', () => {
  it('the run never hangs, still pushes the commit, and reports the failed ack', async () => {
    const { paired, bare, data } = await offlineCli();
    await phonePublishes(paired, [op(1)]);
    const { connect } = await import('mqtt');
    // The ack's PUBLISH goes out, then the socket is destroyed before the broker's PUBACK is read.
    let dropped = false;
    const dropAfterAck = (url: string, opts: never): unknown => {
      const client = connect(url, opts);
      const realPublish = client.publish.bind(client) as (...a: unknown[]) => unknown;
      (client as unknown as { publish: (...a: unknown[]) => unknown }).publish = (
        topic: unknown,
        ...rest: unknown[]
      ) => {
        const out = realPublish(topic, ...rest);
        if (!dropped && typeof topic === 'string' && topic.endsWith('/ack')) {
          dropped = true;
          client.stream.destroy();
        }
        return out;
      };
      return client;
    };
    const io = { ...processIo, mqttConnect: dropAfterAck };
    const runWith = cli.run as (a: string[], io: unknown) => ReturnType<RunCli>;
    const args = ['pull', '--json', '--config-dir', paired.configDir, '--at', AT];
    const res = await within(20_000, runWith([...args, '--idle-ms', IDLE, data], io));
    expect(dropped, 'the ack connection was dropped').toBe(true);
    expect(res).not.toBe('hung');
    if (res === 'hung') return;
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const out = jsonOut(res);
    expect(out['pushed']).toBe(true);
    expect(out['acked']).toEqual([]);
    expect(out['ackError']).toMatch(/closed before the broker acknowledged/);
    expect(git(bare, 'show', `main:${relayFile()}`)).toBe(line(op(1)).trimEnd());
  }, 60_000);
});

describe('trip pull: relayed lines an earlier run left uncommitted (C20-COR-5; H4)', () => {
  it('with nothing queued, an uncommitted relayed line is committed and pushed in this run', async () => {
    const { paired, bare, data } = await offlineCli();
    mkdirSync(join(data, relayDir()), { recursive: true });
    writeFileSync(join(data, relayFile()), line(op(5)));
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(jsonOut(res)['commit']).not.toBeNull();
    expect(git(data, 'status', '--porcelain')).toBe('');
    expect(git(bare, 'show', `main:${relayFile()}`)).toBe(line(op(5)).trimEnd());
    expect(subjects(data)[0]).toBe('chore(ops): relay 1 op(s) from the live relay');
  }, 60_000);

  it('a re-sent op whose line is on disk but uncommitted is committed before it is acked', async () => {
    const { paired, bare, data } = await offlineCli();
    mkdirSync(join(data, relayDir()), { recursive: true });
    writeFileSync(join(data, relayFile()), line(op(5)));
    git(data, 'add', '--', relayFile()); // a failed commit leaves the line staged
    await phonePublishes(paired, [op(5)]);
    const heard = await phoneHearsAcks(paired, async () => {
      const res = await pull(paired, data);
      expect(res.code, res.stdout + res.stderr).toBe(0);
      expect(jsonOut(res)['duplicates']).toEqual([opId(5)]);
    });
    expect(heard).toEqual([{ ids: [opId(5)] }]);
    expect(git(data, 'show', `HEAD:${relayFile()}`)).toBe(line(op(5)).trimEnd());
    expect(git(bare, 'show', `main:${relayFile()}`)).toBe(line(op(5)).trimEnd());
  }, 60_000);

  it('when the commit is refused, an op only in the working tree is not acked', async () => {
    const { paired, data } = await offlineCli();
    const hook = join(data, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/usr/bin/env bash\nexit 1\n');
    chmodSync(hook, 0o755);
    mkdirSync(join(data, relayDir()), { recursive: true });
    writeFileSync(join(data, relayFile()), line(op(5)));
    await phonePublishes(paired, [op(5)]);
    const heard = await phoneHearsAcks(paired, async () => {
      const res = await pull(paired, data);
      expect(res.code).toBe(1);
    });
    expect(heard).toEqual([]);
  }, 60_000);
});

describe('trip pull: op ids must be ULIDs (C20-SEC-2)', () => {
  it('an op whose id is not a ULID (control or ANSI sequences, any other text) is malformed: never written or printed', async () => {
    const { paired, data } = await offlineCli({
      ...DATA_MAIN,
      '~user/README.md': 'a second user\n',
    });
    const esc = '\u001b[31mred\u001b[0m\u0007';
    await phonePublishes(paired, [
      { ...op(1, '~name'), id: `01JF${esc}` },
      { ...op(2, '~name'), id: 'not-a-ulid' },
      op(3, '~user'),
    ]);
    const res = await run([
      'pull',
      '--config-dir',
      paired.configDir,
      '--at',
      AT,
      '--idle-ms',
      IDLE,
      data,
    ]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(res.stdout + res.stderr).not.toContain('\u001b');
    expect(res.stdout + res.stderr).not.toContain('not-a-ulid');
    expect(opsIn(join(data, relayFile('~user')))).toEqual([op(3, '~user')]);
    expect(existsSync(join(data, relayFile('~demo')))).toBe(false);
  }, 60_000);

  it('--json counts them as malformed, not unplaced', async () => {
    const { paired, data } = await offlineCli({
      ...DATA_MAIN,
      '~user/README.md': 'a second user\n',
    });
    await phonePublishes(paired, [
      { ...op(1, '~name'), id: '01JF\u001b[2J' },
      { ...op(2, '~user'), id: 'not-a-ulid' },
    ]);
    const res = await pull(paired, data);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const out = jsonOut(res);
    expect(out['malformed']).toBe(2);
    expect(out['unplaced']).toEqual([]);
    expect(out['written']).toBe(0);
    expect(out['acked']).toEqual([]);
  }, 60_000);
});

describe('trip pull: no secret in any output (H10; DESIGN §12.4)', () => {
  it('neither the room key nor the relay pass appears in text or --json output, success or refusal', async () => {
    const { paired, data } = await offlineCli();
    await phonePublishes(paired, [op(1)]);
    const outputs: string[] = [];
    for (const json of [true, false]) {
      const res = await run([
        'pull',
        ...(json ? ['--json'] : []),
        '--config-dir',
        paired.configDir,
        '--at',
        AT,
        '--idle-ms',
        IDLE,
        data,
      ]);
      expect(res.code, res.stdout + res.stderr).toBe(0);
      outputs.push(res.stdout + res.stderr);
    }
    writeFileSync(
      join(paired.configDir, 'config.json'),
      JSON.stringify({ relay: { url: 'wss://relay.example.org/mqtt' } }),
    );
    const refused = await run(['pull', '--config-dir', paired.configDir, data]);
    expect(refused.code).toBe(1);
    outputs.push(refused.stdout + refused.stderr);
    for (const text of outputs) {
      expect(text).not.toContain(paired.key);
      expect(text).not.toContain(RELAY_PASS);
    }
  }, 60_000);
});
