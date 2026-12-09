/**
 * `checkRepeat(rule)`: the `CH1` subset of RFC 5545 RRULE a Task's `repeat` may use (residue
 * C6-09; DESIGN §5.2 "Recurrence"; test-results/c6/contract.md "Core API" and its last CLI bullet).
 *
 * A rule is `;`-separated `NAME=VALUE` parts, names and values case-insensitive, no `RRULE:`
 * prefix. `FREQ` is required (DAILY or WEEKLY); `INTERVAL` a positive integer; `BYHOUR` a comma
 * list of 0-23; `BYDAY` a comma list of MO..SU with no ordinal; `UNTIL` a date, a floating
 * date-time or a UTC one, naming a real calendar day and time. Anything else is refused with a
 * message. The trip-end comparison of `UNTIL` is the resolver's, not this function's.
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

type CheckRepeat = (rule: string) => { ok: true } | { ok: false; message: string };

const checkRepeat: CheckRepeat = (rule) => {
  const fn = (core as unknown as { checkRepeat?: CheckRepeat }).checkRepeat;
  if (typeof fn !== 'function') throw new Error('@trip/core does not export checkRepeat yet');
  return fn(rule);
};

function expectAccepted(rule: string): void {
  expect(checkRepeat(rule), rule).toEqual({ ok: true });
}

function expectRefused(rule: string): void {
  const res = checkRepeat(rule);
  expect(res.ok, rule).toBe(false);
  if (res.ok) return;
  expect(typeof res.message, rule).toBe('string');
  expect(res.message.length, rule).toBeGreaterThan(0);
}

describe('checkRepeat accepts each CH1 part and form', () => {
  it.each(['FREQ=DAILY', 'FREQ=WEEKLY'])('FREQ alone: %s', (rule) => {
    expectAccepted(rule);
  });

  it.each(['FREQ=DAILY;INTERVAL=1', 'FREQ=WEEKLY;INTERVAL=2', 'FREQ=DAILY;INTERVAL=10'])(
    'INTERVAL, a positive integer: %s',
    (rule) => {
      expectAccepted(rule);
    },
  );

  it.each(['FREQ=DAILY;BYHOUR=0', 'FREQ=DAILY;BYHOUR=21', 'FREQ=DAILY;BYHOUR=23'])(
    'BYHOUR, one hour from 0 to 23: %s',
    (rule) => {
      expectAccepted(rule);
    },
  );

  it('BYHOUR, a comma list of hours', () => {
    expectAccepted('FREQ=DAILY;BYHOUR=8,12,20');
  });

  it.each(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])('BYDAY, each weekday: %s', (day) => {
    expectAccepted(`FREQ=WEEKLY;BYDAY=${day}`);
  });

  it('BYDAY, a comma list of weekdays', () => {
    expectAccepted('FREQ=WEEKLY;BYDAY=MO,WE,FR');
  });

  it('UNTIL, a date', () => {
    expectAccepted('FREQ=DAILY;UNTIL=20261122');
  });

  it('UNTIL, a floating date-time', () => {
    expectAccepted('FREQ=DAILY;BYHOUR=21;UNTIL=20261122T210000');
  });

  it('UNTIL, a UTC date-time', () => {
    expectAccepted('FREQ=DAILY;BYHOUR=21;UNTIL=20261122T210000Z');
  });

  it('UNTIL on a leap day is a real calendar day', () => {
    expectAccepted('FREQ=DAILY;UNTIL=20280229');
  });

  it('UNTIL at the last second of a day', () => {
    expectAccepted('FREQ=DAILY;UNTIL=20261122T235959');
  });

  it('every part at once', () => {
    expectAccepted('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;BYHOUR=9,21;UNTIL=20261122T210000Z');
  });

  it('parts in any order (FREQ need not come first)', () => {
    expectAccepted('BYHOUR=21;UNTIL=20261122;FREQ=DAILY');
  });
});

describe('checkRepeat: names and values are case-insensitive', () => {
  it.each([
    'freq=daily',
    'Freq=Weekly',
    'freq=daily;byhour=21',
    'FREQ=weekly;byday=mo,fr',
    'Freq=Daily;Interval=2;ByDay=Tu;ByHour=7',
    'freq=daily;until=20261122t210000z',
  ])('%s', (rule) => {
    expectAccepted(rule);
  });
});

describe('checkRepeat refuses what C6-09 lists', () => {
  it.each([
    'FREQ=DAILY;COUNT=3',
    'FREQ=DAILY;BYMINUTE=30',
    'FREQ=WEEKLY;WKST=MO',
    'FREQ=DAILY;BYMONTHDAY=1',
    'FREQ=DAILY;BYSETPOS=1',
  ])('an unknown part (COUNT and the rest of RFC 5545): %s', (rule) => {
    expectRefused(rule);
  });

  it.each(['FREQ=DAILY;FREQ=WEEKLY', 'FREQ=DAILY;BYHOUR=9;BYHOUR=21', 'FREQ=DAILY;freq=DAILY'])(
    'a repeated part: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it.each(['FREQ=', 'FREQ=DAILY;BYHOUR=', 'FREQ=DAILY;UNTIL=', 'FREQ=DAILY;INTERVAL='])(
    'an empty value: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it('an empty rule', () => {
    expectRefused('');
  });

  it('a part that is not NAME=VALUE', () => {
    expectRefused('FREQ=DAILY;BYHOUR');
  });

  it.each(['RRULE:FREQ=DAILY', 'rrule:FREQ=DAILY;BYHOUR=21'])('an RRULE: prefix: %s', (rule) => {
    expectRefused(rule);
  });

  it.each(['BYHOUR=21', 'INTERVAL=2', 'UNTIL=20261122', 'BYDAY=MO'])('FREQ missing: %s', (rule) => {
    expectRefused(rule);
  });

  it.each(['FREQ=MONTHLY', 'FREQ=YEARLY', 'FREQ=HOURLY', 'FREQ=MINUTELY', 'FREQ=SECONDLY'])(
    'FREQ not DAILY or WEEKLY: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it.each([
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=DAILY;INTERVAL=1.5',
    'FREQ=DAILY;INTERVAL=-1',
    'FREQ=DAILY;INTERVAL=two',
  ])('INTERVAL zero, negative or not an integer: %s', (rule) => {
    expectRefused(rule);
  });

  it.each(['FREQ=DAILY;BYHOUR=24', 'FREQ=DAILY;BYHOUR=9,24', 'FREQ=DAILY;BYHOUR=-1'])(
    'BYHOUR outside 0-23: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it.each(['FREQ=WEEKLY;BYDAY=1MO', 'FREQ=WEEKLY;BYDAY=-1FR', 'FREQ=WEEKLY;BYDAY=MO,+2TU'])(
    'BYDAY with an ordinal: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it('BYDAY naming no weekday', () => {
    expectRefused('FREQ=WEEKLY;BYDAY=XX');
  });

  it.each(['FREQ=DAILY;UNTIL=20260230', 'FREQ=DAILY;UNTIL=20270229', 'FREQ=DAILY;UNTIL=20261131'])(
    'UNTIL on an impossible calendar day: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it.each(['FREQ=DAILY;UNTIL=20261122T240000', 'FREQ=DAILY;UNTIL=20261122T216000'])(
    'UNTIL at an impossible time of day: %s',
    (rule) => {
      expectRefused(rule);
    },
  );

  it.each([
    'FREQ=DAILY;UNTIL=2026-11-22',
    'FREQ=DAILY;UNTIL=20261122T2100',
    'FREQ=DAILY;UNTIL=20261122T210000+0900',
  ])('UNTIL in none of the three forms: %s', (rule) => {
    expectRefused(rule);
  });
});
