/**
 * `trip pull [--json] [--config-dir <dir>] [--schema-dir <dir>] [--at <iso>] [--idle-ms <n>]
 * <data dir>` (plan v0.2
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
 *   durable path). An op whose id is not a ULID is counted as malformed and dropped (C20-SEC-2: ids
 *   are printed). An op id already in any `relayed-*` file of the device dir is skipped (QoS 1 is
 *   at least once).
 * - Once the drain ends the handler is removed and the persistent connection force-closed before
 *   anything else (C20-COR-2): a later op reaches no handler, is never PUBACKed, and the broker
 *   keeps it for the next run.
 * - Every `relayed-*` file of the device dirs that differs from HEAD is committed, this run's new
 *   lines and any an earlier run left uncommitted (C20-COR-5)
 *   (`chore(ops): relay <n> op(s) from the live relay`, a blank line, a body naming the files; H9).
 *   Then the ids of this run's ops that are in the committed content go out on `ack` (H4), on a
 *   separate ephemeral session that subscribes nothing (C20-COR-2); a failed ack is reported as
 *   `ackError` and doesn't stop the push (C20R2-COR-1). Then `git push origin HEAD:main`. A remote's non-fast-forward rejection is retried after
 *   `git pull --rebase origin main`, at most 5 pushes; any other failure (a hook, auth) is not
 *   retried: exit 1 with git's output (R7P-07's guess). Nothing to commit: no commit, exit 0.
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
import { isUlid } from '@trip/core';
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
  /** `--schema-dir`: where the deploy-config schema is read from; absent: `DEFAULT_SCHEMA_DIR`. */
  schemaDir?: string;
  dataDir: string;
  atMs: number;
  idleMs: number;
}

export function parsePullOptions(args: readonly string[]): PullOptions {
  let configDir: string | undefined;
  let schemaDir: string | undefined;
  let dataDir: string | undefined;
  let atMs = Date.now();
  let idleMs = DEFAULT_IDLE_MS;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--config-dir' || arg === '--schema-dir' || arg === '--at' || arg === '--idle-ms') {
      const value = args[i + 1];
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      i++;
      if (arg === '--config-dir') configDir = value;
      else if (arg === '--schema-dir') schemaDir = value;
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
  return {
    configDir: configDirFor(configDir),
    ...(schemaDir === undefined ? {} : { schemaDir: resolve(schemaDir) }),
    dataDir: resolve(dataDir),
    atMs,
    idleMs,
  };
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
    idsOf(readFileSync(join(dir, name), 'utf8'), into);
  }
}

/** Adds the op id of each JSON line of `text` to `into`. */
function idsOf(text: string, into: Set<string>): void {
  for (const l of text.split('\n')) {
    if (l.trim() === '') continue;
    try {
      const id = (JSON.parse(l) as { id?: unknown }).id;
      if (typeof id === 'string') into.add(id);
    } catch {
      // a line that isn't JSON names no id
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
  /** Messages whose id is not a ULID (C20-SEC-2): dropped, never written or printed. */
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

/** Data-dir-relative `relayed-*` files under `dirs` that differ from HEAD (staged, unstaged or untracked). */
async function uncommittedRelayed(
  git: GitRunner,
  cwd: string,
  dirs: readonly string[],
): Promise<{ ok: true; files: string[] } | { ok: false; output: string }> {
  if (dirs.length === 0) return { ok: true, files: [] };
  // Both list paths relative to `cwd`: tracked or staged changes against HEAD, then untracked files.
  const changed = await gitOk(git, cwd, [
    'diff',
    '--name-only',
    '-z',
    '--relative',
    'HEAD',
    '--',
    ...dirs,
  ]);
  if (!changed.ok) return changed;
  const untracked = await gitOk(git, cwd, [
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
    '--',
    ...dirs,
  ]);
  if (!untracked.ok) return untracked;
  const files: string[] = [];
  for (const path of [...changed.stdout.split('\0'), ...untracked.stdout.split('\0')]) {
    if (!RELAYED.test(path.split('/').pop() ?? '')) continue;
    // A deleted relayed file isn't this run's to commit.
    if (existsSync(join(cwd, path)) && !files.includes(path)) files.push(path);
  }
  return { ok: true, files };
}

/** Every op id in the `relayed-*` files under `dirs` as committed in HEAD (H4: what may be acked). */
async function committedIds(
  git: GitRunner,
  cwd: string,
  dirs: readonly string[],
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (dirs.length === 0) return ids;
  const listed = await gitOk(git, cwd, [
    'ls-tree',
    '-r',
    '-z',
    '--name-only',
    'HEAD',
    '--',
    ...dirs,
  ]);
  if (!listed.ok) return ids;
  for (const path of listed.stdout.split('\0')) {
    if (!RELAYED.test(path.split('/').pop() ?? '')) continue;
    const shown = await gitOk(git, cwd, ['show', `HEAD:./${path}`]);
    if (shown.ok) idsOf(shown.stdout, ids);
  }
  return ids;
}

export async function pull(json: boolean, io: PairIo, opts: PullOptions): Promise<RelayRunResult> {
  const session = relaySession(json, opts.configDir, opts.atMs, opts.schemaDir);
  if (!('device' in session)) return session;
  const git = io.git;
  if (git === undefined) return relayFailure(json, 'no-git', 'no git in this run');
  if (!existsSync(opts.dataDir) || !statSync(opts.dataDir).isDirectory()) {
    return relayFailure(json, 'bad-input', `${opts.dataDir} is not a directory`);
  }

  const month = new Date(opts.atMs).toISOString().slice(0, 7);
  const users = userDirs(opts.dataDir);
  const deviceDir = (user: string): string => join(user, 'ops', session.device);
  const deviceDirs = users.map(deviceDir);
  const seen = new Set<string>();
  for (const u of users) relayedIds(join(opts.dataDir, deviceDir(u)), seen);

  const drained: Drained = { files: [], written: [], duplicates: [], unplaced: [], malformed: 0 };
  let stopped = false;
  let active = 0;
  let last = Date.now();

  /** Writes one op before its PUBACK (the transport waits for this promise). */
  const handle = (msg: unknown): Promise<void> => {
    // After the drain: rejected, so the transport withholds the PUBACK and the broker re-sends it.
    if (stopped) return Promise.reject(new Error('the drain is over'));
    active++;
    last = Date.now();
    try {
      const doc = typeof msg === 'object' && msg !== null ? (msg as Record<string, unknown>) : {};
      const id = doc['id'];
      // Only a ULID (C20-SEC-2): an id is printed, and a room member could send control bytes.
      if (!isUlid(id)) {
        drained.malformed++;
        return Promise.resolve();
      }
      const opId = id as string;
      if (seen.has(opId)) {
        if (!drained.duplicates.includes(opId)) drained.duplicates.push(opId);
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
        if (!drained.unplaced.includes(opId)) drained.unplaced.push(opId);
        return Promise.resolve();
      }
      const text = `${JSON.stringify(msg)}\n`;
      const dir = join(opts.dataDir, deviceDir(user));
      mkdirSync(dir, { recursive: true });
      const file = join(deviceDir(user), targetFile(dir, month, Buffer.byteLength(text)));
      appendFileSync(join(opts.dataDir, file), text);
      seen.add(opId);
      drained.written.push(opId);
      if (!drained.files.includes(file)) drained.files.push(file);
      return Promise.resolve();
    } finally {
      active--;
      last = Date.now();
    }
  };

  // 1. Drain on the persistent session, then close it (C20-COR-2): an op arriving after the drain
  //    reaches no handler, so it is never PUBACKed, and the forced close leaves it queued for the
  //    next run. Nothing after this point waits on this connection.
  let transport;
  try {
    transport = await connectRelay(io, session);
  } catch (err) {
    return relayFailure(json, 'relay-error', `the relay refused: ${safeMessage(err, session)}`);
  }
  let off: (() => void) | undefined;
  try {
    // A promise-returning handler holds each PUBACK until it settles (core TransportHandler).
    off = transport.on('ops', handle);
    await transport.subscribed();
    last = Math.max(last, Date.now());
    while (active > 0 || Date.now() - last < opts.idleMs) await sleep(25);
  } catch (err) {
    return relayFailure(json, 'relay-error', `the relay failed: ${safeMessage(err, session)}`);
  } finally {
    stopped = true;
    off?.();
    transport.disconnect();
  }

  const result = {
    ok: true,
    written: drained.written.length,
    /** Ops an earlier run left on disk uncommitted, committed by this one (C20-COR-5). */
    recovered: 0,
    files: drained.files,
    duplicates: drained.duplicates,
    unplaced: drained.unplaced,
    malformed: drained.malformed,
    commit: null as string | null,
    pushed: false,
    acked: [] as string[],
    /** Why the ack failed, or null (C20R2-COR-1); the push still happens. */
    ackError: null as string | null,
  };

  // 2. Commit every relayed file of the device dirs that differs from HEAD (C20-COR-5): this run's
  //    lines and any an earlier run appended but never committed (a failed commit, a crash).
  const pending = await uncommittedRelayed(git, opts.dataDir, deviceDirs);
  if (!pending.ok) return relayFailure(json, 'git-failed', pending.output.trim(), { ...result });
  for (const f of pending.files) if (!result.files.includes(f)) result.files.push(f);
  const before = await committedIds(git, opts.dataDir, deviceDirs);
  if (result.files.length > 0) {
    const onDisk = new Set<string>();
    for (const u of users) relayedIds(join(opts.dataDir, deviceDir(u)), onDisk);
    const count = [...onDisk].filter((id) => !before.has(id)).length;
    result.recovered = Math.max(0, count - drained.written.length);
    const added = await gitOk(git, opts.dataDir, ['add', '--', ...result.files]);
    if (!added.ok) return relayFailure(json, 'git-failed', added.output.trim(), { ...result });
    const msgDir = mkdtempSync(join(tmpdir(), 'trip-pull-'));
    let committed;
    try {
      const msgFile = join(msgDir, 'message');
      writeFileSync(msgFile, pullCommitMessage(count, result.files));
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

  // 3. Ack (H4) only ids in committed content, on a session of its own (C20-COR-2): the ephemeral
  //    publisher subscribes nothing, so no incoming op can hold back its PUBACK, and with
  //    reconnecting off a dropped connection fails the publish instead of waiting (core's
  //    MqttTransport rejects it on the close; C20R2-COR-1). A failed ack is reported, and the
  //    commit is still pushed below.
  const committedNow =
    result.files.length > 0 ? await committedIds(git, opts.dataDir, deviceDirs) : before;
  const ackIds = [...drained.written, ...drained.duplicates].filter((id) => committedNow.has(id));
  if (ackIds.length > 0) {
    try {
      const acker = await connectRelay(io, session, 'ephemeral');
      try {
        await acker.publish('ack', { ids: ackIds });
        result.acked = ackIds;
      } finally {
        acker.disconnect();
      }
    } catch (err) {
      // An ack only stops re-publishing; the next run acks the re-sent duplicates.
      result.ackError = safeMessage(err, session);
    }
  }

  if (result.commit !== null) {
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
    result.commit === null
      ? 'nothing new on the relay'
      : result.written === 0
        ? `committed ${String(result.recovered)} op(s) an earlier run left uncommitted in ${result.files.join(', ')}; pushed ${result.commit}`
        : `relayed ${String(result.written)} op(s) into ${result.files.join(', ')}; pushed ${result.commit}`,
  ];
  if (result.duplicates.length > 0) {
    lines.push(`skipped ${String(result.duplicates.length)} op(s) already relayed`);
  }
  if (result.unplaced.length > 0) {
    lines.push(`not written (no user dir for their actor): ${result.unplaced.join(', ')}`);
  }
  if (result.ackError !== null) {
    lines.push(
      `the ack to the phone failed (${result.ackError}); the next run acks the re-sent op(s)`,
    );
  }
  return { code: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
}
