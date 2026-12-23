/**
 * Check-ins, the pure half (chunk 45, plan C25a, spec S1; DESIGN-v25 §16.2, §5.1, §5.4, §15.5;
 * residue R7-03). Geometry, candidates, duration and time match per kind, the trip-day, the
 * detection reducer and the visit / "don't ask" intents. Every input is built here by hand:
 * user `~demo`, trip `2026-11-demo-trip` (11-06..11-12) at a synthetic harbor in
 * America/New_York, synthetic coordinates near (10, 20).
 *
 * Contract this file pins where the spec leaves a signature open (see the chunk report):
 * - a candidate's `at` / `end` are time-literal strings; a wall-clock one is read in
 *   `candidate.zone ?? deviceZone` (`checkinCandidates` fills `zone` through the zone chain).
 * - `window` is `{from?, to?}` of time literals, a date-only `to` inclusive (to that day's end);
 *   `hours` is `"HH:MM-HH:MM"`, a daily span read in `candidate.zone ?? deviceZone`.
 * - `duration`: `end − at`; else the `hours` span when it parses (it wins over `window`); else
 *   the `window` span; else 0. An unparseable `hours` is ignored (no narrowing, no span).
 * - `detect(state, fix, ctx)`: `initialDetectState()` is the empty state; `fix` is
 *   `{lat, lon, acc_m, atMs}`; `ctx` is `{candidates, settingsFor(candidate) → resolved settings
 *   flat by key, nowMs, deviceZone, user, visits: visit records[], snoozes: {activity: untilMs},
 *   dontAsk: activity ids[]}`.
 * - intents are `{target: {collection, key}, field, op, value?}` (core's `ImportOpIntent`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkinCandidates,
  detect,
  distanceM,
  dontAskIntent,
  duration,
  initialDetectState,
  timeMatch,
  tripDay,
  visitIntents,
  visitedOnTripDay,
} from './checkin.js';
import type { CheckinCandidate, DetectContext, DetectState, Fix } from './checkin.js';
import { foldOps, load, memorySource, nextUlid, tripEvaluator } from './index.js';
import type { FoldState, LoadOk, TimeContext } from './index.js';

type Obj = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): unknown =>
  JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as unknown;

const USER = '~demo';
const OTHER_USER = '~demo-other';
const TRIP = '2026-11-demo-trip';
const NY = 'America/New_York';
const TOKYO = 'Asia/Tokyo';
const H = 3_600_000;
const MIN = 60_000;
/** 2026-11-07 10:00 in New York (EST, UTC-5): inside the trip. */
const T = Date.UTC(2026, 10, 7, 15, 0);

// ---------- geometry ----------

describe('distanceM: haversine, metres', () => {
  it('is 0 for the same point', () => {
    expect(distanceM({ lat: 10, lon: 20 }, { lat: 10, lon: 20 })).toBe(0);
  });

  it('one degree of longitude on the equator is ~111.195 km', () => {
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeGreaterThan(111_000);
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeLessThan(111_400);
  });

  it('one degree of latitude along a meridian is ~111.195 km', () => {
    const d = distanceM({ lat: 10, lon: 20 }, { lat: 11, lon: 20 });
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('antipodes on the equator are half the circumference (~20,015 km)', () => {
    const d = distanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
    expect(d).toBeGreaterThan(20_000_000);
    expect(d).toBeLessThan(20_030_000);
  });

  it('a degree of longitude at 60° latitude is about half the equator one', () => {
    const d = distanceM({ lat: 60, lon: 0 }, { lat: 60, lon: 1 });
    expect(d).toBeGreaterThan(55_400);
    expect(d).toBeLessThan(55_700);
  });

  it('is symmetric', () => {
    const a = { lat: 10.0004, lon: 20.0003 };
    const b = { lat: 9.9991, lon: 19.998 };
    expect(distanceM(a, b)).toBeCloseTo(distanceM(b, a), 9);
  });
});

// ---------- candidates ----------

const GEO_PIER = { lat: 10, lon: 20, radius_m: 150 };
const GEO_MUSEUM = { lat: 10.01, lon: 20, radius_m: 100 };
const GEO_CONCERT = { lat: 10.02, lon: 20, radius_m: 200 };
const GEO_CAFE = { lat: 10.03, lon: 20, radius_m: 80 };
const GEO_PARK = { lat: 10.04, lon: 20, radius_m: 300 };

async function demoLoad(): Promise<LoadOk> {
  const catalog = {
    'locations.json': {
      $schema: 'urn:trip:schema:locations',
      harbor: { name: 'Harbor', kind: 'city', country: 'US', tz: NY },
    },
    'activities.json': {
      $schema: 'urn:trip:schema:activities',
      'demo.pier': { name: 'Pier', geo: GEO_PIER },
      'demo.tower': { name: 'Tower' },
      'demo.museum': { name: 'Museum', geo: GEO_MUSEUM },
      'demo.cafe': { name: 'Cafe', geo: GEO_CAFE },
      'demo.park': { name: 'Park', geo: GEO_PARK },
    },
  };
  const trip = {
    name: 'Demo trip',
    start: '2026-11-06',
    end: '2026-11-12',
    legs: [{ location: 'harbor', from: '2026-11-06', to: '2026-11-12' }],
    optional_activities: ['demo.pier', { activity: 'demo.tower' }],
  };
  const calendar = {
    $schema: 'urn:trip:schema:calendar',
    'evt-concert': {
      name: 'Concert',
      activity: 'demo.museum',
      at: '2026-11-08T19:00',
      end: '2026-11-08T21:00',
      geo: GEO_CONCERT,
    },
    'evt-coffee': { name: 'Coffee', activity: 'demo.cafe', at: '2026-11-07T09:00' },
    'evt-lunch': { name: 'Lunch', at: '2026-11-07T12:00' },
    'evt-later': { name: 'Later', activity: 'demo.park', at: '2026-12-01T10:00' },
  };
  const res = await load({
    builtin: readJson('defaults/manifest.json'),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      {
        root: `/${USER}`,
        source: memorySource({
          [`trips/${TRIP}.json`]: { $schema: 'urn:trip:schema:trips', [TRIP]: trip },
          'calendar/2026.json': calendar,
        }),
      },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

const brief = (cs: readonly CheckinCandidate[]): Obj[] =>
  cs
    .map((c) => ({ activity: c.activity, trip: c.trip, kind: c.kind, geo: c.geo }))
    .sort((a, b) => (a.activity < b.activity ? -1 : 1));

describe('checkinCandidates, scope trip', () => {
  it("an active trip: its Optional Activities with geo, its Scheduled ones in range with their own geo or their Activity's", async () => {
    const got = brief(
      checkinCandidates(await demoLoad(), { scope: 'trip', nowMs: T, deviceZone: NY }),
    );
    expect(got).toEqual([
      { activity: 'demo.cafe', trip: TRIP, kind: 'scheduled', geo: GEO_CAFE },
      { activity: 'demo.museum', trip: TRIP, kind: 'scheduled', geo: GEO_CONCERT },
      { activity: 'demo.pier', trip: TRIP, kind: 'optional', geo: GEO_PIER },
    ]);
  });

  it("a Scheduled Activity's own geo wins over its Activity's", async () => {
    const got = checkinCandidates(await demoLoad(), { scope: 'trip', nowMs: T, deviceZone: NY });
    const museum = got.find((c) => c.activity === 'demo.museum');
    expect(museum?.geo).toEqual(GEO_CONCERT);
    expect(museum?.geo).not.toEqual(GEO_MUSEUM);
  });

  it('an Optional Activity with no geo is dropped (demo.tower), and so is a Scheduled entry with none (evt-lunch)', async () => {
    const got = checkinCandidates(await demoLoad(), { scope: 'trip', nowMs: T, deviceZone: NY });
    expect(got.map((c) => c.activity)).not.toContain('demo.tower');
    expect(got.every((c) => typeof c.geo.lat === 'number' && typeof c.geo.lon === 'number')).toBe(
      true,
    );
    expect(got).toHaveLength(3);
  });

  it('a Scheduled entry outside the trip range is not a candidate (evt-later, demo.park)', async () => {
    const got = checkinCandidates(await demoLoad(), { scope: 'trip', nowMs: T, deviceZone: NY });
    expect(got.map((c) => c.activity)).not.toContain('demo.park');
  });

  it('no trip active (after the end): no candidates', async () => {
    const nowMs = Date.UTC(2026, 10, 20, 15, 0);
    expect(checkinCandidates(await demoLoad(), { scope: 'trip', nowMs, deviceZone: NY })).toEqual(
      [],
    );
  });

  it('no trip active (before the start): no candidates', async () => {
    const nowMs = Date.UTC(2026, 10, 5, 15, 0);
    expect(checkinCandidates(await demoLoad(), { scope: 'trip', nowMs, deviceZone: NY })).toEqual(
      [],
    );
  });

  it("active is judged by the device zone's local date: 11-13 03:00Z is 11-12 in New York (active), 11-13 in UTC (not)", async () => {
    const l = await demoLoad();
    const nowMs = Date.UTC(2026, 10, 13, 3, 0);
    expect(checkinCandidates(l, { scope: 'trip', nowMs, deviceZone: NY })).toHaveLength(3);
    expect(checkinCandidates(l, { scope: 'trip', nowMs, deviceZone: 'UTC' })).toEqual([]);
  });

  it('the start day is active from its local midnight: 11-06 05:00Z is 00:00 in New York', async () => {
    const l = await demoLoad();
    expect(
      checkinCandidates(l, { scope: 'trip', nowMs: Date.UTC(2026, 10, 6, 5, 0), deviceZone: NY }),
    ).toHaveLength(3);
    expect(
      checkinCandidates(l, { scope: 'trip', nowMs: Date.UTC(2026, 10, 6, 4, 59), deviceZone: NY }),
    ).toEqual([]);
  });

  it("a Scheduled candidate's wall-clock at is read in its trip's zone (09:00 New York = 14:00Z), not the device's", async () => {
    const got = checkinCandidates(await demoLoad(), {
      scope: 'trip',
      nowMs: T,
      deviceZone: 'UTC',
    });
    // 11-07 is inside the trip in either zone, so the trip is active with the device in UTC.
    const coffee = got.find((c) => c.activity === 'demo.cafe');
    expect(coffee).toBeDefined();
    if (coffee === undefined) return;
    const win = { beforeH: 1, afterH: 1 };
    expect(timeMatch(coffee, Date.UTC(2026, 10, 7, 14, 0), win, 'UTC')).toBe(true);
    expect(timeMatch(coffee, Date.UTC(2026, 10, 7, 15, 0), win, 'UTC')).toBe(true);
    expect(timeMatch(coffee, Date.UTC(2026, 10, 7, 15, 1), win, 'UTC')).toBe(false);
    expect(timeMatch(coffee, Date.UTC(2026, 10, 7, 9, 0), win, 'UTC')).toBe(false);
  });
});

describe('checkinCandidates: Optional Activities come from the preset-merged trip (COR-2)', () => {
  const GEO_LIGHTHOUSE = { lat: 10.05, lon: 20, radius_m: 120 };

  async function presetLoad(): Promise<LoadOk> {
    const res = await load({
      builtin: readJson('defaults/manifest.json'),
      mounts: [
        {
          root: '/catalog',
          source: memorySource({
            'locations.json': {
              $schema: 'urn:trip:schema:locations',
              harbor: { name: 'Harbor', kind: 'city', country: 'US', tz: NY },
            },
            'activities.json': {
              $schema: 'urn:trip:schema:activities',
              'demo.pier': { name: 'Pier', geo: GEO_PIER },
              'demo.lighthouse': { name: 'Lighthouse', geo: GEO_LIGHTHOUSE },
            },
            'presets.json': {
              $schema: 'urn:trip:schema:presets',
              'harbor-sights': { optional_activities: ['demo.lighthouse'] },
            },
          }),
        },
        {
          root: `/${USER}`,
          source: memorySource({
            [`trips/${TRIP}.json`]: {
              $schema: 'urn:trip:schema:trips',
              [TRIP]: {
                name: 'Demo trip',
                start: '2026-11-06',
                end: '2026-11-12',
                legs: [{ location: 'harbor', from: '2026-11-06', to: '2026-11-12' }],
                presets: ['harbor-sights'],
                'optional_activities+': ['demo.pier'],
              },
            },
          }),
        },
      ],
    });
    if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
    return res;
  }

  it("a preset-added Optional Activity is a candidate, beside the trip's own", async () => {
    const got = brief(
      checkinCandidates(await presetLoad(), { scope: 'trip', nowMs: T, deviceZone: NY }),
    );
    expect(got).toEqual([
      { activity: 'demo.lighthouse', trip: TRIP, kind: 'optional', geo: GEO_LIGHTHOUSE },
      { activity: 'demo.pier', trip: TRIP, kind: 'optional', geo: GEO_PIER },
    ]);
  });
});

describe('checkinCandidates, scope catalog', () => {
  it('every catalog Activity with geo, deduplicated by activity, the trip-scoped entry kept', async () => {
    const got = brief(
      checkinCandidates(await demoLoad(), { scope: 'catalog', nowMs: T, deviceZone: NY }),
    );
    expect(got).toEqual([
      { activity: 'demo.cafe', trip: TRIP, kind: 'scheduled', geo: GEO_CAFE },
      { activity: 'demo.museum', trip: TRIP, kind: 'scheduled', geo: GEO_CONCERT },
      { activity: 'demo.park', trip: undefined, kind: 'catalog', geo: GEO_PARK },
      { activity: 'demo.pier', trip: TRIP, kind: 'optional', geo: GEO_PIER },
    ]);
  });

  it('no trip active: every catalog Activity with geo, kind catalog, no trip', async () => {
    const nowMs = Date.UTC(2026, 10, 20, 15, 0);
    const got = brief(
      checkinCandidates(await demoLoad(), { scope: 'catalog', nowMs, deviceZone: NY }),
    );
    expect(got).toEqual([
      { activity: 'demo.cafe', trip: undefined, kind: 'catalog', geo: GEO_CAFE },
      { activity: 'demo.museum', trip: undefined, kind: 'catalog', geo: GEO_MUSEUM },
      { activity: 'demo.park', trip: undefined, kind: 'catalog', geo: GEO_PARK },
      { activity: 'demo.pier', trip: undefined, kind: 'catalog', geo: GEO_PIER },
    ]);
  });
});

// ---------- duration and time match, per kind (R7-03) ----------

const cand = (over: Partial<CheckinCandidate> & Obj = {}): CheckinCandidate => ({
  activity: 'demo.pier',
  trip: TRIP,
  kind: 'optional',
  geo: GEO_PIER,
  ...over,
});

const SCHEDULED = cand({
  kind: 'scheduled',
  at: '2026-11-08T19:00:00Z',
  end: '2026-11-08T21:00:00Z',
});
const DATED_ACTIVITY = cand({ at: '2026-11-08T12:00:00Z' });
const UNDATED = cand();
const WINDOWED = cand({ window: { from: '2026-11-06', to: '2026-11-08' } });
const HOURS = cand({ hours: '09:00-17:00' });
const BOTH = cand({ window: { from: '2026-11-06', to: '2026-11-08' }, hours: '09:00-17:00' });
const BAD_HOURS = cand({ hours: 'by appointment' });

describe('duration (R7-03)', () => {
  it('a Scheduled Activity with end: end − at', () => {
    expect(duration(SCHEDULED)).toBe(2 * H);
  });

  it('an Activity with at and no end: 0', () => {
    expect(duration(DATED_ACTIVITY)).toBe(0);
  });

  it('an undated Activity with nothing: 0', () => {
    expect(duration(UNDATED)).toBe(0);
  });

  it('an undated Activity with a window of dates: its span, the to date inclusive (3 days)', () => {
    expect(duration(WINDOWED)).toBe(72 * H);
  });

  it('a window of instants: to − from', () => {
    expect(
      duration(cand({ window: { from: '2026-11-07T10:00:00Z', to: '2026-11-07T13:30:00Z' } })),
    ).toBe(3.5 * H);
  });

  it('an undated Activity with hours: the daily span (8 h)', () => {
    expect(duration(HOURS)).toBe(8 * H);
  });

  it('both hours and window: the hours span wins', () => {
    expect(duration(BOTH)).toBe(8 * H);
  });

  it('an unparseable hours with no window: 0', () => {
    expect(duration(BAD_HOURS)).toBe(0);
  });

  it('a Scheduled end wins over hours and window', () => {
    expect(duration({ ...SCHEDULED, hours: '09:00-17:00', window: { from: '2026-11-06' } })).toBe(
      2 * H,
    );
  });
});

describe('timeMatch (R7-03)', () => {
  const W = { beforeH: 1, afterH: 1 };

  it('Scheduled with end: [at − before, end + after], both edges inclusive', () => {
    const at = Date.UTC(2026, 10, 8, 19, 0);
    expect(timeMatch(SCHEDULED, at - H - 1, W, NY)).toBe(false);
    expect(timeMatch(SCHEDULED, at - H, W, NY)).toBe(true);
    expect(timeMatch(SCHEDULED, at + H, W, NY)).toBe(true);
    expect(timeMatch(SCHEDULED, at + 3 * H, W, NY)).toBe(true);
    expect(timeMatch(SCHEDULED, at + 3 * H + 1, W, NY)).toBe(false);
  });

  it('a dated Activity with no end (duration 0): [at − before, at + after]', () => {
    const at = Date.UTC(2026, 10, 8, 12, 0);
    expect(timeMatch(DATED_ACTIVITY, at - H - 1, W, NY)).toBe(false);
    expect(timeMatch(DATED_ACTIVITY, at - H, W, NY)).toBe(true);
    expect(timeMatch(DATED_ACTIVITY, at + H, W, NY)).toBe(true);
    expect(timeMatch(DATED_ACTIVITY, at + H + MIN, W, NY)).toBe(false);
  });

  it('before and after come from the settings passed', () => {
    const at = Date.UTC(2026, 10, 8, 12, 0);
    const wide = { beforeH: 3, afterH: 0 };
    expect(timeMatch(DATED_ACTIVITY, at - 3 * H, wide, NY)).toBe(true);
    expect(timeMatch(DATED_ACTIVITY, at + MIN, wide, NY)).toBe(false);
  });

  it('a wall-clock at with no zone on the candidate is read in the device zone', () => {
    const c = cand({ at: '2026-11-08T12:00' });
    expect(timeMatch(c, Date.UTC(2026, 10, 8, 17, 0), W, NY)).toBe(true);
    expect(timeMatch(c, Date.UTC(2026, 10, 8, 12, 0), W, NY)).toBe(false);
  });

  it('a wall-clock at is read in the candidate zone when it carries one', () => {
    const c = cand({ at: '2026-11-08T12:00', zone: TOKYO });
    expect(timeMatch(c, Date.UTC(2026, 10, 8, 3, 0), W, NY)).toBe(true);
    expect(timeMatch(c, Date.UTC(2026, 10, 8, 17, 0), W, NY)).toBe(false);
  });

  it('undated with nothing to narrow it: matches any time', () => {
    for (const t of [0, T, Date.UTC(2030, 0, 1, 3, 0)])
      expect(timeMatch(UNDATED, t, W, NY)).toBe(true);
  });

  it('undated with a window of dates: inside the dates (device-local), the to date inclusive', () => {
    expect(timeMatch(WINDOWED, Date.UTC(2026, 10, 6, 5, 0), W, NY)).toBe(true); // 11-06 00:00 NY
    expect(timeMatch(WINDOWED, Date.UTC(2026, 10, 6, 4, 59), W, NY)).toBe(false); // 11-05 23:59 NY
    expect(timeMatch(WINDOWED, Date.UTC(2026, 10, 9, 4, 30), W, NY)).toBe(true); // 11-08 23:30 NY
    expect(timeMatch(WINDOWED, Date.UTC(2026, 10, 9, 5, 30), W, NY)).toBe(false); // 11-09 00:30 NY
  });

  it('undated with hours: inside the daily span (device-local), on any day', () => {
    expect(timeMatch(HOURS, Date.UTC(2026, 10, 7, 15, 0), W, NY)).toBe(true); // 10:00 NY
    expect(timeMatch(HOURS, Date.UTC(2030, 2, 1, 21, 59), W, NY)).toBe(true); // 16:59 EST
    expect(timeMatch(HOURS, Date.UTC(2026, 10, 7, 13, 59), W, NY)).toBe(false); // 08:59 NY
    expect(timeMatch(HOURS, Date.UTC(2026, 10, 7, 22, 1), W, NY)).toBe(false); // 17:01 NY
  });

  it('undated with both: inside the window and inside the hours', () => {
    expect(timeMatch(BOTH, Date.UTC(2026, 10, 7, 15, 0), W, NY)).toBe(true); // 11-07 10:00
    expect(timeMatch(BOTH, Date.UTC(2026, 10, 8, 1, 0), W, NY)).toBe(false); // 11-07 20:00
    expect(timeMatch(BOTH, Date.UTC(2026, 10, 10, 15, 0), W, NY)).toBe(false); // 11-10 10:00
  });

  it('an unparseable hours does not narrow', () => {
    expect(timeMatch(BAD_HOURS, Date.UTC(2026, 10, 7, 8, 0), W, NY)).toBe(true); // 03:00 NY
  });
});

// ---------- trip-day ----------

describe("tripDay: the local date in the device's zone", () => {
  it('around midnight in New York', () => {
    expect(tripDay(Date.UTC(2026, 10, 7, 4, 59), NY)).toBe('2026-11-06');
    expect(tripDay(Date.UTC(2026, 10, 7, 5, 0), NY)).toBe('2026-11-07');
  });

  it('around midnight in Tokyo', () => {
    expect(tripDay(Date.UTC(2026, 10, 6, 14, 59), TOKYO)).toBe('2026-11-06');
    expect(tripDay(Date.UTC(2026, 10, 6, 15, 0), TOKYO)).toBe('2026-11-07');
  });

  it('one instant is a different day in different zones', () => {
    const at = Date.UTC(2026, 10, 7, 2, 0);
    expect(tripDay(at, NY)).toBe('2026-11-06');
    expect(tripDay(at, 'UTC')).toBe('2026-11-07');
    expect(tripDay(at, TOKYO)).toBe('2026-11-07');
  });
});

describe('visitedOnTripDay', () => {
  // 2026-11-06 23:30 in New York = 2026-11-07 04:30Z.
  const visits = [
    { activity: 'demo.pier', user: USER, at: '2026-11-06T23:30:00-05:00', source: 'manual' },
  ];

  it('a visit counts on its device-zone local date', () => {
    expect(visitedOnTripDay(visits, 'demo.pier', USER, '2026-11-06', NY)).toBe(true);
    expect(visitedOnTripDay(visits, 'demo.pier', USER, '2026-11-07', NY)).toBe(false);
  });

  it('the same visit is the next day when the device reports UTC (crossing zones)', () => {
    expect(visitedOnTripDay(visits, 'demo.pier', USER, '2026-11-07', 'UTC')).toBe(true);
    expect(visitedOnTripDay(visits, 'demo.pier', USER, '2026-11-06', 'UTC')).toBe(false);
  });

  it("another user's visit, or another activity's, does not count", () => {
    expect(visitedOnTripDay(visits, 'demo.pier', OTHER_USER, '2026-11-06', NY)).toBe(false);
    expect(visitedOnTripDay(visits, 'demo.museum', USER, '2026-11-06', NY)).toBe(false);
  });

  it('no visits: false', () => {
    expect(visitedOnTripDay([], 'demo.pier', USER, '2026-11-06', NY)).toBe(false);
  });
});

// ---------- detection ----------

const SETTINGS: Readonly<Obj> = {
  'checkin.prompts': true,
  'checkin.dwell_min': 5,
  'checkin.min_fixes': 3,
  'checkin.max_accuracy_m': 100,
  'checkin.dated_before_h': 1,
  'checkin.dated_after_h': 1,
};
/** Any single matching fix is due: no dwell, one fix. */
const INSTANT: Readonly<Obj> = { ...SETTINGS, 'checkin.dwell_min': 0, 'checkin.min_fixes': 1 };

const PIER = cand({ activity: 'demo.pier', geo: { lat: 10, lon: 20, radius_m: 150 } });
/** ~55 m north of the pier: the two overlap. */
const QUAY = cand({ activity: 'demo.quay', geo: { lat: 10.0005, lon: 20, radius_m: 150 } });

const IN = { lat: 10.0001, lon: 20 };
const OUT = { lat: 10.01, lon: 20 };

const fixAt = (m: number, where: { lat: number; lon: number } = IN, acc_m = 10): Fix => ({
  ...where,
  acc_m,
  atMs: T + m * MIN,
});

function ctxFor(fix: Fix, over: Partial<DetectContext> = {}): DetectContext {
  return {
    candidates: [PIER],
    settingsFor: () => SETTINGS,
    nowMs: fix.atMs,
    deviceZone: NY,
    user: USER,
    visits: [],
    snoozes: {},
    dontAsk: [],
    ...over,
  };
}

/** Runs the fixes through the reducer from the empty state; the prompted activity per fix. */
function route(fixes: readonly Fix[], over: Partial<DetectContext> = {}): (string | null)[] {
  let state: DetectState = initialDetectState();
  return fixes.map((fix) => {
    const out = detect(state, fix, ctxFor(fix, over));
    state = out.state;
    return out.prompt?.activity ?? null;
  });
}

const dueOnce = (fix: Fix, over: Partial<DetectContext> = {}): string | null =>
  route([fix], { settingsFor: () => INSTANT, ...over })[0] ?? null;

describe('detect: dwell needs both minutes and fixes', () => {
  it('3 fixes spanning 5 minutes: due at the third', () => {
    expect(route([fixAt(0), fixAt(1), fixAt(5)])).toEqual([null, null, 'demo.pier']);
  });

  it('enough minutes, too few fixes: not due', () => {
    expect(route([fixAt(0), fixAt(5)])).toEqual([null, null]);
  });

  it('enough fixes, too few minutes: not due until the span reaches 5', () => {
    expect(route([fixAt(0), fixAt(1), fixAt(2), fixAt(3), fixAt(4), fixAt(5)])).toEqual([
      null,
      null,
      null,
      null,
      null,
      'demo.pier',
    ]);
  });

  it('the span counts from the first fix of the run, exactly dwell_min is enough', () => {
    expect(route([fixAt(0), fixAt(2.5), fixAt(4.99)])).toEqual([null, null, null]);
    expect(route([fixAt(0), fixAt(2.5), fixAt(5)])).toEqual([null, null, 'demo.pier']);
  });
});

describe('detect: a miss resets the run', () => {
  it('a fix outside the radius ends the run; the next run counts from its own first fix', () => {
    const got = route([fixAt(0), fixAt(1), fixAt(2, OUT), fixAt(3), fixAt(4), fixAt(7), fixAt(8)]);
    expect(got).toEqual([null, null, null, null, null, null, 'demo.pier']);
  });

  it('an inaccurate fix inside the radius is a miss too, and resets the run', () => {
    const got = route([fixAt(0), fixAt(1), fixAt(2, IN, 500), fixAt(3), fixAt(4), fixAt(7)]);
    expect(got).toEqual([null, null, null, null, null, null]);
  });
});

describe('detect: place match at the radius edge and the accuracy rule', () => {
  it('distance exactly radius_m matches; just inside the edge from outside does not', () => {
    const p = { lat: 10.001, lon: 20.001 };
    const d = distanceM({ lat: 10, lon: 20 }, p);
    const atEdge = cand({ geo: { lat: 10, lon: 20, radius_m: d } });
    const short = cand({ geo: { lat: 10, lon: 20, radius_m: d - 0.5 } });
    expect(dueOnce(fixAt(0, p), { candidates: [atEdge] })).toBe('demo.pier');
    expect(dueOnce(fixAt(0, p), { candidates: [short] })).toBeNull();
  });

  it('radius 150 > max_accuracy_m 100: accuracy up to 150 m matches, 151 m does not', () => {
    expect(dueOnce(fixAt(0, IN, 150))).toBe('demo.pier');
    expect(dueOnce(fixAt(0, IN, 151))).toBeNull();
  });

  it('radius 50 < max_accuracy_m 100: accuracy up to 100 m matches, 101 m does not', () => {
    const small = cand({ geo: { lat: 10, lon: 20, radius_m: 50 } });
    expect(dueOnce(fixAt(0, IN, 100), { candidates: [small] })).toBe('demo.pier');
    expect(dueOnce(fixAt(0, IN, 101), { candidates: [small] })).toBeNull();
  });

  it('max_accuracy_m comes from the settings', () => {
    const small = cand({ geo: { lat: 10, lon: 20, radius_m: 50 } });
    const loose = { ...INSTANT, 'checkin.max_accuracy_m': 300 };
    expect(dueOnce(fixAt(0, IN, 300), { candidates: [small], settingsFor: () => loose })).toBe(
      'demo.pier',
    );
  });
});

describe('detect: once per run', () => {
  it('a candidate prompted in a run is not prompted again in that run', () => {
    expect(route([fixAt(0), fixAt(1), fixAt(5), fixAt(6), fixAt(7), fixAt(20)])).toEqual([
      null,
      null,
      'demo.pier',
      null,
      null,
      null,
    ]);
  });

  it('after leaving and returning (a new run), it can be prompted again', () => {
    const got = route([fixAt(0), fixAt(1), fixAt(5), fixAt(6, OUT), fixAt(7), fixAt(8), fixAt(12)]);
    expect(got).toEqual([null, null, 'demo.pier', null, null, null, 'demo.pier']);
  });
});

describe('detect: the nearest due candidate wins, one prompt at a time', () => {
  it('both due: the nearer one (quay, ~11 m) over the farther (pier, ~44 m)', () => {
    const near = { lat: 10.0004, lon: 20 };
    expect(dueOnce(fixAt(0, near), { candidates: [PIER, QUAY] })).toBe('demo.quay');
    expect(dueOnce(fixAt(0, near), { candidates: [QUAY, PIER] })).toBe('demo.quay');
  });

  it('both due, nearer the pier: the pier', () => {
    expect(dueOnce(fixAt(0, IN), { candidates: [PIER, QUAY] })).toBe('demo.pier');
  });

  it('a nearer candidate that is suppressed is not due: the farther due one is prompted', () => {
    const near = { lat: 10.0004, lon: 20 };
    expect(dueOnce(fixAt(0, near), { candidates: [PIER, QUAY], dontAsk: ['demo.quay'] })).toBe(
      'demo.pier',
    );
  });

  it('the prompt is the candidate itself', () => {
    const fix = fixAt(0);
    const out = detect(initialDetectState(), fix, ctxFor(fix, { settingsFor: () => INSTANT }));
    expect(out.prompt).toEqual(PIER);
  });
});

describe('detect: suppression', () => {
  const visit = (user: string, at: string): Obj => ({
    activity: 'demo.pier',
    user,
    at,
    source: 'manual',
  });

  it('visited this trip-day by this user: not prompted', () => {
    const visits = [visit(USER, '2026-11-07T08:00:00-05:00')];
    expect(dueOnce(fixAt(0), { visits })).toBeNull();
  });

  it("another user's visit this trip-day does not suppress", () => {
    const visits = [visit(OTHER_USER, '2026-11-07T08:00:00-05:00')];
    expect(dueOnce(fixAt(0), { visits })).toBe('demo.pier');
  });

  it('a visit on the previous trip-day does not suppress, even one 10 h ago across midnight', () => {
    // 2026-11-06 23:30 New York: the previous local day for a 10:00 fix on 11-07.
    expect(dueOnce(fixAt(0), { visits: [visit(USER, '2026-11-06T23:30:00-05:00')] })).toBe(
      'demo.pier',
    );
  });

  it('the trip-day follows the device zone: the same visit suppresses with the device in UTC', () => {
    // 2026-11-07T04:30Z is 11-07 in UTC, and the fix (15:00Z) is 11-07 in UTC too.
    expect(
      dueOnce(fixAt(0), { visits: [visit(USER, '2026-11-06T23:30:00-05:00')], deviceZone: 'UTC' }),
    ).toBeNull();
  });

  it('snoozed until after now: not prompted', () => {
    expect(dueOnce(fixAt(0), { snoozes: { 'demo.pier': T + 1 } })).toBeNull();
  });

  it('a snooze that has run out (until now or before) does not suppress', () => {
    expect(dueOnce(fixAt(0), { snoozes: { 'demo.pier': T } })).toBe('demo.pier');
    expect(dueOnce(fixAt(0), { snoozes: { 'demo.pier': T - H } })).toBe('demo.pier');
  });

  it("another place's snooze does not suppress", () => {
    expect(dueOnce(fixAt(0), { snoozes: { 'demo.quay': T + H } })).toBe('demo.pier');
  });

  it('"don\'t ask" set for it: not prompted; set for another place: prompted', () => {
    expect(dueOnce(fixAt(0), { dontAsk: ['demo.pier'] })).toBeNull();
    expect(dueOnce(fixAt(0), { dontAsk: ['demo.quay'] })).toBe('demo.pier');
  });

  it('prompts off: not prompted', () => {
    const off = { ...INSTANT, 'checkin.prompts': false };
    expect(dueOnce(fixAt(0), { settingsFor: () => off })).toBeNull();
  });

  it('settings resolve per candidate (trip context rule): prompts off for the pier only', () => {
    const near = { lat: 10.0002, lon: 20 }; // nearer the pier (~22 m) than the quay (~33 m)
    const settingsFor = (c: CheckinCandidate): Readonly<Obj> =>
      c.activity === 'demo.pier' ? { ...INSTANT, 'checkin.prompts': false } : INSTANT;
    expect(dueOnce(fixAt(0, near), { candidates: [PIER, QUAY], settingsFor })).toBe('demo.quay');
  });

  it('a dated candidate outside its time match is not prompted after a full dwell', () => {
    const later = cand({ at: new Date(T + 5 * H).toISOString() });
    expect(route([fixAt(0), fixAt(1), fixAt(5)], { candidates: [later] })).toEqual([
      null,
      null,
      null,
    ]);
    const now = cand({ at: new Date(T + 30 * MIN).toISOString() });
    expect(route([fixAt(0), fixAt(1), fixAt(5)], { candidates: [now] })).toEqual([
      null,
      null,
      'demo.pier',
    ]);
  });
});

describe('detect is pure', () => {
  it('never mutates its input state or context', () => {
    let state = initialDetectState();
    for (const m of [0, 1]) state = detect(state, fixAt(m), ctxFor(fixAt(m))).state;
    const before = structuredClone(state);
    const ctx = ctxFor(fixAt(5));
    const ctxBefore = structuredClone({ ...ctx, settingsFor: undefined });
    deepFreeze(state);
    const out = detect(state, fixAt(5), ctx);
    expect(state).toEqual(before);
    expect({ ...ctx, settingsFor: undefined }).toEqual(ctxBefore);
    expect(out.prompt?.activity).toBe('demo.pier');
  });

  it('the same state and fix give the same answer', () => {
    let state = initialDetectState();
    for (const m of [0, 1]) state = detect(state, fixAt(m), ctxFor(fixAt(m))).state;
    const a = detect(state, fixAt(5), ctxFor(fixAt(5)));
    const b = detect(state, fixAt(5), ctxFor(fixAt(5)));
    expect(a.prompt).toEqual(b.prompt);
    expect(a.state).toEqual(b.state);
  });
});

function deepFreeze<V>(value: V): V {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

// ---------- intents ----------

const VISIT_AT = '2026-11-07T10:05:00-05:00';
const VISIT_ID = nextUlid(null, Date.parse(VISIT_AT));
const FULL_VISIT = {
  id: VISIT_ID,
  activity: 'demo.pier',
  user: USER,
  at: VISIT_AT,
  trip: TRIP,
  source: 'geo-prompt',
  fix: { lat: 10.0001, lon: 20, acc_m: 12 },
  enjoyment: 4,
  note: 'demo note',
};

const byField = (list: readonly Obj[]): Obj[] =>
  [...list].sort((a, b) => (String(a['field']) < String(b['field']) ? -1 : 1));

describe('visitIntents', () => {
  it('one set intent per present field, all on the same ULID key, no intent for the id', () => {
    const got = byField(visitIntents(FULL_VISIT) as unknown as Obj[]);
    const want = byField(
      ['activity', 'user', 'at', 'trip', 'source', 'fix', 'enjoyment', 'note'].map((field) => ({
        target: { collection: 'visits', key: { id: VISIT_ID } },
        field,
        op: 'set',
        value: (FULL_VISIT as Obj)[field],
      })),
    );
    expect(got).toEqual(want);
  });

  it('absent optional fields get no intent', () => {
    const got = visitIntents({
      id: VISIT_ID,
      activity: 'demo.pier',
      user: USER,
      at: VISIT_AT,
      source: 'manual',
    }) as unknown as Obj[];
    expect(got.map((i) => i['field']).sort()).toEqual(['activity', 'at', 'source', 'user']);
  });
});

describe('dontAskIntent', () => {
  it('on: a set of dont_ask true at state/checkin {user, activity}', () => {
    expect(dontAskIntent(USER, 'demo.pier', true)).toEqual({
      target: { collection: 'state/checkin', key: { user: USER, activity: 'demo.pier' } },
      field: 'dont_ask',
      op: 'set',
      value: true,
    });
  });

  it('off ("Ask again"): an unset, with no value', () => {
    const got = dontAskIntent(USER, 'demo.pier', false) as unknown as Obj;
    expect(got).toEqual({
      target: { collection: 'state/checkin', key: { user: USER, activity: 'demo.pier' } },
      field: 'dont_ask',
      op: 'unset',
    });
    expect(Object.hasOwn(got, 'value')).toBe(false);
  });
});

// ---------- the visit fold round trip ----------

const DEV = '01J0000000000000000000000A';

/** Stamps intents by hand into ops from DEV, as the outbox does (ids and HLCs ascending). */
function stamp(intents: readonly Obj[], ms: number): Obj[] {
  let last: string | null = null;
  return intents.map((intent, i) => {
    last = nextUlid(last, ms);
    return {
      v: 1,
      id: last,
      dev: DEV,
      actor: USER,
      hlc: `${new Date(ms).toISOString()}/${String(i).padStart(4, '0')}/${DEV}`,
      ...intent,
    };
  });
}

describe('the visit fold round trip', () => {
  const NOW_MS = Date.parse(VISIT_AT) + MIN;
  const emptyState = (): FoldState => ({
    tables: {},
    clock: { $schema: 'urn:trip:schema:clock', fields: {} },
  });

  it('every intent of a full visit folds as applied, into one record', () => {
    const ops = stamp(visitIntents(FULL_VISIT) as unknown as Obj[], NOW_MS - 1000);
    const { state, outcomes } = foldOps(emptyState(), ops, { user: USER, nowMs: NOW_MS });
    expect(outcomes.map((o) => o.outcome)).toEqual(ops.map(() => 'applied'));
    const record = Object.fromEntries(Object.entries(FULL_VISIT).filter(([k]) => k !== 'id'));
    expect(state.tables['visits/2026.json']).toEqual({
      $schema: 'urn:trip:schema:visits',
      [VISIT_ID]: record,
    });
  });

  it('visitIntents → fold → visit_count = 1 and last_visit = its at', async () => {
    const ops = stamp(visitIntents(FULL_VISIT) as unknown as Obj[], NOW_MS - 1000);
    const { state } = foldOps(emptyState(), ops, { user: USER, nowMs: NOW_MS });
    const res = await load({
      builtin: readJson('defaults/manifest.json'),
      mounts: [
        {
          root: '/catalog',
          source: memorySource({
            'activities.json': {
              $schema: 'urn:trip:schema:activities',
              'demo.pier': { name: 'Pier', geo: GEO_PIER },
              'demo.museum': { name: 'Museum', geo: GEO_MUSEUM },
            },
          }),
        },
        {
          root: `/${USER}`,
          source: memorySource({ 'visits/2026.json': state.tables['visits/2026.json'] }),
        },
      ],
    });
    if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
    const ctx: TimeContext = {
      trip: { start: '2026-11-06', end: '2026-11-12' },
      locations: {},
      deviceZone: NY,
    };
    const evaluator = tripEvaluator(res);
    const scope = { ctx, nowMs: NOW_MS };
    expect(Number(evaluator.evaluate("visit_count('demo.pier')", scope))).toBe(1);
    expect((evaluator.evaluate("last_visit('demo.pier')", scope) as Date).getTime()).toBe(
      Date.parse(VISIT_AT),
    );
    expect(Number(evaluator.evaluate("visit_count('demo.museum')", scope))).toBe(0);
  });
});

describe('the core index re-exports check-ins', () => {
  it('names each S1 function on @trip/core', async () => {
    const core = (await import('./index.js')) as Obj;
    for (const name of [
      'distanceM',
      'checkinCandidates',
      'duration',
      'timeMatch',
      'tripDay',
      'visitedOnTripDay',
      'detect',
      'initialDetectState',
      'visitIntents',
      'dontAskIntent',
    ])
      expect(typeof core[name], name).toBe('function');
  });
});

describe('checkinCandidates: homeTz (chunk 46; design:D164)', () => {
  it('a catalog candidate with no trip reads its times in homeTz when given, else the device zone', async () => {
    const nowMs = Date.UTC(2026, 10, 20, 15, 0);
    const load = await demoLoad();
    const without = checkinCandidates(load, { scope: 'catalog', nowMs, deviceZone: NY });
    const home = checkinCandidates(load, {
      scope: 'catalog',
      nowMs,
      deviceZone: NY,
      homeTz: 'Asia/Tokyo',
    });
    expect(without.map((c) => c.zone)).toEqual(without.map(() => NY));
    expect(home.map((c) => c.zone)).toEqual(home.map(() => 'Asia/Tokyo'));
    expect(home.length).toBeGreaterThan(0);
  });
});
