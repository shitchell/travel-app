/**
 * C14 part B, the trip page's unit-level shapes (plan v0.1 C14; DESIGN §15.2 "QueryList", §15.5
 * `ui.rating_steppers`, §15.6 "the packing-row steppers are hidden by default (a setting)", §21
 * phase 1 "one trip page, a `QueryList` over the `loadout` View (group by kit), ticks, and u/i
 * steppers (setting)"; design:D146, design:D163; spec-gate choices `.ai/c14-spec.md` GAP-B1-GAP-B4).
 *
 * The journeys (rate 4/5 → op → fold → bundle; reword a Task → its tick survives) are in
 * tests/e2e/trip-page.spec.ts; these are the cheaper proofs of the shapes they rely on.
 */
import { loadPlugins, resolveSetting } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveFor } from './host/model.js';
import { checkProps } from './host/props-schema.js';
import { parseRoute, routeHref } from './host/route.js';
import type { Route } from './host/route.js';
import { register as appWidgets } from './widgets/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TRIP = '2026-12-kit-check';
const KEY = 'ui.rating_steppers';

const host = () =>
  loadPlugins([
    { name: 'core-plugins', register: corePlugins },
    { name: 'app-widgets', register: appWidgets },
  ]);

type Obj = Record<string, unknown>;
const readJson = (...parts: string[]): Obj =>
  JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8')) as Obj;

describe('the trip page route (GAP-B1)', () => {
  it("#/t/<trip> is that trip's page", () => {
    expect(parseRoute(`#/t/${TRIP}`)).toEqual({ kind: 'trip', safe: false, trip: TRIP });
  });

  it('#/safe/t/<trip> is the trip page in safe mode', () => {
    expect(parseRoute(`#/safe/t/${TRIP}`)).toEqual({ kind: 'trip', safe: true, trip: TRIP });
  });

  it('the trip id segment is URI-decoded', () => {
    expect(parseRoute('#/t/a%20b')).toEqual({ kind: 'trip', safe: false, trip: 'a b' });
  });

  it.each(['#/t', '#/t/', `#/t/${TRIP}/extra`])(
    '%j is unknown (no trip, or a trailing segment)',
    (hash) => {
      expect(parseRoute(hash).kind).toBe('unknown');
    },
  );

  it('routeHref is its inverse, encoding the trip id', () => {
    const plain = { kind: 'trip', safe: false, trip: TRIP } as unknown as Route;
    const odd = { kind: 'trip', safe: true, trip: 'a b/c' } as unknown as Route;
    expect(routeHref(plain)).toBe(`#/t/${TRIP}`);
    expect(routeHref(odd)).toBe('#/safe/t/a%20b%2Fc');
    expect(parseRoute(routeHref(odd))).toEqual(odd);
  });
});

describe('the rating steppers setting (design:D163; DESIGN §15.5; GAP-B2)', () => {
  it('ui.rating_steppers is declared in defaults/settings/ui.json: boolean, default false, user-settable', () => {
    const decl = readJson('defaults', 'settings', 'ui.json')[KEY] as Obj | undefined;
    expect(decl).toBeDefined();
    expect(decl?.['type']).toBe('boolean');
    expect(decl?.['default']).toBe(false);
    expect(decl?.['levels']).toEqual(expect.arrayContaining(['built-in', 'user']));
  });

  it('with no stored settings it resolves to false from the built-in layer (hidden by default)', () => {
    const { stack } = resolveFor(host(), {}, '~demo', false);
    expect(resolveSetting(stack, KEY)).toEqual({ key: KEY, value: false, layer: 'built-in' });
  });

  it("a user-level true wins over the built-in, naming layer 'user'", () => {
    const files = {
      '~demo/settings/user.json': { $schema: 'urn:trip:schema:settings', v: 1, [KEY]: true },
    };
    const { stack } = resolveFor(host(), files, '~demo', false);
    expect(resolveSetting(stack, KEY)).toEqual({ key: KEY, value: true, layer: 'user' });
  });

  it('safe mode ignores the stored true (defaults only)', () => {
    const files = {
      '~demo/settings/user.json': { $schema: 'urn:trip:schema:settings', v: 1, [KEY]: true },
    };
    const { stack } = resolveFor(host(), files, '~demo', true);
    expect(resolveSetting(stack, KEY)).toMatchObject({ key: KEY, value: false });
  });
});

describe('the QueryList widget (design:D146; DESIGN §15.2; GAP-B3)', () => {
  const queryList = () =>
    host()
      .widgets()
      .find((w) => w.spec.name === 'QueryList');
  /** The registered QueryList's propsSchema; fails when there is none (no vacuous refusal). */
  const schema = (): unknown => {
    const s = queryList()?.spec.propsSchema;
    expect(s, 'QueryList declares a propsSchema').toBeDefined();
    return s;
  };

  it('is registered through registerWidget, with a component', () => {
    const w = queryList();
    expect(w).toBeDefined();
    expect(typeof w?.component).toBe('function');
  });

  it("its propsSchema takes {view: 'loadout'}", () => {
    expect(checkProps(schema(), { view: 'loadout' })).toEqual([]);
  });

  it('its propsSchema takes the optional template and show_all', () => {
    expect(
      checkProps(schema(), {
        view: 'loadout',
        template: 'loadout.terse',
        show_all: true,
      }),
    ).toEqual([]);
  });

  it('its propsSchema refuses a missing view', () => {
    expect(checkProps(schema(), {}).length).toBeGreaterThan(0);
  });

  it('its propsSchema refuses a view that is not a string', () => {
    expect(checkProps(schema(), { view: 3 }).length).toBeGreaterThan(0);
  });

  it('its propsSchema refuses an unknown prop', () => {
    expect(checkProps(schema(), { view: 'loadout', bogus: 1 }).length).toBeGreaterThan(0);
  });
});

describe('the built-in layout has one trip page (DESIGN §21 phase 1; GAP-B4)', () => {
  const pages = () => readJson('defaults', 'layouts', 'default.json')['pages'] as Obj;

  it("declares a page 'trip'", () => {
    expect(Object.keys(pages())).toContain('trip');
  });

  it('the trip page holds a QueryList instance \'loadout\' over the loadout View, titled "Packing list" (chunk 26 C2)', () => {
    const trip = pages()['trip'] as Obj | undefined;
    const widgets = (trip?.['widgets'] ?? []) as Obj[];
    expect(widgets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'loadout',
          w: 'QueryList',
          props: { view: 'loadout', title: 'Packing list' },
        }),
      ]),
    );
  });

  it('every widget the trip page names is registered', () => {
    const trip = pages()['trip'] as Obj | undefined;
    const names = new Set(
      host()
        .widgets()
        .map((w) => w.spec.name),
    );
    const used = ((trip?.['widgets'] ?? []) as Obj[]).map((w) => String(w['w']));
    expect(used.length).toBeGreaterThan(0);
    for (const w of used) expect(names, w).toContain(w);
  });
});
