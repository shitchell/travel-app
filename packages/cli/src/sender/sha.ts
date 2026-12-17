/**
 * The sha `GET v1/version` reports (plan v0.2 C22a; residue C22a-10; D2-03).
 *
 * The bundle (`scripts/bundle.mjs`) defines `__TRIP_APP_SHA__` as `git rev-parse HEAD` at build
 * time. Unbundled (vitest, the tsc output behind `bin/trip.js`) it is undefined, so the sha is
 * `git rev-parse HEAD` in this package's directory, else null.
 */
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __TRIP_APP_SHA__: string | null | undefined;

const SHA_RE = /^[0-9a-f]{40}$/;

let cached: string | null | undefined;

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

/** The 40-hex sha this CLI was built from, or null when it can't be known. */
export function appSha(): string | null {
  if (cached !== undefined) return cached;
  const defined = typeof __TRIP_APP_SHA__ === 'undefined' ? undefined : __TRIP_APP_SHA__;
  cached = typeof defined === 'string' && SHA_RE.test(defined) ? defined : fromGit();
  return cached;
}
