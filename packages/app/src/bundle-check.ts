/**
 * The boundary check a fetched bundle passes before it is swapped in (residue C11-04, C10-02;
 * design:D81): a JSON object, `format === 1`, `version` equal to the hash core computes again, and
 * core `load` succeeding on its files for every overlay. A bad bundle never replaces a good one.
 */
import { bundleVersion } from '@trip/core';
import type { Bundle } from '@trip/core';
import { loadFiles, overlaysOf } from './view.js';

export type BundleCheck = { ok: true; bundle: Bundle } | { ok: false; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
