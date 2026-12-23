/**
 * C23b-05 (chunk 43 spec S7): a generated param key is a writable user setting, whatever Views and
 * scorers a device has loaded.
 *
 * `settingsFields(registry)` registers, beside one field per user-level key, a data-independent
 * pattern: any `settings` field `view.<name>.<param>` or `scorer.<name>.<param>`, each segment a
 * plain id (no empty segment, no reserved name, no space; exactly three segments), whose value is
 * any JSON scalar. So `locate` and the fold accept such an op even from a registry that knows no
 * View, and two devices with different Views fold the same op the same way. Every other unknown
 * key is still `unknown-field`. Typed checks stay in `validateSettingsChange` against the
 * param-extended registry (not tested here).
 */
import { describe, expect, it } from 'vitest';
import type { FieldRegistration, FoldFilesResult, Op, QuarantineFile } from './index.js';
import { EDITABLE_FIELDS, foldFiles, loadPlugins, locate } from './index.js';
import { createSettingsRegistry, settingsFields } from './settings.js';
import { register as corePlugins } from '../../core-plugins/src/index.js';

type Obj = Record<string, unknown>;

const USER = '~demo';
const DEV = '01J0000000000000000000000A';
const T0 = Date.UTC(2026, 10, 23, 8, 0, 0, 0);
const NOW = T0 + 3_600_000;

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
const hlc = (ms: number): string => `${new Date(ms).toISOString()}/0000/${DEV}`;

function settingOp(n: number, field: string, value: unknown, over: Obj = {}): Obj {
  return {
    v: 1,
    id: id(n),
    dev: DEV,
    hlc: hlc(T0 + n),
    actor: USER,
    target: { collection: 'settings', key: { file: 'user' } },
    field,
    op: 'set',
    value,
    ...over,
  };
}

/** The field registry from a settings registry that holds no setting at all (no View loaded). */
const bare = (): FieldRegistration[] => [
  ...EDITABLE_FIELDS,
  ...settingsFields(createSettingsRegistry()),
];

/** The field registry the app and the CLI build (`builtins.ts`): built-ins only, no Views. */
const stock = (): FieldRegistration[] => [
  ...EDITABLE_FIELDS,
  ...settingsFields(loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings),
];

const jsonl = (...ops: unknown[]): string => ops.map((o) => `${JSON.stringify(o)}\n`).join('');
const OPS = `ops/${DEV}/2026-11.jsonl`;

function fold(files: Record<string, string>, registry = bare()): FoldFilesResult {
  return foldFiles({ user: USER, nowMs: NOW, files, registry });
}

const reasonOf = (r: FoldFilesResult, n: number): string | undefined =>
  (r.files['state/quarantine.json'] as QuarantineFile | undefined)?.ops[id(n)]?.reason;

describe('S7: settingsFields accepts any view.<name>.<param> / scorer.<name>.<param> key', () => {
  it.each(['view.a.b', 'scorer.a.b', 'view.near.max_km', 'scorer.fit-score.weight_2'])(
    'locate accepts %s from a registry that declares no View or scorer, at settings/user.json',
    (field) => {
      expect(locate(settingOp(1, field, 3) as Op, bare())).toMatchObject({
        file: 'settings/user.json',
        pointer: `/${field}`,
      });
    },
  );

  it("locate accepts a param key through the app's and CLI's stock field registry (builtins.ts)", () => {
    expect(locate(settingOp(1, 'view.near.max_km', 5.5) as Op, stock())).toMatchObject({
      file: 'settings/user.json',
      pointer: '/view.near.max_km',
    });
  });

  it.each([
    ['view.a', 'two segments'],
    ['scorer.a', 'two segments'],
    ['view..b', 'an empty name'],
    ['view.a.', 'an empty param'],
    ['view.a.b.c', 'four segments'],
    ['view.__proto__.b', 'a reserved name'],
    ['view.a.constructor', 'a reserved param'],
    ['view.a b.c', 'a space in the name'],
    ['view.*.b', 'a wildcard'],
    ['views.a.b', 'another kind (views)'],
    ['widget.a.b', 'another kind (widget)'],
    ['ui.no_such_key', 'an unknown non-param key'],
  ])('locate still refuses %s (%s) as unknown-field', (field) => {
    expect(locate(settingOp(1, field, 3) as Op, bare())).toEqual({ reason: 'unknown-field' });
    expect(locate(settingOp(1, field, 3) as Op, stock())).toEqual({ reason: 'unknown-field' });
  });

  it('the pattern belongs to the settings collection only: a layouts op on view.a.b is unknown-field', () => {
    const op = settingOp(1, 'view.a.b', 3, {
      target: { collection: 'layouts', key: { file: 'user', page: 'start' } },
    });
    expect(locate(op as Op, bare())).toEqual({ reason: 'unknown-field' });
  });
});

describe('S7: the fold applies a param-key op whatever Views the device has (devices converge)', () => {
  it.each([
    ['a number', 'view.a.b', 4],
    ['a string', 'scorer.a.b', 'wide'],
    ['a boolean', 'view.a.flag', true],
  ])('a set of %s writes settings/user.json', (_what, field, value) => {
    const r = fold({ [OPS]: jsonl(settingOp(1, field, value)) });
    expect(reasonOf(r, 1)).toBeUndefined();
    expect(r.diagnostics.applied).toBe(1);
    expect(r.files['settings/user.json']).toEqual({
      $schema: 'urn:trip:schema:settings',
      v: 1,
      [field]: value,
    });
  });

  it('the same op folds the same with or without the built-ins in the registry', () => {
    const files = { [OPS]: jsonl(settingOp(1, 'view.near.max_km', 5.5)) };
    expect(fold(files, bare()).files['settings/user.json']).toEqual(
      fold(files, stock()).files['settings/user.json'],
    );
  });

  it('an unset of a param key removes it', () => {
    const unset: Obj = { ...settingOp(1, 'view.a.b', null), op: 'unset' };
    delete unset['value'];
    const r = fold({
      'settings/user.json': JSON.stringify({
        $schema: 'urn:trip:schema:settings',
        v: 1,
        'view.a.b': 4,
        'view.a.c': 1,
      }),
      [OPS]: jsonl(unset),
    });
    const table = r.files['settings/user.json'] as Obj;
    expect(Object.hasOwn(table, 'view.a.b')).toBe(false);
    expect(table['view.a.c']).toBe(1);
  });

  it.each([
    ['an object', { x: 1 }],
    ['an array', [1, 2]],
  ])('a param key set to %s (not a JSON scalar) is bad-value', (_what, value) => {
    const r = fold({ [OPS]: jsonl(settingOp(1, 'view.a.b', value)) });
    expect(reasonOf(r, 1)).toBe('bad-value');
    expect(r.files['settings/user.json']).toBeUndefined();
  });

  it('a malformed param-like key (view.a) is still quarantined unknown-field by the fold', () => {
    const r = fold({ [OPS]: jsonl(settingOp(1, 'view.a', 4)) });
    expect(reasonOf(r, 1)).toBe('unknown-field');
  });
});
