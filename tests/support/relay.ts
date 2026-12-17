/**
 * Shared set-up for the relay CLI tests (plan v0.2 C20; spec H8, H10, H17): throwaway git repos
 * (a bare `origin`, clones, a stub `bundle` branch) with git isolated from the machine's config,
 * and a paired CLI config dir pointing at a test broker. No vitest and no mqtt import here: the
 * test files pass `run` and their own mqtt `connect`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path';

const made: string[] = [];

/** A fresh temp dir, removed by {@link cleanTemp}. */
export function tempDir(prefix = 'trip-c20-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export function cleanTemp(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

/**
 * The test git config: a test identity, no signing, `main` as the default branch, and the owner's
 * git wrapper (if any) switched off by config so it passes every command straight through.
 * Created once per module, in a temp dir of its own.
 */
let gitConfigPath: string | undefined;
function gitConfig(): string {
  if (gitConfigPath !== undefined) return gitConfigPath;
  const dir = mkdtempSync(join(tmpdir(), 'trip-c20-gitcfg-'));
  const cfg = join(dir, 'gitconfig');
  writeFileSync(
    cfg,
    [
      '[user]',
      '\tname = trip test',
      '\temail = trip-test@example.org',
      '[commit]',
      '\tgpgsign = false',
      '[tag]',
      '\tgpgsign = false',
      '[init]',
      '\tdefaultBranch = main',
      '[advice]',
      '\tdetachedHead = false',
      '[wrapper]',
      '\tenabled = false',
      '',
    ].join('\n'),
  );
  gitConfigPath = cfg;
  return cfg;
}

/**
 * The env every git here runs with (spec H19 a): `process.env` with **every** `GIT_*` variable
 * removed (a git hook's `GIT_DIR`, `GIT_INDEX_FILE`, `GIT_WORK_TREE`, … must never reach these
 * helpers), plus only what this module sets on purpose: the test config, no system config, and
 * the owner's wrapper passed through.
 */
export function testGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_')) env[name] = value;
  }
  env['GIT_CONFIG_GLOBAL'] = gitConfig();
  env['GIT_CONFIG_NOSYSTEM'] = '1';
  env['GIT_PASSTHROUGH'] = 'true';
  return env;
}

/**
 * Points the CLI's own git (core `processIo`'s runner, which keeps only `GIT_CONFIG_GLOBAL` and
 * `GIT_CONFIG_NOSYSTEM` of the `GIT_*` variables) at the test config. These two pick config
 * files only, never a repository. Returns a function restoring the env. The helpers below don't
 * depend on it: they build their env per call ({@link testGitEnv}).
 */
export function isolateGit(): () => void {
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const;
  const saved = keys.map((k) => [k, process.env[k]] as const);
  process.env['GIT_CONFIG_GLOBAL'] = gitConfig();
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
  };
}

/** Whether `path` (resolved) is inside a temp dir {@link tempDir} made and hasn't removed. */
function underTemp(path: string): boolean {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return false;
  }
  return made.some((d) => {
    const root = realpathSync(d);
    return real === root || real.startsWith(`${root}${sep}`);
  });
}

/**
 * Runs git in `cwd`; returns trimmed stdout, throws with stderr on failure. `cwd` must be inside
 * a temp dir this module made (spec H19), and the env is {@link testGitEnv}'s, built per call.
 */
export function git(cwd: string, ...args: string[]): string {
  if (!underTemp(cwd)) throw new Error(`refusing to run git outside the test's temp dirs: ${cwd}`);
  return execFileSync('git', args, {
    cwd,
    env: testGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * `git push` from `cwd` to its `origin`, only when origin's URL is a local path inside a temp dir
 * this module made (spec H19 b): throws before pushing otherwise.
 */
function pushOrigin(cwd: string, ...args: string[]): void {
  const url = git(cwd, 'remote', 'get-url', 'origin');
  const path = isAbsolute(url) ? url : resolvePath(cwd, url);
  if (!underTemp(path)) {
    throw new Error(`refusing to push: origin (${url}) is not a repo under the test's temp dirs`);
  }
  git(cwd, 'push', '-q', '--no-verify', 'origin', ...args);
}

function writeTree(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** A bare `origin` whose `main` holds `files` (one commit); returns its path. */
export function bareWithMain(files: Record<string, string>): string {
  const base = tempDir('trip-c20-origin-');
  const bare = join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  const seed = join(base, 'seed');
  git(base, 'clone', '-q', bare, seed);
  writeTree(seed, files);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '--no-verify', '-m', 'chore: seed the data repo');
  pushOrigin(seed, 'HEAD:main');
  return bare;
}

/** A clone of `bare` (its `main` checked out); returns its path. */
export function cloneOf(bare: string, prefix = 'trip-c20-clone-'): string {
  const dir = join(tempDir(prefix), 'data');
  git(dirname(dir), 'clone', '-q', bare, dir);
  return dir;
}

/** Commits `files` on top of a fresh clone's `main` and pushes it: "another writer" moved main. */
export function pushFromAnotherClone(
  bare: string,
  files: Record<string, string>,
  subject: string,
): string {
  const other = cloneOf(bare, 'trip-c20-other-');
  writeTree(other, files);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '--no-verify', '-m', subject);
  pushOrigin(other, 'HEAD:main');
  return git(other, 'rev-parse', 'HEAD');
}

/** Commits `bundleText` as `bundle.json` on `bare`'s `bundle` branch (an orphan, as CI's is). */
export function commitBundle(bare: string, bundleText: string, subject = 'ci: bundle'): string {
  const work = cloneOf(bare, 'trip-c20-bundle-');
  let exists = true;
  try {
    git(work, 'fetch', '-q', 'origin', 'bundle');
  } catch {
    exists = false;
  }
  if (exists) git(work, 'checkout', '-q', '-B', 'bundle', 'FETCH_HEAD');
  else {
    git(work, 'checkout', '-q', '--orphan', 'bundle');
    git(work, 'rm', '-q', '-rf', '--cached', '.');
    for (const entry of git(work, 'ls-files', '--others', '--exclude-standard').split('\n')) {
      if (entry !== '') rmSync(join(work, entry), { force: true });
    }
  }
  writeFileSync(join(work, 'bundle.json'), bundleText);
  git(work, 'add', '--', 'bundle.json');
  git(work, 'commit', '-q', '--no-verify', '-m', subject);
  pushOrigin(work, 'HEAD:bundle');
  return git(work, 'rev-parse', 'HEAD');
}

export type RunCli = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export const RELAY_USER = 'example-relay-user';
export const RELAY_PASS = 'not-a-real-relay-pass-c20';
/** A valid ULID for the CLI's device (`device.json`). */
export const CLI_DEVICE = '01JC000000000000000000C11A';

export interface Paired {
  configDir: string;
  room: string;
  key: string;
  relay: { url: string; topicRoot?: string; user: string; pass: string };
}

/**
 * A config dir paired by the real `trip pair`: `config.json` naming `relayUrl` (so the allowlist
 * admits it), the relay credentials file, `device.json` with {@link CLI_DEVICE}, and the
 * `pairing.json` `trip pair --json` writes. `relayUrl` undefined → a pairing with no relay block.
 * `schemaDir` is passed as `--schema-dir` (a bundled `trip.mjs` away from the repo needs it).
 */
export async function pairedConfig(
  run: RunCli,
  relayUrl: string | undefined,
  schemaDir?: string,
): Promise<Paired> {
  const configDir = join(tempDir('trip-c20-config-'), 'trip');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (relayUrl !== undefined) {
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ relay: { url: relayUrl } }));
    writeFileSync(
      join(configDir, 'relay-credentials.json'),
      JSON.stringify({ user: RELAY_USER, pass: RELAY_PASS }),
      { mode: 0o600 },
    );
  }
  writeFileSync(
    join(configDir, 'device.json'),
    `${JSON.stringify({ device: CLI_DEVICE, lastId: null, lastHlc: null })}\n`,
    { mode: 0o600 },
  );
  const argv = ['pair', '--json', '--config-dir', configDir];
  if (schemaDir !== undefined) argv.push('--schema-dir', schemaDir);
  const res = await run(argv);
  if (res.code !== 0) throw new Error(`trip pair failed: ${res.stdout}${res.stderr}`);
  const code = JSON.parse(readFileSync(join(configDir, 'pairing.json'), 'utf8')) as {
    room: string;
    key: string;
    relay?: Paired['relay'];
  };
  return {
    configDir,
    room: code.room,
    key: code.key,
    relay: code.relay ?? { url: '', user: '', pass: '' },
  };
}

/** The JSON a `--json` run printed; throws naming the output when it isn't JSON. */
export function jsonOut(res: {
  code: number;
  stdout: string;
  stderr: string;
}): Record<string, unknown> {
  try {
    return JSON.parse(res.stdout) as Record<string, unknown>;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
}

/** A failure's error object, in either envelope: `{error}` (pair's) or `{errors: [first]}` (build's). */
export function errorOf(out: Record<string, unknown>): Record<string, unknown> | undefined {
  const one = out['error'];
  if (typeof one === 'object' && one !== null) return one as Record<string, unknown>;
  const many = out['errors'];
  if (Array.isArray(many) && typeof many[0] === 'object' && many[0] !== null) {
    return many[0] as Record<string, unknown>;
  }
  return undefined;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
