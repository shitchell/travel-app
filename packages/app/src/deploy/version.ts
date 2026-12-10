/**
 * `dist/version.json` (DESIGN §10 "version.json"; C16-R8): `{version, describe, sha, builtAt}`.
 * The git calls sit in `readGitFacts`, so `buildVersionInfo` is pure. No config value.
 */
import { execFileSync } from 'node:child_process';

export interface GitFacts {
  /** Every tag reachable from HEAD. */
  tags: string[];
  /** `git describe --tags --always`. */
  describe: string;
  /** The full HEAD sha. */
  sha: string;
}

export interface VersionInfo {
  version: string | null;
  describe: string;
  sha: string;
  builtAt: string;
}

const SEMVER_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function readGitFacts(cwd: string): GitFacts {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const tags = git('tag', '--merged', 'HEAD')
    .split('\n')
    .filter((t) => t !== '');
  return { tags, describe: git('describe', '--tags', '--always'), sha: git('rev-parse', 'HEAD') };
}

/** `a` minus `b` in semver order (major, then minor, then patch). */
function compareParts(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The newest `vX.Y.Z` tag by semver order, or `null`; other tags are ignored. */
function newestVersion(tags: readonly string[]): string | null {
  let best: { tag: string; parts: number[] } | null = null;
  for (const tag of tags) {
    const m = SEMVER_TAG.exec(tag);
    if (!m) continue;
    const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (best === null || compareParts(parts, best.parts) > 0) best = { tag, parts };
  }
  return best?.tag ?? null;
}

export function buildVersionInfo(facts: GitFacts, now: Date): VersionInfo {
  return {
    version: newestVersion(facts.tags),
    describe: facts.describe,
    sha: facts.sha,
    builtAt: now.toISOString(),
  };
}
