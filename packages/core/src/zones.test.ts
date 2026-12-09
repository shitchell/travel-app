/**
 * The zone chain (DESIGN §5.5; design:D55, design:D56; residue C5-03..C5-07;
 * test-results/c5/contract.md "zones.ts"). Each chain step is tested on its own: (1) the owner's
 * own location's `tz`, inherited up `parent`; (2) the Leg covering the date, with the boundary
 * rule; (3) the first Leg in list order; (4) `homeTz`; (5) the device. A no-place owner is the
 * device's zone.
 *
 * Offsets: Asia/Tokyo +09:00, Asia/Manila +08:00 (neither has DST).
 */
import { describe, expect, it } from 'vitest';
import { createEvaluator } from './cel.js';
import { LocalDate, LocalDateTime, TimeError, describeTime } from './time.js';
import { readTime, resolveDue, zoneFor } from './zones.js';
import type { Owner, TimeContext } from './zones.js';

const TOKYO = 'Asia/Tokyo';
const MANILA = 'Asia/Manila';
const NY = 'America/New_York';
const LA = 'America/Los_Angeles';
const DEVICE = LA;

const PLACE: Owner = { kind: 'place' };
const NONE: Owner = { kind: 'none' };
const at = (location: string | readonly string[]): Owner => ({ kind: 'place', location });

const LOCATIONS: TimeContext['locations'] = {
  jp: { tz: TOKYO, country: 'JP' },
  'jp.tokyo': { parent: 'jp' },
  ph: { tz: MANILA, country: 'PH' },
  'ph.manila': { parent: 'ph' },
  'ph.manila.airport': { parent: 'ph.manila' },
  // Under ph.manila, with a tz of its own that differs from its parent's.
  'ph.manila.port': { parent: 'ph.manila', tz: TOKYO },
  // Under ph, grouped with ph.manila through member_of only.
  'ph.spot': { parent: 'ph', member_of: ['ph.manila'] },
  'us.nyc': { tz: NY },
  'no.tz': { name: 'No zone' },
  'loop.a': { parent: 'loop.b' },
  'loop.b': { parent: 'loop.a' },
};

type Leg = { location: string; from: string; to?: string };

/** Tokyo 11-06..11-09, Manila 11-09..11-20: 2026-11-09 is the boundary day. */
const LEGS: Leg[] = [
  { location: 'jp.tokyo', from: '2026-11-06', to: '2026-11-09' },
  { location: 'ph.manila', from: '2026-11-09', to: '2026-11-20' },
];

/** The transfer Event: 14:00 Manila on the boundary day = 2026-11-09T06:00:00.000Z. */
const FLIGHT = { 'flight.arrive': { at: '2026-11-09T14:00', location: 'ph.manila.airport' } };

function ctx(over: {
  legs?: Leg[];
  scheduled?: TimeContext['scheduled'];
  homeTz?: string;
  deviceZone?: string;
  end?: string;
}): TimeContext {
  const trip: TimeContext['trip'] = {
    id: '2026-11-two-zones',
    start: '2026-11-06',
    end: over.end ?? '2026-11-20',
    ...(over.legs === undefined ? {} : { legs: over.legs }),
  };
  return {
    trip,
    locations: LOCATIONS,
    deviceZone: over.deviceZone ?? DEVICE,
    ...(over.scheduled === undefined ? {} : { scheduled: over.scheduled }),
    ...(over.homeTz === undefined ? {} : { homeTz: over.homeTz }),
  };
}

const TRIP = ctx({ legs: LEGS });

describe('a no-place owner is the device zone (design:D56)', () => {
  it('returns deviceZone even when a Leg covers the date and homeTz is set', () => {
    expect(zoneFor(ctx({ legs: LEGS, homeTz: NY }), NONE, '2026-11-07')).toBe(DEVICE);
    expect(zoneFor(ctx({ legs: LEGS, scheduled: FLIGHT }), NONE, '2026-11-09', '15:00')).toBe(
      DEVICE,
    );
  });
});

describe('step 1: the owner location tz, inherited up parent', () => {
  it('a location with its own tz wins over the covering Leg', () => {
    expect(zoneFor(TRIP, at('us.nyc'), '2026-11-15')).toBe(NY);
  });

  it('a location with no tz of its own inherits it through parent, two levels up', () => {
    expect(zoneFor(TRIP, at('ph.manila.airport'), '2026-11-07')).toBe(MANILA);
  });

  it("a child's own tz wins over its parent's", () => {
    expect(zoneFor(TRIP, at('ph.manila.port'), '2026-11-15')).toBe(TOKYO);
  });

  it('a location with no tz anywhere up its chain falls through to the covering Leg', () => {
    expect(zoneFor(TRIP, at('no.tz'), '2026-11-15')).toBe(MANILA);
  });

  it('an unknown location ID falls through to the covering Leg', () => {
    expect(zoneFor(TRIP, at('nowhere'), '2026-11-07')).toBe(TOKYO);
  });

  it('a parent cycle with no tz ends and falls through', () => {
    expect(zoneFor(TRIP, at('loop.a'), '2026-11-15')).toBe(MANILA);
  });

  it('a where list uses its first entry', () => {
    expect(zoneFor(TRIP, at(['ph.manila', 'jp.tokyo']), '2026-11-07')).toBe(MANILA);
    expect(zoneFor(TRIP, at(['jp.tokyo', 'ph.manila']), '2026-11-15')).toBe(TOKYO);
  });

  it('a list whose first entry has no tz falls through to the Leg, not to the second entry', () => {
    expect(zoneFor(TRIP, at(['no.tz', 'jp.tokyo']), '2026-11-15')).toBe(MANILA);
  });

  it('an empty list is no location', () => {
    expect(zoneFor(TRIP, at([]), '2026-11-15')).toBe(MANILA);
    expect(zoneFor(TRIP, at([]), '2026-11-07')).toBe(TOKYO);
  });

  it('own location wins on the boundary day, before and after the transfer', () => {
    const c = ctx({ legs: LEGS, scheduled: FLIGHT });
    expect(zoneFor(c, at('ph.manila'), '2026-11-09', '09:00')).toBe(MANILA);
    expect(zoneFor(c, at('jp.tokyo'), '2026-11-09', '20:00')).toBe(TOKYO);
  });
});

describe('step 2: the Leg covering the date (residue C5-03)', () => {
  it('from and to are both inclusive', () => {
    expect(zoneFor(TRIP, PLACE, '2026-11-06')).toBe(TOKYO);
    expect(zoneFor(TRIP, PLACE, '2026-11-07')).toBe(TOKYO);
    expect(zoneFor(TRIP, PLACE, '2026-11-15')).toBe(MANILA);
    expect(zoneFor(TRIP, PLACE, '2026-11-20')).toBe(MANILA);
  });

  it("a Leg's zone is its location's, inherited up parent", () => {
    const c = ctx({
      legs: [{ location: 'ph.manila.airport', from: '2026-11-06', to: '2026-11-20' }],
    });
    expect(zoneFor(c, PLACE, '2026-11-10')).toBe(MANILA);
  });

  it('a Leg with no to runs through the next Leg (by from)', () => {
    const c = ctx({
      legs: [
        { location: 'jp.tokyo', from: '2026-11-06' },
        { location: 'ph.manila', from: '2026-11-09', to: '2026-11-20' },
      ],
    });
    expect(zoneFor(c, PLACE, '2026-11-08')).toBe(TOKYO);
    expect(zoneFor(c, PLACE, '2026-11-10')).toBe(MANILA);
  });

  it("a Leg with no to makes the next Leg's from a boundary day", () => {
    const c = ctx({
      legs: [
        { location: 'jp.tokyo', from: '2026-11-06' },
        { location: 'ph.manila', from: '2026-11-09', to: '2026-11-20' },
      ],
      scheduled: FLIGHT,
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '10:00')).toBe(TOKYO);
    expect(zoneFor(c, PLACE, '2026-11-09', '15:00')).toBe(MANILA);
  });

  it('"the next Leg" is by from, not by list order', () => {
    const c = ctx({
      legs: [
        { location: 'ph.manila', from: '2026-11-09', to: '2026-11-20' },
        { location: 'jp.tokyo', from: '2026-11-06' },
      ],
    });
    expect(zoneFor(c, PLACE, '2026-11-08')).toBe(TOKYO);
    expect(zoneFor(c, PLACE, '2026-11-12')).toBe(MANILA);
  });

  it('the last Leg with no to runs through trip.end, and no further', () => {
    const c = ctx({
      legs: [
        { location: 'jp.tokyo', from: '2026-11-06', to: '2026-11-09' },
        { location: 'ph.manila', from: '2026-11-09' },
      ],
    });
    expect(zoneFor(c, PLACE, '2026-11-20')).toBe(MANILA);
    expect(zoneFor(c, PLACE, '2026-11-21')).toBe(TOKYO);
  });

  it('two Legs with the same from: the departing Leg is the first in list order', () => {
    const tokyoFirst = ctx({
      legs: [
        { location: 'jp.tokyo', from: '2026-11-06', to: '2026-11-09' },
        { location: 'ph.manila', from: '2026-11-06', to: '2026-11-09' },
      ],
    });
    const manilaFirst = ctx({
      legs: [
        { location: 'ph.manila', from: '2026-11-06', to: '2026-11-09' },
        { location: 'jp.tokyo', from: '2026-11-06', to: '2026-11-09' },
      ],
    });
    expect(zoneFor(tokyoFirst, PLACE, '2026-11-07')).toBe(TOKYO);
    expect(zoneFor(manilaFirst, PLACE, '2026-11-07')).toBe(MANILA);
  });
});

describe('step 3: the first Leg in list order', () => {
  const reversed = ctx({ legs: [...LEGS].reverse() });

  it('a date before every Leg uses the first Leg listed, not the earliest', () => {
    expect(zoneFor(reversed, PLACE, '2026-11-01')).toBe(MANILA);
  });

  it('a date after every Leg uses the first Leg listed', () => {
    expect(zoneFor(reversed, PLACE, '2026-11-25')).toBe(MANILA);
    expect(zoneFor(TRIP, PLACE, '2026-11-25')).toBe(TOKYO);
  });

  it('a covering Leg whose location has no tz falls through to the first Leg', () => {
    const c = ctx({
      legs: [
        { location: 'jp.tokyo', from: '2026-11-01', to: '2026-11-05' },
        { location: 'no.tz', from: '2026-11-06', to: '2026-11-20' },
      ],
    });
    expect(zoneFor(c, PLACE, '2026-11-10')).toBe(TOKYO);
  });
});

describe('steps 4 and 5: homeTz, then the device', () => {
  it('no Legs: homeTz', () => {
    expect(zoneFor(ctx({ homeTz: NY }), PLACE, '2026-11-10')).toBe(NY);
    expect(zoneFor(ctx({ legs: [], homeTz: NY }), PLACE, '2026-11-10')).toBe(NY);
  });

  it('Legs whose locations have no tz: homeTz', () => {
    const c = ctx({
      legs: [{ location: 'no.tz', from: '2026-11-06', to: '2026-11-20' }],
      homeTz: NY,
    });
    expect(zoneFor(c, PLACE, '2026-11-10')).toBe(NY);
  });

  it('an owner location with no tz and no Legs: homeTz', () => {
    expect(zoneFor(ctx({ homeTz: NY }), at('no.tz'), '2026-11-10')).toBe(NY);
  });

  it('no Legs and no homeTz: the device', () => {
    expect(zoneFor(ctx({}), PLACE, '2026-11-10')).toBe(DEVICE);
    expect(zoneFor(ctx({ deviceZone: TOKYO }), at('nowhere'), '2026-11-10')).toBe(TOKYO);
  });
});

describe('the boundary day (DESIGN §5.5; residue C5-04, C5-05)', () => {
  const withFlight = ctx({ legs: LEGS, scheduled: FLIGHT });

  it('a time before the transfer Event uses the departing Leg', () => {
    expect(zoneFor(withFlight, PLACE, '2026-11-09', '13:59')).toBe(TOKYO);
  });

  it('a time at the transfer Event uses the arriving Leg', () => {
    expect(zoneFor(withFlight, PLACE, '2026-11-09', '14:00')).toBe(MANILA);
  });

  it('the time is read in the arriving zone: 14:30 is after a 14:00 Manila transfer', () => {
    // Read in Tokyo, 14:30 would be 05:30Z, before the 06:00Z transfer.
    expect(zoneFor(withFlight, PLACE, '2026-11-09', '14:30')).toBe(MANILA);
  });

  it('a value with no time uses the departing Leg, even with a transfer Event', () => {
    expect(zoneFor(withFlight, PLACE, '2026-11-09')).toBe(TOKYO);
  });

  it('with no transfer Event the departing Leg applies all day', () => {
    expect(zoneFor(TRIP, PLACE, '2026-11-09', '23:59')).toBe(TOKYO);
  });

  it('the earliest candidate is the transfer Event', () => {
    const c = ctx({
      legs: LEGS,
      scheduled: {
        museum: { at: '2026-11-09T18:00', location: 'ph.manila' },
        ...FLIGHT,
      },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '15:00')).toBe(MANILA);
  });

  it('an Event under the departing Leg is not a candidate', () => {
    const c = ctx({
      legs: LEGS,
      scheduled: { breakfast: { at: '2026-11-09T08:00', location: 'jp.tokyo' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '09:00')).toBe(TOKYO);
  });

  it('a date-only at is never a transfer Event', () => {
    const c = ctx({
      legs: LEGS,
      scheduled: { checkin: { at: '2026-11-09', location: 'ph.manila' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '20:00')).toBe(TOKYO);
  });

  it('member_of does not put a location under the arriving Leg', () => {
    const c = ctx({
      legs: LEGS,
      scheduled: { gathering: { at: '2026-11-09T08:00', location: 'ph.spot' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '09:00')).toBe(TOKYO);
  });

  it('an entry with no location, or no at, is not a candidate', () => {
    const c = ctx({
      legs: LEGS,
      scheduled: {
        floating: { at: '2026-11-09T08:00' },
        unset: { location: 'ph.manila' },
      },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '09:00')).toBe(TOKYO);
  });

  it('an Event at is read in its own location zone (tz inherited or its own)', () => {
    // 14:30 at ph.manila.port (Asia/Tokyo) is 05:30Z; 14:00 read in Manila is 06:00Z, after it.
    const c = ctx({
      legs: LEGS,
      scheduled: { ferry: { at: '2026-11-09T14:30', location: 'ph.manila.port' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '14:00')).toBe(MANILA);
    expect(zoneFor(c, PLACE, '2026-11-09', '13:20')).toBe(TOKYO);
  });

  it('an instant at counts when its wall date in its own zone is the boundary date', () => {
    // 2026-11-08T22:00Z is 2026-11-09 06:00 in Manila.
    const c = ctx({
      legs: LEGS,
      scheduled: { flight: { at: '2026-11-08T22:00Z', location: 'ph.manila' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '07:00')).toBe(MANILA);
    expect(zoneFor(c, PLACE, '2026-11-09', '05:00')).toBe(TOKYO);
  });

  it('an instant at with milliseconds (as toISOString writes it) is a transfer Event', () => {
    // 2026-11-09T06:00:00.000Z is 14:00 in Manila, the same moment as FLIGHT.
    const c = ctx({
      legs: LEGS,
      scheduled: {
        'flight.arrive': { at: '2026-11-09T06:00:00.000Z', location: 'ph.manila.airport' },
      },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '14:30')).toBe(MANILA);
    expect(zoneFor(c, PLACE, '2026-11-09', '13:59')).toBe(TOKYO);
  });

  it('an instant at whose wall date in its zone is the next day does not count', () => {
    // 2026-11-09T17:00Z is 2026-11-10 01:00 in Manila.
    const c = ctx({
      legs: LEGS,
      scheduled: { flight: { at: '2026-11-09T17:00Z', location: 'ph.manila' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '20:00')).toBe(TOKYO);
  });

  it('an Event on another date does not count', () => {
    const c = ctx({
      legs: LEGS,
      scheduled: { early: { at: '2026-11-08T10:00', location: 'ph.manila' } },
    });
    expect(zoneFor(c, PLACE, '2026-11-09', '20:00')).toBe(TOKYO);
  });
});

describe('readTime zones each value through zoneFor with its date and time', () => {
  const withFlight = ctx({ legs: LEGS, scheduled: FLIGHT });

  it('a local-datetime after the transfer is Manila-zoned', () => {
    const v = readTime(withFlight, PLACE, '2026-11-09T14:30');
    expect(v).toBeInstanceOf(LocalDateTime);
    expect((v as LocalDateTime).zone).toBe(MANILA);
  });

  it('a date on the boundary day is Tokyo-zoned', () => {
    const v = readTime(withFlight, PLACE, '2026-11-09');
    expect(v).toBeInstanceOf(LocalDate);
    expect((v as LocalDate).zone).toBe(TOKYO);
  });

  it('an instant is the same moment whatever the owner', () => {
    const a = readTime(withFlight, PLACE, '2026-11-09T06:00Z');
    const b = readTime(withFlight, NONE, '2026-11-09T06:00Z');
    expect(a).toBeInstanceOf(Date);
    expect((a as Date).getTime()).toBe((b as Date).getTime());
  });
});

describe('resolveDue: the owner is the where (design:D56; residue C5-06, C5-07)', () => {
  const evaluator = createEvaluator();
  const nowMs = Date.parse('2026-10-01T03:00:00Z');

  it('no due resolves to undefined', () => {
    expect(resolveDue(TRIP, { where: ['jp.tokyo'] }, evaluator, nowMs)).toBeUndefined();
  });

  it('a literal due with no where is read in the device zone', () => {
    expect(resolveDue(TRIP, { due: '2026-11-09T06:00' }, evaluator, nowMs)).toEqual({
      type: 'local-datetime',
      wall: '2026-11-09T06:00',
      zone: LA,
      instant: '2026-11-09T14:00:00.000Z',
    });
  });

  it('a literal due with a where is read in its first entry zone', () => {
    const record = { due: '2026-11-09T06:00', where: ['ph.manila', 'jp.tokyo'] };
    const r = resolveDue(TRIP, record, evaluator, nowMs);
    expect(r?.zone).toBe(MANILA);
    expect(r?.instant).toBe('2026-11-08T22:00:00.000Z');
  });

  it('an empty where is no place: the device zone', () => {
    expect(resolveDue(TRIP, { due: '2026-11-09', where: [] }, evaluator, nowMs)?.zone).toBe(LA);
  });

  it('an unreadable literal due throws TimeError', () => {
    expect(() => resolveDue(TRIP, { due: '2026-02-30' }, evaluator, nowMs)).toThrow(TimeError);
  });

  it('a CEL date result keeps its wall date and takes the owner zone', () => {
    const r = resolveDue(TRIP, { due: { cel: 'days_before(trip.start, 14)' } }, evaluator, nowMs);
    expect(r).toEqual({
      type: 'date',
      wall: '2026-10-23',
      zone: LA,
      instant: '2026-10-23T07:00:00.000Z',
    });
  });

  it('a CEL result that is an instant is kept', () => {
    const r = resolveDue(TRIP, { due: { cel: 'now' }, where: ['jp.tokyo'] }, evaluator, nowMs);
    expect(r).toEqual(describeTime(new Date(nowMs)));
  });
});
