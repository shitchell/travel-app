/**
 * The CLI's git runner (plan v0.2 C20; spec H8, H19): `git` from `PATH` through `execFile` (no
 * shell), for `trip push` and `trip pull`.
 *
 * Isolation (spec H19, after a leak): every run gets an explicit `cwd` and an explicit `env`
 * built from `process.env` with every `GIT_*` variable removed except the two that only choose
 * which config files git reads ({@link GIT_ENV_KEEP}). So a `GIT_DIR`, `GIT_WORK_TREE` or
 * `GIT_INDEX_FILE` inherited from a git hook (lefthook runs tests from pre-commit) can never point
 * the CLI's git at another repository. As a belt, a run whose `cwd` is inside the repository the
 * CLI itself was loaded from (this checkout or any of its worktrees, compared by git's common
 * dir) is refused unrun: the CLI never commits or pushes its own source repo.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** What a git run returned; a non-zero `code` is a failure, never a throw. */
export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}
/** Runs `git <args>` in `cwd` (spec H8: an injectable runner). */
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<GitResult>;

/**
 * The `GIT_*` variables a run keeps: they pick the global and system config (the operator's
 * identity and credential helpers when they relocate them; a test's own config), never a
 * repository, index or object store.
 */
export const GIT_ENV_KEEP: readonly string[] = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'];

/** `base` without any `GIT_*` variable but {@link GIT_ENV_KEEP}'s. */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (name.startsWith('GIT_') && !GIT_ENV_KEEP.includes(name)) continue;
    env[name] = value;
  }
  return env;
}

/** A bundle on the `bundle` branch can pass 8 MiB; git's output is read whole. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

function rawGit(cwd: string, args: readonly string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, env: gitEnv(), encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER },
      (err, stdout, stderr) => {
        const code =
          err === null ? 0 : typeof err.code === 'number' && err.code !== 0 ? err.code : 1;
        resolve({ code, stdout, stderr: err !== null && stderr === '' ? err.message : stderr });
      },
    );
  });
}

/** The absolute common git dir of the repository holding `dir`; undefined outside one. */
async function commonDir(dir: string): Promise<string | undefined> {
  const res = await rawGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const out = res.stdout.trim();
  return res.code === 0 && out !== '' ? out : undefined;
}

let selfRepo: Promise<string | undefined> | undefined;
/** The common git dir of the repository this module was loaded from, if any (an installed CLI: none). */
function ownRepo(): Promise<string | undefined> {
  selfRepo ??= commonDir(fileURLToPath(new URL('.', import.meta.url)));
  return selfRepo;
}

/** The runner `processIo` carries: isolated env, explicit cwd, never the CLI's own repo. */
export const processGit: GitRunner = async (cwd, args) => {
  const own = await ownRepo();
  if (own !== undefined && (await commonDir(cwd)) === own) {
    return {
      code: 1,
      stdout: '',
      stderr: `refusing to run git in ${cwd}: it is inside the trip CLI's own source repository, not a data repo\n`,
    };
  }
  return rawGit(cwd, args);
};
