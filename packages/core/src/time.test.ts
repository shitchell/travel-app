/**
 * The time values and calendar arithmetic (DESIGN §5.5; design:D54, design:D57; residue C5-01,
 * C5-02; test-results/c5/contract.md "time.ts"). Values are made through `readTime` with a
 * no-place owner, so each lands in the zone the test names (the contract fixes no constructor).
 */
import { describe, expect, it } from 'vitest';
import {
  LocalDate,
  LocalDateTime,
  TimeError,
  daysAfter,
  daysBefore,
  describeTime,
  localDateAt,
  toInstant,
} from './time.js';
import { readTime } from './zones.js';
import type { Owner, TimeContext } from './zones.js';

const NONE: Owner = { kind: 'none' };
const TOKYO = 'Asia/Tokyo';
const MANILA = 'Asia/Manila';
const NY = 'America/New_York';
const LA = 'America/Los_Angeles';

/** A context with no Legs or locations, so a no-place value lands in `zone`. */
function ctxIn(zone: string): TimeContext {
  return { trip: { start: '2026-01-01', end: '2026-01-02' }, locations: {}, deviceZone: zone };
}

function dateIn(text: string, zone: string): LocalDate {
  const v = readTime(ctxIn(zone), NONE, text);
  if (!(v instanceof LocalDate)) throw new Error(`${text} did not read as a LocalDate`);
  return v;
}

function dateTimeIn(text: string, zone: string): LocalDateTime {
  const v = readTime(ctxIn(zone), NONE, text);
  if (!(v instanceof LocalDateTime)) throw new Error(`${text} did not read as a LocalDateTime`);
  return v;
}

const iso = (d: Date): string => d.toISOString();

describe('readTime: the three field types (DESIGN §5.5)', () => {
  it('YYYY-MM-DD reads as a LocalDate with its fields and zone', () => {
    const v = readTime(ctxIn(TOKYO), NONE, '2026-11-06');
    expect(v).toBeInstanceOf(LocalDate);
    expect(v).toMatchObject({ year: 2026, month: 11, day: 6, zone: TOKYO });
  });

  it('YYYY-MM-DDTHH:MM reads as a LocalDateTime with its fields and zone', () => {
    const v = readTime(ctxIn(MANILA), NONE, '2026-11-09T06:05');
    expect(v).toBeInstanceOf(LocalDateTime);
    expect(v).toMatchObject({ year: 2026, month: 11, day: 9, hour: 6, minute: 5, zone: MANILA });
  });

  it('an instant with a +HH:MM offset reads as a Date', () => {
    const v = readTime(ctxIn(LA), NONE, '2026-11-15T23:00+08:00');
    expect(v).toBeInstanceOf(Date);
    expect(iso(v as Date)).toBe('2026-11-15T15:00:00.000Z');
  });

  it('an instant with a -HH:MM offset crosses into the next UTC day', () => {
    const v = readTime(ctxIn(LA), NONE, '2026-11-15T23:00-05:00');
    expect(iso(v as Date)).toBe('2026-11-16T04:00:00.000Z');
  });

  it('an instant with Z reads as a Date', () => {
    const v = readTime(ctxIn(LA), NONE, '2026-11-09T06:00Z');
    expect(v).toBeInstanceOf(Date);
    expect(iso(v as Date)).toBe('2026-11-09T06:00:00.000Z');
  });

  it('an instant may carry seconds', () => {
    expect(iso(readTime(ctxIn(LA), NONE, '2026-11-15T23:00:30+08:00') as Date)).toBe(
      '2026-11-15T15:00:30.000Z',
    );
    expect(iso(readTime(ctxIn(LA), NONE, '2026-11-09T06:00:00Z') as Date)).toBe(
      '2026-11-09T06:00:00.000Z',
    );
  });

  it('an instant may carry fractional seconds (1 to 9 digits)', () => {
    expect(iso(readTime(ctxIn(LA), NONE, '2026-11-09T06:00:00.000Z') as Date)).toBe(
      '2026-11-09T06:00:00.000Z',
    );
    expect(iso(readTime(ctxIn(LA), NONE, '2026-11-15T23:00:30.25+08:00') as Date)).toBe(
      '2026-11-15T15:00:30.250Z',
    );
    expect(iso(readTime(ctxIn(LA), NONE, '2026-11-09T06:00:00.123456789Z') as Date)).toBe(
      '2026-11-09T06:00:00.123Z',
    );
  });

  it('the leap day reads in a leap year', () => {
    expect(dateIn('2028-02-29', TOKYO)).toMatchObject({ year: 2028, month: 2, day: 29 });
  });
});

describe('readTime: denials throw TimeError', () => {
  it.each([
    ['an impossible day of month', '2026-02-30'],
    ['the leap day outside a leap year', '2026-02-29'],
    ['month 13', '2026-13-01'],
    ['month 00', '2026-00-10'],
    ['day 00', '2026-11-00'],
    ['hour 24', '2026-11-09T24:00'],
    ['minute 60', '2026-11-09T06:60'],
    ['garbage', 'garbage'],
    ['an empty string', ''],
    ['an unpadded day', '2026-11-6'],
    ['an hour with no minutes', '2026-11-09T06'],
    ['a space for the T', '2026-11-09 06:00'],
    ['a short offset', '2026-11-09T06:00+8'],
    ['an impossible date with an offset', '2026-02-30T06:00Z'],
    ['trailing text', '2026-11-09x'],
    ['a fraction with no seconds', '2026-11-09T06:00.5Z'],
    ['an empty fraction', '2026-11-09T06:00:00.Z'],
    ['a ten-digit fraction', '2026-11-09T06:00:00.1234567890Z'],
  ])('%s (%s)', (_label, text) => {
    expect(() => readTime(ctxIn(TOKYO), NONE, text)).toThrow(TimeError);
  });

  it('TimeError is an Error', () => {
    expect(new TimeError('x')).toBeInstanceOf(Error);
  });
});

describe('toString shapes', () => {
  it('a LocalDate prints as YYYY-MM-DD[zone]', () => {
    expect(dateIn('2026-11-06', TOKYO).toString()).toBe('2026-11-06[Asia/Tokyo]');
  });

  it('a LocalDateTime prints as YYYY-MM-DDTHH:MM[zone], zero-padded', () => {
    expect(dateTimeIn('2026-03-08T02:05', NY).toString()).toBe(
      '2026-03-08T02:05[America/New_York]',
    );
  });
});

describe('toInstant', () => {
  it('a LocalDate is its 00:00 in its zone', () => {
    expect(iso(toInstant(dateIn('2026-11-06', TOKYO)))).toBe('2026-11-05T15:00:00.000Z');
    expect(iso(toInstant(dateIn('2026-11-06', MANILA)))).toBe('2026-11-05T16:00:00.000Z');
  });

  it('a LocalDate uses the offset in effect that day (PDT, then PST)', () => {
    expect(iso(toInstant(dateIn('2026-10-23', LA)))).toBe('2026-10-23T07:00:00.000Z');
    expect(iso(toInstant(dateIn('2026-11-09', LA)))).toBe('2026-11-09T08:00:00.000Z');
  });

  it('a LocalDateTime is its wall-clock time in its zone', () => {
    expect(iso(toInstant(dateTimeIn('2026-11-09T14:00', MANILA)))).toBe('2026-11-09T06:00:00.000Z');
    expect(iso(toInstant(dateTimeIn('2026-11-09T14:00', TOKYO)))).toBe('2026-11-09T05:00:00.000Z');
  });

  it('midnight on a spring-forward day still exists (EST)', () => {
    expect(iso(toInstant(dateIn('2026-03-08', NY)))).toBe('2026-03-08T05:00:00.000Z');
  });
});

describe('toInstant across DST (residue C5-02, Temporal "compatible")', () => {
  it.each([
    ['the minute before the gap', '2026-03-08T01:59', '2026-03-08T06:59:00.000Z'],
    ['the start of the gap moves to 03:00 EDT', '2026-03-08T02:00', '2026-03-08T07:00:00.000Z'],
    ['inside the gap moves forward by the gap', '2026-03-08T02:30', '2026-03-08T07:30:00.000Z'],
    ['the end of the gap', '2026-03-08T03:00', '2026-03-08T07:00:00.000Z'],
    ['the minute before the overlap', '2026-11-01T00:59', '2026-11-01T04:59:00.000Z'],
    ['the start of the overlap is the earlier', '2026-11-01T01:00', '2026-11-01T05:00:00.000Z'],
    ['inside the overlap is the earlier', '2026-11-01T01:30', '2026-11-01T05:30:00.000Z'],
    ["the overlap's last minute is the earlier", '2026-11-01T01:59', '2026-11-01T05:59:00.000Z'],
    ['after the overlap is EST', '2026-11-01T02:00', '2026-11-01T07:00:00.000Z'],
  ])('America/New_York: %s', (_label, text, expected) => {
    expect(iso(toInstant(dateTimeIn(text, NY)))).toBe(expected);
  });
});

describe('daysBefore and daysAfter: calendar days, wall clock and zone kept', () => {
  it('days_before(trip.start, 14): 2026-11-06 → 2026-10-23, same zone', () => {
    const v = daysBefore(dateIn('2026-11-06', TOKYO), 14);
    expect(v).toBeInstanceOf(LocalDate);
    expect(v.toString()).toBe('2026-10-23[Asia/Tokyo]');
  });

  it('days_after(trip.start, 3): 2026-11-06 → 2026-11-09', () => {
    expect(daysAfter(dateIn('2026-11-06', TOKYO), 3).toString()).toBe('2026-11-09[Asia/Tokyo]');
  });

  it('n = 0 gives the same date', () => {
    expect(daysAfter(dateIn('2026-11-06', TOKYO), 0).toString()).toBe('2026-11-06[Asia/Tokyo]');
    expect(daysBefore(dateIn('2026-11-06', TOKYO), 0).toString()).toBe('2026-11-06[Asia/Tokyo]');
  });

  it('rolls over a month end', () => {
    expect(daysAfter(dateIn('2026-01-31', TOKYO), 1).toString()).toBe('2026-02-01[Asia/Tokyo]');
    expect(daysBefore(dateIn('2026-03-01', TOKYO), 1).toString()).toBe('2026-02-28[Asia/Tokyo]');
    expect(daysBefore(dateIn('2026-05-01', TOKYO), 1).toString()).toBe('2026-04-30[Asia/Tokyo]');
  });

  it('rolls over a year end, both ways', () => {
    expect(daysAfter(dateIn('2026-12-31', TOKYO), 1).toString()).toBe('2027-01-01[Asia/Tokyo]');
    expect(daysBefore(dateIn('2027-01-01', TOKYO), 1).toString()).toBe('2026-12-31[Asia/Tokyo]');
  });

  it('handles the leap day', () => {
    expect(daysAfter(dateIn('2028-02-28', TOKYO), 1).toString()).toBe('2028-02-29[Asia/Tokyo]');
    expect(daysAfter(dateIn('2026-02-28', TOKYO), 1).toString()).toBe('2026-03-01[Asia/Tokyo]');
    expect(daysBefore(dateIn('2028-03-01', TOKYO), 1).toString()).toBe('2028-02-29[Asia/Tokyo]');
  });

  it('a year of days lands on the same date next year', () => {
    expect(daysAfter(dateIn('2026-11-06', TOKYO), 365).toString()).toBe('2027-11-06[Asia/Tokyo]');
  });

  it('a negative n goes the other way: daysBefore(v, -n) == daysAfter(v, n)', () => {
    const v = dateIn('2026-11-06', TOKYO);
    expect(daysBefore(v, -3).toString()).toBe(daysAfter(v, 3).toString());
    expect(daysAfter(v, -14).toString()).toBe('2026-10-23[Asia/Tokyo]');
  });

  it('a LocalDateTime keeps its time and zone', () => {
    const v = daysBefore(dateTimeIn('2026-11-09T06:30', MANILA), 14);
    expect(v).toBeInstanceOf(LocalDateTime);
    expect(v.toString()).toBe('2026-10-26T06:30[Asia/Manila]');
    expect(daysAfter(dateTimeIn('2026-12-31T23:59', MANILA), 1).toString()).toBe(
      '2027-01-01T23:59[Asia/Manila]',
    );
  });

  it('across DST the result is still midnight (a LocalDate) or the same wall time', () => {
    expect(iso(toInstant(daysBefore(dateIn('2026-11-08', NY), 14)))).toBe(
      '2026-10-25T04:00:00.000Z',
    );
    expect(iso(toInstant(daysBefore(dateTimeIn('2026-11-08T09:00', NY), 14)))).toBe(
      '2026-10-25T13:00:00.000Z',
    );
  });

  it('leaves its input unchanged', () => {
    const v = dateIn('2026-11-06', TOKYO);
    daysBefore(v, 14);
    daysAfter(v, 14);
    expect(v.toString()).toBe('2026-11-06[Asia/Tokyo]');
  });
});

describe('localDateAt: the wall date of an instant in a zone', () => {
  it('the same instant is a different date in Los Angeles and Tokyo', () => {
    const at = new Date('2026-10-01T03:00:00Z');
    expect(localDateAt(at, LA).toString()).toBe('2026-09-30[America/Los_Angeles]');
    expect(localDateAt(at, TOKYO).toString()).toBe('2026-10-01[Asia/Tokyo]');
  });

  it('local midnight starts the new date; the millisecond before is the old one', () => {
    expect(localDateAt(new Date('2026-11-08T15:00:00.000Z'), TOKYO).toString()).toBe(
      '2026-11-09[Asia/Tokyo]',
    );
    expect(localDateAt(new Date('2026-11-08T14:59:59.999Z'), TOKYO).toString()).toBe(
      '2026-11-08[Asia/Tokyo]',
    );
  });

  it('returns a LocalDate', () => {
    expect(localDateAt(new Date('2026-11-08T15:00:00Z'), TOKYO)).toBeInstanceOf(LocalDate);
  });
});

describe('describeTime: the ResolvedTime shapes', () => {
  it('a LocalDate', () => {
    expect(describeTime(dateIn('2026-11-06', TOKYO))).toEqual({
      type: 'date',
      wall: '2026-11-06',
      zone: TOKYO,
      instant: '2026-11-05T15:00:00.000Z',
    });
  });

  it('a LocalDateTime', () => {
    expect(describeTime(dateTimeIn('2026-11-09T06:00', MANILA))).toEqual({
      type: 'local-datetime',
      wall: '2026-11-09T06:00',
      zone: MANILA,
      instant: '2026-11-08T22:00:00.000Z',
    });
  });

  it('an instant has no wall clock and no zone', () => {
    expect(describeTime(new Date('2026-11-15T15:00:00Z'))).toEqual({
      type: 'instant',
      wall: null,
      zone: null,
      instant: '2026-11-15T15:00:00.000Z',
    });
  });

  it('a LocalDateTime in a DST gap keeps its wall clock; its instant moves forward', () => {
    expect(describeTime(dateTimeIn('2026-03-08T02:30', NY))).toEqual({
      type: 'local-datetime',
      wall: '2026-03-08T02:30',
      zone: NY,
      instant: '2026-03-08T07:30:00.000Z',
    });
  });
});
