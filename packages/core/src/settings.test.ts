/**
 * The settings registry and the one layer stack (DESIGN §15.5; design:D155, design:D156; plan
 * v0.1 C13; spec-gate digest `.ai/c13-spec.md` S1, GAP-S5, GAP-SF1).
 *
 * Fixtures are hand-written fragments (never the built-in ones, which core-plugins' tests cover),
 * so a wrong winner, a wrong layer name or a skipped level check shows here.
 */
import { describe, expect, it } from 'vitest';
import {
  LAYERS,
  LEVELS,
  SettingsError,
  buildSettingsStack,
  createSettingsRegistry,
  isIanaZone,
  resolveSetting,
  resolvedSettings,
  validateSettingsChange,
} from './settings.js';
import type { SettingsRegistry } from './settings.js';

type Obj = Record<string, unknown>;

const ALL = ['built-in', 'catalog', 'user', 'trip', 'device'];

/** A declaration with every required member; `over` replaces some. */
const decl = (over: Obj = {}): Obj => ({
  type: 'number',
  default: 4,
  tier: 'basic',
  description: 'a synthetic setting',
  levels: ALL,
  section: 'Demo',
  ...over,
});

function registry(): SettingsRegistry {
  const reg = createSettingsRegistry();
  reg.registerSettings('demo', {
    'demo.count': decl(),
    'demo.flag': decl({ type: 'boolean', default: false }),
    'demo.label': decl({ type: 'string', default: 'plain' }),
    'demo.device_only': decl({ type: 'string', default: 'd0', levels: ['built-in', 'device'] }),
    'demo.no_user': decl({ default: 1, levels: ['built-in', 'catalog', 'trip', 'device'] }),
    'demo.mode': decl({ type: 'string', default: 'auto', enum: ['light', 'dark', 'auto'] }),
    'ui.profiles': decl({ type: 'array', default: [] }),
  });
  return reg;
}

describe('the layer and level names (DESIGN §15.5)', () => {
  it('LAYERS is exactly the 8-entry stack, lowest first', () => {
    expect(LAYERS).toEqual([
      'built-in',
      'catalog',
      'user-profiles',
      'user',
      'trip-profiles',
      'trip',
      'device-profiles',
      'device',
    ]);
  });

  it('LEVELS is the five storage levels, lowest first', () => {
    expect(LEVELS).toEqual(ALL);
  });
});

describe('registerSettings: contributed fragments (design:D155)', () => {
  it('registers every key of a fragment, with its declaration and namespace', () => {
    const reg = registry();
    expect(reg.keys()).toEqual(
      expect.arrayContaining(['demo.count', 'demo.flag', 'demo.label', 'ui.profiles']),
    );
    expect(reg.get('demo.count')).toMatchObject({ key: 'demo.count', type: 'number', default: 4 });
    expect(reg.get('demo.count')?.namespace).toBe('demo');
    expect(reg.get('demo.missing')).toBeUndefined();
  });

  it('two fragments from two contributors both register', () => {
    const reg = registry();
    reg.registerSettings('widget.demo-list', { 'widget.demo-list.density': decl({ default: 2 }) });
    expect(reg.get('widget.demo-list.density')?.namespace).toBe('widget.demo-list');
    expect(reg.get('demo.count')).toBeDefined();
  });

  it('a key registered twice is refused: duplicate-key', () => {
    const reg = registry();
    let error: unknown;
    try {
      reg.registerSettings('other', { 'demo.count': decl() });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SettingsError);
    expect((error as SettingsError).code).toBe('duplicate-key');
  });

  it.each([
    ['no type', { type: undefined }],
    ['no default', { default: undefined }],
    ['a tier that is not basic|advanced', { tier: 'expert' }],
    ['no levels', { levels: undefined }],
    ['empty levels', { levels: [] }],
    ['an unknown level name', { levels: ['built-in', 'galaxy'] }],
    ['no section', { section: undefined }],
    ['a default of the wrong type', { type: 'number', default: 'four' }],
  ])('a declaration with %s is refused: bad-declaration', (_name, over) => {
    const reg = createSettingsRegistry();
    let error: unknown;
    try {
      reg.registerSettings('demo', { 'demo.x': decl(over) });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SettingsError);
    expect((error as SettingsError).code).toBe('bad-declaration');
    expect(reg.get('demo.x')).toBeUndefined();
  });

  it.each([
    ["v (the stored file's integer version)", 'v'],
    ['$schema declared as a setting', '$schema'],
    ['a key ending in .* (a wildcard field)', 'demo.*'],
    ['a key holding a *', 'demo.*.x'],
    ['a bare *', '*'],
  ])('a key that is %s is refused: bad-declaration (C7-13)', (_name, key) => {
    const reg = createSettingsRegistry();
    let error: unknown;
    try {
      reg.registerSettings('demo', { [key]: decl() });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SettingsError);
    expect((error as SettingsError).code).toBe('bad-declaration');
    expect(reg.get(key)).toBeUndefined();
    expect(reg.keys()).toEqual([]);
  });

  it('a fragment with one bad declaration registers none of its keys', () => {
    const reg = createSettingsRegistry();
    expect(() => {
      reg.registerSettings('demo', { 'demo.ok': decl(), 'demo.bad': decl({ tier: 'x' }) });
    }).toThrow(SettingsError);
    expect(reg.get('demo.ok')).toBeUndefined();
  });

  it("a fragment file's $schema member is not a setting", () => {
    const reg = createSettingsRegistry();
    reg.registerSettings('demo', { $schema: 'urn:trip:schema:settings', 'demo.a': decl() });
    expect(reg.keys()).toEqual(['demo.a']);
  });
});

describe('resolveSetting: the highest layer that sets the key wins (design:D156; S1)', () => {
  it('with no stored levels, the built-in default wins and is named built-in', () => {
    const stack = buildSettingsStack({ registry: registry() });
    expect(resolveSetting(stack, 'demo.count')).toEqual({
      key: 'demo.count',
      value: 4,
      layer: 'built-in',
    });
  });

  it('catalog beats built-in', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { catalog: { 'demo.count': 5 } },
    });
    expect(resolveSetting(stack, 'demo.count')).toEqual({
      key: 'demo.count',
      value: 5,
      layer: 'catalog',
    });
  });

  it('user beats catalog', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { catalog: { 'demo.count': 5 }, user: { 'demo.count': 6 } },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 6, layer: 'user' });
  });

  it('trip beats user, and device beats trip, whatever order the input lists them in', () => {
    const levels = {
      device: { 'demo.count': 9 },
      trip: { 'demo.count': 8 },
      user: { 'demo.count': 6 },
      catalog: { 'demo.count': 5 },
    };
    const stack = buildSettingsStack({ registry: registry(), levels });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 9, layer: 'device' });
    const noDevice = buildSettingsStack({
      registry: registry(),
      levels: { trip: levels.trip, user: levels.user, catalog: levels.catalog },
    });
    expect(resolveSetting(noDevice, 'demo.count')).toMatchObject({ value: 8, layer: 'trip' });
  });

  it('a level that does not set the key leaves the lower winner (the trip layer skipped, GAP-S6)', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'demo.count': 6 }, device: { 'demo.flag': true } },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 6, layer: 'user' });
    expect(resolveSetting(stack, 'demo.flag')).toMatchObject({ value: true, layer: 'device' });
  });

  it('falsy stored values still win: 0, false and the empty string', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'demo.count': 0, 'demo.flag': false, 'demo.label': '' } },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 0, layer: 'user' });
    expect(resolveSetting(stack, 'demo.flag')).toMatchObject({ value: false, layer: 'user' });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({ value: '', layer: 'user' });
  });

  it('an unregistered key resolves to undefined', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'demo.nope': 1 } },
    });
    expect(resolveSetting(stack, 'demo.nope')).toBeUndefined();
  });

  it('a stored file\'s "v" and "$schema" members are not settings and raise no warning', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { $schema: 'urn:trip:schema:settings', v: 1, 'demo.count': 6 } },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 6, layer: 'user' });
    expect(stack.warnings).toEqual([]);
  });
});

describe('levels: a key is only read at the levels it declares (design:D156; S1)', () => {
  it('a key set at a level outside its levels is ignored there, with a level-not-allowed warning', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'demo.device_only': 'u1' } },
    });
    expect(resolveSetting(stack, 'demo.device_only')).toMatchObject({
      value: 'd0',
      layer: 'built-in',
    });
    expect(stack.warnings).toContainEqual(
      expect.objectContaining({
        code: 'level-not-allowed',
        key: 'demo.device_only',
        layer: 'user',
      }),
    );
  });

  it('the same key at an allowed level wins', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'demo.device_only': 'u1' }, device: { 'demo.device_only': 'd1' } },
    });
    expect(resolveSetting(stack, 'demo.device_only')).toMatchObject({
      value: 'd1',
      layer: 'device',
    });
  });

  it('an unknown key at a level is ignored with an unknown-key warning', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { catalog: { 'demo.zzz': 1 } },
    });
    expect(stack.warnings).toContainEqual(
      expect.objectContaining({ code: 'unknown-key', key: 'demo.zzz', layer: 'catalog' }),
    );
  });
});

describe('profiles (GAP-S5: in the resolver, unit-tested)', () => {
  it('a profile selected by the user sits just below user: it beats catalog, user beats it', () => {
    const profiles = { catalog: { travel: { settings: { 'demo.count': 7, 'demo.label': 'p' } } } };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: {
        catalog: { 'demo.count': 5, 'demo.label': 'c' },
        user: { 'ui.profiles': ['travel'], 'demo.label': 'u' },
      },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toEqual({
      key: 'demo.count',
      value: 7,
      layer: 'user-profiles',
      profile: 'travel',
    });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({ value: 'u', layer: 'user' });
  });

  it('trip- and device-selected profiles sit below trip and below device', () => {
    const profiles = {
      user: {
        a: { settings: { 'demo.count': 10 } },
        b: { settings: { 'demo.count': 20, 'demo.label': 'b' } },
      },
    };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: {
        user: { 'demo.count': 6 },
        trip: { 'ui.profiles': ['a'] },
        device: { 'ui.profiles': ['b'], 'demo.label': 'd' },
      },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({
      value: 20,
      layer: 'device-profiles',
      profile: 'b',
    });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({ value: 'd', layer: 'device' });
    const tripOnly = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'demo.count': 6 }, trip: { 'ui.profiles': ['a'] } },
      profiles,
    });
    expect(resolveSetting(tripOnly, 'demo.count')).toMatchObject({
      value: 10,
      layer: 'trip-profiles',
      profile: 'a',
    });
  });

  it('two profiles at one level: the later in the list wins', () => {
    const profiles = {
      user: { a: { settings: { 'demo.count': 1 } }, b: { settings: { 'demo.count': 2 } } },
    };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['b', 'a'] } },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 1, profile: 'a' });
  });

  it('ui.profiles concatenates across levels (+ semantics), user then trip then device', () => {
    const profiles = { user: { a: { settings: {} }, b: { settings: {} }, c: { settings: {} } } };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: {
        user: { 'ui.profiles': ['a'] },
        trip: { 'ui.profiles': ['b'] },
        device: { 'ui.profiles': ['c'] },
      },
      profiles,
    });
    expect(resolveSetting(stack, 'ui.profiles')).toMatchObject({
      value: ['a', 'b', 'c'],
      layer: 'device',
    });
  });

  it('a profile cannot select profiles: its ui.profiles is ignored with a warning', () => {
    const profiles = {
      user: {
        a: { settings: { 'ui.profiles': ['b'] } },
        b: { settings: { 'demo.count': 99 } },
      },
    };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['a'] } },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
    expect(stack.warnings).toContainEqual(
      expect.objectContaining({ code: 'profile-selects-profiles', profile: 'a' }),
    );
  });

  it('the same profile id at two levels: the higher copy replaces the lower, no merge', () => {
    const profiles = {
      catalog: { p: { settings: { 'demo.count': 1, 'demo.label': 'catalog' } } },
      user: { p: { settings: { 'demo.count': 2 } } },
    };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['p'] } },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 2, profile: 'p' });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({
      value: 'plain',
      layer: 'built-in',
    });
  });

  it('extends is inheritance: the child sets over its parent', () => {
    const profiles = {
      catalog: { base: { settings: { 'demo.count': 1, 'demo.label': 'base' } } },
      user: { child: { extends: 'base', settings: { 'demo.count': 2 } } },
    };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['child'] } },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 2, layer: 'user-profiles' });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({
      value: 'base',
      layer: 'user-profiles',
    });
  });

  it('an extends cycle skips the profile with a profile-extends-cycle warning', () => {
    const profiles = {
      user: {
        a: { extends: 'b', settings: { 'demo.count': 1 } },
        b: { extends: 'a', settings: { 'demo.count': 2 } },
      },
    };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['a'] } },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
    expect(stack.warnings).toContainEqual(
      expect.objectContaining({ code: 'profile-extends-cycle' }),
    );
  });

  it('a profile only sets keys whose levels include the selecting level (warns otherwise)', () => {
    const profiles = { user: { p: { settings: { 'demo.no_user': 50, 'demo.count': 3 } } } };
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['p'] } },
      profiles,
    });
    expect(resolveSetting(stack, 'demo.no_user')).toMatchObject({ value: 1, layer: 'built-in' });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 3, layer: 'user-profiles' });
    expect(stack.warnings).toContainEqual(
      expect.objectContaining({ code: 'level-not-allowed', key: 'demo.no_user', profile: 'p' }),
    );
  });

  it('an unknown profile id is skipped with an unknown-profile warning', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['ghost'] } },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ layer: 'built-in' });
    expect(stack.warnings).toContainEqual(
      expect.objectContaining({ code: 'unknown-profile', profile: 'ghost' }),
    );
  });
});

describe('safe mode (GAP-SF1): built-in only', () => {
  it('every stored level and profile is ignored; the built-in layer wins', () => {
    const stack = buildSettingsStack({
      registry: registry(),
      levels: {
        catalog: { 'demo.count': 5 },
        user: { 'demo.count': 6, 'ui.profiles': ['p'] },
        device: { 'demo.flag': true },
      },
      profiles: { user: { p: { settings: { 'demo.label': 'p' } } } },
      safe: true,
    });
    expect(resolveSetting(stack, 'demo.count')).toEqual({
      key: 'demo.count',
      value: 4,
      layer: 'built-in',
    });
    expect(resolveSetting(stack, 'demo.flag')).toMatchObject({ value: false, layer: 'built-in' });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({
      value: 'plain',
      layer: 'built-in',
    });
  });
});

describe('validateSettingsChange: what the raw-JSON editor and `trip settings set` check (S5)', () => {
  it('a registered key, allowed at the level, of the right type: no problems', () => {
    expect(validateSettingsChange(registry(), 'user', { 'demo.count': 6 })).toEqual([]);
  });

  it('an unknown key: unknown-key', () => {
    expect(validateSettingsChange(registry(), 'user', { 'demo.zzz': 1 })).toEqual([
      expect.objectContaining({ code: 'unknown-key', key: 'demo.zzz' }),
    ]);
  });

  it.each([
    ['demo.count', 'six'],
    ['demo.flag', 1],
    ['demo.label', 3],
    ['demo.mode', 'sepia'],
    ['ui.profiles', 'a'],
  ])('%s = %j: wrong-type', (key, value) => {
    expect(validateSettingsChange(registry(), 'user', { [key]: value })).toEqual([
      expect.objectContaining({ code: 'wrong-type', key }),
    ]);
  });

  it('a key whose levels exclude the level: level-not-allowed', () => {
    expect(validateSettingsChange(registry(), 'user', { 'demo.device_only': 'x' })).toEqual([
      expect.objectContaining({ code: 'level-not-allowed', key: 'demo.device_only' }),
    ]);
  });

  it('one problem per bad key, the good keys reporting none', () => {
    const problems = validateSettingsChange(registry(), 'user', {
      'demo.count': 6,
      'demo.zzz': 1,
      'demo.flag': 'yes',
    });
    expect(problems.map((p) => p.key).sort()).toEqual(['demo.flag', 'demo.zzz']);
  });
});

// ---------- C23b: qualifier-selected profiles (DESIGN-v25 §15.5 "Qualifiers"; design:D158) ----------
//
// L2 hypothesis H1 (`.l2/gaps.md`): a profile record names the qualifiers it applies under
// (`qualifiers: {scheme, mode}`), and `buildSettingsStack` takes the current ones as
// `qualifiers`. Read through a cast so this file typechecks before the input member exists.

type StackInput = Parameters<typeof buildSettingsStack>[0];
const stackWith = (input: Obj): ReturnType<typeof buildSettingsStack> =>
  buildSettingsStack(input as unknown as StackInput);

describe('qualifiers: a qualifier-selected profile applies only under its scheme and mode (C23b)', () => {
  const profiles = {
    user: {
      'aqua-dark': {
        qualifiers: { scheme: 'aqua', mode: 'dark' },
        settings: { 'demo.count': 42 },
      },
    },
  };
  const levels = { user: { 'ui.profiles': ['aqua-dark'] } };

  it('under the matching scheme and mode, the profile sets its value (layer user-profiles)', () => {
    const stack = stackWith({
      registry: registry(),
      levels,
      profiles,
      qualifiers: { scheme: 'aqua', mode: 'dark' },
    });
    expect(resolveSetting(stack, 'demo.count')).toEqual({
      key: 'demo.count',
      value: 42,
      layer: 'user-profiles',
      profile: 'aqua-dark',
    });
  });

  it('under the right scheme but the other mode, the profile does not apply', () => {
    const stack = stackWith({
      registry: registry(),
      levels,
      profiles,
      qualifiers: { scheme: 'aqua', mode: 'light' },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
  });

  it('under the right mode but another scheme, the profile does not apply', () => {
    const stack = stackWith({
      registry: registry(),
      levels,
      profiles,
      qualifiers: { scheme: 'paper', mode: 'dark' },
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
  });

  it('with no current scheme or mode given, a qualified profile does not apply', () => {
    const stack = stackWith({ registry: registry(), levels, profiles });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
  });

  it('a profile qualified by mode only applies under that mode, whatever the scheme', () => {
    const modeOnly = {
      user: { night: { qualifiers: { mode: 'dark' }, settings: { 'demo.label': 'night' } } },
    };
    const lv = { user: { 'ui.profiles': ['night'] } };
    const dark = stackWith({
      registry: registry(),
      levels: lv,
      profiles: modeOnly,
      qualifiers: { scheme: 'paper', mode: 'dark' },
    });
    expect(resolveSetting(dark, 'demo.label')).toMatchObject({ value: 'night', profile: 'night' });
    const light = stackWith({
      registry: registry(),
      levels: lv,
      profiles: modeOnly,
      qualifiers: { scheme: 'paper', mode: 'light' },
    });
    expect(resolveSetting(light, 'demo.label')).toMatchObject({
      value: 'plain',
      layer: 'built-in',
    });
  });

  it('an unqualified profile beside it still applies under any qualifiers', () => {
    const both = {
      user: {
        ...profiles.user,
        plain: { settings: { 'demo.label': 'always' } },
      },
    };
    const stack = stackWith({
      registry: registry(),
      levels: { user: { 'ui.profiles': ['plain', 'aqua-dark'] } },
      profiles: both,
      qualifiers: { scheme: 'paper', mode: 'light' },
    });
    expect(resolveSetting(stack, 'demo.label')).toMatchObject({
      value: 'always',
      profile: 'plain',
    });
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
  });
});

// C23b review F2: `trip validate` builds the stack with no current qualifiers, so a qualified
// profile must still be checked (level, unknown key, extends cycle); only its values wait on a match.
describe('a qualified profile is checked whatever the current qualifiers (C23b review F2)', () => {
  const levels = { user: { 'ui.profiles': ['aqua-dark'] } };

  it('a device-only key in a user-selected qualified profile warns with no qualifiers given', () => {
    const stack = stackWith({
      registry: registry(),
      levels,
      profiles: {
        user: {
          'aqua-dark': {
            qualifiers: { scheme: 'aqua', mode: 'dark' },
            settings: { 'demo.device_only': 'x', 'demo.no_such': 1 },
          },
        },
      },
    });
    expect(stack.warnings.map((w) => [w.code, w.key, w.profile])).toEqual([
      ['level-not-allowed', 'demo.device_only', 'aqua-dark'],
      ['unknown-key', 'demo.no_such', 'aqua-dark'],
    ]);
  });

  it('an extends cycle in a qualified profile warns under non-matching qualifiers', () => {
    const stack = stackWith({
      registry: registry(),
      levels,
      profiles: {
        user: {
          'aqua-dark': { qualifiers: { scheme: 'aqua', mode: 'dark' }, extends: 'loop' },
          loop: { extends: 'aqua-dark' },
        },
      },
      qualifiers: { scheme: 'paper', mode: 'light' },
    });
    expect(stack.warnings.map((w) => w.code)).toEqual(['profile-extends-cycle']);
  });

  it('checked but not matched, it still sets nothing', () => {
    const stack = stackWith({
      registry: registry(),
      levels,
      profiles: {
        user: {
          'aqua-dark': {
            qualifiers: { scheme: 'aqua', mode: 'dark' },
            settings: { 'demo.count': 42 },
          },
        },
      },
    });
    expect(stack.warnings).toEqual([]);
    expect(resolveSetting(stack, 'demo.count')).toMatchObject({ value: 4, layer: 'built-in' });
  });
});

/** A declaration with its `default` member removed (not set to undefined). */
const withoutDefault = (d: Obj): Obj => {
  const out = { ...d };
  delete out['default'];
  return out;
};

describe('a declaration without a default, and format iana-zone (chunk 46; design:D164)', () => {
  const zoneReg = (): SettingsRegistry => {
    const reg = createSettingsRegistry();
    reg.registerSettings('demo', {
      'demo.zone': withoutDefault(
        decl({ type: 'string', format: 'iana-zone', levels: ['built-in', 'catalog', 'user'] }),
      ),
    });
    return reg;
  };

  it('registers with no default member, and resolves to no value until a level sets it', () => {
    const reg = zoneReg();
    expect(Object.hasOwn(reg.get('demo.zone') ?? {}, 'default')).toBe(false);
    const bare = resolveSetting(buildSettingsStack({ registry: reg }), 'demo.zone');
    expect(bare?.value).toBeUndefined();
    const stack = buildSettingsStack({
      registry: reg,
      levels: { catalog: { 'demo.zone': 'UTC' } },
    });
    expect(resolveSetting(stack, 'demo.zone')).toMatchObject({ value: 'UTC', layer: 'catalog' });
  });

  it('resolvedSettings leaves an unset key out (no undefined for CEL), and keeps a set one', () => {
    const reg = zoneReg();
    expect(
      Object.hasOwn(resolvedSettings(buildSettingsStack({ registry: reg })), 'demo.zone'),
    ).toBe(false);
    const stack = buildSettingsStack({ registry: reg, levels: { user: { 'demo.zone': 'UTC' } } });
    expect(resolvedSettings(stack)['demo.zone']).toBe('UTC');
  });

  it('a set value that is no zone is dropped with a wrong-type warning, like any misfit', () => {
    const reg = zoneReg();
    const stack = buildSettingsStack({
      registry: reg,
      levels: { user: { 'demo.zone': 'Nowhere' } },
    });
    expect(resolveSetting(stack, 'demo.zone')?.value).toBeUndefined();
    expect(stack.warnings.map((w) => w.code)).toEqual(['wrong-type']);
  });

  it('validateSettingsChange takes a zone Intl knows and refuses any other string as wrong-type', () => {
    const reg = zoneReg();
    expect(validateSettingsChange(reg, 'user', { 'demo.zone': 'Europe/Lisbon' })).toEqual([]);
    for (const bad of ['Mars/Olympus', ' UTC', 'UTC ', '']) {
      const problems = validateSettingsChange(reg, 'user', { 'demo.zone': bad });
      expect(
        problems.map((p) => p.code),
        JSON.stringify(bad),
      ).toEqual(['wrong-type']);
      expect(problems[0]?.message).toContain('IANA time zone');
    }
  });

  it('isIanaZone: a zone as written, nothing else', () => {
    expect(isIanaZone('Asia/Tokyo')).toBe(true);
    expect(isIanaZone('UTC')).toBe(true);
    for (const bad of ['Asia/Tokyo\n', 'Tokyo', '', 9, undefined]) {
      expect(isIanaZone(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it.each([
    ['an unknown format', { type: 'string', default: 'UTC', format: 'email' }],
    ['a format on a non-string', { type: 'number', default: 1, format: 'iana-zone' }],
    ['a default that is no zone', { type: 'string', default: 'Nowhere', format: 'iana-zone' }],
  ])('a declaration with %s is refused: bad-declaration', (_name, over) => {
    const reg = createSettingsRegistry();
    expect(() => {
      reg.registerSettings('demo', { 'demo.x': decl(over) });
    }).toThrow(SettingsError);
    expect(reg.get('demo.x')).toBeUndefined();
  });

  it('a declared default stays checked: omitting it is allowed, a misfit one is not', () => {
    const reg = createSettingsRegistry();
    expect(() => {
      reg.registerSettings('demo', { 'demo.y': decl({ type: 'string', default: 3 }) });
    }).toThrow(SettingsError);
  });
});
