/**
 * Settings and layout-position ops through the existing op/fold path (DESIGN §13.1, §13.2,
 * §15.2, §15.5; design:D144, design:D156; residue C7-03, C7-04, C7-13, R4-28; spec-gate digest
 * `.ai/c13-spec.md` S8, GAP-S1, GAP-S4).
 *
 * GAP-S1: a settings op is `target: {collection: "settings", key: {file}}`, `field: <setting
 * key>`, `op: set|unset`; its table is `settings/<file>.json`, `{ "$schema":
 * "urn:trip:schema:settings", "v": 1, "<key>": value }`. The registrations come from the settings
 * registry (`settingsFields`): one per key whose `levels` include `user`, typed from its fragment.
 *
 * GAP-S4: each widget's position is its own field, `widgets@.<id>`, in `layouts` (registered in
 * `EDITABLE_FIELDS`), key `{file, page}`; its table is `layouts/<file>.json` at
 * `/pages/<page>/widgets@.<id>`, value exactly one of `{after}`, `{before}` (a non-empty string),
 * `{first: true}`, `{last: true}`.
 *
 * Fixtures: user `~demo`, devices `01J…A` and `01J…B`, page `start`; ops written by hand.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FieldRegistration, FoldFilesResult, Op, QuarantineFile } from './index.js';
import { EDITABLE_FIELDS, createAjv, foldFiles, locate } from './index.js';
import { createSettingsRegistry, settingsFields } from './settings.js';

type Obj = Record<string, unknown>;

const USER = '~demo';
const DEV_A = '01J0000000000000000000000A';
const DEV_B = '01J0000000000000000000000B';
const PAGE = 'start';
const T0 = Date.UTC(2026, 10, 23, 8, 0, 0, 0);
const NOW = T0 + 3_600_000;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function base32(n: number, width: number): string {
  let out = '';
  let rest = n;
  for (let i = 0; i < width; i++) {
    out = (ALPHABET[rest % 32] ?? '?') + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}
const id = (n: number): string => `01JE${'0'.repeat(14)}${base32(n, 8)}`;
const hlc = (ms: number, dev: string): string => `${new Date(ms).toISOString()}/0000/${dev}`;

function settingOp(n: number, field: string, value: unknown, over: Obj = {}): Obj {
  return {
    v: 1,
    id: id(n),
    dev: DEV_A,
    hlc: hlc(T0 + n, DEV_A),
    actor: USER,
    target: { collection: 'settings', key: { file: 'user' } },
    field,
    op: 'set',
    value,
    ...over,
  };
}

function positionOp(n: number, widget: string, value: unknown, over: Obj = {}): Obj {
  return settingOp(n, `widgets@.${widget}`, value, {
    target: { collection: 'layouts', key: { file: 'user', page: PAGE } },
    ...over,
  });
}

const ALL = ['built-in', 'catalog', 'user', 'trip', 'device'];
function registrations(): FieldRegistration[] {
  const reg = createSettingsRegistry();
  const d = { tier: 'basic', description: 'd', section: 'S', levels: ALL };
  reg.registerSettings('demo', {
    'demo.count': { ...d, type: 'number', default: 4 },
    'demo.flag': { ...d, type: 'boolean', default: false },
    'demo.label': { ...d, type: 'string', default: 'plain' },
    'demo.mode': { ...d, type: 'string', default: 'auto', enum: ['light', 'dark', 'auto'] },
    'demo.device_only': { ...d, type: 'string', default: 'x', levels: ['built-in', 'device'] },
  });
  return settingsFields(reg);
}

const jsonl = (...ops: unknown[]): string => ops.map((o) => `${JSON.stringify(o)}\n`).join('');
const opFile = (dev: string): string => `ops/${dev}/2026-11.jsonl`;

function run(
  files: Record<string, string>,
  registry?: readonly FieldRegistration[],
): FoldFilesResult {
  return foldFiles({
    user: USER,
    nowMs: NOW,
    files,
    registry: registry ?? [...EDITABLE_FIELDS, ...registrations()],
  });
}

const reasonOf = (r: FoldFilesResult, n: number): string | undefined =>
  (r.files['state/quarantine.json'] as QuarantineFile | undefined)?.ops[id(n)]?.reason;

let validator: ((doc: unknown) => string | null) | undefined;
function schemaErrors(doc: unknown): string | null {
  if (validator === undefined) {
    const ajv = createAjv();
    const dir = join(ROOT, 'schema');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      ajv.addSchema(JSON.parse(readFileSync(join(dir, f), 'utf8')) as object);
    }
    validator = (d) => {
      const sid = (d as Obj)['$schema'];
      const v = typeof sid === 'string' ? ajv.getSchema(sid) : undefined;
      if (v === undefined) return 'no schema';
      return v(d) ? null : JSON.stringify(v.errors);
    };
  }
  return validator(doc);
}

describe('settingsFields: the settings registrations (GAP-S1)', () => {
  it('one registration per user-level key, typed from its fragment, in collection settings', () => {
    const regs = registrations();
    // Plus the two param-key patterns every settingsFields carries (C23a S7, C23b-05), and the
    // stale-key unset pattern `**` (C23a review COR-2).
    expect(regs.map((r) => r.field).sort()).toEqual([
      '**',
      'demo.count',
      'demo.flag',
      'demo.label',
      'demo.mode',
      'scorer.*.*',
      'view.*.*',
    ]);
    expect(regs.find((r) => r.field === 'demo.count')).toMatchObject({
      collection: 'settings',
      type: 'number',
      policy: 'lww',
      kind: 'editable',
    });
    expect(regs.find((r) => r.field === 'demo.mode')?.enum).toEqual(['light', 'dark', 'auto']);
  });

  it('locate puts a setting at settings/<file>.json, pointer /<key>', () => {
    expect(locate(settingOp(1, 'demo.count', 6) as Op, registrations())).toMatchObject({
      file: 'settings/user.json',
      pointer: '/demo.count',
    });
  });
});

describe('a settings op folds (S8; R4-28)', () => {
  it('a set writes settings/user.json with $schema and v, which the schema accepts', () => {
    const r = run({ [opFile(DEV_A)]: jsonl(settingOp(1, 'demo.count', 6)) });
    expect(r.diagnostics.applied).toBe(1);
    expect(r.files['settings/user.json']).toEqual({
      $schema: 'urn:trip:schema:settings',
      v: 1,
      'demo.count': 6,
    });
    expect(schemaErrors(r.files['settings/user.json'])).toBeNull();
  });

  it('a later set of the same key wins (LWW), another key is kept', () => {
    const r = run({
      [opFile(DEV_A)]: jsonl(
        settingOp(1, 'demo.count', 6),
        settingOp(2, 'demo.label', 'x'),
        settingOp(3, 'demo.count', 7),
      ),
    });
    expect(r.files['settings/user.json']).toMatchObject({ 'demo.count': 7, 'demo.label': 'x' });
  });

  it('an unset removes the key from the table', () => {
    const unset: Obj = { ...settingOp(1, 'demo.count', null), op: 'unset' };
    delete unset['value'];
    const r = run({
      'settings/user.json': JSON.stringify({
        $schema: 'urn:trip:schema:settings',
        v: 1,
        'demo.count': 6,
        'demo.flag': true,
      }),
      [opFile(DEV_A)]: jsonl(unset),
    });
    const table = r.files['settings/user.json'] as Obj;
    expect(Object.hasOwn(table, 'demo.count')).toBe(false);
    expect(table['demo.flag']).toBe(true);
  });

  it('an unregistered key: unknown-field', () => {
    const r = run({ [opFile(DEV_A)]: jsonl(settingOp(1, 'demo.zzz', 1)) });
    expect(reasonOf(r, 1)).toBe('unknown-field');
    expect(r.files['settings/user.json']).toBeUndefined();
  });

  it('a key whose levels exclude user (device-only): unknown-field', () => {
    const r = run({ [opFile(DEV_A)]: jsonl(settingOp(1, 'demo.device_only', 'y')) });
    expect(reasonOf(r, 1)).toBe('unknown-field');
  });

  it.each([
    ['demo.count', 'six'],
    ['demo.flag', 'yes'],
    ['demo.label', 5],
    ['demo.mode', 'sepia'],
  ])('%s = %j: bad-value', (field, value) => {
    const r = run({ [opFile(DEV_A)]: jsonl(settingOp(1, field, value)) });
    expect(reasonOf(r, 1)).toBe('bad-value');
  });

  it.each([[{ file: 'a/b' }], [{ file: '' }], [{ file: '__proto__' }], [{}]])(
    'key %j: bad-key',
    (key) => {
      const r = run({
        [opFile(DEV_A)]: jsonl(
          settingOp(1, 'demo.count', 6, { target: { collection: 'settings', key } }),
        ),
      });
      expect(reasonOf(r, 1)).toBe('bad-key');
    },
  );

  it('a set of an unknown plain key is still unknown-field (COR-2)', () => {
    const r = run({ [opFile(DEV_A)]: jsonl(settingOp(1, 'ui.retired_option', true)) });
    expect(reasonOf(r, 1)).toBe('unknown-field');
  });

  it('without the settings registrations, a settings op is unknown-collection', () => {
    const r = run({ [opFile(DEV_A)]: jsonl(settingOp(1, 'demo.count', 6)) }, EDITABLE_FIELDS);
    expect(reasonOf(r, 1)).toBe('unknown-collection');
  });
});

describe('a widgets@.<id> position op folds (GAP-S4; C7-04)', () => {
  it('EDITABLE_FIELDS registers it: locate gives layouts/<file>.json, /pages/<page>/widgets@.<id>', () => {
    expect(locate(positionOp(1, 'lang-peek', { after: 'todo-main' }) as Op)).toMatchObject({
      file: 'layouts/user.json',
      pointer: `/pages/${PAGE}/widgets@.lang-peek`,
    });
  });

  it('a set writes the position into layouts/user.json, which the schema accepts', () => {
    const r = run({ [opFile(DEV_A)]: jsonl(positionOp(1, 'lang-peek', { after: 'todo-main' })) });
    expect(r.files['layouts/user.json']).toEqual({
      $schema: 'urn:trip:schema:layouts',
      v: 1,
      pages: { [PAGE]: { 'widgets@.lang-peek': { after: 'todo-main' } } },
    });
    expect(schemaErrors(r.files['layouts/user.json'])).toBeNull();
  });

  it('folds with the default registry too (no settings fragment needed)', () => {
    const r = foldFiles({
      user: USER,
      nowMs: NOW,
      files: { [opFile(DEV_A)]: jsonl(positionOp(1, 'a', { first: true })) },
    });
    expect(r.diagnostics.applied).toBe(1);
  });

  it('concurrent reorders of two different widgets from two devices both survive', () => {
    const r = run({
      [opFile(DEV_A)]: jsonl(positionOp(1, 'a', { first: true })),
      [opFile(DEV_B)]: jsonl(
        positionOp(2, 'b', { last: true }, { dev: DEV_B, hlc: hlc(T0 + 2, DEV_B) }),
      ),
    });
    expect(r.files['layouts/user.json']).toMatchObject({
      pages: { [PAGE]: { 'widgets@.a': { first: true }, 'widgets@.b': { last: true } } },
    });
  });

  it('two reorders of one widget: the later one wins', () => {
    const r = run({
      [opFile(DEV_A)]: jsonl(
        positionOp(1, 'a', { first: true }),
        positionOp(2, 'a', { before: 'z' }),
      ),
    });
    expect(r.files['layouts/user.json']).toMatchObject({
      pages: { [PAGE]: { 'widgets@.a': { before: 'z' } } },
    });
  });

  it.each([
    [{}],
    [{ after: 5 }],
    [{ after: '' }],
    [{ first: false }],
    [{ first: true, last: true }],
    [{ after: 'x', before: 'y' }],
    [{ sideways: 'x' }],
    ['first'],
  ])('position %j: bad-value', (value) => {
    const r = run({ [opFile(DEV_A)]: jsonl(positionOp(1, 'a', value)) });
    expect(reasonOf(r, 1)).toBe('bad-value');
  });

  it.each([
    [{ file: 'user' }],
    [{ file: 'user', page: '' }],
    [{ file: 'a/b', page: PAGE }],
    [{ file: 'user', page: '__proto__' }],
  ])('key %j: bad-key', (key) => {
    const r = run({
      [opFile(DEV_A)]: jsonl(
        positionOp(1, 'a', { first: true }, { target: { collection: 'layouts', key } }),
      ),
    });
    expect(reasonOf(r, 1)).toBe('bad-key');
  });

  it.each([['widgets@.'], ['widgets'], ['title'], ['widgets@.__proto__']])(
    'field %j in layouts is not a position field: unknown-field',
    (field) => {
      const r = run({ [opFile(DEV_A)]: jsonl({ ...positionOp(1, 'a', { first: true }), field }) });
      expect(reasonOf(r, 1)).toBe('unknown-field');
    },
  );
});

describe('COR-2: a stale key in the user settings file can be unset (S5; DESIGN §15.5 V5)', () => {
  const STALE = {
    $schema: 'urn:trip:schema:settings',
    v: 1,
    'ui.retired_option': true,
    retired: 1,
    'demo.count': 6,
  };
  const unsetOp = (n: number, field: string, over: Obj = {}): Obj => {
    const op: Obj = { ...settingOp(n, field, null, over), op: 'unset' };
    delete op['value'];
    return op;
  };

  it.each(['ui.retired_option', 'retired'])('an unset of the stale key %s removes it', (key) => {
    const r = run({
      'settings/user.json': JSON.stringify(STALE),
      [opFile(DEV_A)]: jsonl(unsetOp(1, key)),
    });
    expect(reasonOf(r, 1)).toBeUndefined();
    expect(r.diagnostics.applied).toBe(1);
    const table = r.files['settings/user.json'] as Obj;
    expect(Object.hasOwn(table, key)).toBe(false);
    expect(table['demo.count']).toBe(6);
    expect(schemaErrors(table)).toBeNull();
  });

  it('locate gives the stale key its place, from a registry with no settings at all', () => {
    const fields = [...EDITABLE_FIELDS, ...settingsFields(createSettingsRegistry())];
    expect(locate(unsetOp(1, 'ui.retired_option') as Op, fields)).toMatchObject({
      file: 'settings/user.json',
      pointer: '/ui.retired_option',
    });
  });

  it('a registered key keeps its own registration for an unset', () => {
    const where = locate(unsetOp(1, 'demo.count') as Op, registrations());
    expect(where).toMatchObject({ registration: { field: 'demo.count' } });
  });

  it('a set of the stale key is still refused', () => {
    const r = run({
      'settings/user.json': JSON.stringify(STALE),
      [opFile(DEV_A)]: jsonl(settingOp(1, 'ui.retired_option', false)),
    });
    expect(reasonOf(r, 1)).toBe('unknown-field');
    // Nothing applied, so the fold rewrites no settings file.
    expect(r.diagnostics.applied).toBe(0);
    expect(r.files['settings/user.json']).toBeUndefined();
  });

  it.each([
    ['__proto__'],
    ['constructor'],
    ['ui.prototype'],
    ['ui.__proto__.x'],
    ['v'],
    ['$schema'],
    ['ui..x'],
    ['.ui'],
    ['ui.'],
    [''],
    ['ui.a b'],
    ['ui.*'],
    ['ui/x'],
  ])('an unset of %j (not a plain settings key) is unknown-field', (key) => {
    const r = run({
      'settings/user.json': JSON.stringify(STALE),
      [opFile(DEV_A)]: jsonl(unsetOp(1, key)),
    });
    expect(reasonOf(r, 1)).toBe('unknown-field');
  });

  it('only the user settings file: an unset in another settings file is unknown-field', () => {
    const r = run({
      [opFile(DEV_A)]: jsonl(
        unsetOp(1, 'ui.retired_option', {
          target: { collection: 'settings', key: { file: 'device-a' } },
        }),
      ),
    });
    expect(reasonOf(r, 1)).toBe('unknown-field');
  });

  it('a layouts op on a plain key is not caught by the settings pattern', () => {
    const r = run({
      [opFile(DEV_A)]: jsonl(
        unsetOp(1, 'ui.retired_option', {
          target: { collection: 'layouts', key: { file: 'user', page: PAGE } },
        }),
      ),
    });
    expect(reasonOf(r, 1)).toBe('unknown-field');
  });
});
