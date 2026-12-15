/**
 * Face A: `trip occurrences <trip> <task> <demo | data dir> --json` (plan-v0.2 C18; BUILD-v2
 * §5.1 names `trip occurrences <trip> <task> --json`; DESIGN-v25 §5.2, §5.5). It lists one Task's
 * occurrences as core's `occurrences()` gives them: `{key, at, zone, instant, text, overridden,
 * ticked}` per occurrence, in key order, under `occurrences` in `{ok: true, trip, task,
 * occurrences}`. The data dir is the sibling commands' (`<dir>/catalog` plus one `~<user>`), and
 * `--tz` is the device zone a floating series reads in, with the same default as `trip resolve`
 * (H4).
 *
 * Data: `packages/core/goldens/resolve/recurring-two-zone/`, trip `2026-11-two-shores`
 * (2026-11-06..2026-11-10, the harbor then the isle). `water-plants` is floating
 * `FREQ=DAILY;BYHOUR=21` with 11-07 skipped, 11-09 moved to 22:30, 11-10 reworded, and a tick
 * on 11-08; `journal` is TZID at the isle (Pacific/Honolulu).
 *
 * An unknown task or trip is a usage-style error: exit 2, `{error: {code, message}}`, the
 * shape every command's usage error has.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as cli from './index.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DATA = join(ROOT, 'packages', 'core', 'goldens', 'resolve', 'recurring-two-zone');
const TRIP = '2026-11-two-shores';
const END = '2026-11-10';

interface Occurrence {
  key: string;
  at: string;
  zone: string;
  instant: string;
  text?: string | null;
  overridden: boolean;
  ticked: boolean;
}
interface Out {
  ok: boolean;
  trip?: unknown;
  task?: unknown;
  occurrences?: Occurrence[];
  error?: { code?: unknown; message?: unknown };
}

async function occurrences(...args: string[]): Promise<{ code: number; out: Out }> {
  const res = await run(['occurrences', ...args, '--json']);
  let out: Out;
  try {
    out = JSON.parse(res.stdout) as Out;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

async function list(task: string, tz = 'America/Chicago'): Promise<Occurrence[]> {
  const { code, out } = await occurrences('--tz', tz, TRIP, task, DATA);
  expect(code, JSON.stringify(out)).toBe(0);
  expect(out.ok).toBe(true);
  expect(Array.isArray(out.occurrences), JSON.stringify(out)).toBe(true);
  return out.occurrences ?? [];
}

const byKey = (all: Occurrence[], key: string): Occurrence | undefined =>
  all.find((o) => o.key === key);

describe('trip occurrences <trip> <task> <dir> --json: the two-zone daily Task', () => {
  it('exit 0, ok, naming the trip and the task', async () => {
    const { code, out } = await occurrences('--tz', 'UTC', TRIP, 'water-plants', DATA);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out).toMatchObject({ ok: true, trip: TRIP, task: 'water-plants' });
  });

  it('lists every kept occurrence key, in key order, the last evening (11-10) included', async () => {
    const all = await list('water-plants');
    expect(all.map((o) => o.key)).toEqual([
      '2026-11-06T21:00',
      '2026-11-08T21:00',
      '2026-11-09T21:00',
      '2026-11-10T21:00',
    ]);
  });

  it('no occurrence after trip.end: every at is on or before 2026-11-10T23:59', async () => {
    const all = await list('water-plants');
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((o) => o.at > `${END}T23:59`)).toEqual([]);
  });

  it('the skipped override (2026-11-07T21:00) is absent', async () => {
    const all = await list('water-plants');
    expect(byKey(all, '2026-11-07T21:00')).toBeUndefined();
  });

  it('the changed override shows its new at (22:30) under its original key, marked overridden', async () => {
    const all = await list('water-plants');
    expect(byKey(all, '2026-11-09T21:00')).toMatchObject({
      key: '2026-11-09T21:00',
      at: '2026-11-09T22:30',
      overridden: true,
    });
  });

  it('the reworded override shows its new text, marked overridden; a plain one is not overridden', async () => {
    const all = await list('water-plants');
    expect(byKey(all, '2026-11-10T21:00')).toMatchObject({
      text: 'Water the plants and empty the tray',
      overridden: true,
    });
    expect(byKey(all, '2026-11-06T21:00')).toMatchObject({ overridden: false });
  });

  it('the occurrence-keyed tick (2026-11-08T21:00) shows as ticked, and only that one', async () => {
    const all = await list('water-plants');
    expect(all.filter((o) => o.ticked).map((o) => o.key)).toEqual(['2026-11-08T21:00']);
  });

  it('H4: a floating series reads in --tz: zone America/Chicago, instants at 21:00 -06:00', async () => {
    const all = await list('water-plants', 'America/Chicago');
    expect(new Set(all.map((o) => o.zone))).toEqual(new Set(['America/Chicago']));
    expect(byKey(all, '2026-11-06T21:00')?.instant).toBe('2026-11-07T03:00:00.000Z');
  });

  it('H4: a floating series under another --tz keeps its keys and wall times', async () => {
    const chicago = await list('water-plants', 'America/Chicago');
    const tokyo = await list('water-plants', 'Asia/Tokyo');
    expect(tokyo.map((o) => [o.key, o.at])).toEqual(chicago.map((o) => [o.key, o.at]));
    expect(new Set(tokyo.map((o) => o.zone))).toEqual(new Set(['Asia/Tokyo']));
  });

  it('a TZID Task (journal, where the isle) is 21:00 Pacific/Honolulu every trip day whatever --tz', async () => {
    const all = await list('journal', 'Asia/Tokyo');
    expect(all.map((o) => [o.key, o.at, o.zone])).toEqual(
      ['06', '07', '08', '09', '10'].map((d) => [
        `2026-11-${d}T21:00`,
        `2026-11-${d}T21:00`,
        'Pacific/Honolulu',
      ]),
    );
  });
});

describe('trip occurrences: denials', () => {
  it('an unknown task: exit 2, error unknown-task naming it', async () => {
    const { code, out } = await occurrences('--tz', 'UTC', TRIP, 'no-such-task', DATA);
    expect(code).toBe(2);
    expect(out.error?.code).toBe('unknown-task');
    expect(String(out.error?.message)).toContain('no-such-task');
  });

  it('an unknown trip: exit 2, error unknown-trip naming it', async () => {
    const { code, out } = await occurrences('--tz', 'UTC', '2026-01-nowhere', 'water-plants', DATA);
    expect(code).toBe(2);
    expect(out.error?.code).toBe('unknown-trip');
    expect(String(out.error?.message)).toContain('2026-01-nowhere');
  });

  it('a missing task argument: exit 2 with a JSON error, not a listing', async () => {
    const { code, out } = await occurrences('--tz', 'UTC', TRIP, DATA);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });
});
