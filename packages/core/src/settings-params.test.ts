/**
 * Scorer and View `params` become generated settings, and a View reads its params through the
 * settings stack (DESIGN-v25 §15.5 "Scorers and Views own their parameters", §15.2; design:D146,
 * design:D159; plan-v0.2 C23b).
 *
 * L2 hypotheses (`.l2/gaps.md` H2, H3, H4, H6):
 * - the key forms are `scorer.<name>.<param>` (DESIGN) and `view.<name>.<param>` (H2);
 * - `paramSettings(kind, name, params)` gives a settings fragment, one declaration per param; a
 *   param is a bare default (`2.5`) or `{default, min?, max?}` (H3);
 * - `paramValues(stack, kind, name, params)` gives each param's resolved value (H3);
 * - `loadPlugins` registers the generated settings of every `views` and `scorers` default (H4);
 * - `evaluateView`'s input takes `params`, overlaid on the View's own defaults, and `where` reads
 *   them as `params.<name>` (H6).
 * New exports are read off the module so this file typechecks before they exist.
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import {
  buildSettingsStack,
  createEvaluator,
  createSettingsRegistry,
  loadPlugins,
} from './index.js';
import type { CelScope, Evaluator, SettingsStack } from './index.js';

type Obj = Record<string, unknown>;

function exported(name: string): (...args: unknown[]) => unknown {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as (...args: unknown[]) => unknown;
}

type Kind = 'scorer' | 'view';
const paramSettings = (kind: Kind, name: string, params: Obj): Obj =>
  exported('paramSettings')(kind, name, params) as Obj;
const paramValues = (stack: SettingsStack, kind: Kind, name: string, params: Obj): Obj =>
  exported('paramValues')(stack, kind, name, params) as Obj;

interface ViewSection {
  section: unknown;
  items: Obj[];
}
type ViewResult =
  { ok: true; sections: ViewSection[] } | { ok: false; error: { code: string; message: string } };
interface ViewInput {
  sources: Record<string, readonly Obj[]>;
  evaluator: Evaluator;
  scope: Omit<CelScope, 'vars'>;
  params?: Obj;
}
const evaluateView = (view: unknown, input: ViewInput): ViewResult =>
  exported('evaluateView')(view, input) as ViewResult;

const SCOPE: Omit<CelScope, 'vars'> = {
  ctx: {
    trip: { id: 't', start: '2026-07-10', end: '2026-07-14', legs: [] },
    locations: {},
    deviceZone: 'UTC',
  },
  nowMs: Date.parse('2026-07-01T00:00:00Z'),
};

/** A View with one param, read by its `where`. Distances are doubles, so int/double never mix. */
const NEAR = {
  source: 'places',
  where: 'row.km < params.max_km',
  params: { max_km: 2.5 },
};
const PLACES: Obj[] = [
  { id: 'cafe', km: 1.5 },
  { id: 'museum', km: 3.5 },
  { id: 'harbor', km: 7.5 },
];

const ids = (r: ViewResult): unknown[] => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
  return r.sections.flatMap((s) => s.items.map((i) => i['id']));
};

const runNear = (params?: Obj): ViewResult =>
  evaluateView(NEAR, {
    sources: { places: PLACES },
    evaluator: createEvaluator(),
    scope: SCOPE,
    ...(params === undefined ? {} : { params }),
  });

describe('paramSettings: each declared param becomes a generated setting (design:D159)', () => {
  it('a scorer param is keyed scorer.<name>.<param>, typed and defaulted from its declaration', () => {
    const fragment = paramSettings('scorer', 'relevance', { hard: 3.5 });
    expect(Object.keys(fragment)).toEqual(['scorer.relevance.hard']);
    expect(fragment['scorer.relevance.hard']).toMatchObject({ type: 'number', default: 3.5 });
  });

  it('a View param is keyed view.<name>.<param> (H2)', () => {
    const fragment = paramSettings('view', 'now', { nearby_km: 2, undated_last: true });
    expect(Object.keys(fragment).sort()).toEqual(['view.now.nearby_km', 'view.now.undated_last']);
    expect(fragment['view.now.undated_last']).toMatchObject({ type: 'boolean', default: true });
  });

  it('a {default, min, max} param keeps its range for the slider', () => {
    const fragment = paramSettings('scorer', 'relevance', {
      soft: { default: 1.5, min: 0, max: 10 },
    });
    expect(fragment['scorer.relevance.soft']).toMatchObject({
      type: 'number',
      default: 1.5,
      min: 0,
      max: 10,
    });
  });

  it('the fragment registers: settable at the user level, with a non-empty section', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('scorer.relevance', paramSettings('scorer', 'relevance', { hard: 3.5 }));
    const decl = reg.get('scorer.relevance.hard');
    expect(decl?.levels).toContain('user');
    expect(typeof decl?.section).toBe('string');
    expect(decl?.section.length).toBeGreaterThan(0);
  });
});

describe('loadPlugins: built-in Views and scorers contribute their params as settings (H4)', () => {
  it('a views default with params registers view.<name>.<param> in the host registry', () => {
    const host = loadPlugins([
      {
        name: 'p',
        register: (api) => {
          api.registerDefaults('views', { near: NEAR });
        },
      },
    ]);
    expect(host.settings.get('view.near.max_km')).toMatchObject({ type: 'number', default: 2.5 });
    expect(host.warnings).toEqual([]);
  });

  it('a scorers default with params registers scorer.<name>.<param>', () => {
    const host = loadPlugins([
      {
        name: 'p',
        register: (api) => {
          api.registerDefaults('scorers', {
            relevance: { expr: 'row.weight * params.hard', params: { hard: 3.5 } },
          });
        },
      },
    ]);
    expect(host.settings.get('scorer.relevance.hard')).toMatchObject({ default: 3.5 });
  });
});

describe('a View param set in the settings layer changes the View result (C23b acceptance)', () => {
  it('with no input params, where reads the View’s own default (params.max_km = 2.5)', () => {
    expect(ids(runNear())).toEqual(['cafe']);
  });

  it('paramValues on an empty stack gives the View’s defaults', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('view.near', paramSettings('view', 'near', NEAR.params));
    const stack = buildSettingsStack({ registry: reg });
    expect(paramValues(stack, 'view', 'near', NEAR.params)).toEqual({ max_km: 2.5 });
  });

  it('view.near.max_km set at the user level widens the result', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('view.near', paramSettings('view', 'near', NEAR.params));
    const stack = buildSettingsStack({
      registry: reg,
      levels: { user: { 'view.near.max_km': 5.5 } },
    });
    const params = paramValues(stack, 'view', 'near', NEAR.params);
    expect(params).toEqual({ max_km: 5.5 });
    expect(ids(runNear(params))).toEqual(['cafe', 'museum']);
  });

  it('a trip-level value beats the user’s for the same param', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('view.near', paramSettings('view', 'near', NEAR.params));
    const stack = buildSettingsStack({
      registry: reg,
      levels: { user: { 'view.near.max_km': 5.5 }, trip: { 'view.near.max_km': 9.5 } },
    });
    expect(ids(runNear(paramValues(stack, 'view', 'near', NEAR.params)))).toEqual([
      'cafe',
      'museum',
      'harbor',
    ]);
  });

  it('input params overlay the View’s defaults per param (an unset one keeps its default)', () => {
    const two = {
      source: 'places',
      where: 'row.km < params.max_km && row.km > params.min_km',
      params: { max_km: 2.5, min_km: 0.5 },
    };
    const res = evaluateView(two, {
      sources: { places: PLACES },
      evaluator: createEvaluator(),
      scope: SCOPE,
      params: { max_km: 8.5 },
    });
    expect(ids(res)).toEqual(['cafe', 'museum', 'harbor']);
  });
});

// C23b review F1: a `number` param is a CEL double whatever its value, so a whole number a user
// sets still mixes with double arithmetic (`dyn<double> * dyn<int>` has no overload).
describe('a number param reaches CEL as a double, by its declaration (C23b review F1)', () => {
  const SCALED = {
    source: 'places',
    where: 'row.km * params.factor < 10.0',
    params: { factor: 1.5 },
  };
  const run = (params?: Obj): ViewResult =>
    evaluateView(SCALED, {
      sources: { places: PLACES },
      evaluator: createEvaluator(),
      scope: SCOPE,
      ...(params === undefined ? {} : { params }),
    });

  it('the declared default (1.5) evaluates', () => {
    expect(ids(run())).toEqual(['cafe', 'museum']);
  });

  it('a whole-number user value (factor: 2, through the stack) still evaluates', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('view.scaled', paramSettings('view', 'scaled', SCALED.params));
    const stack = buildSettingsStack({
      registry: reg,
      levels: { user: { 'view.scaled.factor': 2 } },
    });
    const params = paramValues(stack, 'view', 'scaled', SCALED.params);
    expect(params).toEqual({ factor: 2 });
    expect(ids(run(params))).toEqual(['cafe', 'museum']);
  });

  it('a whole-number default mixes with a double row value', () => {
    const view = {
      source: 'places',
      where: 'row.km * params.factor < 10.0',
      params: { factor: 2 },
    };
    const res = evaluateView(view, {
      sources: { places: PLACES },
      evaluator: createEvaluator(),
      scope: SCOPE,
    });
    expect(ids(res)).toEqual(['cafe', 'museum']);
  });
});
