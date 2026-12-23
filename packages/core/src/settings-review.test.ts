/**
 * Chunk 43 (C23a) review round 1, the core half:
 *
 * - COR-1: a generated param setting exists only where the fold's `view.*.*` / `scorer.*.*`
 *   pattern accepts it: the View/scorer id and the param name are plain ids and the default is a
 *   JSON scalar (boolean, finite number, string). Anything else is not generated, so pages and
 *   `validateSettingsChange` treat it as unknown. `opRefusal(op, fields)` tells the app whether
 *   the fold would accept an op (`locate` and the value check), before it enqueues one.
 * - COR-4: `validateSettingsChange` refuses a number outside a declaration's `min`/`max`.
 * - UX1: a param group and the default description name the View or scorer by its `name`.
 * - A declaration may carry `label` (a non-empty string) and `enum_labels` (value → text).
 */
import { describe, expect, it } from 'vitest';
import type { Op } from './index.js';
import {
  EDITABLE_FIELDS,
  createSettingsRegistry,
  opRefusal,
  paramFragments,
  paramSettings,
  settingsFields,
  validateSettingsChange,
  withParamSettings,
} from './index.js';

type Obj = Record<string, unknown>;
const ALL = ['built-in', 'catalog', 'user', 'trip', 'device'];

describe('COR-1: only params the fold accepts are generated', () => {
  const registry = () =>
    withParamSettings(createSettingsRegistry(), {
      view: {
        v1: {
          params: {
            kinds: ['food', 'sight'],
            box: { a: 1 },
            boxed: { default: [1] },
            'min km': 2,
            infinite: Infinity,
            nan: Number.NaN,
            ok: 2,
            flag: { default: true },
            word: 'x',
          },
        },
        'my.view': { params: { x: 1 } },
        'a b': { params: { x: 1 } },
        constructor: { params: { x: 1 } },
      },
      scorer: { s1: { params: { __proto__x: 1, prototype: 2, w: 3 } } },
    });

  it('registers a plain-id View param with a scalar default', () => {
    const keys = registry().keys().sort();
    expect(keys).toEqual([
      'scorer.s1.__proto__x',
      'scorer.s1.w',
      'view.v1.flag',
      'view.v1.ok',
      'view.v1.word',
    ]);
  });

  it.each([
    'view.v1.kinds',
    'view.v1.box',
    'view.v1.boxed',
    'view.v1.min km',
    'view.v1.infinite',
    'view.v1.nan',
    'view.my.view.x',
    'view.a b.x',
    'view.constructor.x',
    'scorer.s1.prototype',
  ])('%s is not generated, so validateSettingsChange calls it unknown', (key) => {
    const reg = registry();
    expect(reg.get(key)).toBeUndefined();
    expect(validateSettingsChange(reg, 'user', { [key]: 1 })).toMatchObject([
      { code: 'unknown-key', key },
    ]);
  });

  it('paramSettings itself gives nothing for a non-plain name', () => {
    expect(paramSettings('view', 'my.view', { x: 1 })).toEqual({});
    expect(paramSettings('scorer', '', { x: 1 })).toEqual({});
  });

  it('paramFragments skips a record whose params give no setting', () => {
    expect(paramFragments('view', { 'my.view': { params: { x: 1 } } })).toEqual([]);
  });
});

describe('opRefusal: whether the fold would accept an op (for the app, before it enqueues)', () => {
  const fields = () => [...EDITABLE_FIELDS, ...settingsFields(createSettingsRegistry())];
  const op = (field: string, over: Obj = {}): Op =>
    ({
      target: { collection: 'settings', key: { file: 'user' } },
      field,
      op: 'set',
      value: 1,
      ...over,
    }) as unknown as Op;

  it('an op the fold takes: undefined', () => {
    expect(opRefusal(op('view.v1.ok'), fields())).toBeUndefined();
  });

  it('a param key the pattern refuses: unknown-field', () => {
    expect(opRefusal(op('view.my.view.x'), fields())).toBe('unknown-field');
    expect(opRefusal(op('view.v1.min km'), fields())).toBe('unknown-field');
  });

  it('a value the registration refuses: bad-value', () => {
    expect(opRefusal(op('view.v1.ok', { value: [1] }), fields())).toBe('bad-value');
  });

  it('an op kind the fold has no rule for: unsupported-op', () => {
    expect(opRefusal(op('view.v1.ok', { op: 'insert' }), fields())).toBe('unsupported-op');
  });

  it('an unset of a required field: bad-value', () => {
    const unset = {
      target: { collection: 'trips', key: { id: 't1' } },
      field: 'start',
      op: 'unset',
    } as unknown as Op;
    expect(opRefusal(unset, fields())).toBe('bad-value');
    expect(opRefusal({ ...unset, field: 'notes' }, fields())).toBeUndefined();
  });

  it('a bad key: bad-key; no such collection: unknown-collection', () => {
    expect(
      opRefusal(
        op('view.v1.ok', { target: { collection: 'settings', key: { file: '' } } }),
        fields(),
      ),
    ).toBe('bad-key');
    expect(opRefusal(op('view.v1.ok', { target: { collection: 'nope', key: {} } }), fields())).toBe(
      'unknown-collection',
    );
  });

  it('defaults to EDITABLE_FIELDS', () => {
    expect(opRefusal(op('view.v1.ok'))).toBe('unknown-collection');
  });
});

describe('COR-4: validateSettingsChange refuses a number outside min/max', () => {
  const registry = () =>
    withParamSettings(createSettingsRegistry(), {
      view: { 'bulk-items': { params: { least: { default: 4, min: 1, max: 5 }, free: 3 } } },
    });

  it.each([
    [99, 'above'],
    [0, 'below'],
  ])('%s is out-of-range (%s)', (value) => {
    const problems = validateSettingsChange(registry(), 'user', { 'view.bulk-items.least': value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ code: 'out-of-range', key: 'view.bulk-items.least' });
    expect(problems[0]?.message).toContain('1');
    expect(problems[0]?.message).toContain('5');
  });

  it.each([1, 3, 5])('%s, inside the range (ends included), passes', (value) => {
    expect(validateSettingsChange(registry(), 'user', { 'view.bulk-items.least': value })).toEqual(
      [],
    );
  });

  it('a param with no range takes any number', () => {
    expect(validateSettingsChange(registry(), 'user', { 'view.bulk-items.free': -99 })).toEqual([]);
  });

  it('only a min, or only a max, bounds one end', () => {
    const reg = createSettingsRegistry();
    const d = { type: 'number', default: 2, tier: 'basic', levels: ALL, section: 'S' };
    reg.registerSettings('demo', { 'demo.lo': { ...d, min: 1 }, 'demo.hi': { ...d, max: 3 } });
    expect(validateSettingsChange(reg, 'user', { 'demo.lo': 0 })).toMatchObject([
      { code: 'out-of-range' },
    ]);
    expect(validateSettingsChange(reg, 'user', { 'demo.lo': 100 })).toEqual([]);
    expect(validateSettingsChange(reg, 'user', { 'demo.hi': 4 })).toMatchObject([
      { code: 'out-of-range' },
    ]);
    expect(validateSettingsChange(reg, 'user', { 'demo.hi': -100 })).toEqual([]);
  });

  it('the wrong type is still wrong-type, not out-of-range', () => {
    expect(
      validateSettingsChange(registry(), 'user', { 'view.bulk-items.least': 'x' }),
    ).toMatchObject([{ code: 'wrong-type' }]);
  });
});

describe('UX1: a param group and description name the View or scorer by its name', () => {
  it('paramFragments uses the record name for the group and the description', () => {
    const [frag] = paramFragments('view', {
      'bulk-items': { name: 'Bulk items', params: { least: 4 } },
    });
    expect(frag?.namespace).toBe('view.bulk-items');
    expect(frag?.fragment['view.bulk-items.least']).toMatchObject({
      group: 'View: Bulk items',
      description: 'The least param of the view Bulk items.',
    });
  });

  it('a scorer with a name: "Scorer: <name>"', () => {
    const [frag] = paramFragments('scorer', { fit: { name: 'Fit score', params: { w: 1 } } });
    expect(frag?.fragment['scorer.fit.w']).toMatchObject({ group: 'Scorer: Fit score' });
  });

  it.each([
    ['no name', {}],
    ['a blank name', { name: '  ' }],
    ['a non-string name', { name: 7 }],
  ])('%s: the id', (_what, extra) => {
    const [frag] = paramFragments('view', { near: { ...extra, params: { max_km: 2 } } });
    expect(frag?.fragment['view.near.max_km']).toMatchObject({
      group: 'View: near',
      description: 'The max_km param of the view near.',
    });
  });

  it('paramSettings takes the name as its fourth argument', () => {
    expect(
      paramSettings('view', 'near', { max_km: 2 }, 'Nearby')['view.near.max_km'],
    ).toMatchObject({ group: 'View: Nearby' });
  });

  it('withParamSettings carries the name through', () => {
    const reg = withParamSettings(createSettingsRegistry(), {
      view: { 'bulk-items': { name: 'Bulk items', params: { least: 4 } } },
    });
    expect(reg.get('view.bulk-items.least')?.group).toBe('View: Bulk items');
  });
});

describe('a declaration may carry label and enum_labels', () => {
  const base = { type: 'string', default: 'a', tier: 'basic', levels: ALL, section: 'S' };
  const register = (extra: Obj) => {
    const reg = createSettingsRegistry();
    reg.registerSettings('demo', { 'demo.x': { ...base, enum: ['a', 'b'], ...extra } });
    return reg.get('demo.x');
  };

  it('keeps a label and enum_labels', () => {
    expect(register({ label: 'Ex', enum_labels: { a: 'Ay', b: 'Bee' } })).toMatchObject({
      label: 'Ex',
      enum_labels: { a: 'Ay', b: 'Bee' },
    });
  });

  it.each([
    ['an empty label', { label: '' }, 'label is a non-empty string'],
    ['a non-string label', { label: 3 }, 'label is a non-empty string'],
    ['enum_labels a list', { enum_labels: ['Ay'] }, 'enum_labels maps values to text'],
    ['enum_labels a string', { enum_labels: 'Ay' }, 'enum_labels maps values to text'],
    ['a non-string enum label', { enum_labels: { a: 1 } }, 'enum_labels maps values to text'],
  ])('%s is a bad declaration', (_what, extra, message) => {
    expect(() => register(extra)).toThrow(message);
  });
});
