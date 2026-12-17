/**
 * `trip pull [--json] [--config-dir <dir>] [--at <iso>] [--idle-ms <n>] <data dir>` (plan v0.2
 * C20; DESIGN §12.3 "trip pull", §11.4 relayed ops, §13.2 single writer; design:D108; residue
 * R7P-07; spec H4, H8, H9, H17).
 *
 * Drains the CLI's persistent MQTT session into its own relayed file, commits it and pushes:
 *
 * - It connects with the CLI's session (clientId fixed per pairing, H5), subscribes to the room's
 *   `ops` and drains until no message arrives for `--idle-ms` (default 1500) after the
 *   subscription.
 * - Each op is appended, one `\n`-terminated JSON line, to
 *   `<data dir>/<user dir>/ops/<cli device>/relayed-<yyyy-mm>.jsonl` (`<yyyy-mm>` from `--at` or
 *   now, UTC) **before** the broker gets its PUBACK (the transport holds the PUBACK until the
 *   handler settles), rolling to `relayed-<yyyy-mm>.<n>.jsonl` before a file reaches 512 KB. The
 *   user dir is the data dir's single `~<user>` dir; with more than one, the op's `actor` names
 *   it; an op with no matching dir is reported and not written (its PUBACK still goes: git is the
 *   durable path). An op id already in any `relayed-*` file of the device dir is skipped (QoS 1 is
 *   at least once).
 * - New lines are committed (`chore(ops): relay <n> op(s) from the live relay`, a blank line, a
 *   body naming the files; H9), then `{ids}` goes out on `ack` (H4: durable in the local commit),
 *   then `git push origin HEAD:main`. A remote's non-fast-forward rejection is retried after
 *   `git pull --rebase origin main`, at most 5 pushes; any other failure (a hook, auth) is not
 *   retried: exit 1 with git's output (R7P-07's guess). Nothing new: no commit, exit 0.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { configDirFor } from './device.js';
import type { GitRunner } from './git.js';
import { UsageError, parseAt } from './options.js';
import type { PairIo } from './pair.js';
import {
  connectRelay,
  relayFailure,
  relaySession,
  safeMessage,
  type RelayRunResult,
} from './relay-cli.js';

/** A relayed file rolls over before it reaches this size (DESIGN §11.4: before 512 KB). */
export const RELAYED_FILE_LIMIT = 512 * 1024;
/** At most this many `git push` attempts (spec H8). */
export const PUSH_ATTEMPTS = 5;
export const DEFAULT_IDLE_MS = 1500;

export interface PullOptions {
  configDir: string;
  dataDir: string;
  atMs: number;
  idleMs: number;
}

export function parsePullOptions(args: readonly string[]): PullOptions {
  let configDir: string | undefined;
  let dataDir: string | undefined;
  let atMs = Date.now();
  let idleMs = DEFAULT_IDLE_MS;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--config-dir' || arg === '--at' || arg === '--idle-ms') {
      const value = args[i + 1];
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      i++;
      if (arg === '--config-dir') configDir = value;
      else if (arg === '--at') atMs = parseAt(value);
      else {
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
          throw new UsageError('bad-option', `--idle-ms must be a whole number, not ${value}`);
        }
        idleMs = Number(value);
      }
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError('bad-option', `unknown option ${arg}`);
    if (dataDir !== undefined) throw new UsageError('bad-option', `unexpected argument ${arg}`);
    dataDir = arg;
  }
  if (dataDir === undefined) {
    throw new UsageError('missing-target', 'pull needs a data dir (a checkout of the data repo)');
  }
  return { configDir: configDirFor(configDir), dataDir: resolve(dataDir), atMs, idleMs };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

/** The data dir's `~<user>` dirs. */
function userDirs(dataDir: string): string[] {
  if (!existsSync(dataDir)) return [];
  return readdirSync(dataDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('~'))
    .map((e) => e.name)
    .sort();
}

const RELAYED = /^relayed-(\d{4}-\d{2})(?:\.(\d+))?\.jsonl$/;

/** Every op id in the `relayed-*` files of `dir`. */
function relayedIds(dir: string, into: Set<string>): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!RELAYED.test(name)) continue;
    for (const l of readFileSync(join(dir, name), 'utf8').split('\n')) {
      if (l.trim() === '') continue;
      try {
        const id = (JSON.parse(l) as { id?: unknown }).id;
        if (typeof id === 'string') into.add(id);
      } catch {
        // a line that isn't JSON names no id
      }
    }
  }
}

/** The relayed file part a `bytes`-long line goes into this month (rolling before the limit). */
function targetFile(dir: string, month: string, bytes: number): string {
  const name = (n: number): string =>
    n === 0 ? `relayed-${month}.jsonl` : `relayed-${month}.${String(n)}.jsonl`;
  let part = 0;
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const m = RELAYED.exec(f);
      if (m?.[1] === month) part = Math.max(part, Number(m[2] ?? '0'));
    }
  }
  const path = join(dir, name(part));
  const size = existsSync(path) ? statSync(path).size : 0;
  return size > 0 && size + bytes >= RELAYED_FILE_LIMIT ? name(part + 1) : name(part);
}

interface Drained {
  /** Data-dir-relative files written, in first-write order. */
  files: string[];
  written: string[];
  duplicates: string[];
  /** Ops whose actor names no user dir: reported, not written. */
  unplaced: string[];
  /** Messages with no op id: dropped. */
  malformed: number;
}

/** The commit message (H9): passes travel-data's conventional commit-msg check. */
export function pullCommitMessage(count: number, files: readonly string[]): string {
  return [
    `chore(ops): relay ${String(count)} op(s) from the live relay`,
    '',
    ...files.map((f) => `Appended to ${f}`),
    '',
  ].join('\n');
}

async function gitOk(
  git: GitRunner,
  cwd: string,
  args: string[],
): Promise<{ ok: true; stdout: string } | { ok: false; output: string }> {
  const r = await git(cwd, args);
  return r.code === 0 ? { ok: true, stdout: r.stdout } : { ok: false, output: r.stdout + r.stderr };
}

const NON_FAST_FORWARD = /\[rejected\]|fetch first|non-fast-forward/;

/** Pushes `HEAD:main`, rebasing on a remote non-fast-forward rejection only (H8; R7P-07). */
async function pushMain(
  git: GitRunner,
  cwd: string,
): Promise<{ ok: true; attempts: number } | { ok: false; output: string }> {
  for (let attempt = 1; ; attempt++) {
    const pushed = await git(cwd, ['push', 'origin', 'HEAD:main']);
    if (pushed.code === 0) return { ok: true, attempts: attempt };
    const output = pushed.stdout + pushed.stderr;
    if (!NON_FAST_FORWARD.test(output) || attempt >= PUSH_ATTEMPTS) return { ok: false, output };
    const rebased = await git(cwd, ['pull', '--rebase', '-q', 'origin', 'main']);
    if (rebased.code !== 0) {
      await git(cwd, ['rebase', '--abort']);
      return { ok: false, output: rebased.stdout + rebased.stderr };
    }
  }
}

export async function pull(json: boolean, io: PairIo, opts: PullOptions): Promise<RelayRunResult> {
  const session = relaySession(json, opts.configDir, opts.atMs);
  if (!('device' in session)) return session;
  const git = io.git;
  if (git === undefined) return relayFailure(json, 'no-git', 'no git in this run');
  if (!existsSync(opts.dataDir) || !statSync(opts.dataDir).isDirectory()) {
    return relayFailure(json, 'bad-input', `${opts.dataDir} is not a directory`);
  }

  const month = new Date(opts.atMs).toISOString().slice(0, 7);
  const users = userDirs(opts.dataDir);
  const deviceDir = (user: string): string => join(user, 'ops', session.device);
  const seen = new Set<string>();
  for (const u of users) relayedIds(join(opts.dataDir, deviceDir(u)), seen);

  const drained: Drained = { files: [], written: [], duplicates: [], unplaced: [], malformed: 0 };
  let stopped = false;
  let active = 0;
  let last = Date.now();

  /** Writes one op before its PUBACK (the transport waits for this promise). */
  const handle = (msg: unknown): Promise<void> => {
    // After the drain: never acknowledged, so the broker keeps it for the next run.
    if (stopped) return new Promise<void>(() => undefined);
    active++;
    last = Date.now();
    try {
      const doc = typeof msg === 'object' && msg !== null ? (msg as Record<string, unknown>) : {};
      const id = doc['id'];
      if (typeof id !== 'string' || id === '') {
        drained.malformed++;
        return Promise.resolve();
      }
      if (seen.has(id)) {
        if (!drained.duplicates.includes(id)) drained.duplicates.push(id);
        return Promise.resolve();
      }
      const actor = doc['actor'];
      const user =
        users.length === 1
          ? users[0]
          : typeof actor === 'string' && users.includes(actor)
            ? actor
            : undefined;
      if (user === undefined) {
        if (!drained.unplaced.includes(id)) drained.unplaced.push(id);
        return Promise.resolve();
      }
      const text = `${JSON.stringify(msg)}\n`;
      const dir = join(opts.dataDir, deviceDir(user));
      mkdirSync(dir, { recursive: true });
      const file = join(deviceDir(user), targetFile(dir, month, Buffer.byteLength(text)));
      appendFileSync(join(opts.dataDir, file), text);
      seen.add(id);
      drained.written.push(id);
      if (!drained.files.includes(file)) drained.files.push(file);
      return Promise.resolve();
    } finally {
      active--;
      last = Date.now();
    }
  };

  let transport;
  try {
    transport = await connectRelay(io, session);
  } catch (err) {
    return relayFailure(json, 'relay-error', `the relay refused: ${safeMessage(err, session)}`);
  }
  try {
    try {
      // A promise-returning handler holds each PUBACK until it settles (core TransportHandler).
      transport.on('ops', handle);
      await transport.subscribed();
      last = Math.max(last, Date.now());
      while (active > 0 || Date.now() - last < opts.idleMs) await sleep(25);
      stopped = true;
    } catch (err) {
      stopped = true;
      return relayFailure(json, 'relay-error', `the relay failed: ${safeMessage(err, session)}`);
    }

    const result = {
      ok: true,
      written: drained.written.length,
      files: drained.files,
      duplicates: drained.duplicates,
      unplaced: drained.unplaced,
      malformed: drained.malformed,
      commit: null as string | null,
      pushed: false,
      acked: [] as string[],
    };

    if (drained.files.length > 0) {
      const added = await gitOk(git, opts.dataDir, ['add', '--', ...drained.files]);
      if (!added.ok) return relayFailure(json, 'git-failed', added.output.trim(), { ...result });
      const msgDir = mkdtempSync(join(tmpdir(), 'trip-pull-'));
      let committed;
      try {
        const msgFile = join(msgDir, 'message');
        writeFileSync(msgFile, pullCommitMessage(drained.written.length, drained.files));
        committed = await gitOk(git, opts.dataDir, ['commit', '-q', '-F', msgFile]);
      } finally {
        rmSync(msgDir, { recursive: true, force: true });
      }
      if (!committed.ok) {
        return relayFailure(json, 'git-failed', committed.output.trim(), { ...result });
      }
      const head = await gitOk(git, opts.dataDir, ['rev-parse', 'HEAD']);
      result.commit = head.ok ? head.stdout.trim() : null;
    }

    // H4: durable in the local commit (or already on disk), whatever the push does next.
    const ackIds = [...drained.written, ...drained.duplicates];
    if (ackIds.length > 0) {
      try {
        await transport.publish('ack', { ids: ackIds });
        result.acked = ackIds;
      } catch {
        // An ack only stops re-publishing; the next run acks the re-sent duplicates.
      }
    }

    if (drained.files.length > 0) {
      const pushed = await pushMain(git, opts.dataDir);
      if (!pushed.ok) {
        return relayFailure(
          json,
          'push-failed',
          `the relayed ops are committed locally but the push failed: ${pushed.output.trim()}`,
          { ...result },
        );
      }
      result.pushed = true;
      const head = await gitOk(git, opts.dataDir, ['rev-parse', 'HEAD']);
      if (head.ok) result.commit = head.stdout.trim();
    }

    if (json) return { code: 0, stdout: `${JSON.stringify(result, null, 2)}\n`, stderr: '' };
    const lines = [
      result.written === 0
        ? 'nothing new on the relay'
        : `relayed ${String(result.written)} op(s) into ${result.files.join(', ')}; pushed ${String(result.commit)}`,
    ];
    if (result.duplicates.length > 0) {
      lines.push(`skipped ${String(result.duplicates.length)} op(s) already relayed`);
    }
    if (result.unplaced.length > 0) {
      lines.push(`not written (no user dir for their actor): ${result.unplaced.join(', ')}`);
    }
    return { code: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
  } finally {
    stopped = true;
    transport.disconnect();
  }
}
