/**
 * Property: no Task occurrence falls after `trip.end` (plan-v0.2 C18 acceptance; DESIGN-v25 §5.2
 * "Recurrence is bounded by the trip", §5.5 "Which zone applies"; design:D46..D48).
 *
 * `at` is the occurrence's wall clock in its own `zone` (the device zone for a floating series,
 * the place chain's for a TZID one), and the trip's dates are read in that same zone, so "after
 * trip.end" is `at > ${end}T23:59` for both kinds, by string, and "before trip.start" is
 * `at < ${start}T00:00`. The UTC instant is not the bound: a TZID series' last evening may sit
 * past `end` in UTC and is still kept (see occurrences.test.ts).
 *
 * Two sources:
 *   1. every fixture data dir in the repo (a `catalog/` beside a `~<user>/`, under `tests/fixtures`,
 *      `tests/e2e/fixtures` and `packages/core/goldens/resolve`), loaded and resolved; each
 *      resolved Task with a CH1 `repeat` (trip Tasks and template-made ones) must carry
 *      `occurrences`, none after its trip's end;
 *   2. generated trips (one or two Legs, zones with DST, start dates around the 2026 DST
 *      changes), rules (every CH1 part, UNTIL in its three forms), windows (date and timed, in
 *      and out of the trip), overrides (skip, at within the trip, text, zone; orphan keys too) and
 *      device zones, through `occurrences()` directly.
 * Each property also asserts that it checked more than zero occurrences, so it can't pass
 * vacuously.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { checkRepeat, load, memorySource } from './index.js';
import type { LoadOk, Mount, TimeContext } from './index.js';

type Obj = Record<string, unknown>;

interface Occurrence {
  key: string;
  at: string;
  zone: string;
  instant: string;
  overridden: boolean;
  ticked: boolean;
}

type Occurrences = (task: Obj, ctx: TimeContext, opts?: { ticks?: unknown }) => Occurrence[];

function occurrences(task: Obj, ctx: TimeContext): Occurrence[] {
  const fn = (core as unknown as { occurrences?: Occurrences }).occurrences;
  if (typeof fn !== 'function') throw new Error('@trip/core does not export occurrences yet');
  return fn(task, ctx);
}

const RUNS = { seed: 20261214, numRuns: 400 };
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');

// ---- 1. every fixture data dir ----

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function readTree(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(full).isDirectory()) Object.assign(out, readTree(full, rel));
    else out[rel] = readFileSync(full, 'utf8');
  }
  return out;
}

/** Every directory under `dir` holding a `catalog/` and at least one `~<user>/`. */
function dataDirs(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return [];
  }
  const out: string[] = [];
  if (names.includes('catalog') && names.some((n) => n.startsWith('~'))) out.push(dir);
  for (const name of names) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...dataDirs(full));
  }
  return out;
}

const DATA_DIRS = [
  join(ROOT, 'tests', 'fixtures'),
  join(ROOT, 'tests', 'e2e', 'fixtures'),
  join(HERE, '..', 'goldens', 'resolve'),
].flatMap(dataDirs);

interface ResolveTrips {
  (input: {
    load: LoadOk;
    nowMs: number;
    deviceZone: string;
    builtinTasks?: Obj;
  }): Record<string, { trip: Obj; derived: { tasks: Obj[] } }>;
}

function builtinTasks(): Obj {
  const doc = readJson(join(ROOT, 'defaults', 'tasks.json')) as Obj;
  return Object.fromEntries(Object.entries(doc).filter(([k]) => k !== '$schema'));
}

/** Loads a data dir; `undefined` for a fixture that doesn't load (a loader bite fixture). */
async function loadDir(dir: string): Promise<LoadOk | undefined> {
  let manifest: unknown;
  try {
    manifest = readJson(join(dir, 'travel.json'));
  } catch {
    manifest = undefined;
  }
  const mounts: Mount[] = [
    { root: '/catalog', source: memorySource(readTree(join(dir, 'catalog'))) },
    ...readdirSync(dir)
      .filter((n) => n.startsWith('~'))
      .map((n) => ({ root: `/${n}`, source: memorySource(readTree(join(dir, n))) })),
  ];
  const res = await load({
    builtin: readJson(join(ROOT, 'defaults', 'manifest.json')),
    ...(manifest === undefined ? {} : { manifest }),
    mounts,
  });
  return res.ok ? res : undefined;
}

describe('property: no fixture Task occurrence after trip.end', () => {
  it('finds fixture data dirs to check', () => {
    expect(DATA_DIRS.length).toBeGreaterThan(0);
  });

  it.each(['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
    'every recurring Task in every fixture data dir (device zone %s): occurrences present, none after trip.end',
    async (deviceZone) => {
      const resolveTrips = (core as unknown as { resolveTrips: ResolveTrips }).resolveTrips;
      let recurring = 0;
      let checked = 0;
      const late: string[] = [];
      const missing: string[] = [];
      for (const dir of DATA_DIRS) {
        const loaded = await loadDir(dir);
        if (loaded === undefined) continue;
        const trips = resolveTrips({
          load: loaded,
          nowMs: Date.parse('2026-11-01T00:00:00Z'),
          deviceZone,
          builtinTasks: builtinTasks(),
        });
        for (const [id, trip] of Object.entries(trips)) {
          const end = String(trip.trip['end']);
          for (const task of trip.derived.tasks) {
            const rule = task['repeat'];
            if (typeof rule !== 'string' || !checkRepeat(rule).ok) continue;
            recurring += 1;
            const where = `${relative(ROOT, dir)} ${id}/${String(task['id'])}`;
            const list = task['occurrences'];
            if (!Array.isArray(list)) {
              missing.push(where);
              continue;
            }
            for (const o of list as Occurrence[]) {
              checked += 1;
              if (o.at > `${end}T23:59`) late.push(`${where} ${o.key} at ${o.at} > ${end}`);
            }
          }
        }
      }
      expect(recurring, 'recurring fixture Tasks found').toBeGreaterThan(0);
      expect(missing, 'recurring Tasks without occurrences').toEqual([]);
      expect(late).toEqual([]);
      expect(checked, 'occurrences checked').toBeGreaterThan(0);
    },
  );
});

// ---- 2. generated tasks ----

const ZONES = [
  'America/New_York',
  'Europe/Berlin',
  'Pacific/Honolulu',
  'Asia/Tokyo',
  'Australia/Sydney',
  'UTC',
];
/** Around 2026's DST changes: US 03-08 and 11-01, EU 03-29 and 10-25, AU 04-05 and 10-04. */
const ANCHORS = [
  '2026-03-05',
  '2026-03-26',
  '2026-04-02',
  '2026-10-01',
  '2026-10-22',
  '2026-10-29',
];
const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const pad = (n: number): string => String(n).padStart(2, '0');
const compact = (date: string): string => date.replaceAll('-', '');

interface Case {
  ctx: TimeContext;
  task: Obj;
}

const caseArb: fc.Arbitrary<Case> = fc
  .record({
    anchor: fc.constantFrom(...ANCHORS),
    offset: fc.integer({ min: 0, max: 6 }),
    length: fc.integer({ min: 0, max: 12 }),
    zones: fc.tuple(fc.constantFrom(...ZONES), fc.constantFrom(...ZONES)),
    twoLegs: fc.boolean(),
    split: fc.integer({ min: 0, max: 12 }),
    deviceZone: fc.constantFrom(...ZONES),
    where: fc.constantFrom<'none' | 'first' | 'second'>('none', 'first', 'second'),
    freq: fc.constantFrom('DAILY', 'WEEKLY', 'daily', 'weekly'),
    interval: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
    byhour: fc.option(
      fc.uniqueArray(fc.integer({ min: 0, max: 23 }), { minLength: 1, maxLength: 3 }),
      {
        nil: undefined,
      },
    ),
    byday: fc.option(fc.uniqueArray(fc.constantFrom(...DAYS), { minLength: 1, maxLength: 3 }), {
      nil: undefined,
    }),
    until: fc.option(
      fc.record({
        days: fc.integer({ min: -4, max: 4 }),
        form: fc.constantFrom('date', 'floating', 'utc'),
        hour: fc.integer({ min: 0, max: 23 }),
      }),
      { nil: undefined },
    ),
    from: fc.option(
      fc.record({
        days: fc.integer({ min: -3, max: 14 }),
        time: fc.option(fc.integer({ min: 0, max: 23 * 60 + 59 }), { nil: undefined }),
      }),
      { nil: undefined },
    ),
    to: fc.option(
      fc.record({
        days: fc.integer({ min: -3, max: 16 }),
        time: fc.option(fc.integer({ min: 0, max: 23 * 60 + 59 }), { nil: undefined }),
      }),
      { nil: undefined },
    ),
    overrides: fc.array(
      fc.record({
        day: fc.integer({ min: -1, max: 13 }),
        hour: fc.integer({ min: 0, max: 23 }),
        change: fc.oneof(
          fc.constant({ skip: true }),
          fc
            .record({
              day: fc.integer({ min: 0, max: 12 }),
              minute: fc.integer({ min: 0, max: 23 * 60 + 59 }),
            })
            .map((v) => ({ at: v })),
          fc.constant({ text: 'Changed' }),
          fc.constantFrom(...ZONES).map((zone) => ({ zone })),
        ),
      }),
      { maxLength: 4 },
    ),
  })
  .map((g): Case => {
    const start = addDays(g.anchor, g.offset);
    const end = addDays(start, g.length);
    const mid = addDays(start, Math.min(g.split, g.length));
    const legs =
      g.twoLegs && g.length > 0
        ? [
            { location: 'example.l0', from: start, to: mid },
            { location: 'example.l1', from: addDays(mid, mid === end ? 0 : 1), to: end },
          ]
        : [{ location: 'example.l0', from: start, to: end }];
    const parts = [`FREQ=${g.freq}`];
    if (g.interval !== undefined) parts.push(`INTERVAL=${String(g.interval)}`);
    if (g.byhour !== undefined) parts.push(`BYHOUR=${g.byhour.join(',')}`);
    if (g.byday !== undefined) parts.push(`BYDAY=${g.byday.join(',')}`);
    if (g.until !== undefined) {
      const day = compact(addDays(end, g.until.days));
      const time = `T${pad(g.until.hour)}0000`;
      parts.push(
        `UNTIL=${g.until.form === 'date' ? day : g.until.form === 'floating' ? day + time : `${day + time}Z`}`,
      );
    }
    const stamp = (days: number, time: number | undefined): string =>
      time === undefined
        ? addDays(start, days)
        : `${addDays(start, days)}T${pad(Math.floor(time / 60))}:${pad(time % 60)}`;
    const window: Obj = {};
    if (g.from !== undefined) window['from'] = stamp(g.from.days, g.from.time);
    if (g.to !== undefined) window['to'] = stamp(g.to.days, g.to.time);
    const overrides: Obj = {};
    for (const o of g.overrides) {
      const key = `${addDays(start, o.day)}T${pad(o.hour)}:00`;
      const at = (o.change as Obj)['at'] as { day: number; minute: number } | undefined;
      overrides[key] =
        at === undefined
          ? o.change
          : {
              at: `${addDays(start, Math.min(at.day, g.length))}T${pad(Math.floor(at.minute / 60))}:${pad(at.minute % 60)}`,
            };
    }
    const task: Obj = { id: 'gen', text: 'Generated', repeat: parts.join(';') };
    if (g.where !== 'none') task['where'] = [g.where === 'first' ? 'example.l0' : 'example.l1'];
    if (Object.keys(window).length > 0) task['window'] = window;
    if (Object.keys(overrides).length > 0) task['overrides'] = overrides;
    return {
      ctx: {
        trip: { id: 't', start, end, legs },
        locations: {
          'example.l0': { name: 'Zero', tz: g.zones[0] },
          'example.l1': { name: 'One', tz: g.zones[1] },
        },
        deviceZone: g.deviceZone,
      },
      task,
    };
  });

/** The window's bound as a wall-clock string comparable with `at`: a date-only `to` is its 23:59. */
const windowTo = (to: unknown): string | undefined =>
  typeof to !== 'string' ? undefined : to.length === 10 ? `${to}T23:59` : to;
const windowFrom = (from: unknown): string | undefined =>
  typeof from !== 'string' ? undefined : from.length === 10 ? `${from}T00:00` : from;

describe('property: no generated Task occurrence after trip.end', () => {
  it('every generated rule is in the CH1 subset (the generator is honest)', () => {
    fc.assert(
      fc.property(caseArb, ({ task }) => {
        expect(checkRepeat(String(task['repeat']))).toEqual({ ok: true });
      }),
      RUNS,
    );
  });

  it('no occurrence at is after ${trip.end}T23:59 in its own zone, floating or TZID', () => {
    let checked = 0;
    fc.assert(
      fc.property(caseArb, ({ ctx, task }) => {
        for (const o of occurrences(task, ctx)) {
          checked += 1;
          expect(o.at > `${ctx.trip.end}T23:59`, `${o.key} at ${o.at} zone ${o.zone}`).toBe(false);
        }
      }),
      RUNS,
    );
    expect(checked, 'occurrences checked').toBeGreaterThan(0);
  });

  it('no occurrence at is before ${trip.start}T00:00 in its own zone', () => {
    let checked = 0;
    fc.assert(
      fc.property(caseArb, ({ ctx, task }) => {
        for (const o of occurrences(task, ctx)) {
          checked += 1;
          expect(o.at < `${ctx.trip.start}T00:00`, `${o.key} at ${o.at}`).toBe(false);
        }
      }),
      RUNS,
    );
    expect(checked, 'occurrences checked').toBeGreaterThan(0);
  });

  it('an occurrence whose at no override moved lies inside the window (a date-only to is its 23:59)', () => {
    let checked = 0;
    fc.assert(
      fc.property(caseArb, ({ ctx, task }) => {
        const window = (task['window'] ?? {}) as Obj;
        const overrides = (task['overrides'] ?? {}) as Record<string, Obj>;
        const from = windowFrom(window['from']);
        const to = windowTo(window['to']);
        for (const o of occurrences(task, ctx)) {
          if (overrides[o.key]?.['at'] !== undefined) continue;
          checked += 1;
          if (from !== undefined) expect(o.at >= from, `${o.at} < from ${from}`).toBe(true);
          if (to !== undefined) expect(o.at <= to, `${o.at} > to ${to}`).toBe(true);
        }
      }),
      RUNS,
    );
    expect(checked, 'occurrences checked').toBeGreaterThan(0);
  });

  it('keys are unique and ascending, and no skipped key appears', () => {
    let checked = 0;
    fc.assert(
      fc.property(caseArb, ({ ctx, task }) => {
        const overrides = (task['overrides'] ?? {}) as Record<string, Obj>;
        const keys = occurrences(task, ctx).map((o) => o.key);
        checked += keys.length;
        expect(keys).toEqual([...new Set(keys)].sort());
        for (const k of keys) expect(overrides[k]?.['skip'], k).not.toBe(true);
      }),
      RUNS,
    );
    expect(checked, 'occurrences checked').toBeGreaterThan(0);
  });
});
