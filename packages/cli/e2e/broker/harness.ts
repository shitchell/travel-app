/**
 * The broker suite's harness: one sequence's world (plan v0.2 C21; BUILD §4.5; DESIGN §11.4,
 * §12.3, §13.1; spec C21-02, C21-04, C21-09, C21-11).
 *
 * - **Broker:** a copy of the Mosquitto binary in a fresh temp dir (AppArmor confines the packaged
 *   one to /etc/mosquitto, H11a), on `tests/support`'s conf plus the suite's
 *   `max_queued_messages`, a `max_inflight_messages` below it (C21-12) and `autosave_interval`; killed and started again on the same conf,
 *   persistence dir and ports.
 * - **Proxies** (`proxy: true`): a `toxiproxy-server` of its own with two proxies, `phone` and
 *   `cli`, both upstream to the broker's websockets listener; toxics through its HTTP API.
 *   `proxy: false` (the CLI-tier baseline): both connect to the websockets listener directly.
 * - **Repos:** a bare repo seeded with `scripts/e2e/race-fixture/` on `main` (C21-02), the CLI's
 *   clone (`trip pull`'s data dir) and the phone's clone, all under the test git env (C21-11).
 * - **Pairing:** a fresh config dir paired by the real `trip pair` (a fresh room). `schemaDir`, when
 *   given, goes to `trip pair` and `trip pull` as `--schema-dir` (a bundled CLI away from the repo).
 * - Every git call and toxiproxy API call is bounded by `CHILD_TIMEOUT_MS`.
 * - **Folds:** `trip apply-ops --json --at <the harness's start>` on a fresh clone of `main`, and
 *   on the oracle: the seed plus one phone file holding each published op once.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { freePort } from '../../../../tests/support/mosquitto.js';
import { pairedConfig, testGitEnv } from '../../../../tests/support/relay.js';
import catalogLocations from '../../../../scripts/e2e/race-fixture/catalog/locations.json?raw';
import catalogUsers from '../../../../scripts/e2e/race-fixture/catalog/users.json?raw';
import travelJson from '../../../../scripts/e2e/race-fixture/travel.json?raw';
import harborVisit from '../../../../scripts/e2e/race-fixture/~demo/trips/2026-11-harbor-visit.json?raw';
import { makePhone } from './phone.js';
import { CHILD_TIMEOUT_MS, PHONE_DEVICE } from './suite.js';
import type {
  ApplyOpsJson,
  Harness,
  HarnessOptions,
  MakeHarness,
  Op,
  ProxyName,
  PullOutcome,
  RunCli,
  Toxic,
} from './types.js';

/** The race fixture (`scripts/e2e/race-fixture/`), embedded so the bundle carries it. */
export const SEED_FILES: Record<string, string> = {
  'travel.json': travelJson,
  'catalog/users.json': catalogUsers,
  'catalog/locations.json': catalogLocations,
  '~demo/trips/2026-11-harbor-visit.json': harborVisit,
};

/** The phone's own op file (C21-01). */
export const PHONE_OPS_FILE = `~demo/ops/${PHONE_DEVICE}/2026-10.jsonl`;

const START_WAIT_MS = 15_000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** A child process that records its exit and appends its output to `log`. */
function launch(bin: string, args: string[], cwd: string, log: string): ChildProcess {
  const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (d: Buffer): void => {
    appendFileSync(log, d);
  };
  child.stdout.on('data', write);
  child.stderr.on('data', write);
  return child;
}

const alive = (child: ChildProcess): boolean =>
  child.exitCode === null && child.signalCode === null;

async function killChild(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  if (!alive(child)) return;
  const gone = new Promise<void>((r) => {
    child.once('exit', () => {
      r();
    });
  });
  child.kill(signal);
  await Promise.race([gone, sleep(5000)]);
  if (alive(child)) {
    child.kill('SIGKILL');
    await gone;
  }
}

/** The suite's Mosquitto: started, killed and started again on the same conf, dir and ports. */
class Broker {
  readonly dir: string;
  readonly log: string;
  private readonly bin: string;
  private readonly conf: string;
  private child: ChildProcess | undefined;

  private constructor(
    dir: string,
    readonly port: number,
    readonly wsPort: number,
  ) {
    this.dir = dir;
    this.bin = join(dir, 'mosquitto');
    this.conf = join(dir, 'mosquitto.conf');
    this.log = join(dir, 'mosquitto.log');
  }

  static async create(src: string, queueLimit: number, autosaveS: number): Promise<Broker> {
    const dir = tempDir('trip-c21-broker-');
    const port = await freePort();
    let wsPort = await freePort();
    while (wsPort === port) wsPort = await freePort();
    const b = new Broker(dir, port, wsPort);
    copyFileSync(src, b.bin);
    chmodSync(b.bin, 0o755);
    writeFileSync(
      b.conf,
      [
        `listener ${String(port)} 127.0.0.1`,
        'protocol mqtt',
        `listener ${String(wsPort)} 127.0.0.1`,
        'protocol websockets',
        'allow_anonymous true',
        'persistence true',
        `persistence_location ${dir}/`,
        `autosave_interval ${String(autosaveS)}`,
        `max_queued_messages ${String(queueLimit)}`,
        // Below the queue limit (C21-12): Mosquitto 2.0.22's websockets listener, given a full
        // offline queue as large as max_inflight_messages (default 20, the suite's QUEUE_LIMIT),
        // leaves the last queued message unsent on reconnect until the next connection. The
        // deployment's ratio (20 in flight, 10000 queued) never meets that case.
        `max_inflight_messages ${String(inflightLimit(queueLimit))}`,
        'persistent_client_expiration 14d',
        '',
      ].join('\n'),
    );
    return b;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${String(this.wsPort)}`;
  }

  pid(): number {
    return this.child?.pid ?? -1;
  }

  async start(): Promise<void> {
    appendFileSync(this.log, `--- start ${new Date().toISOString()}\n`);
    const child = launch(this.bin, ['-c', this.conf], this.dir, this.log);
    this.child = child;
    const deadline = Date.now() + START_WAIT_MS;
    while (!((await portOpen(this.port)) && (await portOpen(this.wsPort)))) {
      if (child.exitCode !== null || Date.now() > deadline) {
        throw new Error(
          `broker didn't listen on ${String(this.port)}/${String(this.wsPort)} ` +
            `(exit ${String(child.exitCode)}); log ${this.log}`,
        );
      }
      await sleep(25);
    }
  }

  async kill(signal: NodeJS.Signals): Promise<void> {
    if (this.child !== undefined) await killChild(this.child, signal);
  }
}

/**
 * The suite broker's `max_inflight_messages`: half the queue limit, at least 1, so below
 * `max_queued_messages` for any limit above 1 (C21-12).
 */
export function inflightLimit(queueLimit: number): number {
  return Math.max(1, Math.floor(queueLimit / 2));
}

/** A `toxiproxy-server` of the harness's own, with the `phone` and `cli` proxies. */
class Toxiproxy {
  private constructor(
    private readonly child: ChildProcess,
    private readonly api: string,
    readonly listen: Record<ProxyName, number>,
  ) {}

  static async start(bin: string, dir: string, upstreamPort: number): Promise<Toxiproxy> {
    const apiPort = await freePort();
    const child = launch(
      bin,
      ['-host', '127.0.0.1', '-port', String(apiPort)],
      dir,
      join(dir, 'toxiproxy.log'),
    );
    const api = `http://127.0.0.1:${String(apiPort)}`;
    const deadline = Date.now() + START_WAIT_MS;
    for (;;) {
      if (child.exitCode !== null || Date.now() > deadline) {
        throw new Error(`toxiproxy-server didn't answer on ${api}; log ${dir}/toxiproxy.log`);
      }
      try {
        if ((await fetch(`${api}/version`, { signal: AbortSignal.timeout(1000) })).ok) break;
      } catch {
        // not up yet
      }
      await sleep(25);
    }
    const listen = { phone: 0, cli: 0 } as Record<ProxyName, number>;
    const t = new Toxiproxy(child, api, listen);
    for (const name of ['phone', 'cli'] as const) {
      listen[name] = await freePort();
      await t.call('POST', '/proxies', {
        name,
        listen: `127.0.0.1:${String(listen[name])}`,
        upstream: `127.0.0.1:${String(upstreamPort)}`,
        enabled: true,
      });
    }
    return t;
  }

  async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.api}${path}`, {
      method,
      signal: AbortSignal.timeout(CHILD_TIMEOUT_MS),
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`toxiproxy ${method} ${path}: ${String(res.status)} ${text}`);
    return text === '' ? undefined : (JSON.parse(text) as unknown);
  }

  async stop(): Promise<void> {
    await killChild(this.child, 'SIGTERM');
  }
}

/** `trip <argv> --json`'s object, or an `ok: false` stand-in naming what it printed. */
function parseJson(res: { code: number; stdout: string; stderr: string }): {
  ok: boolean;
  [key: string]: unknown;
} {
  try {
    return JSON.parse(res.stdout) as { ok: boolean };
  } catch {
    return {
      ok: false,
      error: {
        code: 'not-json',
        message: `exit ${String(res.code)}: ${res.stdout}${res.stderr}`.slice(0, 2000),
      },
    };
  }
}

function writeTree(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** Op ids of every line of `text` (malformed lines left out). */
function lineIds(text: string): string[] {
  const ids: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const id = (JSON.parse(line) as { id?: unknown }).id;
      if (typeof id === 'string') ids.push(id);
    } catch {
      // not an op line
    }
  }
  return ids;
}

/** A fresh temp dir (the harness removes the ones it made on dispose). */
function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** git in `cwd` under the test git env (C21-11); trimmed stdout, throws with stderr. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: testGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    timeout: CHILD_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  }).trim();
}

/** A bare repo whose `main` holds `files` (one commit); returns its path. */
function bareWithMain(files: Record<string, string>): string {
  const base = tempDir('trip-c21-origin-');
  const bare = join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  const seed = join(base, 'seed');
  git(base, 'clone', '-q', bare, seed);
  writeTree(seed, files);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '--no-verify', '-m', 'chore: seed the data repo');
  git(seed, 'push', '-q', '--no-verify', 'origin', 'HEAD:main');
  return bare;
}

/** A clone of `bare`'s `main` at `<a fresh temp dir>/data`; returns its path. */
function cloneOf(bare: string, prefix: string): string {
  const dir = join(tempDir(prefix), 'data');
  git(dirname(dir), 'clone', '-q', bare, dir);
  return dir;
}

class SuiteHarness implements Harness {
  readonly dirs: string[] = [];
  readonly phone;
  private readonly at = new Date().toISOString();

  constructor(
    readonly name: string,
    private readonly cli: RunCli,
    private readonly broker: Broker,
    private readonly proxy: Toxiproxy | undefined,
    private readonly bare: string,
    private readonly cliClone: string,
    private readonly configDir: string,
    private readonly schemaDir: string | undefined,
    phone: Harness['phone'],
    dirs: string[],
  ) {
    this.phone = phone;
    this.dirs.push(...dirs);
  }

  get proxied(): boolean {
    return this.proxy !== undefined;
  }

  brokerPid(): number {
    return this.broker.pid();
  }

  killBroker(signal: 'SIGKILL' | 'SIGTERM'): Promise<void> {
    return this.broker.kill(signal);
  }

  startBroker(): Promise<void> {
    return this.broker.start();
  }

  async addToxic(proxy: ProxyName, toxic: Toxic): Promise<string> {
    if (this.proxy === undefined) throw new Error('addToxic: this harness has no proxies');
    const made = (await this.proxy.call('POST', `/proxies/${proxy}/toxics`, {
      type: toxic.type,
      stream: toxic.stream,
      toxicity: 1,
      attributes: toxic.attributes,
    })) as { name: string };
    return made.name;
  }

  async removeToxic(proxy: ProxyName, name: string): Promise<void> {
    if (this.proxy === undefined) throw new Error('removeToxic: this harness has no proxies');
    await this.proxy.call('DELETE', `/proxies/${proxy}/toxics/${encodeURIComponent(name)}`);
  }

  async clearToxics(): Promise<void> {
    if (this.proxy === undefined) return;
    for (const p of ['phone', 'cli'] as const) {
      const toxics = (await this.proxy.call('GET', `/proxies/${p}/toxics`)) as { name: string }[];
      for (const t of toxics) await this.removeToxic(p, t.name);
    }
  }

  async pull(opts?: { idleMs?: number }): Promise<PullOutcome> {
    const argv = ['pull', '--json', '--config-dir', this.configDir];
    if (this.schemaDir !== undefined) argv.push('--schema-dir', this.schemaDir);
    if (opts?.idleMs !== undefined) argv.push('--idle-ms', String(opts.idleMs));
    argv.push(this.cliClone);
    const res = await this.cli(argv);
    return {
      code: res.code,
      json: parseJson(res),
      stdout: res.stdout,
      stderr: res.stderr,
    };
  }

  private async fold(dir: string): Promise<ApplyOpsJson> {
    const res = await this.cli(['apply-ops', '--json', '--at', this.at, dir]);
    return parseJson(res);
  }

  async foldMain(): Promise<ApplyOpsJson> {
    const clone = cloneOf(this.bare, 'trip-c21-fold-');
    try {
      return await this.fold(clone);
    } finally {
      rmSync(dirname(clone), { recursive: true, force: true });
    }
  }

  async foldOracle(published: Op[]): Promise<ApplyOpsJson> {
    const dir = join(tempDir('trip-c21-oracle-'), 'data');
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const op of published) {
      if (seen.has(op.id)) continue;
      seen.add(op.id);
      lines.push(`${JSON.stringify(op)}\n`);
    }
    writeTree(dir, { ...SEED_FILES, [PHONE_OPS_FILE]: lines.join('') });
    try {
      return await this.fold(dir);
    } finally {
      rmSync(dirname(dir), { recursive: true, force: true });
    }
  }

  /** The text of every op file of `main` matching `keep`, by path. */
  private opFiles(keep: (path: string) => boolean): string[] {
    const paths = git(this.bare, 'ls-tree', '-r', '--name-only', 'main')
      .split('\n')
      .filter((p) => /^~[^/]+\/ops\/.+\.jsonl$/.test(p) && keep(p));
    return paths.map((p) => git(this.bare, 'cat-file', 'blob', `main:${p}`));
  }

  mainOpIds(): Promise<string[]> {
    return Promise.resolve(this.opFiles(() => true).flatMap(lineIds));
  }

  relayedIds(): Promise<string[]> {
    return Promise.resolve(this.opFiles((p) => /\/relayed-[^/]*\.jsonl$/.test(p)).flatMap(lineIds));
  }

  phoneFileIds(): Promise<string[]> {
    return Promise.resolve(this.opFiles((p) => p === PHONE_OPS_FILE).flatMap(lineIds));
  }

  async dispose(keep: boolean): Promise<void> {
    await this.phone.stop();
    await this.broker.kill('SIGTERM');
    await this.proxy?.stop();
    if (!keep) for (const d of this.dirs) rmSync(d, { recursive: true, force: true });
  }
}

export const makeHarness: MakeHarness = async (opts: HarnessOptions) => {
  const dirs: string[] = [];
  const broker = await Broker.create(opts.mosquittoBin, opts.queueLimit, opts.autosaveS);
  dirs.push(broker.dir);
  let proxy: Toxiproxy | undefined;
  try {
    await broker.start();
    if (opts.proxy) {
      if (opts.toxiproxyBin === undefined) throw new Error('makeHarness: proxy needs toxiproxyBin');
      proxy = await Toxiproxy.start(opts.toxiproxyBin, broker.dir, broker.wsPort);
    }
    const url = (p: ProxyName): string =>
      proxy === undefined ? broker.wsUrl : `ws://127.0.0.1:${String(proxy.listen[p])}`;

    const bare = bareWithMain(SEED_FILES);
    dirs.push(dirname(bare));
    const cliClone = cloneOf(bare, 'trip-c21-cli-');
    dirs.push(dirname(cliClone));
    const phoneClone = cloneOf(bare, 'trip-c21-phone-');
    dirs.push(dirname(phoneClone));
    const paired = await pairedConfig(opts.cli, url('cli'), opts.schemaDir);
    dirs.push(dirname(paired.configDir));

    const phone = makePhone({
      device: PHONE_DEVICE,
      room: paired.room,
      key: paired.key,
      relay: { ...paired.relay, url: url('phone') },
      clone: phoneClone,
      opsFile: PHONE_OPS_FILE,
      gitEnv: testGitEnv(),
    });
    return new SuiteHarness(
      opts.name,
      opts.cli,
      broker,
      proxy,
      bare,
      cliClone,
      paired.configDir,
      opts.schemaDir,
      phone,
      dirs,
    );
  } catch (err) {
    await broker.kill('SIGKILL');
    await proxy?.stop();
    throw new Error(
      `makeHarness ${opts.name}: ${err instanceof Error ? err.message : String(err)} ` +
        `(dirs kept: ${dirs.join(' ')})`,
      { cause: err },
    );
  }
};
