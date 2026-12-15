/**
 * `occurrences(task, ctx, opts?)` (plan-v0.2 C18; DESIGN-v25 §5.2 "Recurrence is bounded by the
 * trip", §5.5 "Which zone applies", "Occurrence key"; design:D46..D48, design:D51, design:D61).
 *
 * The `CH1` subset (DAILY/WEEKLY, BYHOUR/BYDAY, INTERVAL, UNTIL) expanded with DTSTART = the
 * first rule occurrence on or after max(trip.start, window.from) and UNTIL bounded by
 * min(trip.end, window.to), a date-only end compared as 23:59:59; floating (no `where`, the
 * device's zone) and TZID (a `where`, the place chain); overrides keyed by occurrence key; ticks
 * by occurrence key.
 *
 * Spec-gate readings (L0's): H1 a DAILY rule with no BYHOUR occurs at DTSTART's time (00:00 for a
 * date-only start); H2 WEEKLY with no BYDAY uses DTSTART's weekday, INTERVAL counts from
 * DTSTART's week, weeks start Monday; H3 BYHOUR occurrences are at minute 00; H5 an authored UNTIL
 * earlier than the bound narrows the series.
 *
 * Names (the C18 test author's, kept across core, CLI and bridge):
 *   occurrences(task: {id, repeat, where?, window?: {from?, to?}, text?, overrides?}, ctx:
 *     TimeContext, opts?: {ticks?: <the trip's subtree of state/ticks.json>}): Occurrence[]
 *   Occurrence = {key, at, zone, instant, text, overridden, ticked}, in key order; `at` is the
 *     local date-time `YYYY-MM-DDTHH:MM` in `zone`, `instant` its UTC ISO string.
 *   The resolver puts them on each recurring Task as `occurrences`; a `_` tick on a recurring
 *   Task is a `ticks` / `tick-stale` warning at `/<trip>/task/<id>/_/_/done`.
 *
 * Nov 2026 offsets: America/New_York -05:00 (DST ended 11-01), Pacific/Honolulu -10:00,
 * Europe/Berlin +01:00, Asia/Tokyo +09:00. 2026-11-02 and -09 are Mondays, -04 a Wednesday.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { load, memorySource } from './index.js';
import type { TimeContext } from './index.js';

type Obj = Record<string, unknown>;

interface Occurrence {
  key: string;
  at: string;
  zone: string;
  instant: string;
  text?: string | null;
  overridden: boolean;
  ticked: boolean;
}

type Occurrences = (task: Obj, ctx: TimeContext, opts?: { ticks?: unknown }) => Occurrence[];

/** `occurrences` from core's index, or a clear failure while it doesn't exist yet. */
function occurrences(task: Obj, ctx: TimeContext, opts?: { ticks?: unknown }): Occurrence[] {
  const fn = (core as unknown as { occurrences?: Occurrences }).occurrences;
  if (typeof fn !== 'function') throw new Error('@trip/core does not export occurrences yet');
  return fn(task, ctx, opts);
}

const LOCATIONS = {
  'example.harbor': { name: 'Harbor', tz: 'America/New_York' },
  'example.isle': { name: 'Isle', tz: 'Pacific/Honolulu' },
};

/** A one-Leg trip at the harbor, the device in `deviceZone`. */
function harbor(start: string, end: string, deviceZone = 'Europe/Berlin'): TimeContext {
  return {
    trip: { id: 't', start, end, legs: [{ location: 'example.harbor', from: start, to: end }] },
    locations: LOCATIONS,
    deviceZone,
  };
}

/** 2026-11-06..2026-11-10: the harbor through 11-08, the isle from 11-09. */
function twoZone(deviceZone = 'Europe/Berlin'): TimeContext {
  return {
    trip: {
      id: 't',
      start: '2026-11-06',
      end: '2026-11-10',
      legs: [
        { location: 'example.harbor', from: '2026-11-06', to: '2026-11-08' },
        { location: 'example.isle', from: '2026-11-09', to: '2026-11-10' },
      ],
    },
    locations: LOCATIONS,
    deviceZone,
  };
}

const keys = (list: Occurrence[]): string[] => list.map((o) => o.key);
const ats = (list: Occurrence[]): string[] => list.map((o) => o.at);

describe('occurrences(): DAILY', () => {
  it('DAILY;BYHOUR=21 with no where: one 21:00 per trip day in the device zone, the last evening kept, nothing after', () => {
    const out = occurrences(
      { id: 'water', text: 'Water', repeat: 'FREQ=DAILY;BYHOUR=21' },
      harbor('2026-11-06', '2026-11-08'),
    );
    expect(out).toEqual([
      {
        key: '2026-11-06T21:00',
        at: '2026-11-06T21:00',
        zone: 'Europe/Berlin',
        instant: '2026-11-06T20:00:00.000Z',
        text: 'Water',
        overridden: false,
        ticked: false,
      },
      {
        key: '2026-11-07T21:00',
        at: '2026-11-07T21:00',
        zone: 'Europe/Berlin',
        instant: '2026-11-07T20:00:00.000Z',
        text: 'Water',
        overridden: false,
        ticked: false,
      },
      {
        key: '2026-11-08T21:00',
        at: '2026-11-08T21:00',
        zone: 'Europe/Berlin',
        instant: '2026-11-08T20:00:00.000Z',
        text: 'Water',
        overridden: false,
        ticked: false,
      },
    ]);
  });

  it('H1: DAILY with no BYHOUR occurs at DTSTART time, 00:00 for the date-only trip start', () => {
    const out = occurrences({ id: 'd', repeat: 'FREQ=DAILY' }, harbor('2026-11-06', '2026-11-08'));
    expect(keys(out)).toEqual(['2026-11-06T00:00', '2026-11-07T00:00', '2026-11-08T00:00']);
  });

  it('H1: DAILY with no BYHOUR and a timed window.from occurs at that time each day', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY', window: { from: '2026-11-07T08:15' } },
      harbor('2026-11-06', '2026-11-09'),
    );
    expect(keys(out)).toEqual(['2026-11-07T08:15', '2026-11-08T08:15', '2026-11-09T08:15']);
  });

  it('H3: BYHOUR=7,21 gives two occurrences a day at minute 00, in key order', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21,7' },
      harbor('2026-11-06', '2026-11-07'),
    );
    expect(keys(out)).toEqual([
      '2026-11-06T07:00',
      '2026-11-06T21:00',
      '2026-11-07T07:00',
      '2026-11-07T21:00',
    ]);
  });

  it('DAILY;INTERVAL=3 counts from DTSTART: 11-06, 11-09, 11-12', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;INTERVAL=3;BYHOUR=8' },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(keys(out)).toEqual(['2026-11-06T08:00', '2026-11-09T08:00', '2026-11-12T08:00']);
  });

  it('rule parts are case-insensitive, as checkRepeat accepts them', () => {
    const out = occurrences(
      { id: 'd', repeat: 'freq=daily;byhour=21' },
      harbor('2026-11-06', '2026-11-07'),
    );
    expect(keys(out)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00']);
  });
});

describe('occurrences(): WEEKLY', () => {
  it('WEEKLY;BYDAY=MO,TH;BYHOUR=9 over 11-04 (We)..11-30: every Monday and Thursday in the trip', () => {
    const out = occurrences(
      { id: 'w', repeat: 'FREQ=WEEKLY;BYDAY=MO,TH;BYHOUR=9' },
      harbor('2026-11-04', '2026-11-30'),
    );
    expect(keys(out)).toEqual([
      '2026-11-05T09:00',
      '2026-11-09T09:00',
      '2026-11-12T09:00',
      '2026-11-16T09:00',
      '2026-11-19T09:00',
      '2026-11-23T09:00',
      '2026-11-26T09:00',
      '2026-11-30T09:00',
    ]);
  });

  it("H2: WEEKLY with no BYDAY repeats on DTSTART's weekday (the Wednesday start), at 00:00", () => {
    const out = occurrences({ id: 'w', repeat: 'FREQ=WEEKLY' }, harbor('2026-11-04', '2026-11-30'));
    expect(keys(out)).toEqual([
      '2026-11-04T00:00',
      '2026-11-11T00:00',
      '2026-11-18T00:00',
      '2026-11-25T00:00',
    ]);
  });

  it("H2: WEEKLY;INTERVAL=2;BYDAY=MO,TH counts weeks from DTSTART's week (Monday start): 11-05, 11-16, 11-19, 11-30", () => {
    // DTSTART is Th 11-05, in the week of Mo 11-02 (week 0; its Monday is before the trip).
    // Weeks 2 and 4 start Mo 11-16 and Mo 11-30.
    const out = occurrences(
      { id: 'w', repeat: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH' },
      harbor('2026-11-04', '2026-11-30'),
    );
    expect(keys(out)).toEqual([
      '2026-11-05T00:00',
      '2026-11-16T00:00',
      '2026-11-19T00:00',
      '2026-11-30T00:00',
    ]);
  });
});

describe('occurrences(): DTSTART is the first rule occurrence on or after max(trip.start, window.from)', () => {
  it('a WEEKLY;BYDAY=SA rule on a trip starting Wednesday starts on the Saturday, not the trip start', () => {
    const out = occurrences(
      { id: 'w', repeat: 'FREQ=WEEKLY;BYDAY=SA;BYHOUR=9' },
      harbor('2026-11-04', '2026-11-15'),
    );
    expect(keys(out)).toEqual(['2026-11-07T09:00', '2026-11-14T09:00']);
  });

  it("a timed window.from after that day's BYHOUR starts the next day", () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=9', window: { from: '2026-11-07T10:00' } },
      harbor('2026-11-06', '2026-11-09'),
    );
    expect(keys(out)).toEqual(['2026-11-08T09:00', '2026-11-09T09:00']);
  });

  it('a window.from before trip.start changes nothing: the trip start wins', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=9', window: { from: '2026-10-01' } },
      harbor('2026-11-06', '2026-11-07'),
    );
    expect(keys(out)).toEqual(['2026-11-06T09:00', '2026-11-07T09:00']);
  });
});

describe('occurrences(): a window.from with seconds (C18-COR-3)', () => {
  const ctx = harbor('2026-11-01', '2026-11-03', 'UTC');

  it('10:30:20Z keeps the first day: DTSTART is 11-01 10:31, the next whole minute', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY', window: { from: '2026-11-01T10:30:20Z' } },
      ctx,
    );
    expect(keys(out)).toEqual(['2026-11-01T10:31', '2026-11-02T10:31', '2026-11-03T10:31']);
  });

  it('10:30:40Z gives the same series: 10:31 each day from 11-01', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY', window: { from: '2026-11-01T10:30:40Z' } },
      ctx,
    );
    expect(keys(out)).toEqual(['2026-11-01T10:31', '2026-11-02T10:31', '2026-11-03T10:31']);
  });

  it('a whole-minute 10:30:00Z stays at 10:30', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY', window: { from: '2026-11-01T10:30:00Z' } },
      ctx,
    );
    expect(keys(out)).toEqual(['2026-11-01T10:30', '2026-11-02T10:30', '2026-11-03T10:30']);
  });
});

describe('occurrences(): the UNTIL bound, min(trip.end, window.to), and an authored UNTIL', () => {
  it('a date-only window.to compares as 23:59:59: its 21:00 is kept', () => {
    const out = occurrences(
      {
        id: 'd',
        repeat: 'FREQ=DAILY;BYHOUR=21',
        window: { from: '2026-11-08', to: '2026-11-09' },
      },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(keys(out)).toEqual(['2026-11-08T21:00', '2026-11-09T21:00']);
  });

  it("a timed window.to is used exactly: 20:59 drops that day's 21:00, 21:00 keeps it", () => {
    const before = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21', window: { to: '2026-11-08T20:59' } },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(keys(before)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00']);
    const on = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21', window: { to: '2026-11-08T21:00' } },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(keys(on)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00', '2026-11-08T21:00']);
  });

  it('a window.to after trip.end changes nothing: the trip end wins', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21', window: { to: '2026-12-31' } },
      harbor('2026-11-06', '2026-11-07'),
    );
    expect(keys(out)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00']);
  });

  it('H5: an authored floating UNTIL earlier than the bound narrows the series (UNTIL is inclusive)', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21;UNTIL=20261108T210000' },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(keys(out)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00', '2026-11-08T21:00']);
  });

  it('H5: an authored UTC UNTIL on a TZID series narrows by instant (11-09T02:00Z is 11-08 21:00 in New York)', () => {
    const out = occurrences(
      {
        id: 'd',
        where: ['example.harbor'],
        repeat: 'FREQ=DAILY;BYHOUR=21;UNTIL=20261109T020000Z',
      },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(keys(out)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00', '2026-11-08T21:00']);
  });

  it('a window that leaves no occurrence inside the trip gives none (the series is skipped)', () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21', window: { from: '2026-12-01' } },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(out).toEqual([]);
  });

  it("a timed window.from after the last day's BYHOUR leaves none", () => {
    const out = occurrences(
      { id: 'd', repeat: 'FREQ=DAILY;BYHOUR=21', window: { from: '2026-11-12T21:30' } },
      harbor('2026-11-06', '2026-11-12'),
    );
    expect(out).toEqual([]);
  });
});

describe('occurrences(): floating vs TZID across a zone change (DESIGN §5.5)', () => {
  const task = { id: 'j', text: 'Journal', repeat: 'FREQ=DAILY;BYHOUR=21' };

  it('floating (no where): every occurrence is 21:00 in the device zone, Leg zones ignored', () => {
    const out = occurrences(task, twoZone('Europe/Berlin'));
    expect(ats(out)).toEqual([
      '2026-11-06T21:00',
      '2026-11-07T21:00',
      '2026-11-08T21:00',
      '2026-11-09T21:00',
      '2026-11-10T21:00',
    ]);
    expect(new Set(out.map((o) => o.zone))).toEqual(new Set(['Europe/Berlin']));
    expect(out.map((o) => o.instant)).toEqual([
      '2026-11-06T20:00:00.000Z',
      '2026-11-07T20:00:00.000Z',
      '2026-11-08T20:00:00.000Z',
      '2026-11-09T20:00:00.000Z',
      '2026-11-10T20:00:00.000Z',
    ]);
  });

  it('floating: a device zone change keeps the keys and wall times and moves the instants', () => {
    const berlin = occurrences(task, twoZone('Europe/Berlin'));
    const tokyo = occurrences(task, twoZone('Asia/Tokyo'));
    expect(keys(tokyo)).toEqual(keys(berlin));
    expect(ats(tokyo)).toEqual(ats(berlin));
    expect(new Set(tokyo.map((o) => o.zone))).toEqual(new Set(['Asia/Tokyo']));
    expect(tokyo[0]?.instant).toBe('2026-11-06T12:00:00.000Z');
  });

  it("TZID (where example.isle): 21:00 Pacific/Honolulu every day, Leg 1's days included", () => {
    const out = occurrences({ ...task, where: ['example.isle'] }, twoZone('Europe/Berlin'));
    expect(keys(out)).toEqual([
      '2026-11-06T21:00',
      '2026-11-07T21:00',
      '2026-11-08T21:00',
      '2026-11-09T21:00',
      '2026-11-10T21:00',
    ]);
    expect(new Set(out.map((o) => o.zone))).toEqual(new Set(['Pacific/Honolulu']));
    expect(out[0]?.instant).toBe('2026-11-07T07:00:00.000Z');
  });

  it('TZID: the last evening is kept though its instant (11-11T07:00Z) is past trip.end in UTC', () => {
    const out = occurrences({ ...task, where: ['example.isle'] }, twoZone('Europe/Berlin'));
    expect(out.at(-1)).toMatchObject({
      key: '2026-11-10T21:00',
      instant: '2026-11-11T07:00:00.000Z',
    });
  });

  it("TZID (where example.harbor): 21:00 America/New_York on Leg 2's days too; the device zone doesn't matter", () => {
    const a = occurrences({ ...task, where: ['example.harbor'] }, twoZone('Europe/Berlin'));
    const b = occurrences({ ...task, where: ['example.harbor'] }, twoZone('Asia/Tokyo'));
    expect(b).toEqual(a);
    expect(new Set(a.map((o) => o.zone))).toEqual(new Set(['America/New_York']));
    expect(a.at(-1)?.instant).toBe('2026-11-11T02:00:00.000Z');
  });
});

describe('occurrences(): data it cannot read is ignored (the validator rejects it, C18-COR-1/2)', () => {
  const base = { id: 'w', text: 'Water', repeat: 'FREQ=DAILY;BYHOUR=21' };
  const ctx = harbor('2026-11-06', '2026-11-08', 'UTC');

  it.each([
    ['a bare-date at', { at: '2026-11-20' }],
    ['an at with a space for T', { at: '2026-11-08 22:30' }],
    ['an unknown zone', { zone: 'Mars/Olympus' }],
  ])('%s leaves the occurrence at its original time, not overridden', (_name, ov) => {
    const out = occurrences({ ...base, overrides: { '2026-11-07T21:00': ov } }, ctx);
    expect(out).toEqual(occurrences(base, ctx));
  });

  it('an unreadable window.from leaves the bound at trip.start', () => {
    const out = occurrences({ ...base, window: { from: '2026-11-7' } }, ctx);
    expect(keys(out)).toEqual(['2026-11-06T21:00', '2026-11-07T21:00', '2026-11-08T21:00']);
  });
});

describe('checkSeries(): unreadable window bounds and override at/zone (C18-COR-1/2)', () => {
  interface Check {
    badWindow?: string[];
    badAt?: string[];
    badZone?: string[];
    outside: string[];
  }
  const check = (task: Obj): Check =>
    (core as unknown as { checkSeries: (t: Obj, c: TimeContext) => Check }).checkSeries(
      task,
      harbor('2026-11-06', '2026-11-10', 'UTC'),
    );
  const base = { id: 'w', repeat: 'FREQ=DAILY;BYHOUR=21' };

  it('lists a bare-date or unparsable at, and an unknown zone, by key', () => {
    const out = check({
      ...base,
      overrides: {
        '2026-11-06T21:00': { at: '2026-11-20' },
        '2026-11-07T21:00': { at: '2026-11-07 22:30' },
        '2026-11-08T21:00': { zone: 'Mars/Olympus' },
        '2026-11-09T21:00': { at: '2026-11-09T22:00', zone: 'Asia/Tokyo' },
      },
    });
    expect(out.badAt).toEqual(['2026-11-06T21:00', '2026-11-07T21:00']);
    expect(out.badZone).toEqual(['2026-11-08T21:00']);
    expect(out.outside).toEqual([]);
  });

  it('lists an unreadable window bound, and not a readable one', () => {
    expect(check({ ...base, window: { from: '2026-11-7', to: '2026-11-09' } }).badWindow).toEqual([
      'from',
    ]);
    expect(check({ ...base, window: { from: '2026-11-07', to: 'soon' } }).badWindow).toEqual([
      'to',
    ]);
    expect(check({ ...base, window: { from: '2026-11-07', to: '2026-11-09' } }).badWindow).toEqual(
      [],
    );
  });
});

describe('occurrences(): overrides keyed by occurrence key', () => {
  const base = { id: 'w', text: 'Water', repeat: 'FREQ=DAILY;BYHOUR=21' };
  const ctx = harbor('2026-11-06', '2026-11-09');

  it('a skip drops that occurrence and keeps the others', () => {
    const out = occurrences({ ...base, overrides: { '2026-11-07T21:00': { skip: true } } }, ctx);
    expect(keys(out)).toEqual(['2026-11-06T21:00', '2026-11-08T21:00', '2026-11-09T21:00']);
  });

  it('a changed at moves the occurrence: same key, new at and instant, overridden', () => {
    const out = occurrences(
      { ...base, overrides: { '2026-11-08T21:00': { at: '2026-11-08T22:30' } } },
      ctx,
    );
    expect(out.find((o) => o.key === '2026-11-08T21:00')).toEqual({
      key: '2026-11-08T21:00',
      at: '2026-11-08T22:30',
      zone: 'Europe/Berlin',
      instant: '2026-11-08T21:30:00.000Z',
      text: 'Water',
      overridden: true,
      ticked: false,
    });
    expect(out.filter((o) => o.overridden).map((o) => o.key)).toEqual(['2026-11-08T21:00']);
    expect(out).toHaveLength(4);
  });

  it('a changed text rewords that occurrence only', () => {
    const out = occurrences(
      { ...base, overrides: { '2026-11-06T21:00': { text: 'Water twice' } } },
      ctx,
    );
    expect(out.map((o) => o.text)).toEqual(['Water twice', 'Water', 'Water', 'Water']);
    expect(out.map((o) => o.overridden)).toEqual([true, false, false, false]);
  });

  it('a changed zone reads the same wall time in that zone', () => {
    const out = occurrences(
      { ...base, overrides: { '2026-11-07T21:00': { zone: 'Asia/Tokyo' } } },
      ctx,
    );
    expect(out.find((o) => o.key === '2026-11-07T21:00')).toMatchObject({
      at: '2026-11-07T21:00',
      zone: 'Asia/Tokyo',
      instant: '2026-11-07T12:00:00.000Z',
      overridden: true,
    });
  });

  it('an orphan key (matching no generated occurrence) adds nothing and changes nothing', () => {
    const plain = occurrences(base, ctx);
    const orphan = occurrences(
      { ...base, overrides: { '2026-11-07T09:00': { at: '2026-11-07T10:00' } } },
      ctx,
    );
    expect(orphan).toEqual(plain);
  });

  it('an override on a TZID series keeps the series zone for its moved at', () => {
    const out = occurrences(
      {
        ...base,
        where: ['example.harbor'],
        overrides: { '2026-11-08T21:00': { at: '2026-11-08T19:00' } },
      },
      ctx,
    );
    expect(out.find((o) => o.key === '2026-11-08T21:00')).toMatchObject({
      at: '2026-11-08T19:00',
      zone: 'America/New_York',
      instant: '2026-11-09T00:00:00.000Z',
    });
  });
});

describe('occurrences(): ticks by occurrence key', () => {
  const task = { id: 'w', repeat: 'FREQ=DAILY;BYHOUR=21' };
  const ctx = harbor('2026-11-06', '2026-11-08');

  it('a tick under an occurrence key ticks that occurrence only', () => {
    const out = occurrences(task, ctx, {
      ticks: { task: { w: { _: { '2026-11-07T21:00': { done: true } } } } },
    });
    expect(out.map((o) => o.ticked)).toEqual([false, true, false]);
  });

  it('done: false ticks nothing', () => {
    const out = occurrences(task, ctx, {
      ticks: { task: { w: { _: { '2026-11-07T21:00': { done: false } } } } },
    });
    expect(out.map((o) => o.ticked)).toEqual([false, false, false]);
  });

  it('SQ7-08: a tick without occurrence (stored as _) ticks no occurrence', () => {
    const out = occurrences(task, ctx, { ticks: { task: { w: { _: { _: { done: true } } } } } });
    expect(out).toHaveLength(3);
    expect(out.map((o) => o.ticked)).toEqual([false, false, false]);
  });

  it("another Task's tick under the same key doesn't tick this one", () => {
    const out = occurrences(task, ctx, {
      ticks: { task: { other: { _: { '2026-11-07T21:00': { done: true } } } } },
    });
    expect(out.map((o) => o.ticked)).toEqual([false, false, false]);
  });
});

// ---- through the resolver ----

const MANIFEST = { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} };

async function resolveOne(trip: Obj, ticks?: Obj): Promise<core.ResolvedTrip> {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const builtin = JSON.parse(readFileSync(join(root, 'defaults', 'manifest.json'), 'utf8')) as Obj;
  const user: Record<string, string> = {
    'trips/2026-11-harbor-visit.json': JSON.stringify({
      $schema: 'urn:trip:schema:trips',
      '2026-11-harbor-visit': trip,
    }),
  };
  if (ticks !== undefined) {
    user['state/ticks.json'] = JSON.stringify({
      $schema: 'urn:trip:schema:ticks',
      '2026-11-harbor-visit': ticks,
    });
  }
  const res = await load({
    builtin,
    manifest: MANIFEST,
    mounts: [
      {
        root: '/catalog',
        source: memorySource({
          'locations.json': JSON.stringify({ $schema: 'urn:trip:schema:locations', ...LOCATIONS }),
        }),
      },
      { root: '/~demo', source: memorySource(user) },
    ],
  });
  if (!res.ok) throw new Error(`the data does not load: ${JSON.stringify(res)}`);
  return core.resolveTrip(
    { load: res, nowMs: Date.parse('2026-11-01T00:00:00Z'), deviceZone: 'UTC' },
    '2026-11-harbor-visit',
  );
}

const TRIP = {
  name: 'Harbor visit',
  start: '2026-11-06',
  end: '2026-11-08',
  legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-08' }],
  tasks: [
    { id: 'water', text: 'Water', repeat: 'FREQ=DAILY;BYHOUR=21' },
    { id: 'pack', text: 'Pack' },
  ],
};

describe('the resolver shows occurrences and flags a stale recurring tick', () => {
  it('a recurring Task carries its occurrences; a one-off carries none', async () => {
    const trip = await resolveOne(TRIP);
    const [water, pack] = trip.derived.tasks;
    expect((water?.['occurrences'] as Occurrence[] | undefined)?.map((o) => o.key)).toEqual([
      '2026-11-06T21:00',
      '2026-11-07T21:00',
      '2026-11-08T21:00',
    ]);
    expect(pack).not.toHaveProperty('occurrences');
  });

  it("the resolver reads the trip's ticks: an occurrence-keyed tick shows as ticked", async () => {
    const trip = await resolveOne(TRIP, {
      task: { water: { _: { '2026-11-08T21:00': { done: true } } } },
    });
    const water = trip.derived.tasks[0];
    expect((water?.['occurrences'] as Occurrence[]).map((o) => o.ticked)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('SQ7-08: a _ tick on a recurring Task ticks nothing and is a ticks/tick-stale warning at its table path', async () => {
    const trip = await resolveOne(TRIP, { task: { water: { _: { _: { done: true } } } } });
    const water = trip.derived.tasks[0];
    expect((water?.['occurrences'] as Occurrence[]).map((o) => o.ticked)).toEqual([
      false,
      false,
      false,
    ]);
    expect(
      trip.findings.warnings.map(({ check, code, file, path }) => ({ check, code, file, path })),
    ).toEqual([
      {
        check: 'ticks',
        code: 'tick-stale',
        file: '~demo/state/ticks.json',
        path: '/2026-11-harbor-visit/task/water/_/_/done',
      },
    ]);
  });

  it("a one-off's _ tick is a plain tick: no tick-stale warning", async () => {
    const trip = await resolveOne(TRIP, { task: { pack: { _: { _: { done: true } } } } });
    expect(trip.findings.warnings.filter((f) => f.code === 'tick-stale')).toEqual([]);
  });
});
