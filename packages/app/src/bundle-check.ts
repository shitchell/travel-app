/**
 * The boundary check a fetched bundle passes before it is swapped in (residue C11-04, C10-02;
 * design:D81): a JSON object, `format === 1`, `version` equal to the hash core computes again, and
 * every overlay well formed, and core `load` succeeding on its files for every overlay. A bad
 * bundle never replaces a good one.
 */
import { bundleVersion } from '@trip/core';
import type { Bundle } from '@trip/core';
import { loadFiles, overlaysOf } from './view.js';

export type BundleCheck = { ok: true; bundle: Bundle } | { ok: false; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isStringMap = (value: unknown): boolean =>
  isObject(value) && Object.values(value).every((v) => typeof v === 'string');

/**
 * Why an overlay's shape is wrong, or null when it is right: `foldedThrough` a map of strings,
 * `quarantine` `{ops, lines}` objects, `skippedMachineOps` (when present) a count, and each `tail` entry `{from: integer >= 0, lines:
 * string[]}`. The view folds the tail at every start, so a bad one would break every paint.
 */
function overlayProblem(overlay: unknown): string | null {
  if (!isObject(overlay)) return 'is not an object';
  if (!isStringMap(overlay['foldedThrough'])) return 'foldedThrough is not a map of op ids';
  const q = overlay['quarantine'];
  if (!isObject(q) || !isObject(q['ops']) || !isObject(q['lines'])) {
    return 'quarantine is not {ops, lines}';
  }
  const skipped = overlay['skippedMachineOps'];
  if (skipped !== undefined && !(Number.isInteger(skipped) && (skipped as number) >= 0)) {
    return 'skippedMachineOps is not a count';
  }
  const tail = overlay['tail'];
  if (!isObject(tail)) return 'tail is not an object';
  for (const [path, entry] of Object.entries(tail)) {
    const ok =
      isObject(entry) &&
      Number.isInteger(entry['from']) &&
      (entry['from'] as number) >= 0 &&
      Array.isArray(entry['lines']) &&
      entry['lines'].every((line) => typeof line === 'string');
    if (!ok) return `tail ${path} is not {from, lines}`;
  }
  return null;
}

export async function checkBundle(value: unknown): Promise<BundleCheck> {
  if (!isObject(value)) return { ok: false, reason: 'not-object: the bundle is not a JSON object' };
  if (value['format'] !== 1) {
    return { ok: false, reason: `format: expected 1, got ${JSON.stringify(value['format'])}` };
  }
  const { schema, files, overlays, version } = value;
  if (typeof schema !== 'number' || !isObject(files) || !isObject(overlays)) {
    return { ok: false, reason: 'shape: schema, files or overlays is missing or malformed' };
  }
  const bundle = value as unknown as Bundle;
  if (typeof version !== 'string' || version !== bundleVersion(bundle)) {
    return { ok: false, reason: 'version: the content hash does not match the bundle' };
  }
  for (const [user, overlay] of Object.entries(overlays)) {
    const problem = overlayProblem(overlay);
    if (problem !== null) return { ok: false, reason: `overlay ${user}: ${problem}` };
  }
  const users = overlaysOf(files);
  for (const user of users.length === 0 ? [undefined] : users) {
    const res = await loadFiles(files, user);
    if (!res.ok) {
      const first = res.refusal?.message ?? res.errors[0]?.message ?? 'refused';
      return { ok: false, reason: `load: ${user ?? 'catalog'}: ${first}` };
    }
  }
  return { ok: true, bundle };
}
