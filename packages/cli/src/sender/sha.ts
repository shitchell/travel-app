/**
 * The sha `GET v1/version` reports (plan v0.2 C22a; residue C22a-10; D2-03; review COR-4).
 *
 * The bundle (`scripts/bundle.mjs`) defines `__TRIP_APP_SHA__` as `git rev-parse HEAD` at build
 * time, or null when that failed; a bundle reports what it was built with, never asking git at run
 * time. Unbundled (vitest, the tsc output behind `bin/trip.js`) it is undefined, so the sha is
 * `git rev-parse HEAD` in this package's directory, else null. `startSender` reads it once, at
 * start.
 */
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __TRIP_APP_SHA__: string | null | undefined;

const SHA_RE = /^[0-9a-f]{40}$/;

function fromGit(): string | null {
  try {
    const res = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      encoding: 'utf8',
      timeout: 10_000,
    });
    const sha = res.status === 0 ? res.stdout.trim() : '';
    return SHA_RE.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/**
 * The sha from the build's define: a 40-hex string is it; anything else defined (null) is null;
 * undefined (unbundled) asks `git`.
 */
export function resolveAppSha(defined: unknown, git: () => string | null): string | null {
  if (defined === undefined) return git();
  return typeof defined === 'string' && SHA_RE.test(defined) ? defined : null;
}

/** The 40-hex sha this CLI was built from, or null when it can't be known. */
export function appSha(): string | null {
  const defined = typeof __TRIP_APP_SHA__ === 'undefined' ? undefined : __TRIP_APP_SHA__;
  return resolveAppSha(defined, fromGit);
}
