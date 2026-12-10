/**
 * The outside-sends list check (DESIGN §10, §10.2; design:D87, design:D213; C16-R6; residue
 * R-04): every allowlist entry's key must be named by some list entry's `hosts`, else the build
 * fails naming the host and its key.
 */
import type { AllowlistEntry } from './allowlist.js';

/** One row of `defaults/outside-sends.json` (schema/outside-sends.json). */
export interface OutsideSendsEntry {
  id: string;
  party: string;
  /** Config keys or schema defaults whose host the party is reached at. */
  hosts: string[];
  when: string;
  reads: string;
  status: 'named-limit' | 'opt-in' | 'browser';
}

/** An allowlist host no list entry covers. */
export interface OutsideSendsProblem {
  origin: string;
  key: string;
  message: string;
}

/** Every allowlist host whose key no list entry names; `[]` when all are covered. */
export function checkOutsideSends(
  allowlist: readonly AllowlistEntry[],
  list: readonly OutsideSendsEntry[],
): OutsideSendsProblem[] {
  const named = new Set(list.flatMap((entry) => entry.hosts));
  return allowlist
    .filter((entry) => !named.has(entry.key))
    .map(({ origin, key }) => ({
      origin,
      key,
      message: `the CSP allows ${origin} (from ${key}), but no outside-sends list entry names ${key}`,
    }));
}

/** Throws, naming every uncovered host, when the list doesn't cover the allowlist. */
export function assertOutsideSends(
  allowlist: readonly AllowlistEntry[],
  list: readonly OutsideSendsEntry[],
): void {
  const problems = checkOutsideSends(allowlist, list);
  if (problems.length > 0) {
    throw new Error(`outside-sends: ${problems.map((p) => p.message).join('; ')}`);
  }
}
