/**
 * Monotonic ULIDs (DESIGN §13.1 "ULIDs are generated monotonically from the last persisted ID";
 * residue C7-10). The expected time prefix is encoded by hand here (`encodeTime`), never by the code
 * under test.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isUlid, nextUlid, ulidTime } from './index.js';

const RUNS = { seed: 20261209, numRuns: 300 };

/** The 32-symbol alphabet: digits, then A-Z without I, L, O and U. */
const ALPHABET = [
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).filter(
    (c) => !['I', 'L', 'O', 'U'].includes(c),
  ),
].join('');
const SHAPE = new RegExp(`^[${ALPHABET}]{26}$`);
const MAX_TIME = 2 ** 48 - 1;
const T0 = Date.UTC(2026, 10, 23, 8, 14, 3, 120);

/** `ms` as 10 symbols, most significant first. */
function encodeTime(ms: number): string {
  let out = '';
  let rest = ms;
  for (let i = 0; i < 10; i++) {
    out = (ALPHABET[rest % 32] ?? '?') + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** A base-32 string plus one (no overflow handling: the tests keep clear of it). */
function increment(text: string): string {
  const digits = Array.from({ length: text.length }, (_, i) => ALPHABET.indexOf(text.charAt(i)));
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = digits[i] ?? 0;
    if (d < 31) {
      digits[i] = d + 1;
      break;
    }
    digits[i] = 0;
  }
  return digits.map((d) => ALPHABET[d] ?? '?').join('');
}

/** A deterministic random source in [0, 1) from a seed. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('the hand encoder (a check on the fixture, not the code)', () => {
  it('encodes known times', () => {
    expect(encodeTime(0)).toBe('0000000000');
    expect(encodeTime(32)).toBe('0000000010');
    expect(encodeTime(MAX_TIME)).toBe(`7${'Z'.repeat(9)}`);
    expect(ALPHABET).toHaveLength(32);
  });
});

describe('nextUlid (C7-10)', () => {
  it('is 26 symbols of the ULID alphabet', () => {
    const id = nextUlid(null, T0, seeded(1));
    expect(id).toHaveLength(26);
    expect(id).toMatch(SHAPE);
  });

  it('starts with the time prefix encoding nowMs', () => {
    expect(nextUlid(null, T0, seeded(1)).slice(0, 10)).toBe(encodeTime(T0));
    expect(nextUlid(null, 0, seeded(1)).slice(0, 10)).toBe('0000000000');
  });

  it('a later ms: a new time prefix, still > last', () => {
    const last = nextUlid(null, T0, seeded(1));
    const next = nextUlid(last, T0 + 1, seeded(2));
    expect(next.slice(0, 10)).toBe(encodeTime(T0 + 1));
    expect(next > last).toBe(true);
  });

  it("within the same ms: same time prefix, random part = last's + 1", () => {
    const last = nextUlid(null, T0, () => 0.25);
    const next = nextUlid(last, T0, () => 0.25);
    expect(next.slice(0, 10)).toBe(last.slice(0, 10));
    expect(next.slice(10)).toBe(increment(last.slice(10)));
    expect(next > last).toBe(true);
  });

  it("wall clock behind last: keeps last's time prefix, random part + 1", () => {
    const last = nextUlid(null, T0, () => 0.25);
    const next = nextUlid(last, T0 - 60_000, () => 0.25);
    expect(next.slice(0, 10)).toBe(encodeTime(T0));
    expect(next.slice(10)).toBe(increment(last.slice(10)));
  });

  it('property: over arbitrary (even backwards) wall clocks, ids strictly increase and keep the max time seen', () => {
    const CASE = fc.tuple(
      fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) }),
      fc.array(fc.integer({ min: -2000, max: 2000 }), { minLength: 1, maxLength: 50 }),
      fc.integer(),
    );
    fc.assert(
      fc.property(CASE, ([base, steps, seed]) => {
        const random = seeded(seed);
        let last: string | null = null;
        let wall = base;
        let maxTime = -1;
        for (const step of steps) {
          wall += step;
          const id: string = nextUlid(last, wall, random);
          maxTime = Math.max(maxTime, wall);
          expect(id).toMatch(SHAPE);
          expect(ulidTime(id)).toBe(maxTime);
          if (last !== null) expect(id > last).toBe(true);
          last = id;
        }
      }),
      RUNS,
    );
  });
});

describe('ulidTime (C7-10)', () => {
  it('property: round-trips the time of nextUlid over the whole 48-bit range', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MAX_TIME }), fc.integer(), (ms, seed) => {
        expect(ulidTime(nextUlid(null, ms, seeded(seed)))).toBe(ms);
      }),
      RUNS,
    );
  });

  it('reads the time from a hand-encoded prefix', () => {
    expect(ulidTime(`${encodeTime(T0)}0000000000000000`)).toBe(T0);
  });

  it.each([
    ['empty text', ''],
    ['not a ULID', 'not-a-ulid'],
    ['25 symbols', '0000000000000000000000000'],
    ['an excluded letter', '0000000000000000000000000I'],
  ])('is NaN for %s', (_label, text) => {
    expect(ulidTime(text)).toBeNaN();
  });
});

describe('isUlid (C7-10)', () => {
  it('accepts 26 symbols of the alphabet', () => {
    expect(isUlid('01J0000000000000000000000A')).toBe(true);
    expect(isUlid(`${encodeTime(T0)}0000000000000000`)).toBe(true);
    expect(isUlid(nextUlid(null, T0, seeded(3)))).toBe(true);
  });

  it.each([
    ['25 symbols', '01J000000000000000000000A'],
    ['27 symbols', '01J00000000000000000000000A'],
    ['lower case', '01j0000000000000000000000a'],
    ['an I', '01J0000000000000000000000I'],
    ['an L', '01J0000000000000000000000L'],
    ['an O', '01J0000000000000000000000O'],
    ['a U', '01J0000000000000000000000U'],
    ['a dash', '01J000000000000000000000-A'],
  ])('rejects %s', (_label, text) => {
    expect(isUlid(text)).toBe(false);
  });

  it.each([
    ['a number', 42],
    ['null', null],
    ['undefined', undefined],
    ['an object', { id: '01J0000000000000000000000A' }],
  ])('rejects %s (not a string)', (_label, value) => {
    expect(isUlid(value)).toBe(false);
  });
});
