/**
 * Mounting a data dir's parsed files with core's `load` (residue C11-05), the way the CLI's
 * `trip resolve` splits them: `travel.json` is the data manifest, `catalog/…` mounts at
 * `/catalog` and `~<user>/…` at `/~<user>`, under core-plugins' built-in manifest.
 */
import { load, memorySource, resolveTrip } from '@trip/core';
import type { LoadResult, Mount, ResolvedTrip } from '@trip/core';
import { meta } from '@trip/core-plugins';

/** The overlay roots (`~name`) the files hold, sorted. */
export function overlaysOf(files: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const path of Object.keys(files)) {
    const slash = path.indexOf('/');
    if (slash > 0 && path.startsWith('~')) out.add(path.slice(0, slash));
  }
  return [...out].sort();
}

/** Loads the files for one overlay (`undefined`: the catalog alone). */
export function loadFiles(
  files: Record<string, unknown>,
  user: string | undefined,
): Promise<LoadResult> {
  const catalog: Record<string, unknown> = {};
  const overlay: Record<string, unknown> = {};
  let manifest: unknown;
  for (const [path, doc] of Object.entries(files)) {
    if (path === 'travel.json') manifest = doc;
    else if (path.startsWith('catalog/')) catalog[path.slice('catalog/'.length)] = doc;
    else if (user !== undefined && path.startsWith(`${user}/`)) {
      overlay[path.slice(user.length + 1)] = doc;
    }
  }
  const mounts: Mount[] = [{ root: '/catalog', source: memorySource(catalog) }];
  if (user !== undefined) mounts.push({ root: `/${user}`, source: memorySource(overlay) });
  return load({
    builtin: meta.manifest,
    ...(manifest === undefined ? {} : { manifest }),
    mounts,
  });
}

/** The device's time zone, as the resolver evaluates in it. */
export function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** One trip resolved by core's resolver over a successful load. */
export function resolveOne(
  loaded: Extract<LoadResult, { ok: true }>,
  tripId: string,
  nowMs: number,
): ResolvedTrip {
  return resolveTrip(
    { load: loaded, nowMs, deviceZone: deviceZone(), builtinTasks: meta.tasks },
    tripId,
  );
}
