/**
 * Mounting a data dir's parsed files with core's `load` (residue C11-05), the way the CLI's
 * `trip resolve` splits them: `travel.json` is the data manifest, `catalog/…` mounts at
 * `/catalog` and `~<user>/…` at `/~<user>`, under core-plugins' built-in manifest.
 */
import { load, memorySource, resolveSetting, resolveTrip } from '@trip/core';
import type { LoadResult, Mount, ResolvedTrip, SettingsStack } from '@trip/core';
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

/** Where a test build's `world.setZone` keeps its override on `globalThis` (chunk 49 call 13). */
const ZONE_OVERRIDE = Symbol.for('trip.zoneOverride');

/**
 * The device's time zone, as the resolver evaluates in it: a test build's zone override when one
 * is set (`@trip/test-bridge` `setZoneOverride`; read here by its symbol, so production imports
 * no bridge code), else `Intl`'s.
 */
export function deviceZone(): string {
  const override = (globalThis as Record<symbol, unknown>)[ZONE_OVERRIDE];
  if (typeof override === 'string' && override !== '') return override;
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The setting naming the home time zone (chunk 46 S1; DESIGN §5.5). */
export const HOME_TZ_KEY = 'calendar.home_tz';

/**
 * The resolved `calendar.home_tz` (chunk 46 S1): the resolver's `homeTz`, `zoneFor`'s step before
 * the device zone; undefined while no level sets it.
 */
export function homeTzOf(stack: SettingsStack): string | undefined {
  const value = resolveSetting(stack, HOME_TZ_KEY)?.value;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * One trip resolved by core's resolver over a successful load, in the device zone and, when set,
 * the home zone (`calendar.home_tz`, chunk 46 S1).
 */
export function resolveOne(
  loaded: Extract<LoadResult, { ok: true }>,
  tripId: string,
  nowMs: number,
  homeTz?: string,
): ResolvedTrip {
  return resolveTrip(
    {
      load: loaded,
      nowMs,
      deviceZone: deviceZone(),
      ...(homeTz === undefined ? {} : { homeTz }),
      builtinTasks: meta.tasks,
    },
    tripId,
  );
}
