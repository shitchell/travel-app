/**
 * Hash routes (DESIGN §10 "Routing: by hash", §15.2 "a `#/safe` boot route", design:D142,
 * design:D143; spec-gate digest `.ai/c13-spec.md` GAP-L1, GAP-SF1).
 *
 * GAP-L1: `#/` (the default layout's start page), `#/p/<pageId>`, `#/c/<collection>`,
 * `#/c/<collection>/<recordId>`, each segment URI-encoded, and a `#/safe` prefix on any of them.
 * `parseRoute(hash)` never throws: what it can't read is `{kind: 'unknown', hash}`.
 * `routeHref(route)` is its inverse for every known route.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseRoute, routeHref } from './route.js';
import type { Route } from './route.js';

describe('parseRoute: the start page', () => {
  it.each(['', '#', '#/'])('%j is the start page, not safe', (hash) => {
    expect(parseRoute(hash)).toEqual({ kind: 'start', safe: false });
  });

  it.each(['#/safe', '#/safe/'])('%j is the start page in safe mode (GAP-SF1)', (hash) => {
    expect(parseRoute(hash)).toEqual({ kind: 'start', safe: true });
  });
});

describe('parseRoute: pages, collections and records (GAP-L1)', () => {
  it('#/p/<page> is a layout page', () => {
    expect(parseRoute('#/p/settings')).toEqual({ kind: 'page', safe: false, page: 'settings' });
  });

  it("#/c/<collection> is that collection's list page", () => {
    expect(parseRoute('#/c/field-notes')).toEqual({
      kind: 'collection',
      safe: false,
      collection: 'field-notes',
    });
  });

  it("#/c/<collection>/<id> is that record's detail page", () => {
    expect(parseRoute('#/c/trips/2026-11-harbor-visit')).toEqual({
      kind: 'record',
      safe: false,
      collection: 'trips',
      id: '2026-11-harbor-visit',
    });
  });

  it('a record id is URI-decoded: %7Edemo and ~demo are both the id ~demo', () => {
    const want = { kind: 'record', safe: false, collection: 'users', id: '~demo' };
    expect(parseRoute('#/c/users/%7Edemo')).toEqual(want);
    expect(parseRoute('#/c/users/~demo')).toEqual(want);
  });

  it('an encoded slash stays inside the id', () => {
    expect(parseRoute('#/c/notes/a%2Fb')).toEqual({
      kind: 'record',
      safe: false,
      collection: 'notes',
      id: 'a/b',
    });
  });

  it('the #/safe prefix applies to every route kind', () => {
    expect(parseRoute('#/safe/p/trips')).toEqual({ kind: 'page', safe: true, page: 'trips' });
    expect(parseRoute('#/safe/c/trips')).toEqual({
      kind: 'collection',
      safe: true,
      collection: 'trips',
    });
    expect(parseRoute('#/safe/c/trips/x')).toEqual({
      kind: 'record',
      safe: true,
      collection: 'trips',
      id: 'x',
    });
  });
});

describe('parseRoute: what it cannot read is unknown, never a throw', () => {
  it.each([
    '#/nowhere',
    '#/safety',
    '#/p/',
    '#/c/',
    '#/c/trips/a/b',
    '#/c/users/%E0%A4%A',
    '#c/trips',
  ])('%j is {kind: unknown} keeping the hash', (hash) => {
    expect(parseRoute(hash)).toEqual({ kind: 'unknown', safe: hash.startsWith('#/safe/'), hash });
  });
});

describe('routeHref (GAP-L1)', () => {
  it('writes each route kind in its documented form', () => {
    expect(routeHref({ kind: 'start', safe: false })).toBe('#/');
    expect(routeHref({ kind: 'start', safe: true })).toBe('#/safe');
    expect(routeHref({ kind: 'page', safe: false, page: 'settings' })).toBe('#/p/settings');
    expect(routeHref({ kind: 'collection', safe: false, collection: 'trips' })).toBe('#/c/trips');
    expect(routeHref({ kind: 'record', safe: true, collection: 'users', id: '~demo' })).toBe(
      `#/safe/c/users/${encodeURIComponent('~demo')}`,
    );
  });

  it('URI-encodes every segment, so a slash, a percent or a space in an id stays one segment', () => {
    expect(routeHref({ kind: 'record', safe: false, collection: 'n', id: 'a/b %' })).toBe(
      '#/c/n/a%2Fb%20%25',
    );
  });

  it('round-trips: parseRoute(routeHref(r)) equals r for any known route (fast-check)', () => {
    // Mostly the characters a route treats specially, plus any code point.
    const special = fc.constantFrom('/', '%', '~', ' ', '#', '?', '&', '.', 'a', '\u00e9');
    const seg = fc.oneof(
      fc.string({ minLength: 1, maxLength: 12, unit: special }),
      fc.string({ minLength: 1, maxLength: 24, unit: 'binary' }),
    );
    const route: fc.Arbitrary<Route> = fc.oneof(
      fc.record({ kind: fc.constant('start' as const), safe: fc.boolean() }),
      fc.record({ kind: fc.constant('page' as const), safe: fc.boolean(), page: seg }),
      fc.record({
        kind: fc.constant('collection' as const),
        safe: fc.boolean(),
        collection: seg,
      }),
      fc.record({
        kind: fc.constant('record' as const),
        safe: fc.boolean(),
        collection: seg,
        id: seg,
      }),
    );
    fc.assert(
      fc.property(route, (r) => {
        expect(parseRoute(routeHref(r))).toEqual(r);
      }),
      { numRuns: 500 },
    );
  });
});
