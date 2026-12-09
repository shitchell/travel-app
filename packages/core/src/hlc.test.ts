/**
 * Hybrid logical clocks (DESIGN §13.1; residue C7-01, C7-10): the text form, the order, ticking and
 * observing, and the clock-skew bound. Expected HLC strings are built by hand here (`hlc()`), never
 * by the code under test.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CLOCK_SKEW_BOUND_MS,
  compareHlc,
  formatHlc,
  hlcObserve,
  hlcTick,
  parseHlc,
} from './index.js';

const RUNS = { seed: 20261209, numRuns: 300 };

const DEV_A = '01J0000000000000000000000A';
const DEV_B = '01J0000000000000000000000B';
const DEV_Z = '01J0000000000000000000000Z';
const T0 = Date.UTC(2026, 10, 23, 8, 14, 3, 120);
const DAY = 24 * 3_600_000;
/** C7-01's bound, from the export: its value is asserted once, below (review SF4). */
const BOUND = CLOCK_SKEW_BOUND_MS;

/** An HLC's text form, by hand: ISO ms Z, a 4-digit counter, the device id. */
const hlc = (ms: number, counter: number, dev: string): string =>
  `${new Date(ms).toISOString()}/${String(counter).padStart(4, '0')}/${dev}`;

/** The device part of an HLC, or undefined when it doesn't parse. */
const devOf = (text: string): string | undefined => {
  const parsed = parseHlc(text);
  if (parsed === null) return undefined;
  const { dev } = parsed;
  return dev;
};

const MS = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) });
const COUNTER = fc.integer({ min: 0, max: 9999 });
const DEV = fc.constantFrom(DEV_A, DEV_B, DEV_Z);
const HLC = fc.tuple(MS, COUNTER, DEV).map(([ms, c, d]) => hlc(ms, c, d));

describe('CLOCK_SKEW_BOUND_MS (C7-01)', () => {
  it('is 24 hours in milliseconds', () => {
    expect(CLOCK_SKEW_BOUND_MS).toBe(86_400_000);
  });
});

describe('parseHlc / formatHlc (C7-10)', () => {
  it("parses DESIGN §13.1's example into ms, counter and device", () => {
    expect(parseHlc('2026-11-23T08:14:03.120Z/0003/01JD2Y8V7K0000000000000000')).toEqual({
      ms: Date.parse('2026-11-23T08:14:03.120Z'),
      counter: 3,
      dev: '01JD2Y8V7K0000000000000000',
    });
  });

  it('formats ms, counter and device as ISO ms Z / 4-digit counter / device', () => {
    expect(formatHlc({ ms: T0, counter: 7, dev: DEV_A })).toBe(
      `2026-11-23T08:14:03.120Z/0007/${DEV_A}`,
    );
  });

  it('round-trips: formatHlc(parseHlc(s)) === s and parseHlc(formatHlc(h)) equals h', () => {
    fc.assert(
      fc.property(MS, COUNTER, DEV, (ms, counter, dev) => {
        const text = hlc(ms, counter, dev);
        const parsed = parseHlc(text);
        expect(parsed).toEqual({ ms, counter, dev });
        expect(formatHlc({ ms, counter, dev })).toBe(text);
      }),
      RUNS,
    );
  });

  it.each([
    ['empty text', ''],
    ['not an HLC', 'yesterday'],
    ['no milliseconds', `2026-11-23T08:14:03Z/0003/${DEV_A}`],
    ['an offset instead of Z', `2026-11-23T08:14:03.120+01:00/0003/${DEV_A}`],
    ['a 1-digit counter', `2026-11-23T08:14:03.120Z/3/${DEV_A}`],
    ['a 5-digit counter', `2026-11-23T08:14:03.120Z/00003/${DEV_A}`],
    ['a non-numeric counter', `2026-11-23T08:14:03.120Z/00a3/${DEV_A}`],
    ['no device', '2026-11-23T08:14:03.120Z/0003/'],
    ['two parts only', '2026-11-23T08:14:03.120Z/0003'],
    ['an impossible month', `2026-13-23T08:14:03.120Z/0003/${DEV_A}`],
  ])('rejects %s with null', (_label, text) => {
    expect(parseHlc(text)).toBeNull();
  });
});

describe('compareHlc (C7-10)', () => {
  it('orders by ms first, whatever the counter and device', () => {
    expect(compareHlc(hlc(T0, 9999, DEV_B), hlc(T0 + 1, 0, DEV_A))).toBeLessThan(0);
    expect(compareHlc(hlc(T0 + 1, 0, DEV_A), hlc(T0, 9999, DEV_B))).toBeGreaterThan(0);
  });

  it('orders by counter when ms ties, whatever the device', () => {
    expect(compareHlc(hlc(T0, 2, DEV_B), hlc(T0, 10, DEV_A))).toBeLessThan(0);
    expect(compareHlc(hlc(T0, 10, DEV_A), hlc(T0, 2, DEV_B))).toBeGreaterThan(0);
  });

  it('orders by device (string order) when ms and counter tie', () => {
    expect(compareHlc(hlc(T0, 3, DEV_A), hlc(T0, 3, DEV_B))).toBeLessThan(0);
    expect(compareHlc(hlc(T0, 3, DEV_B), hlc(T0, 3, DEV_A))).toBeGreaterThan(0);
  });

  it('is 0 for equal HLCs', () => {
    expect(compareHlc(hlc(T0, 3, DEV_A), hlc(T0, 3, DEV_A))).toBe(0);
  });

  it('property: agrees with the (ms, counter, device) tuple order, in both directions', () => {
    fc.assert(
      fc.property(MS, COUNTER, DEV, MS, COUNTER, DEV, (m1, c1, d1, m2, c2, d2) => {
        const want = m1 !== m2 ? m1 - m2 : c1 !== c2 ? c1 - c2 : d1 < d2 ? -1 : d1 > d2 ? 1 : 0;
        const got = compareHlc(hlc(m1, c1, d1), hlc(m2, c2, d2));
        expect(Math.sign(got)).toBe(Math.sign(want));
        expect(Math.sign(compareHlc(hlc(m2, c2, d2), hlc(m1, c1, d1)))).toBe(-Math.sign(want));
      }),
      RUNS,
    );
  });

  it('throws on an unparseable HLC', () => {
    // A valid pair compares, so the throws below come from the bad input, not a missing function.
    expect(compareHlc(hlc(T0, 0, DEV_A), hlc(T0, 0, DEV_A))).toBe(0);
    expect(() => compareHlc('yesterday', hlc(T0, 0, DEV_A))).toThrow();
    expect(() => compareHlc(hlc(T0, 0, DEV_A), 'yesterday')).toThrow();
  });
});

describe('hlcTick (C7-10)', () => {
  it('with no last HLC: the wall clock, counter 0, this device', () => {
    expect(hlcTick(null, T0, DEV_A)).toBe(hlc(T0, 0, DEV_A));
  });

  it('wall clock ahead of last: the wall clock, counter 0', () => {
    expect(hlcTick(hlc(T0, 5, DEV_B), T0 + 1, DEV_A)).toBe(hlc(T0 + 1, 0, DEV_A));
  });

  it("wall clock equal to last's ms: last's counter + 1", () => {
    expect(hlcTick(hlc(T0, 3, DEV_B), T0, DEV_A)).toBe(hlc(T0, 4, DEV_A));
  });

  it("wall clock behind last: keeps last's ms, counter + 1", () => {
    expect(hlcTick(hlc(T0, 3, DEV_B), T0 - 5000, DEV_A)).toBe(hlc(T0, 4, DEV_A));
  });

  it('counter past 9999 rolls over to ms + 1, counter 0', () => {
    expect(hlcTick(hlc(T0, 9999, DEV_A), T0, DEV_A)).toBe(hlc(T0 + 1, 0, DEV_A));
    expect(hlcTick(hlc(T0, 9999, DEV_A), T0 - DAY, DEV_A)).toBe(hlc(T0 + 1, 0, DEV_A));
  });

  it('property: ticks over arbitrary (even backwards) wall clocks strictly increase, never behind the wall clock', () => {
    const CASE = fc.tuple(
      fc.option(HLC, { nil: null }),
      fc.array(fc.integer({ min: -3000, max: 3000 }), { minLength: 1, maxLength: 40 }),
      MS,
    );
    fc.assert(
      fc.property(CASE, ([start, steps, base]) => {
        let last = start;
        let wall = base;
        for (const step of steps) {
          wall += step;
          const next = hlcTick(last, wall, DEV_A);
          const parsed = parseHlc(next);
          expect(parsed).not.toBeNull();
          expect(devOf(next)).toBe(DEV_A);
          expect(parsed?.ms ?? -1).toBeGreaterThanOrEqual(wall);
          if (last !== null) expect(compareHlc(next, last)).toBeGreaterThan(0);
          last = next;
        }
      }),
      RUNS,
    );
  });
});

describe('hlcObserve (C7-10, C7-01)', () => {
  it('a remote ahead in ms: takes its ms, its counter + 1', () => {
    expect(hlcObserve(hlc(T0, 2, DEV_A), hlc(T0 + 500, 7, DEV_B), T0, DEV_A)).toBe(
      hlc(T0 + 500, 8, DEV_A),
    );
  });

  it('remote and last share the max ms: 1 + the larger counter', () => {
    expect(hlcObserve(hlc(T0, 2, DEV_A), hlc(T0, 7, DEV_B), T0 - 10, DEV_A)).toBe(
      hlc(T0, 8, DEV_A),
    );
    expect(hlcObserve(hlc(T0, 9, DEV_A), hlc(T0, 7, DEV_B), T0 - 10, DEV_A)).toBe(
      hlc(T0, 10, DEV_A),
    );
  });

  it('the wall clock ahead of both: the wall clock, counter 0', () => {
    expect(hlcObserve(hlc(T0, 2, DEV_A), hlc(T0, 7, DEV_B), T0 + 1, DEV_A)).toBe(
      hlc(T0 + 1, 0, DEV_A),
    );
  });

  it('no last HLC: past the remote', () => {
    expect(hlcObserve(null, hlc(T0 + 500, 7, DEV_B), T0, DEV_A)).toBe(hlc(T0 + 500, 8, DEV_A));
  });

  it('a remote exactly CLOCK_SKEW_BOUND_MS ahead of the wall clock is observed', () => {
    const remote = hlc(T0 + BOUND, 4, DEV_B);
    expect(hlcObserve(hlc(T0, 0, DEV_A), remote, T0, DEV_A)).toBe(hlc(T0 + BOUND, 5, DEV_A));
  });

  it('a remote more than CLOCK_SKEW_BOUND_MS ahead is ignored: same as hlcTick', () => {
    const last = hlc(T0, 3, DEV_A);
    const remote = hlc(T0 + BOUND + 1, 4, DEV_B);
    expect(hlcObserve(last, remote, T0, DEV_A)).toBe(hlcTick(last, T0, DEV_A));
    expect(hlcObserve(last, remote, T0, DEV_A)).toBe(hlc(T0, 4, DEV_A));
  });

  it('an unparseable remote is ignored: same as hlcTick', () => {
    const last = hlc(T0, 3, DEV_A);
    expect(hlcObserve(last, 'yesterday', T0, DEV_A)).toBe(hlc(T0, 4, DEV_A));
  });

  it('property: within the bound, the result is > last and > remote, never behind the wall clock', () => {
    const CASE = fc.tuple(
      fc.option(HLC, { nil: null }),
      MS,
      fc.integer({ min: -DAY, max: BOUND }),
      COUNTER,
      DEV,
    );
    fc.assert(
      fc.property(CASE, ([last, now, ahead, rc, rd]) => {
        const remote = hlc(now + ahead, rc, rd);
        const out = hlcObserve(last, remote, now, DEV_A);
        expect(devOf(out)).toBe(DEV_A);
        expect(parseHlc(out)?.ms ?? -1).toBeGreaterThanOrEqual(now);
        expect(compareHlc(out, remote)).toBeGreaterThan(0);
        if (last !== null) expect(compareHlc(out, last)).toBeGreaterThan(0);
      }),
      RUNS,
    );
  });

  it('property: past the bound, the remote is ignored (the result equals hlcTick)', () => {
    const CASE = fc.tuple(
      fc.option(HLC, { nil: null }),
      MS,
      fc.integer({ min: BOUND + 1, max: 10 * DAY }),
      COUNTER,
    );
    fc.assert(
      fc.property(CASE, ([last, now, ahead, rc]) => {
        const remote = hlc(now + ahead, rc, DEV_B);
        expect(hlcObserve(last, remote, now, DEV_A)).toBe(hlcTick(last, now, DEV_A));
      }),
      RUNS,
    );
  });
});
