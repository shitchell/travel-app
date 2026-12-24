/**
 * Chunk 48 (plan-v0.2 C27, half B): the `reminders` overlay laid over the e2e fixture data and
 * loaded through `@trip/core` in Node, as the app loads its bundle (`packages/app/src/view.ts`
 * `loadFiles`), so a spec can compute what `toICS()` and `dueReminders()` give for the same data,
 * clock, zone and settings without asking the app under test.
 */
import { join } from 'node:path';
import { load, memorySource } from '@trip/core';
import type { LoadOk } from '@trip/core';
import { meta } from '../../../packages/core-plugins/src/index.js';
import { readDataDir } from '../../../packages/trip-drive/src/fold-build.js';
import { ROOT } from './spawn.js';

export const REMINDERS_OVERLAY = join(
  ROOT,
  'tests',
  'e2e',
  'fixtures',
  'data-overlays',
  'reminders',
);
export const USER = '~demo';
export const TRIP = '2026-11-harbor-visit';
export const TRIP_FILE = `${USER}/trips/${TRIP}.json`;
export const BUILTIN_TASKS = meta.tasks;

/** The data files by path (base fixture, then the overlay path for path), as text. */
export function reminderFiles(): Record<string, string> {
  return {
    ...readDataDir(join(ROOT, 'tests', 'e2e', 'fixtures', 'data')),
    ...readDataDir(REMINDERS_OVERLAY),
  };
}

/** Loads `files` (text by path) the way the app's `loadFiles` mounts a bundle's files. */
export async function loadData(files: Record<string, string>): Promise<LoadOk> {
  const catalog: Record<string, unknown> = {};
  const overlay: Record<string, unknown> = {};
  let manifest: unknown;
  for (const [path, text] of Object.entries(files)) {
    if (!path.endsWith('.json')) continue;
    const doc = JSON.parse(text) as unknown;
    if (path === 'travel.json') manifest = doc;
    else if (path.startsWith('catalog/')) catalog[path.slice('catalog/'.length)] = doc;
    else if (path.startsWith(`${USER}/`)) overlay[path.slice(USER.length + 1)] = doc;
  }
  const res = await load({
    builtin: meta.manifest,
    ...(manifest === undefined ? {} : { manifest }),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      { root: `/${USER}`, source: memorySource(overlay) },
    ],
  });
  if (!res.ok) throw new Error(`the reminders fixture does not load: ${JSON.stringify(res)}`);
  return res;
}

/** The trip file with its `start`/`end` replaced (the "trip dates changed" edit), as text. */
export function withTripDates(text: string, dates: { start?: string; end?: string }): string {
  const doc = JSON.parse(text) as Record<string, Record<string, unknown>>;
  const trip = doc[TRIP];
  if (trip === undefined) throw new Error(`${TRIP_FILE} has no ${TRIP}`);
  Object.assign(trip, dates);
  return `${JSON.stringify(doc, null, 2)}\n`;
}
