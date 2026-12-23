/**
 * The Evaluator seam and the one CEL table (DESIGN §5.5 "Time functions in CEL", §7; design:D58,
 * design:D67, design:D68, design:D160; residue C5-08, C5-12, C5-13;
 * test-results/c5/contract.md "cel.ts").
 */
import { describe, expect, it } from 'vitest';
import { CEL_TABLE, createEvaluator, nestedSettings } from './cel.js';
import type { CelHost, CelScope } from './cel.js';
import * as core from './index.js';
import { LocalDate, LocalDateTime, TimeError } from './time.js';
import { readTime, resolveDue } from './zones.js';
import type { TimeContext } from './zones.js';

const TOKYO = 'Asia/Tokyo';
const MANILA = 'Asia/Manila';
const LA = 'America/Los_Angeles';
const NOW = Date.parse('2026-10-01T03:00:00Z');

/** Tokyo 11-06..11-09, then Manila from 11-09 with no to (so through trip.end). */
const CTX: TimeContext = {
  trip: {
    id: '2026-11-two-zones',
    name: 'Two zones',
    start: '2026-11-06',
    end: '2026-11-20',
    legs: [
      { location: 'jp.tokyo', from: '2026-11-06', to: '2026-11-09' },
      { location: 'ph.manila', from: '2026-11-09' },
    ],
  },
  locations: {
    jp: { tz: TOKYO, country: 'JP', member_of: ['asia-east'] },
    'jp.tokyo': { parent: 'jp', bugs: 1 },
    ph: { tz: MANILA, country: 'PH', member_of: ['islands'] },
    'ph.manila': { parent: 'ph', bugs: 3, member_of: ['metro'] },
    'ph.manila.airport': { parent: 'ph.manila' },
  },
  deviceZone: LA,
};

const SCOPE: CelScope = { ctx: CTX, nowMs: NOW };
const withVars = (vars: CelScope['vars']): CelScope => ({ ctx: CTX, nowMs: NOW, vars });

const ev = createEvaluator();
const evaluate = (expr: string, scope: CelScope = SCOPE): unknown => ev.evaluate(expr, scope);

/** A LocalDateTime 2026-11-09T06:00 in Manila (2026-11-08T22:00:00.000Z), to pass through `params`. */
function manilaMorning(): LocalDateTime {
  const v = readTime({ ...CTX, deviceZone: MANILA }, { kind: 'none' }, '2026-11-09T06:00');
  if (!(v instanceof LocalDateTime)) throw new Error('expected a LocalDateTime');
  return v;
}

/** Every object key and string value reachable from `value`. */
function strings(value: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (typeof value === 'object' && value !== null && !seen.has(value)) {
    seen.add(value);
    const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
    for (const [k, v] of entries) {
      if (typeof k === 'string') out.push(k);
      strings(v, out, seen);
    }
  }
  return out;
}

describe('CEL_TABLE: one table of variables, types, functions and operators (design:D68)', () => {
  const text = strings(CEL_TABLE).join('\n');
  const names = (n: string): boolean =>
    new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`).test(text);

  it.each(['trip', 'today', 'now', 'location', 'settings', 'params', 'row', 'role'])(
    'declares the variable %s',
    (name) => {
      expect(names(name)).toBe(true);
    },
  );

  it.each([
    'in_location',
    'owned',
    'visit_count',
    'last_visit',
    'tagged',
    'during',
    'date',
    'instant',
    'days_before',
    'days_after',
    'least',
    'greatest',
    'sum',
    'avg',
    'table',
  ])('declares the function %s', (name) => {
    expect(names(name)).toBe(true);
  });

  it.each(['Trip', 'LocalDate', 'LocalDateTime', 'google.protobuf.Timestamp'])(
    'names the type %s',
    (name) => {
      expect(text).toContain(name);
    },
  );

  it.each(['id', 'name', 'start', 'end', 'legs', 'locations', 'countries'])(
    'declares the Trip field %s',
    (name) => {
      expect(names(name)).toBe(true);
    },
  );
});

describe('CEL_TABLE: each name in its own slot, with its type or signature (design:D68)', () => {
  it('variables: exactly these names and types', () => {
    expect(CEL_TABLE.variables).toEqual({
      trip: 'Trip',
      today: 'LocalDate',
      now: 'google.protobuf.Timestamp',
      location: 'dyn',
      settings: 'dyn',
      params: 'dyn',
      row: 'dyn',
      role: 'dyn',
    });
  });

  it('Trip fields: exactly these names and types', () => {
    expect(CEL_TABLE.types.Trip.fields).toEqual({
      id: 'string',
      name: 'string',
      start: 'LocalDate',
      end: 'LocalDate',
      legs: 'list<dyn>',
      locations: 'list<dyn>',
      countries: 'list<string>',
      nights: 'int',
      languages: 'list<string>',
    });
  });

  it('types: LocalDate, LocalDateTime and Trip', () => {
    expect(Object.keys(CEL_TABLE.types).sort()).toEqual(['LocalDate', 'LocalDateTime', 'Trip']);
  });

  it('functions: exactly these signatures', () => {
    expect(CEL_TABLE.functions.map((f) => f.signature).sort()).toEqual(
      [
        'date(string): LocalDate',
        'instant(LocalDate): google.protobuf.Timestamp',
        'instant(LocalDateTime): google.protobuf.Timestamp',
        'days_before(LocalDate, int): LocalDate',
        'days_before(LocalDateTime, int): LocalDateTime',
        'days_after(LocalDate, int): LocalDate',
        'days_after(LocalDateTime, int): LocalDateTime',
        'least(list<dyn>): dyn',
        'greatest(list<dyn>): dyn',
        'sum(list<dyn>): dyn',
        'avg(list<dyn>): double',
        'in_location(string): bool',
        'owned(string): bool',
        'visit_count(string): int',
        'last_visit(string): dyn',
        'tagged(string, string): bool',
        'during(string): bool',
        'table(string, dyn): dyn',
      ].sort(),
    );
  });

  it('operators: == < <= > >= for same-type pairs and both orders against a timestamp', () => {
    const TS = 'google.protobuf.Timestamp';
    const ops = ['==', '<', '<=', '>', '>='];
    const expected = [
      ...ops.map((op) => `LocalDate ${op} LocalDate`),
      ...ops.map((op) => `LocalDateTime ${op} LocalDateTime`),
      ...ops.map((op) => `LocalDate ${op} ${TS}`),
      ...ops.map((op) => `LocalDateTime ${op} ${TS}`),
      // cel-js registers `A == B` for `B == A`, so the timestamp-left `==` is not listed again.
      ...ops.filter((op) => op !== '==').map((op) => `${TS} ${op} LocalDate`),
      ...ops.filter((op) => op !== '==').map((op) => `${TS} ${op} LocalDateTime`),
    ];
    expect(CEL_TABLE.operators.map((o) => o.signature).sort()).toEqual(expected.sort());
  });
});

describe("evaluate: the per-evaluation scope slot (cel.ts's module comment)", () => {
  const tokyoOwner: CelScope = { ...SCOPE, owner: { kind: 'place', location: 'jp.tokyo' } };
  const noPlace: CelScope = { ...SCOPE, owner: { kind: 'none' } };

  it('after a handler throws, a later date() uses the new scope, not a stale one', () => {
    const e = createEvaluator();
    expect(() => e.evaluate("date('2026-02-30')", tokyoOwner)).toThrow();
    expect(String(e.evaluate("date('2026-11-15')", noPlace))).toBe(
      '2026-11-15[America/Los_Angeles]',
    );
  });

  it('a nested evaluate from inside a host function sees its own scope, then the outer one again', () => {
    let inner: unknown;
    const host: CelHost = {
      owned: () => {
        inner = nested.evaluate("date('2026-11-15')", noPlace);
        return true;
      },
    };
    const nested = createEvaluator('cel@1', host);
    const outer = nested.evaluate(
      "owned('x') ? date('2026-11-15') : date('2026-11-16')",
      tokyoOwner,
    );
    expect(String(inner)).toBe('2026-11-15[America/Los_Angeles]');
    expect(String(outer)).toBe('2026-11-15[Asia/Tokyo]');
  });

  it('date() with no owner in the scope takes the place chain (the default owner)', () => {
    const e = createEvaluator();
    e.evaluate("date('2026-11-15')", tokyoOwner);
    expect(String(e.evaluate("date('2026-11-15')", { ctx: CTX, nowMs: NOW }))).toBe(
      '2026-11-15[Asia/Manila]',
    );
  });

  it('check() needs no scope: it never runs a handler (an invalid date literal still checks)', () => {
    const e = createEvaluator();
    expect(e.check("date('2026-02-30')")).toMatchObject({ valid: true, type: 'LocalDate' });
    expect(() => e.evaluate("date('2026-02-30')", SCOPE)).toThrow();
  });
});

describe('check: result types (cel-js type names)', () => {
  it.each([
    ['days_before(trip.start, 14)', 'LocalDate'],
    ['days_after(trip.start, 3)', 'LocalDate'],
    ['trip.start', 'LocalDate'],
    ['trip.end', 'LocalDate'],
    ['today', 'LocalDate'],
    ["date('2026-11-06')", 'LocalDate'],
    ['now', 'google.protobuf.Timestamp'],
    ['instant(trip.start)', 'google.protobuf.Timestamp'],
    ['trip.name', 'string'],
    ['trip.id', 'string'],
    ['days_before(trip.start, 14) == now', 'bool'],
    ['trip.start == instant(trip.end)', 'bool'],
    ['now < trip.start', 'bool'],
    ['trip.start != trip.end', 'bool'],
    ['trip.start <= trip.end', 'bool'],
    ['trip.start >= trip.end', 'bool'],
    ['trip.start > today', 'bool'],
    ["in_location('jp')", 'bool'],
    ["owned('laptop')", 'bool'],
    ["visit_count('museum')", 'int'],
    ["tagged('laptop', 'fragile')", 'bool'],
    ["during('rain')", 'bool'],
    ['avg([1.0, 2.0])', 'double'],
    ["'PH' in trip.countries", 'bool'],
    ['location', 'dyn'],
    ['settings', 'dyn'],
    ['params', 'dyn'],
    ['row', 'dyn'],
    ['role', 'dyn'],
    ["table('clo_for', 5)", 'dyn'],
    ['least([1, 2])', 'dyn'],
    ['greatest([1, 2])', 'dyn'],
    ['sum([1, 2])', 'dyn'],
    ["last_visit('museum')", 'dyn'],
  ])('%s is valid, of type %s', (expr, type) => {
    const r = ev.check(expr);
    expect(r.error, expr).toBeUndefined();
    expect(r.valid).toBe(true);
    expect(r.type).toBe(type);
  });

  it.each([
    ['a string where days_before takes an int', "days_before(trip.start, '14')"],
    ['a LocalDate against an int', 'trip.start == 1'],
    ['LocalDate minus a duration (no such arithmetic)', "trip.start - duration('1h')"],
    ['date() of an int', 'date(1)'],
    ['in_location() of an int', 'in_location(1)'],
    ['an undeclared variable', 'nope'],
    ['an undeclared Trip field', 'trip.nope'],
    ['a parse error', 'days_before('],
    ['unbalanced parentheses', ')))'],
  ])('%s is invalid, with an error', (_label, expr) => {
    const r = ev.check(expr);
    expect(r.valid).toBe(false);
    expect(typeof r.error).toBe('string');
    expect(r.error?.length).toBeGreaterThan(0);
  });

  it('never throws, even on a parse error', () => {
    expect(() => ev.check('days_before(')).not.toThrow();
    expect(() => ev.check('')).not.toThrow();
  });

  it.each([
    'trip.locations.exists(l, l.bugs >= 2)',
    'trip.locations.exists(l, l.indoor.ac_c == 0)',
  ])('the environment-when fixture expression %s type-checks as bool', (expr) => {
    expect(ev.check(expr)).toMatchObject({ valid: true, type: 'bool' });
  });

  it('the capability-target fixture expression type-checks', () => {
    const r = ev.check("table('clo_for', least(trip.legs.map(l, l.climate.lo_c)))");
    expect(r.error).toBeUndefined();
    expect(r.valid).toBe(true);
  });
});

describe('evaluate: values of the variables (contract "Evaluation values")', () => {
  it('trip.start is a LocalDate zoned by the place chain', () => {
    const v = evaluate('trip.start');
    expect(v).toBeInstanceOf(LocalDate);
    expect(String(v)).toBe('2026-11-06[Asia/Tokyo]');
  });

  it('trip.end on a Leg with no to is zoned by that Leg (it runs through trip.end)', () => {
    expect(String(evaluate('trip.end'))).toBe('2026-11-20[Asia/Manila]');
  });

  it('trip.id, trip.name', () => {
    expect(evaluate('trip.id')).toBe('2026-11-two-zones');
    expect(evaluate('trip.name')).toBe('Two zones');
  });

  it("trip.legs carry LocalDate from/to zoned by each Leg's location; a missing to is null", () => {
    expect(String(evaluate('trip.legs[0].from'))).toBe('2026-11-06[Asia/Tokyo]');
    expect(String(evaluate('trip.legs[1].from'))).toBe('2026-11-09[Asia/Manila]');
    expect(evaluate('trip.legs[1].to')).toBeNull();
    expect(evaluate('trip.legs[0].location')).toBe('jp.tokyo');
  });

  // C6 (design:D11, residue C6-10, contract pinned item 8): each Leg's location then its
  // ancestors, then the member_of targets of those (asia-east, metro, islands aren't loaded, so
  // they carry only their id).
  it('trip.locations: each Leg location and its ancestors, then member_of targets, with ids', () => {
    expect(evaluate('trip.locations.map(l, l.id)')).toEqual([
      'jp.tokyo',
      'jp',
      'ph.manila',
      'ph',
      'asia-east',
      'metro',
      'islands',
    ]);
    expect(evaluate('trip.locations.filter(l, has(l.country)).map(l, l.country)')).toEqual([
      'JP',
      'JP',
      'PH',
      'PH',
    ]);
    expect(evaluate('trip.locations.filter(l, has(l.tz)).map(l, l.tz)')).toEqual([
      TOKYO,
      TOKYO,
      MANILA,
      MANILA,
    ]);
  });

  it('trip.nights and trip.languages (C6-10)', () => {
    expect(evaluate('trip.nights')).toBe(14n);
    expect(evaluate('trip.languages')).toEqual([]);
  });

  it('trip.countries: the distinct inherited countries', () => {
    expect(evaluate('trip.countries')).toEqual(['JP', 'PH']);
    expect(evaluate("'PH' in trip.countries")).toBe(true);
  });

  it("today is the device's wall date in the device's zone", () => {
    expect(String(evaluate('today'))).toBe('2026-09-30[America/Los_Angeles]');
  });

  it('now is the scope clock as a Date', () => {
    const v = evaluate('now');
    expect(v).toBeInstanceOf(Date);
    expect((v as Date).getTime()).toBe(NOW);
  });

  it('params, row and role come from scope.vars', () => {
    expect(evaluate('params.x', withVars({ params: { x: 'a' } }))).toBe('a');
    expect(evaluate('row.y', withVars({ row: { y: 'b' } }))).toBe('b');
    expect(evaluate('role.z', withVars({ role: { z: 'c' } }))).toBe('c');
  });

  it('JSON numbers in the context stay doubles', () => {
    // Since C6 the ancestors are on the list too, and jp and ph carry no bugs.
    const v = evaluate('least(trip.locations.filter(l, has(l.bugs)).map(l, l.bugs))');
    expect(typeof v).toBe('number');
    expect(v).toBe(1);
  });
});

describe('evaluate: the time functions', () => {
  it('date() is a LocalDate zoned for the default owner (the place chain)', () => {
    expect(String(evaluate("date('2026-11-15')"))).toBe('2026-11-15[Asia/Manila]');
  });

  it('date() follows scope.owner: a located owner, and a no-place owner', () => {
    const located: CelScope = { ...SCOPE, owner: { kind: 'place', location: 'jp.tokyo' } };
    const none: CelScope = { ...SCOPE, owner: { kind: 'none' } };
    expect(String(evaluate("date('2026-11-15')", located))).toBe('2026-11-15[Asia/Tokyo]');
    expect(String(evaluate("date('2026-11-15')", none))).toBe('2026-11-15[America/Los_Angeles]');
  });

  it('date() of an impossible literal is an evaluation error', () => {
    expect(() => evaluate("date('2026-02-30')")).toThrow();
    expect(() => evaluate("date('garbage')")).toThrow();
  });

  it('instant() of a LocalDate is its midnight', () => {
    expect((evaluate('instant(trip.start)') as Date).toISOString()).toBe(
      '2026-11-05T15:00:00.000Z',
    );
  });

  it('days_before and days_after count calendar days, keeping the zone', () => {
    expect(String(evaluate('days_before(trip.start, 14)'))).toBe('2026-10-23[Asia/Tokyo]');
    expect(String(evaluate('days_after(trip.start, 3)'))).toBe('2026-11-09[Asia/Tokyo]');
    expect(String(evaluate('days_before(trip.start, -1)'))).toBe('2026-11-07[Asia/Tokyo]');
  });

  it('a LocalDateTime (through a dyn) works with days_before and instant', () => {
    const scope = withVars({ params: manilaMorning() });
    const v = evaluate('days_before(params, 1)', scope);
    expect(v).toBeInstanceOf(LocalDateTime);
    expect(String(v)).toBe('2026-11-08T06:00[Asia/Manila]');
    expect((evaluate('instant(params)', scope) as Date).toISOString()).toBe(
      '2026-11-08T22:00:00.000Z',
    );
  });
});

describe('evaluate: the registered comparisons (residue C5-12)', () => {
  it.each([
    ['trip.start == trip.start', true],
    ['trip.start == trip.end', false],
    ['trip.start != trip.end', true],
    ['trip.start != trip.start', false],
    ['trip.start < trip.end', true],
    ['trip.end < trip.start', false],
    ['trip.start <= trip.start', true],
    ['trip.end > trip.start', true],
    ['trip.start >= trip.end', false],
    ["trip.start == date('2026-11-06')", true],
    ['trip.start > now', true],
    ['now < trip.start', true],
    ['trip.start <= now', false],
    ['now >= trip.start', false],
    ['today < now', true],
    ['trip.start == instant(trip.start)', true],
    ['instant(trip.start) == trip.start', true],
    ['days_before(trip.start, 14) < now', false],
  ])('%s → %s', (expr, expected) => {
    expect(evaluate(expr)).toBe(expected);
  });

  it('same-type comparison is wall-clock: a Tokyo and a Manila date on one day are equal', () => {
    const scope: CelScope = { ...SCOPE, owner: { kind: 'place', location: 'ph.manila' } };
    expect(evaluate("trip.start == date('2026-11-06')", scope)).toBe(true);
    expect(evaluate("instant(trip.start) == instant(date('2026-11-06'))", scope)).toBe(false);
  });

  it('LocalDateTime compares with LocalDateTime and with a timestamp', () => {
    const scope = withVars({ params: manilaMorning() });
    expect(evaluate('params == params', scope)).toBe(true);
    // cel-js 8.0.0 types an overloaded call with a `dyn` argument by its first overload
    // (LocalDate here), so the LocalDateTime result is wrapped in dyn() (residue C5-14).
    expect(evaluate('dyn(days_before(params, 1)) < params', scope)).toBe(true);
    expect(evaluate('now < params', scope)).toBe(true);
    expect(evaluate('params < now', scope)).toBe(false);
  });

  // NOW is 2026-10-01T03:00Z, before trip.start (2026-11-05T15:00Z); `params` is set to NOW too.
  it.each([
    ['now == trip.start', false],
    ['now != trip.start', true],
    ['now < trip.start', true],
    ['now <= trip.start', true],
    ['now > trip.start', false],
    ['now >= trip.start', false],
    ['instant(trip.start) == trip.start', true],
    ['instant(trip.start) <= trip.start', true],
    ['instant(trip.start) >= trip.start', true],
    ['instant(trip.start) < trip.start', false],
    ['instant(trip.start) > trip.start', false],
    ["params == date('2026-10-01')", false],
  ])('timestamp on the left, LocalDate on the right: %s → %s', (expr, expected) => {
    expect(evaluate(expr, withVars({ params: new Date(NOW) }))).toBe(expected);
  });

  it.each([
    ['now == params', false],
    ['now != params', true],
    ['now < params', true],
    ['now <= params', true],
    ['now > params', false],
    ['now >= params', false],
    ['instant(params) == params', true],
    ['instant(params) <= params', true],
    ['instant(params) >= params', true],
    ['instant(params) < params', false],
    ['instant(params) > params', false],
  ])('timestamp on the left, LocalDateTime on the right: %s → %s', (expr, expected) => {
    expect(evaluate(expr, withVars({ params: manilaMorning() }))).toBe(expected);
  });

  it('a LocalDate against a LocalDateTime has no overload: an evaluation error', () => {
    expect(() => evaluate('trip.start < params', withVars({ params: manilaMorning() }))).toThrow();
  });
});

describe('evaluate: in_location (DESIGN §7)', () => {
  it.each([
    ['a Leg location itself', 'jp.tokyo', true],
    ['an ancestor of a Leg location', 'jp', true],
    ['a group a Leg location lists in member_of', 'metro', true],
    ['a group an ancestor lists in member_of', 'islands', true],
    ['a child of a Leg location (not an ancestor)', 'ph.manila.airport', false],
    ['an unknown location', 'nowhere', false],
  ])('%s (%s) → %s', (_label, id, expected) => {
    expect(evaluate(`in_location('${id}')`)).toBe(expected);
  });

  it("a Leg's own location is matched even when it is missing from locations", () => {
    const ctx: TimeContext = {
      trip: {
        start: '2026-11-06',
        end: '2026-11-12',
        legs: [{ location: 'ph', from: '2026-11-06' }],
      },
      locations: {},
      deviceZone: LA,
    };
    expect(evaluate("in_location('ph')", { ctx, nowMs: NOW })).toBe(true);
    expect(evaluate("in_location('jp')", { ctx, nowMs: NOW })).toBe(false);
  });
});

describe('evaluate: least, greatest, sum, avg', () => {
  it('least and greatest return the element (ints stay BigInt)', () => {
    expect(evaluate('least([3, 1, 2])')).toBe(1n);
    expect(evaluate('greatest([3, 1, 2])')).toBe(3n);
  });

  it('least and greatest compare mixed ints and doubles numerically', () => {
    expect(evaluate('least(params)', withVars({ params: [2n, 1.5] }))).toBe(1.5);
    expect(evaluate('greatest(params)', withVars({ params: [1.5, 2n] }))).toBe(2n);
  });

  it('least and greatest compare ints above 2^53 exactly', () => {
    expect(evaluate('least([9007199254740993, 9007199254740992])')).toBe(9007199254740992n);
    expect(evaluate('greatest([9007199254740992, 9007199254740993])')).toBe(9007199254740993n);
  });

  it('least and greatest compare a large int against a double exactly', () => {
    // 2^53 as a double equals 9007199254740992n; the int 2^53 + 1 is greater than it.
    const pair = withVars({ params: [9007199254740993n, 9007199254740992] });
    expect(evaluate('least(params)', pair)).toBe(9007199254740992);
    expect(evaluate('greatest(params)', pair)).toBe(9007199254740993n);
    const fraction = withVars({ params: [9007199254740993n, 2.5] });
    expect(evaluate('least(params)', fraction)).toBe(2.5);
    expect(evaluate('greatest(params)', withVars({ params: [3n, 2.5] }))).toBe(3n);
  });

  it('sum of ints that leaves the int64 range is an integer overflow error, as + is', () => {
    expect(() => evaluate('9223372036854775807 + 1')).toThrow('integer overflow');
    expect(() => evaluate('sum([9223372036854775807, 1])')).toThrow('integer overflow');
    expect(() => evaluate('sum([-9223372036854775807, -2])')).toThrow('integer overflow');
    expect(evaluate('sum([9223372036854775806, 1])')).toBe(9223372036854775807n);
  });

  it('sum checks overflow after each addition, as a chain of + does (CR2-2)', () => {
    expect(() => evaluate('9223372036854775807 + 1 - 1')).toThrow('integer overflow');
    expect(() => evaluate('sum([9223372036854775807, 1, -1])')).toThrow('integer overflow');
    expect(() => evaluate('sum([-9223372036854775807, -2, 1])')).toThrow('integer overflow');
  });

  it('sum of ints is an int; sum with a double is a double', () => {
    expect(evaluate('sum([1, 2, 3])')).toBe(6n);
    expect(evaluate('sum(params)', withVars({ params: [1n, 2.5] }))).toBe(3.5);
  });

  it('avg is a double, of ints or mixed numbers', () => {
    expect(evaluate('avg([1, 2])')).toBe(1.5);
    expect(evaluate('avg(params)', withVars({ params: [1n, 2.5] }))).toBe(1.75);
  });

  it.each(['least', 'greatest', 'sum', 'avg'])(
    '%s of an empty list is an evaluation error',
    (fn) => {
      expect(() => evaluate(`${fn}(params)`, withVars({ params: [] }))).toThrow();
    },
  );
});

describe('host functions (residue C5-08)', () => {
  it.each([
    ['owned', "owned('laptop')"],
    ['visit_count', "visit_count('museum')"],
    ['last_visit', "last_visit('museum')"],
    ['tagged', "tagged('laptop', 'fragile')"],
    ['during', "during('rain')"],
    ['table', "table('clo_for', 5)"],
  ])('%s with no host throws, naming the function', (name, expr) => {
    expect(() => evaluate(expr)).toThrow(name);
  });

  const host: CelHost = {
    owned: (roleId: string) => roleId === 'laptop',
    visitCount: () => 3,
    lastVisit: (id: string) => (id === 'museum' ? new Date('2026-09-01T00:00:00Z') : null),
    tagged: (id: string, tag: string) => id === 'laptop' && tag === 'fragile',
    during: (tag: string) => tag === 'rain',
    table: (name: string) => (name === 'clo_for' ? 2.5 : null),
  };
  const hosted = createEvaluator('cel@1', host);
  const run = (expr: string): unknown => hosted.evaluate(expr, SCOPE);

  it('owned returns the host answer', () => {
    expect(run("owned('laptop')")).toBe(true);
    expect(run("owned('tent')")).toBe(false);
  });

  it('visit_count returns the host count as a CEL int', () => {
    expect(Number(run("visit_count('museum')"))).toBe(3);
    expect(run("visit_count('museum') + 1 == 4")).toBe(true);
  });

  it('last_visit returns the host timestamp, or null when never visited', () => {
    expect((run("last_visit('museum')") as Date).toISOString()).toBe('2026-09-01T00:00:00.000Z');
    expect(run("last_visit('beach')")).toBeNull();
  });

  it('tagged and during return the host answers', () => {
    expect(run("tagged('laptop', 'fragile')")).toBe(true);
    expect(run("during('rain')")).toBe(true);
    expect(run("during('snow')")).toBe(false);
  });

  it('table returns the host value', () => {
    expect(run("table('clo_for', 5)")).toBe(2.5);
  });
});

describe('createEvaluator: the dialect registry (design:D67; residue C5-13)', () => {
  it('defaults to cel@1, and names it as its dialect', () => {
    expect(createEvaluator().dialect).toBe('cel@1');
    expect(createEvaluator('cel@1').dialect).toBe('cel@1');
  });

  it.each(['cel@2', 'jexl', ''])('an unregistered dialect %j throws', (dialect) => {
    expect(() => createEvaluator(dialect)).toThrow('unknown expression dialect');
  });
});

describe('resolveDue: a CEL result that is not a time value is denied', () => {
  it.each(['trip.name', '1 + 1', 'true', 'trip.legs'])('{cel: %j} throws TimeError', (cel) => {
    expect(() => resolveDue(CTX, { due: { cel } }, ev, NOW)).toThrow(TimeError);
  });
});

describe('@trip/core re-exports the C5 modules', () => {
  it.each([
    'CEL_TABLE',
    'createEvaluator',
    'findCelFindings',
    'LocalDate',
    'LocalDateTime',
    'TimeError',
    'toInstant',
    'daysBefore',
    'daysAfter',
    'localDateAt',
    'describeTime',
    'zoneFor',
    'readTime',
    'resolveDue',
  ])('exports %s', (name) => {
    expect(Object.keys(core)).toContain(name);
  });
});

// ---------- C23b: CEL `settings` and `location` populated (DESIGN-v25 §15.5 "CEL context"; design:D160) ----------
//
// L2 hypothesis H5 (`.l2/gaps.md`): `CelScope` gains `settings` (the resolved values, flat dotted
// keys) and `location` (the current Location, or null); CEL reads settings nested by the dots.
// `resolvedSettings(stack)` (settings.ts, H3) gives every registered key's winning value. The new
// scope members ride in through a spread, so this file typechecks before they exist. `location` itself
// is filled by C25a's Location Service; C23b carries it from the scope into CEL.

const scoped = (extra: Record<string, unknown>): CelScope => ({ ...SCOPE, ...extra });

function resolvedSettings(stack: unknown): Record<string, unknown> {
  const fn = (core as unknown as Record<string, unknown>)['resolvedSettings'];
  if (typeof fn !== 'function') throw new Error('@trip/core does not export resolvedSettings yet');
  return (fn as (s: unknown) => Record<string, unknown>)(stack);
}

describe('CEL settings: reads typed values from the scope (C23b acceptance)', () => {
  const settings = { 'ui.rating_steppers': true, 'ui.tab_cap': 6, 'ui.label': 'compact' };

  it('a boolean setting reads as a CEL bool', () => {
    const v = evaluate('settings.ui.rating_steppers', scoped({ settings }));
    expect(v).toBe(true);
  });

  it('a boolean setting drives a condition', () => {
    expect(evaluate('settings.ui.rating_steppers && true', scoped({ settings }))).toBe(true);
    expect(
      evaluate(
        '!settings.ui.rating_steppers',
        scoped({ settings: { 'ui.rating_steppers': false } }),
      ),
    ).toBe(true);
  });

  it('a number setting compares as a number', () => {
    expect(evaluate('settings.ui.tab_cap > 5', scoped({ settings }))).toBe(true);
    expect(evaluate('settings.ui.tab_cap < 5', scoped({ settings }))).toBe(false);
  });

  it('a string setting reads as a string', () => {
    expect(evaluate("settings.ui.label == 'compact'", scoped({ settings }))).toBe(true);
  });

  it('end to end: the stack’s winning value (user over built-in) is what CEL reads', () => {
    const reg = core.createSettingsRegistry();
    reg.registerSettings('ui', {
      'ui.rating_steppers': {
        type: 'boolean',
        default: false,
        tier: 'basic',
        levels: ['built-in', 'user'],
        section: 'S',
      },
      'ui.tab_cap': {
        type: 'number',
        default: 4,
        tier: 'basic',
        levels: ['built-in', 'user'],
        section: 'S',
      },
    });
    const stack = core.buildSettingsStack({
      registry: reg,
      levels: { user: { 'ui.rating_steppers': true } },
    });
    const flat = resolvedSettings(stack);
    expect(flat).toEqual({ 'ui.rating_steppers': true, 'ui.tab_cap': 4 });
    expect(evaluate('settings.ui.rating_steppers', scoped({ settings: flat }))).toBe(true);
    expect(evaluate('settings.ui.tab_cap == 4', scoped({ settings: flat }))).toBe(true);
  });
});

describe('CEL settings: a number setting is a CEL double, whatever its value (C23b review F1)', () => {
  it('a whole-number setting mixes with double arithmetic', () => {
    const settings = { 'ui.tab_cap': 4 };
    expect(evaluate('settings.ui.tab_cap * 1.5 > 5.5', scoped({ settings }))).toBe(true);
  });
});

describe('nestedSettings: a key that is another key’s prefix keeps its value (C23b review F7)', () => {
  it('a deeper key is not written into the shorter key’s object value', () => {
    expect(nestedSettings({ 'a.b': { x: 1 }, 'a.b.c': 2 })).toEqual({ a: { b: { x: 1n } } });
  });
});

describe('CEL location: the current Location from the scope (C23b; filled by C25a)', () => {
  it('reads the given location’s fields', () => {
    const location = { id: 'harbor', country: 'XX' };
    expect(evaluate("location.id == 'harbor'", scoped({ location }))).toBe(true);
    expect(evaluate("location.country == 'XX'", scoped({ location }))).toBe(true);
  });
});
