/**
 * Face A: `trip now` (plan v0.1 C8; residue C8-08, C8-09, C8-13; BUILD-v2 §5.1 "evaluates anything
 * as of a time and place").
 *
 *   trip now [--json] [--at <iso>] [--tz <zone>] [--seed N] [--user ~name] [--trip <id>]
 *            [--cel <expr>] [<demo | data dir>]
 *
 * Prints `{ok: true, now, tz, today, wall, offset}`; with a target also `trips: {<id>: {start,
 * end, state}}` (`upcoming` | `current` | `past`, compared as wall dates in `--tz`); with `--cel`
 * also `cel: {expr, value}` (a time value as core's `describeTime`, an int as a JSON number).
 * Every expected offset and wall time below is worked out by hand in a comment.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import * as cli from './index.js';
import * as demo from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');
const NEWER = join(FIXTURES, 'newer-schema');
const TWO_USERS = join(FIXTURES, 'loader', 'two-users');
const DUPLICATE = join(FIXTURES, 'loader', 'duplicate-id');

const AT = '2026-11-01T00:00:00Z';
const DAY_MS = 86_400_000;

interface NowOut {
  ok?: unknown;
  now?: unknown;
  tz?: unknown;
  today?: unknown;
  wall?: unknown;
  offset?: unknown;
  trips?: Record<string, { start?: unknown; end?: unknown; state?: unknown }>;
  cel?: { expr?: unknown; value?: unknown };
  errors?: { check?: unknown; message?: unknown }[];
  refusal?: { code?: unknown; message?: unknown };
  error?: { code?: unknown; message?: unknown };
}

async function now(...args: string[]): Promise<{ code: number; out: NowOut }> {
  const res = await run(['now', '--json', ...args]);
  let out: NowOut;
  try {
    out = JSON.parse(res.stdout) as NowOut;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fresh temp data dir holding `files` (path → JSON), each written as 2-space JSON + LF. */
function dataDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c8-'));
  dirs.push(dir);
  for (const [path, value] of Object.entries(files)) {
    const full = join(dir, ...path.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, `${JSON.stringify(value, null, 2)}\n`);
  }
  return dir;
}

const demoFiles = (): Record<string, unknown> => demo.demoFiles(1, Date.parse(AT));

interface DemoTrip {
  id: string;
  start: string;
  end: string;
}

/** The demo's trips (from `demoFiles` at AT), keyed by the id's slug (`upcoming`, `multi-zone`). */
function demoTrips(): Record<string, DemoTrip> {
  const out: Record<string, DemoTrip> = {};
  for (const [path, file] of Object.entries(demoFiles())) {
    if (!path.startsWith('~demo/trips/')) continue;
    for (const [id, rec] of Object.entries(file as Record<string, unknown>)) {
      if (id === '$schema') continue;
      const r = rec as { start: string; end: string };
      out[id.replace(/^\d{4}-\d{2}-/, '')] = { id, start: r.start, end: r.end };
    }
  }
  return out;
}

function upcomingTrip(): DemoTrip {
  const t = demoTrips()['upcoming'];
  if (t === undefined) throw new Error('the demo has no upcoming trip');
  return t;
}

/** `YYYY-MM-DD` plus `days` calendar days. */
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A one-trip data dir with hand-chosen dates and zone: trip `2026-12-port`, 2026-12-10 to
 * 2026-12-14, one Leg at `example.port`, whose `tz` is Asia/Manila (UTC+08:00 all year, no DST).
 */
const PORT_TRIP = '2026-12-port';
function portDir(): string {
  return dataDir({
    'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} },
    'catalog/locations.json': {
      $schema: 'urn:trip:schema:locations',
      'example.port': { name: 'Port', tz: 'Asia/Manila' },
    },
    [`~demo/trips/${PORT_TRIP}.json`]: {
      $schema: 'urn:trip:schema:trips',
      [PORT_TRIP]: {
        name: 'Port week',
        start: '2026-12-10',
        end: '2026-12-14',
        legs: [{ location: 'example.port', from: '2026-12-10', to: '2026-12-14' }],
      },
    },
  });
}

describe('trip now --json: now, tz, today, wall and offset (C8-08)', () => {
  it('Asia/Manila: 13:00Z is 21:00 the same day at +08:00', async () => {
    // Manila is UTC+8 with no DST: 2026-11-15 13:00Z + 8h = 2026-11-15 21:00.
    const { code, out } = await now('--at', '2026-11-15T13:00:00Z', '--tz', 'Asia/Manila');
    expect(out).toEqual({
      ok: true,
      now: '2026-11-15T13:00:00.000Z',
      tz: 'Asia/Manila',
      today: '2026-11-15',
      wall: '2026-11-15T21:00:00',
      offset: '+08:00',
    });
    expect(code).toBe(0);
  });

  it('Asia/Manila: 20:00Z crosses the date line into the next day', async () => {
    // 2026-11-15 20:00Z + 8h = 2026-11-16 04:00 in Manila, so today is the 16th.
    const { code, out } = await now('--at', '2026-11-15T20:00:00Z', '--tz', 'Asia/Manila');
    expect(code).toBe(0);
    expect(out.today).toBe('2026-11-16');
    expect(out.wall).toBe('2026-11-16T04:00:00');
    expect(out.offset).toBe('+08:00');
    expect(out.now).toBe('2026-11-15T20:00:00.000Z');
  });

  it('America/New_York in November: a negative offset, -05:00 (EST)', async () => {
    // US DST ended 2026-11-01, so on 2026-11-15 New York is UTC-5: 13:00Z - 5h = 08:00.
    const { code, out } = await now('--at', '2026-11-15T13:00:00Z', '--tz', 'America/New_York');
    expect(code).toBe(0);
    expect(out.today).toBe('2026-11-15');
    expect(out.wall).toBe('2026-11-15T08:00:00');
    expect(out.offset).toBe('-05:00');
  });

  it('America/New_York in July: daylight time, -04:00 (EDT)', async () => {
    // In July New York is on EDT, UTC-4: 2026-07-15 13:00Z - 4h = 09:00.
    const { code, out } = await now('--at', '2026-07-15T13:00:00Z', '--tz', 'America/New_York');
    expect(code).toBe(0);
    expect(out.today).toBe('2026-07-15');
    expect(out.wall).toBe('2026-07-15T09:00:00');
    expect(out.offset).toBe('-04:00');
  });

  it('a negative offset crosses the date line backwards', async () => {
    // 2026-11-15 03:00Z - 5h = 2026-11-14 22:00 in New York.
    const { out } = await now('--at', '2026-11-15T03:00:00Z', '--tz', 'America/New_York');
    expect(out.today).toBe('2026-11-14');
    expect(out.wall).toBe('2026-11-14T22:00:00');
  });

  it('the DST fall-back hour: the same wall clock at two offsets', async () => {
    // US DST ends in 2026 on 2026-11-01 at 02:00 EDT = 06:00Z. At 05:30Z it is still EDT (01:30,
    // -04:00); at 06:30Z it is EST (01:30 again, -05:00).
    const before = await now('--at', '2026-11-01T05:30:00Z', '--tz', 'America/New_York');
    const after = await now('--at', '2026-11-01T06:30:00Z', '--tz', 'America/New_York');
    expect(before.out.wall).toBe('2026-11-01T01:30:00');
    expect(before.out.offset).toBe('-04:00');
    expect(after.out.wall).toBe('2026-11-01T01:30:00');
    expect(after.out.offset).toBe('-05:00');
  });

  it('UTC: offset +00:00, wall equals the instant', async () => {
    const { code, out } = await now('--at', '2026-11-15T13:00:00Z', '--tz', 'UTC');
    expect(code).toBe(0);
    expect(out.offset).toBe('+00:00');
    expect(out.wall).toBe('2026-11-15T13:00:00');
    expect(out.today).toBe('2026-11-15');
    expect(out.tz).toBe('UTC');
  });

  it('a half-hour zone: Asia/Kolkata is +05:30', async () => {
    // Kolkata is UTC+5:30 with no DST: 13:00Z + 5h30 = 18:30.
    const { out } = await now('--at', '2026-11-15T13:00:00Z', '--tz', 'Asia/Kolkata');
    expect(out.offset).toBe('+05:30');
    expect(out.wall).toBe('2026-11-15T18:30:00');
  });

  it('--at with an offset and ms is printed as the UTC instant with ms', async () => {
    // 2026-11-15T21:00:05.123+08:00 is 13:00:05.123Z; in UTC the wall keeps the seconds.
    const { out } = await now('--at', '2026-11-15T21:00:05.123+08:00', '--tz', 'UTC');
    expect(out.now).toBe('2026-11-15T13:00:05.123Z');
    expect(out.wall).toBe('2026-11-15T13:00:05');
  });

  it('without a target there is no trips or cel member', async () => {
    const { out } = await now('--at', '2026-11-15T13:00:00Z', '--tz', 'UTC');
    expect(out.ok).toBe(true);
    expect(out.trips).toBeUndefined();
    expect(out.cel).toBeUndefined();
  });
});

describe('trip now --at: a wall time with no zone, read in --tz (C8-14 SF1; BUILD-v2 §5.1)', () => {
  it("BUILD-v2's own form: --at 2026-11-15T21:00 --tz Asia/Manila", async () => {
    // 21:00 in Manila (UTC+8, no DST) is 13:00Z.
    const { code, out } = await now('--at', '2026-11-15T21:00', '--tz', 'Asia/Manila');
    expect(out).toEqual({
      ok: true,
      now: '2026-11-15T13:00:00.000Z',
      tz: 'Asia/Manila',
      today: '2026-11-15',
      wall: '2026-11-15T21:00:00',
      offset: '+08:00',
    });
    expect(code).toBe(0);
  });

  it('with seconds: 2026-11-15T08:00:30 in New York (EST, UTC-5) is 13:00:30Z', async () => {
    const { code, out } = await now('--at', '2026-11-15T08:00:30', '--tz', 'America/New_York');
    expect(code).toBe(0);
    expect(out.now).toBe('2026-11-15T13:00:30.000Z');
    expect(out.wall).toBe('2026-11-15T08:00:30');
  });

  it('a wall time in the DST gap moves forward by the gap (core: Temporal "compatible", C5-02)', async () => {
    // US DST starts 2026-03-08 at 02:00 EST: the clock jumps to 03:00 EDT, so 02:30 never happens
    // in New York. Core's wallToInstant reads it with the pre-transition offset (-05:00):
    // 02:30 + 5h = 07:30Z, which is 03:30 EDT (-04:00).
    const { code, out } = await now('--at', '2026-03-08T02:30', '--tz', 'America/New_York');
    expect(code).toBe(0);
    expect(out.now).toBe('2026-03-08T07:30:00.000Z');
    expect(out.wall).toBe('2026-03-08T03:30:00');
    expect(out.offset).toBe('-04:00');
  });

  it.each([
    ['month 13', '2026-13-15T21:00'],
    ['day 31 of a 30-day month', '2026-11-31T21:00'],
    ['hour 24', '2026-11-15T24:00'],
    ['minute 60', '2026-11-15T21:60'],
    ['a date with no time', '2026-11-15'],
  ])('an impossible or partial local time (%s): exit 2', async (_label, at) => {
    const { code, out } = await now('--at', at, '--tz', 'Asia/Manila');
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it("other commands' --at still needs a zone (R4-02): trip demo --at 2026-11-15T21:00 exits 2", async () => {
    const res = await run(['demo', '--json', '--at', '2026-11-15T21:00']);
    expect(res.code).toBe(2);
  });
});

describe("trip now: --tz defaults to the process's zone (C8-08; C8-14 SF3)", () => {
  // Node picks up a runtime change of process.env.TZ for Intl. The zone is reported under ICU's
  // name for it (TZ=Asia/Kolkata reads back under its older ICU alias), so these cases use zones
  // whose IANA and ICU names agree.
  it('with TZ=Asia/Tokyo and no --tz: tz Asia/Tokyo, offset +09:00', async () => {
    const saved = process.env['TZ'];
    process.env['TZ'] = 'Asia/Tokyo';
    try {
      const { code, out } = await now('--at', '2026-11-15T13:00:00Z');
      expect(code).toBe(0);
      expect(out.tz).toBe('Asia/Tokyo');
      expect(out.offset).toBe('+09:00');
      // Tokyo is UTC+9 with no DST: 13:00Z + 9h = 22:00.
      expect(out.wall).toBe('2026-11-15T22:00:00');
    } finally {
      if (saved === undefined) delete process.env['TZ'];
      else process.env['TZ'] = saved;
    }
  });

  it('with TZ=America/New_York and no --tz: tz America/New_York, offset -05:00', async () => {
    const saved = process.env['TZ'];
    process.env['TZ'] = 'America/New_York';
    try {
      const { out } = await now('--at', '2026-11-15T13:00:00Z');
      expect(out.tz).toBe('America/New_York');
      expect(out.offset).toBe('-05:00');
    } finally {
      if (saved === undefined) delete process.env['TZ'];
      else process.env['TZ'] = saved;
    }
  });
});

describe('trip now <target>: each trip with start, end and state (C8-08)', () => {
  it('demo: both demo trips, the upcoming one upcoming and the multi-zone one past', async () => {
    const trips = demoTrips();
    const up = trips['upcoming'];
    const multi = trips['multi-zone'];
    if (up === undefined || multi === undefined) throw new Error('demo trips missing');
    const { code, out } = await now('--seed', '1', '--at', AT, '--tz', 'UTC', 'demo');
    expect(code).toBe(0);
    expect(out.ok).toBe(true);
    expect(Object.keys(out.trips ?? {}).sort()).toEqual([up.id, multi.id].sort());
    expect(out.trips?.[up.id]).toEqual({ start: up.start, end: up.end, state: 'upcoming' });
    expect(out.trips?.[multi.id]).toEqual({ start: multi.start, end: multi.end, state: 'past' });
  });

  it('a data dir: the day before start is upcoming', async () => {
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const { out } = await now('--at', `${addDays(up.start, -1)}T12:00:00Z`, '--tz', 'UTC', dir);
    expect(out.trips?.[up.id]?.state).toBe('upcoming');
  });

  it('on the start day: current', async () => {
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const { out } = await now('--at', `${up.start}T00:00:00Z`, '--tz', 'UTC', dir);
    expect(out.trips?.[up.id]?.state).toBe('current');
  });

  it('inside the dates: current', async () => {
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const { out } = await now('--at', `${addDays(up.start, 1)}T12:00:00Z`, '--tz', 'UTC', dir);
    expect(out.trips?.[up.id]?.state).toBe('current');
  });

  it('on the end day, late: still current', async () => {
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const { out } = await now('--at', `${up.end}T23:59:00Z`, '--tz', 'UTC', dir);
    expect(out.trips?.[up.id]?.state).toBe('current');
  });

  it('the day after end: past', async () => {
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const { out } = await now('--at', `${addDays(up.end, 1)}T00:00:00Z`, '--tz', 'UTC', dir);
    expect(out.trips?.[up.id]?.state).toBe('past');
  });

  it("compares in --tz's wall date: 20:00Z the day before start is start day in Manila", async () => {
    // 20:00Z + 8h = 04:00 the next day in Manila, which is the start date: current; in UTC the
    // same instant is still the day before: upcoming.
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const at = `${addDays(up.start, -1)}T20:00:00Z`;
    const manila = await now('--at', at, '--tz', 'Asia/Manila', dir);
    const utc = await now('--at', at, '--tz', 'UTC', dir);
    expect(manila.out.today).toBe(up.start);
    expect(manila.out.trips?.[up.id]?.state).toBe('current');
    expect(utc.out.trips?.[up.id]?.state).toBe('upcoming');
  });

  it('--user picks one overlay of several', async () => {
    const { code, out } = await now('--at', AT, '--tz', 'UTC', '--user', '~demo', TWO_USERS);
    expect(code).toBe(0);
    expect(out.ok).toBe(true);
    expect(typeof out.trips).toBe('object');
  });

  it("--user: exactly the chosen overlay's trips, none of the other's (C8-14 SF4)", async () => {
    const trip = (start: string, end: string): Record<string, unknown> => ({ start, end });
    const dir = dataDir({
      'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} },
      '~demo/trips/2026-12-alpha.json': {
        $schema: 'urn:trip:schema:trips',
        '2026-12-alpha': trip('2026-12-10', '2026-12-14'),
      },
      '~user/trips/2026-10-beta.json': {
        $schema: 'urn:trip:schema:trips',
        '2026-10-beta': trip('2026-10-01', '2026-10-03'),
      },
    });
    const demoRun = await now('--at', AT, '--tz', 'UTC', '--user', '~demo', dir);
    expect(demoRun.code, JSON.stringify(demoRun.out)).toBe(0);
    expect(demoRun.out.trips).toEqual({
      '2026-12-alpha': { start: '2026-12-10', end: '2026-12-14', state: 'upcoming' },
    });
    const userRun = await now('--at', AT, '--tz', 'UTC', '--user', '~user', dir);
    expect(userRun.code, JSON.stringify(userRun.out)).toBe(0);
    expect(userRun.out.trips).toEqual({
      '2026-10-beta': { start: '2026-10-01', end: '2026-10-03', state: 'past' },
    });
  });

  it('several overlays and no --user: exit 2', async () => {
    const { code, out } = await now('--at', AT, '--tz', 'UTC', TWO_USERS);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('a target that fails to load: exit 1 with errors', async () => {
    const { code, out } = await now('--at', AT, '--tz', 'UTC', DUPLICATE);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.errors?.length ?? 0).toBeGreaterThan(0);
  });

  it('a newer travel.json: exit 1 with the newer-schema refusal', async () => {
    const { code, out } = await now('--at', AT, '--tz', 'UTC', NEWER);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.refusal?.code).toBe('newer-schema');
  });

  it('a newer travel.json without --json: exit 1', async () => {
    const res = await run(['now', '--at', AT, '--tz', 'UTC', NEWER]);
    expect(res.code).toBe(1);
  });
});

describe('trip now --cel: one cel@1 expression with now, today and trip bound (C8-09)', () => {
  // --at 2026-11-15T13:00:00Z, --tz America/New_York (EST, UTC-5) unless a case says otherwise.
  const base = ['--at', '2026-11-15T13:00:00Z', '--tz', 'America/New_York'];

  it("'today' is a LocalDate in the device zone, as describeTime", async () => {
    // today = 2026-11-15 in New York; its instant is local midnight = 05:00Z.
    const { code, out } = await now(...base, '--cel', 'today', portDir());
    expect(code).toBe(0);
    expect(out.ok).toBe(true);
    expect(out.cel).toEqual({
      expr: 'today',
      value: {
        type: 'date',
        wall: '2026-11-15',
        zone: 'America/New_York',
        instant: '2026-11-15T05:00:00.000Z',
      },
    });
  });

  it("'days_before(trip.start, 14)' is a LocalDate in the Leg's zone", async () => {
    // trip.start = 2026-12-10 read at the Leg's location (Asia/Manila); 14 days before is
    // 2026-11-26, whose Manila midnight is 2026-11-25T16:00Z.
    const expr = 'days_before(trip.start, 14)';
    const { code, out } = await now(...base, '--cel', expr, portDir());
    expect(code).toBe(0);
    expect(out.cel).toEqual({
      expr,
      value: {
        type: 'date',
        wall: '2026-11-26',
        zone: 'Asia/Manila',
        instant: '2026-11-25T16:00:00.000Z',
      },
    });
  });

  it("'now < instant(trip.start)' is true before the trip", async () => {
    // instant(trip.start) = 2026-12-10 00:00 Manila = 2026-12-09T16:00Z, after 2026-11-15.
    const expr = 'now < instant(trip.start)';
    const { code, out } = await now(...base, '--cel', expr, portDir());
    expect(code).toBe(0);
    expect(out.cel).toEqual({ expr, value: true });
  });

  it("'now < instant(trip.start)' is false once Manila's start day began", async () => {
    // 2026-12-09T17:00Z is after 2026-12-09T16:00Z (Manila midnight on the 10th), though the UTC
    // date is still the 9th.
    const expr = 'now < instant(trip.start)';
    const at = '2026-12-09T17:00:00Z';
    const { out } = await now('--at', at, '--tz', 'UTC', '--cel', expr, portDir());
    expect(out.cel).toEqual({ expr, value: false });
  });

  it("'1 + 2' is the JSON number 3", async () => {
    const { code, out } = await now(...base, '--cel', '1 + 2', portDir());
    expect(code).toBe(0);
    expect(out.cel).toEqual({ expr: '1 + 2', value: 3 });
  });

  it("'trip.nights' (a CEL int) is a JSON number: 4", async () => {
    // 2026-12-10 to 2026-12-14 is 4 calendar days.
    const { out } = await now(...base, '--cel', 'trip.nights', portDir());
    expect(out.cel).toEqual({ expr: 'trip.nights', value: 4 });
  });

  it("'trip.name' (a string) is printed as JSON", async () => {
    const { out } = await now(...base, '--cel', 'trip.name', portDir());
    expect(out.cel).toEqual({ expr: 'trip.name', value: 'Port week' });
  });

  it("'now' (a timestamp) is describeTime's instant shape", async () => {
    const { out } = await now(...base, '--cel', 'now', portDir());
    expect(out.cel).toEqual({
      expr: 'now',
      value: { type: 'instant', wall: null, zone: null, instant: '2026-11-15T13:00:00.000Z' },
    });
  });

  it('the cel member comes with the rest of the now output', async () => {
    const { out } = await now(...base, '--cel', '1 + 2', portDir());
    expect(out.now).toBe('2026-11-15T13:00:00.000Z');
    expect(out.today).toBe('2026-11-15');
    expect(out.offset).toBe('-05:00');
    expect(out.trips?.[PORT_TRIP]).toEqual({
      start: '2026-12-10',
      end: '2026-12-14',
      state: 'upcoming',
    });
  });

  it('--trip picks one trip of several', async () => {
    const up = upcomingTrip();
    const dir = dataDir(demoFiles());
    const { code, out } = await now(...base, '--trip', up.id, '--cel', 'trip.id', dir);
    expect(code).toBe(0);
    expect(out.cel).toEqual({ expr: 'trip.id', value: up.id });
  });

  it('several trips and no --trip: exit 2', async () => {
    const dir = dataDir(demoFiles());
    const { code, out } = await now(...base, '--cel', 'trip.id', dir);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('an unknown --trip: exit 2', async () => {
    const { code, out } = await now(...base, '--trip', '2026-01-nowhere', '--cel', '1', portDir());
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('--cel without a target: exit 2', async () => {
    const { code, out } = await now(...base, '--cel', '1 + 2');
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('a syntax error: exit 1, ok false, errors[0].check cel', async () => {
    const { code, out } = await now(...base, '--cel', '1 +', portDir());
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.errors?.[0]?.check).toBe('cel');
    expect(typeof out.errors?.[0]?.message).toBe('string');
  });

  it('an unknown function: exit 1, errors[0].check cel', async () => {
    const { code, out } = await now(...base, '--cel', 'no_such_fn(1)', portDir());
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.errors?.[0]?.check).toBe('cel');
  });

  it('parses and checks, fails at evaluation (integer division by zero): exit 1, check cel (C8-14 SF6)', async () => {
    const { code, out } = await now(...base, '--cel', '1 / 0', portDir());
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.errors?.[0]?.check).toBe('cel');
    expect(typeof out.errors?.[0]?.message).toBe('string');
  });
});

describe("trip now --cel: the resolver's own host functions (C8-14 CR4; DESIGN §7)", () => {
  const base = ['--at', '2026-11-15T13:00:00Z', '--tz', 'America/New_York'];

  /** portDir's trip plus a lamp model, and `owned` holding a unit with `status`. */
  function ownedDir(status: string): string {
    return dataDir({
      'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} },
      'catalog/roles.json': {
        $schema: 'urn:trip:schema:roles',
        'example.lamp': { name: 'Lamp', tags: ['light'] },
        'example.stove': { name: 'Stove' },
      },
      'catalog/models.json': {
        $schema: 'urn:trip:schema:models',
        'example.lamp.small': { name: 'Small lamp', roles: ['example.lamp'] },
      },
      '~demo/owned.json': {
        $schema: 'urn:trip:schema:owned',
        'example.lamp.small#1': { model: 'example.lamp.small', status },
      },
      [`~demo/trips/${PORT_TRIP}.json`]: {
        $schema: 'urn:trip:schema:trips',
        [PORT_TRIP]: { name: 'Port week', start: '2026-12-10', end: '2026-12-14' },
      },
    });
  }

  it("owned('example.lamp') is true with an active unit of a lamp model", async () => {
    const expr = "owned('example.lamp')";
    const { code, out } = await now(...base, '--cel', expr, ownedDir('active'));
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out.cel).toEqual({ expr, value: true });
  });

  it("owned('example.lamp') is false when the only unit is not active", async () => {
    const expr = "owned('example.lamp')";
    const { code, out } = await now(...base, '--cel', expr, ownedDir('retired'));
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out.cel).toEqual({ expr, value: false });
  });

  it("owned of a role no unit fills is false; tagged reads the role's tags", async () => {
    const dir = ownedDir('active');
    const stove = await now(...base, '--cel', "owned('example.stove')", dir);
    expect(stove.code, JSON.stringify(stove.out)).toBe(0);
    expect(stove.out.cel?.value).toBe(false);
    const tagged = await now(...base, '--cel', "tagged('example.lamp', 'light')", dir);
    expect(tagged.code, JSON.stringify(tagged.out)).toBe(0);
    expect(tagged.out.cel?.value).toBe(true);
  });

  it('visit_count of an activity with no visits is 0', async () => {
    const expr = "visit_count('example-activity')";
    const { code, out } = await now(...base, '--cel', expr, ownedDir('active'));
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out.cel).toEqual({ expr, value: 0 });
  });
});

describe('trip now: usage errors exit 2, text output (C8-08, C8-13)', () => {
  it.each([
    ['a bad --at', ['--at', 'not-a-date']],
    ['--at with no value', ['--at']],
    ['a bad --tz', ['--tz', 'Not/AZone']],
    ['--tz with no value', ['--tz']],
    ['an unknown option', ['--nope']],
    ['a target that is neither demo nor a directory', [join(FIXTURES, 'no-such-dir')]],
  ])('%s', async (_label, args) => {
    const { code, out } = await now(...args);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('without --json: exit 0 and some text on stdout', async () => {
    const res = await run(['now', '--at', '2026-11-15T13:00:00Z', '--tz', 'Asia/Manila']);
    expect(res.code).toBe(0);
    expect(res.stdout.length).toBeGreaterThan(0);
  });

  it('without --json, a usage error still exits 2', async () => {
    const res = await run(['now', '--tz', 'Not/AZone']);
    expect(res.code).toBe(2);
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});
