/**
 * C23a (chunk 43 spec S2, S7): what a generated param setting carries for the settings pages, the
 * `group` a declaration may hold, and the edges of the param-key field pattern.
 *
 * - `paramSettings` puts every param on the page `Stuff To Do` (`PARAM_SECTION`), grouped
 *   `View: <name>` / `Scorer: <name>`, and takes the param's own `description` when it declares
 *   one, so a page label is the author's words rather than "The <param> param of ...".
 * - A declaration's optional `group` is a non-empty string.
 * - `PARAM_FIELDS`' value type `scalar` is a boolean, a finite number or a string.
 */
import { describe, expect, it } from 'vitest';
import { fitsType } from './registry.js';
import {
  PARAM_FIELDS,
  PARAM_SECTION,
  SettingsError,
  createSettingsRegistry,
  paramSettings,
} from './settings.js';

type Obj = Record<string, unknown>;
const ALL = ['built-in', 'catalog', 'user', 'trip', 'device'];
const declOf = (fragment: Obj, key: string): Obj => fragment[key] as Obj;

describe('paramSettings: section, group and description (S2)', () => {
  it('a View param is on Stuff To Do, group "View: <name>"', () => {
    const d = declOf(paramSettings('view', 'near', { max_km: 2 }), 'view.near.max_km');
    expect(PARAM_SECTION).toBe('Stuff To Do');
    expect(d).toMatchObject({ section: 'Stuff To Do', group: 'View: near', tier: 'advanced' });
  });

  it('a scorer param is on Stuff To Do, group "Scorer: <name>"', () => {
    const d = declOf(paramSettings('scorer', 'fit', { weight: 1 }), 'scorer.fit.weight');
    expect(d).toMatchObject({ section: 'Stuff To Do', group: 'Scorer: fit' });
  });

  it("takes the param's own description when it declares one", () => {
    const fragment = paramSettings('view', 'near', {
      max_km: { default: 2, min: 0, max: 10, description: 'Farthest distance shown. In km.' },
    });
    expect(declOf(fragment, 'view.near.max_km')).toMatchObject({
      description: 'Farthest distance shown. In km.',
      min: 0,
      max: 10,
    });
  });

  it.each([
    ['no description', { default: 2 }],
    ['a blank description', { default: 2, description: '  ' }],
    ['a non-string description', { default: 2, description: 7 }],
    ['a bare default', 2],
  ])('keeps the generated description for %s', (_what, declared) => {
    const d = declOf(paramSettings('view', 'near', { max_km: declared }), 'view.near.max_km');
    expect(d['description']).toBe('The max_km param of the view near.');
  });

  it('the generated fragment registers, group included', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('view.near', paramSettings('view', 'near', { max_km: 2 }));
    expect(reg.get('view.near.max_km')?.group).toBe('View: near');
  });
});

describe('a declaration may carry a group: a non-empty string', () => {
  const base = { type: 'string', default: 'x', tier: 'basic', levels: ALL, section: 'Privacy' };

  it('a string group registers and is kept', () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('demo', { 'demo.k': { ...base, group: 'Sharing' } });
    expect(reg.get('demo.k')?.group).toBe('Sharing');
  });

  it.each([
    ['an empty group', ''],
    ['a number group', 3],
  ])('%s is refused as bad-declaration', (_what, group) => {
    const reg = createSettingsRegistry();
    const call = () => {
      reg.registerSettings('demo', { 'demo.k': { ...base, group } });
    };
    expect(call).toThrow(SettingsError);
    expect(call).toThrow(/group is a non-empty string/);
    expect(reg.get('demo.k')).toBeUndefined();
  });
});

describe('PARAM_FIELDS: the param-key patterns and their scalar values (S7)', () => {
  it('registers view.*.* and scorer.*.* in collection settings, editable, lww, scalar', () => {
    expect(PARAM_FIELDS.map((r) => r.field).sort()).toEqual(['scorer.*.*', 'view.*.*']);
    for (const r of PARAM_FIELDS) {
      expect(r).toEqual({
        collection: 'settings',
        field: r.field,
        type: 'scalar',
        policy: 'lww',
        kind: 'editable',
      });
    }
  });

  const [scalar] = PARAM_FIELDS;
  if (scalar === undefined) throw new Error('no PARAM_FIELDS');

  it.each([
    ['true', true],
    ['false', false],
    ['zero', 0],
    ['a negative number', -2.5],
    ['an empty string', ''],
    ['a string', 'wide'],
  ])('a scalar fits %s', (_what, value) => {
    expect(fitsType(scalar, value)).toBe(true);
  });

  it.each([
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['an object', { x: 1 }],
    ['an array', [1]],
    ['undefined', undefined],
  ])('a scalar does not fit %s', (_what, value) => {
    expect(fitsType(scalar, value)).toBe(false);
  });
});
