/**
 * The theme resolution (chunk 44, plan C24; spec `.ai/reports/44-themes-spec.md` S1, S2, S4;
 * DESIGN §15.8). Pure, in core:
 *
 *   resolveTheme({registry, catalogValues, profiles, scheme, mode, density, overrides})
 *     → {vars: {<--var>: value}, sources: {<tokenKey>: Source}, warnings: ThemeWarning[]}
 *
 *   `profiles` is the merged profiles collection, id → record; `overrides` is the device store's
 *   whole map, `"<scheme>/<mode>"` → {tokenKey: value}; `mode` is `light | dark`. Order, each
 *   step over the one before: built-in default → catalog value → density profile (extends chain)
 *   → scheme profile (extends chain; settings then variants[mode]) → the (scheme, mode) override.
 *   Source: 'built-in' | 'catalog' | {density: id} | {scheme: id} | 'override'.
 *   Warning codes used here: 'unknown-scheme', 'unknown-density', 'refused-value', 'not-a-token'
 *   (a scheme/density profile setting a registered non-css-token key), 'unknown-key', and the
 *   settings core's 'profile-extends-cycle'.
 *
 *   contrastRatio(a, b) → WCAG 2.x ratio, or null when either colour can't be parsed.
 *   contrastProblems(vars, registry) → [{key, against, ratio, min}] for each `contrast_with` pair
 *     below its `contrast_min` (default 4.5); `vars` keyed by CSS var, as resolveTheme returns.
 *
 * Fixtures are a hand-written synthetic registry and profiles; the shipped ones are tested in
 * core-plugins' `theme-profiles.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  buildSettingsStack,
  contrastProblems,
  contrastRatio,
  createSettingsRegistry,
  resolveTheme,
  themeProfileKeyWarnings,
  themeProfileWarnings,
} from './index.js';
import type { ProfileRecord, SettingsRegistry } from './index.js';

type Obj = Record<string, unknown>;

/** A css-token declaration; an object default is mode-qualified. */
const tok = (v: string, def: unknown, kind = 'color', over: Obj = {}): Obj => ({
  type: 'css-token',
  token_kind: kind,
  layer: 'semantic',
  var: v,
  label: `Label of ${v}`,
  section: 'Theme › Demo',
  tier: 'advanced',
  levels: ['built-in', 'catalog', 'device'],
  ...(typeof def === 'object' ? { qualifiers: ['mode'] } : {}),
  default: def,
  ...over,
});

function registry(): SettingsRegistry {
  const reg = createSettingsRegistry();
  reg.registerSettings('theme', {
    'theme.c.bg': tok('--c-bg', { light: '#ffffff', dark: '#000000' }),
    'theme.c.fg': tok('--c-fg', { light: '#111111', dark: '#eeeeee' }, 'color', {
      contrast_with: ['theme.c.bg'],
    }),
    'theme.c.ring': tok('--c-ring', { light: '#2563eb', dark: '#a8c7fa' }, 'color', {
      contrast_with: ['theme.c.bg'],
      contrast_min: 3,
    }),
    'theme.c.only': tok('--c-only', { light: '#123456' }),
    'theme.size.gap': tok('--gap', '8px', 'length'),
  });
  reg.registerSettings('ui', {
    'ui.other': {
      type: 'string',
      default: 'x',
      tier: 'basic',
      levels: ['built-in', 'catalog', 'user', 'trip', 'device'],
      section: 'UI',
    },
  });
  return reg;
}

const REG = registry();

const BASE_PROFILES: Record<string, Obj> = {
  base: { name: 'Default', kind: 'scheme' },
  comfortable: { name: 'Comfortable', kind: 'density' },
};

type Input = Parameters<typeof resolveTheme>[0];

function input(over: Obj = {}): Input {
  return {
    registry: REG,
    catalogValues: {},
    profiles: BASE_PROFILES,
    scheme: 'base',
    mode: 'light',
    density: 'comfortable',
    overrides: {},
    ...over,
  } as unknown as Input;
}

const codes = (r: { warnings: { code: string }[] }): string[] => r.warnings.map((w) => w.code);

// ---------- step 1: built-in ----------

describe('resolveTheme step 1: the built-in default', () => {
  it('gives every registered token with a valid var a value, keyed by its CSS var', () => {
    const r = resolveTheme(input());
    expect(Object.keys(r.vars).sort()).toEqual(
      ['--c-bg', '--c-fg', '--c-ring', '--c-only', '--gap'].sort(),
    );
    expect(r.vars['--gap']).toBe('8px');
  });

  it('picks the mode from a mode-qualified {light, dark} default', () => {
    expect(resolveTheme(input({ mode: 'light' })).vars['--c-bg']).toBe('#ffffff');
    expect(resolveTheme(input({ mode: 'dark' })).vars['--c-bg']).toBe('#000000');
  });

  it('uses a one-variant default as is in either mode', () => {
    expect(resolveTheme(input({ mode: 'light' })).vars['--c-only']).toBe('#123456');
    expect(resolveTheme(input({ mode: 'dark' })).vars['--c-only']).toBe('#123456');
  });

  it("names the source 'built-in' and never carries a non-token setting", () => {
    const r = resolveTheme(input());
    expect(r.sources['theme.c.bg']).toBe('built-in');
    expect(Object.keys(r.sources)).not.toContain('ui.other');
    expect(Object.values(r.vars)).not.toContain('x');
  });

  it('has no warnings for the default scheme and density', () => {
    expect(resolveTheme(input()).warnings).toEqual([]);
  });
});

// ---------- the five steps, each beating the one below ----------

describe('resolveTheme: each of the five steps beats the one below (DESIGN §15.8)', () => {
  const profiles = {
    ...BASE_PROFILES,
    d1: { name: 'D1', kind: 'density', settings: { 'theme.c.bg': '#d1d1d1' } },
    s1: { name: 'S1', kind: 'scheme', variants: { dark: { 'theme.c.bg': '#5c5c5c' } } },
    s0: { name: 'S0', kind: 'scheme' },
  };
  const full = {
    profiles,
    mode: 'dark',
    catalogValues: { 'theme.c.bg': { light: '#cacaca', dark: '#c0c0c0' } },
    density: 'd1',
    scheme: 's1',
    overrides: { 's1/dark': { 'theme.c.bg': '#0f0f0f' } },
  };

  it('5 · the (scheme, mode) override beats the scheme', () => {
    const r = resolveTheme(input(full));
    expect(r.vars['--c-bg']).toBe('#0f0f0f');
    expect(r.sources['theme.c.bg']).toBe('override');
  });

  it('4 · the scheme beats the density', () => {
    const r = resolveTheme(input({ ...full, overrides: {} }));
    expect(r.vars['--c-bg']).toBe('#5c5c5c');
    expect(r.sources['theme.c.bg']).toEqual({ scheme: 's1' });
  });

  it('3 · the density beats the catalog', () => {
    const r = resolveTheme(input({ ...full, overrides: {}, scheme: 's0' }));
    expect(r.vars['--c-bg']).toBe('#d1d1d1');
    expect(r.sources['theme.c.bg']).toEqual({ density: 'd1' });
  });

  it("2 · the catalog beats the built-in default, with the mode rule (dark picks 'dark')", () => {
    const r = resolveTheme(input({ ...full, overrides: {}, scheme: 's0', density: 'comfortable' }));
    expect(r.vars['--c-bg']).toBe('#c0c0c0');
    expect(r.sources['theme.c.bg']).toBe('catalog');
  });

  it('2 · a plain catalog value is used in either mode', () => {
    for (const mode of ['light', 'dark']) {
      const r = resolveTheme(input({ mode, catalogValues: { 'theme.size.gap': '10px' } }));
      expect(r.vars['--gap'], mode).toBe('10px');
    }
  });

  it('2 · a catalog value for a non-token key is not a var', () => {
    const r = resolveTheme(input({ catalogValues: { 'ui.other': 'y' } }));
    expect(Object.values(r.vars)).not.toContain('y');
  });

  it('1 · with nothing above it, the built-in default stands', () => {
    const r = resolveTheme(
      input({ ...full, overrides: {}, scheme: 's0', density: 'comfortable', catalogValues: {} }),
    );
    expect(r.vars['--c-bg']).toBe('#000000');
    expect(r.sources['theme.c.bg']).toBe('built-in');
  });
});

// ---------- overrides are per (scheme, mode) ----------

describe('resolveTheme step 5: overrides apply to their own (scheme, mode) only', () => {
  const profiles = {
    ...BASE_PROFILES,
    aqua: {
      name: 'Aqua',
      kind: 'scheme',
      extends: 'base',
      variants: { light: { 'theme.c.bg': '#e6f7fb' }, dark: { 'theme.c.bg': '#0b2530' } },
    },
  };
  const overrides = { 'aqua/dark': { 'theme.c.bg': '#010203' } };

  it('an Aqua-dark override applies under Aqua dark', () => {
    const r = resolveTheme(input({ profiles, overrides, scheme: 'aqua', mode: 'dark' }));
    expect(r.vars['--c-bg']).toBe('#010203');
  });

  it("an Aqua-dark override doesn't change Aqua light", () => {
    const r = resolveTheme(input({ profiles, overrides, scheme: 'aqua', mode: 'light' }));
    expect(r.vars['--c-bg']).toBe('#e6f7fb');
    expect(r.sources['theme.c.bg']).toEqual({ scheme: 'aqua' });
  });

  it("an Aqua-dark override doesn't change base dark", () => {
    const r = resolveTheme(input({ profiles, overrides, scheme: 'base', mode: 'dark' }));
    expect(r.vars['--c-bg']).toBe('#000000');
  });

  it('an override for a non-token or unregistered key makes no var and does not throw', () => {
    const r = resolveTheme(
      input({ overrides: { 'base/light': { 'ui.other': 'zz', 'theme.nope': '#abcdef' } } }),
    );
    expect(Object.values(r.vars)).not.toContain('zz');
    expect(Object.values(r.vars)).not.toContain('#abcdef');
  });
});

// ---------- scheme variants ----------

describe('resolveTheme step 4: scheme settings, variants and one-variant schemes', () => {
  it('a scheme with only one variant uses it in both modes', () => {
    const profiles = {
      ...BASE_PROFILES,
      sepia: { name: 'Sepia', kind: 'scheme', variants: { light: { 'theme.c.bg': '#f4ecd8' } } },
    };
    for (const mode of ['light', 'dark']) {
      const r = resolveTheme(input({ profiles, scheme: 'sepia', mode }));
      expect(r.vars['--c-bg'], mode).toBe('#f4ecd8');
    }
  });

  it("a scheme's variants[mode] beats its own settings", () => {
    const profiles = {
      ...BASE_PROFILES,
      s: {
        name: 'S',
        kind: 'scheme',
        settings: { 'theme.c.bg': '#aaaaaa' },
        variants: { light: { 'theme.c.bg': '#bbbbbb' }, dark: { 'theme.c.bg': '#cccccc' } },
      },
    };
    expect(resolveTheme(input({ profiles, scheme: 's', mode: 'dark' })).vars['--c-bg']).toBe(
      '#cccccc',
    );
  });

  it("a key the mode's variant doesn't set falls back to the scheme's settings", () => {
    const profiles = {
      ...BASE_PROFILES,
      s: {
        name: 'S',
        kind: 'scheme',
        settings: { 'theme.c.fg': '#222222' },
        variants: { light: { 'theme.c.bg': '#bbbbbb' }, dark: { 'theme.c.bg': '#cccccc' } },
      },
    };
    const r = resolveTheme(input({ profiles, scheme: 's', mode: 'dark' }));
    expect(r.vars['--c-fg']).toBe('#222222');
    expect(r.vars['--c-bg']).toBe('#cccccc');
  });

  it('a scheme setting a size token beats the density for it', () => {
    const profiles = {
      ...BASE_PROFILES,
      roomy: { name: 'Roomy', kind: 'density', settings: { 'theme.size.gap': '1rem' } },
      s: { name: 'S', kind: 'scheme', settings: { 'theme.size.gap': '2px' } },
    };
    const r = resolveTheme(input({ profiles, scheme: 's', density: 'roomy' }));
    expect(r.vars['--gap']).toBe('2px');
  });
});

// ---------- extends chains ----------

describe('resolveTheme: extends chains (ancestors first)', () => {
  const profiles = {
    ...BASE_PROFILES,
    parent: {
      name: 'Parent',
      kind: 'scheme',
      extends: 'base',
      variants: {
        light: { 'theme.c.bg': '#a1a1a1', 'theme.c.fg': '#0a0a0a' },
        dark: { 'theme.c.bg': '#1a1a1a', 'theme.c.fg': '#fafafa' },
      },
    },
    child: {
      name: 'Child',
      kind: 'scheme',
      extends: 'parent',
      variants: { light: { 'theme.c.bg': '#b2b2b2' }, dark: { 'theme.c.bg': '#2b2b2b' } },
    },
    snug: { name: 'Snug', kind: 'density', settings: { 'theme.size.gap': '6px' } },
    snugger: {
      name: 'Snugger',
      kind: 'density',
      extends: 'snug',
      settings: { 'theme.c.only': '#654321' },
    },
  };

  it("a child scheme's variant beats its parent's; what it doesn't set comes from the parent", () => {
    const r = resolveTheme(input({ profiles, scheme: 'child', mode: 'dark' }));
    expect(r.vars['--c-bg']).toBe('#2b2b2b');
    expect(r.vars['--c-fg']).toBe('#fafafa');
  });

  it('a density inherits what its parent density sets', () => {
    const r = resolveTheme(input({ profiles, density: 'snugger' }));
    expect(r.vars['--gap']).toBe('6px');
    expect(r.vars['--c-only']).toBe('#654321');
  });

  it('an extends cycle warns with the settings core’s code and does not throw', () => {
    const cyclic = {
      ...BASE_PROFILES,
      loop1: { name: 'L1', kind: 'scheme', extends: 'loop2', settings: { 'theme.c.bg': '#111' } },
      loop2: { name: 'L2', kind: 'scheme', extends: 'loop1', settings: { 'theme.c.bg': '#222' } },
    };
    const r = resolveTheme(input({ profiles: cyclic, scheme: 'loop1' }));
    expect(codes(r)).toContain('profile-extends-cycle');
    expect(r.vars['--c-bg']).toBe('#ffffff');
  });
});

// ---------- unknown ids ----------

describe('resolveTheme: an unknown scheme or density falls back, with a warning', () => {
  const profiles = {
    ...BASE_PROFILES,
    base: { name: 'Default', kind: 'scheme', settings: { 'theme.c.only': '#0000aa' } },
    comfortable: { name: 'Comfortable', kind: 'density', settings: { 'theme.size.gap': '9px' } },
  };

  it("an unknown scheme resolves as 'base' and warns unknown-scheme", () => {
    const r = resolveTheme(input({ profiles, scheme: 'no-such-scheme', mode: 'dark' }));
    const asBase = resolveTheme(input({ profiles, scheme: 'base', mode: 'dark' }));
    expect(r.vars).toEqual(asBase.vars);
    expect(r.vars['--c-only']).toBe('#0000aa');
    expect(r.warnings).toContainEqual(expect.objectContaining({ code: 'unknown-scheme' }));
  });

  it("an unknown density resolves as 'comfortable' and warns unknown-density", () => {
    const r = resolveTheme(input({ profiles, density: 'huge' }));
    expect(r.vars['--gap']).toBe('9px');
    expect(r.warnings).toContainEqual(expect.objectContaining({ code: 'unknown-density' }));
  });
});

// ---------- the breakout refusal ----------

describe('resolveTheme: refused values are dropped with a warning, never thrown', () => {
  const bad = ['#fff; background: url(x)', '#fff}', '{#fff', '#fff /* x', 'x */ y', ''];

  it.each(bad)('a scheme value %j is dropped and the step below wins', (value) => {
    const profiles = {
      ...BASE_PROFILES,
      s: { name: 'S', kind: 'scheme', variants: { light: { 'theme.c.bg': value } } },
    };
    const r = resolveTheme(
      input({ profiles, scheme: 's', catalogValues: { 'theme.c.bg': '#c1c1c1' } }),
    );
    expect(r.vars['--c-bg']).toBe('#c1c1c1');
    expect(r.sources['theme.c.bg']).toBe('catalog');
    expect(r.warnings).toContainEqual(
      expect.objectContaining({ code: 'refused-value', key: 'theme.c.bg' }),
    );
  });

  it('a refused override is dropped and the scheme value stands', () => {
    const profiles = {
      ...BASE_PROFILES,
      s: { name: 'S', kind: 'scheme', variants: { light: { 'theme.c.bg': '#5a5a5a' } } },
    };
    const r = resolveTheme(
      input({ profiles, scheme: 's', overrides: { 's/light': { 'theme.c.bg': 'red;}' } } }),
    );
    expect(r.vars['--c-bg']).toBe('#5a5a5a');
    expect(codes(r)).toContain('refused-value');
  });

  it('a non-string value is dropped, not thrown', () => {
    const r = resolveTheme(input({ overrides: { 'base/light': { 'theme.size.gap': 12 } } }));
    expect(r.vars['--gap']).toBe('8px');
    expect(codes(r)).toContain('refused-value');
  });

  it('a refused catalog value falls back to the built-in default', () => {
    const r = resolveTheme(input({ catalogValues: { 'theme.size.gap': '1px;color:red' } }));
    expect(r.vars['--gap']).toBe('8px');
    expect(codes(r)).toContain('refused-value');
  });

  it('a token whose var is not a CSS custom property makes no var, and does not throw', () => {
    const reg = registry();
    reg.registerSettings('odd', { 'theme.odd': tok('not-a-var', '1px', 'length') });
    const r = resolveTheme(input({ registry: reg }));
    expect(Object.keys(r.vars)).not.toContain('not-a-var');
    for (const name of Object.keys(r.vars)) expect(name).toMatch(/^--[A-Za-z0-9_-]+$/);
  });

  it('no resolved value ever carries ; { } or a comment marker', () => {
    const profiles = {
      ...BASE_PROFILES,
      s: {
        name: 'S',
        kind: 'scheme',
        settings: { 'theme.c.fg': 'a;b', 'theme.size.gap': '/*' },
        variants: { dark: { 'theme.c.bg': '}' } },
      },
      d: { name: 'D', kind: 'density', settings: { 'theme.c.only': '{' } },
    };
    const r = resolveTheme(
      input({
        profiles,
        scheme: 's',
        density: 'd',
        mode: 'dark',
        overrides: { 's/dark': { 'theme.c.ring': '*/' } },
      }),
    );
    for (const v of Object.values(r.vars)) expect(v).not.toMatch(/[;{}]|\/\*|\*\//);
  });
});

// ---------- S1: theme profiles set only css-token keys ----------

describe('S1: a scheme or density profile may set only css-token keys', () => {
  it('a scheme setting a non-token key warns not-a-token and the key is ignored', () => {
    const profiles = {
      ...BASE_PROFILES,
      s: {
        name: 'S',
        kind: 'scheme',
        settings: { 'ui.other': 'smuggled', 'theme.c.fg': '#333333' },
      },
    };
    const r = resolveTheme(input({ profiles, scheme: 's' }));
    expect(r.warnings).toContainEqual(
      expect.objectContaining({ code: 'not-a-token', key: 'ui.other', profile: 's' }),
    );
    expect(Object.values(r.vars)).not.toContain('smuggled');
    expect(Object.keys(r.sources)).not.toContain('ui.other');
    expect(r.vars['--c-fg']).toBe('#333333');
  });

  it('a scheme variant setting a non-token key warns not-a-token', () => {
    const profiles = {
      ...BASE_PROFILES,
      s: { name: 'S', kind: 'scheme', variants: { light: { 'ui.other': 'smuggled' } } },
    };
    const r = resolveTheme(input({ profiles, scheme: 's' }));
    expect(r.warnings).toContainEqual(
      expect.objectContaining({ code: 'not-a-token', key: 'ui.other' }),
    );
    expect(Object.values(r.vars)).not.toContain('smuggled');
  });

  it('a density setting a non-token key warns not-a-token and the key is ignored', () => {
    const profiles = {
      ...BASE_PROFILES,
      d: { name: 'D', kind: 'density', settings: { 'ui.other': 'smuggled' } },
    };
    const r = resolveTheme(input({ profiles, density: 'd' }));
    expect(r.warnings).toContainEqual(
      expect.objectContaining({ code: 'not-a-token', key: 'ui.other', profile: 'd' }),
    );
    expect(Object.values(r.vars)).not.toContain('smuggled');
  });

  it('a theme profile setting an unregistered key warns unknown-key', () => {
    const profiles = {
      ...BASE_PROFILES,
      s: { name: 'S', kind: 'scheme', settings: { 'theme.nope': '#abcdef' } },
    };
    const r = resolveTheme(input({ profiles, scheme: 's' }));
    expect(r.warnings).toContainEqual(
      expect.objectContaining({ code: 'unknown-key', key: 'theme.nope' }),
    );
  });
});

// Review SC-3: `trip validate` reports a scheme's or density's bad keys and refused values whether
// or not anything selects it, and the settings stack reports a selected one's bad keys.
describe('SC-3: theme profile problems are reported outside the theme resolution', () => {
  const S: ProfileRecord = {
    name: 'S',
    kind: 'scheme',
    settings: { 'ui.other': 'smuggled', 'theme.c.fg': '#333333', 'theme.nope': '#abcdef' },
    variants: { dark: { 'ui.other': 'again', 'theme.c.bg': 'red; }' } },
  };

  it('themeProfileKeyWarnings: each non-token key, in settings and in each variant, with where it sits', () => {
    const ws = themeProfileKeyWarnings(REG, 's', S);
    expect(ws.map((w) => [w.code, w.key, w.at])).toEqual([
      ['not-a-token', 'ui.other', undefined],
      ['unknown-key', 'theme.nope', undefined],
      ['not-a-token', 'ui.other', 'variants/dark'],
    ]);
    expect(ws.every((w) => w.profile === 's')).toBe(true);
    expect(ws[2]?.message).toContain('variants/dark');
  });

  it("themeProfileWarnings: an unselected scheme's bad keys and refused values; ordinary profiles skipped", () => {
    const ws = themeProfileWarnings(REG, {
      s: S,
      plain: { name: 'Plain', settings: { 'ui.other': 'fine', 'theme.nope': 'x' } },
      d: {
        name: 'D',
        kind: 'density',
        settings: { 'theme.size.gap': { light: '4px', dark: '{' } },
      },
    });
    expect(ws.map((w) => [w.code, w.profile, w.key, w.at])).toEqual([
      ['not-a-token', 's', 'ui.other', undefined],
      ['unknown-key', 's', 'theme.nope', undefined],
      ['not-a-token', 's', 'ui.other', 'variants/dark'],
      ['refused-value', 's', 'theme.c.bg', 'variants/dark'],
      ['refused-value', 'd', 'theme.size.gap', undefined],
    ]);
  });

  it('themeProfileWarnings: a clean scheme has none', () => {
    const clean = { s: { name: 'S', kind: 'scheme', settings: { 'theme.c.fg': '#333333' } } };
    expect(themeProfileWarnings(REG, clean)).toEqual([]);
  });

  it('buildSettingsStack: a selected scheme contributes no values but its non-token keys warn', () => {
    const reg = registry();
    reg.registerSettings('sel', {
      'ui.profiles': {
        type: 'array',
        default: [],
        tier: 'basic',
        levels: ['built-in', 'catalog', 'user', 'trip', 'device'],
        section: 'UI',
      },
    });
    const stack = buildSettingsStack({
      registry: reg,
      levels: { user: { 'ui.profiles': ['s'] } },
      profiles: { catalog: { s: S } },
    });
    const mine = stack.warnings.filter((w) => w.profile === 's');
    expect(mine.map((w) => [w.code, w.key, w.at])).toEqual([
      ['not-a-token', 'ui.other', undefined],
      ['unknown-key', 'theme.nope', undefined],
      ['not-a-token', 'ui.other', 'variants/dark'],
    ]);
    expect(mine.every((w) => w.layer !== undefined)).toBe(true);
  });
});

// ---------- contrast ----------

describe('contrastRatio (WCAG 2.x relative luminance)', () => {
  it('#000 on #fff is 21', () => {
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
  });

  it('#777 on #fff is about 4.48', () => {
    expect(contrastRatio('#777', '#fff')).toBeCloseTo(4.48, 2);
  });

  it('#767676 on #ffffff is about 4.54 (the AA boundary’s other side)', () => {
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });

  it('a colour against itself is 1', () => {
    expect(contrastRatio('#1f5bb8', '#1f5bb8')).toBeCloseTo(1, 5);
  });

  it('is symmetric', () => {
    expect(contrastRatio('#fff', '#545b64')).toBeCloseTo(contrastRatio('#545b64', '#fff') ?? 0, 9);
  });

  it('reads #rgb, #rrggbb and rgb() alike, any case', () => {
    const ref = contrastRatio('#777777', '#ffffff') ?? 0;
    expect(contrastRatio('#777', '#FFF')).toBeCloseTo(ref, 9);
    expect(contrastRatio('rgb(119, 119, 119)', 'rgb(255,255,255)')).toBeCloseTo(ref, 9);
  });

  it.each(['not-a-color', 'var(--c-bg)', '#12', '', 'rgb(1, 2)'])(
    'returns null for a value it cannot parse (%j)',
    (bad) => {
      expect(contrastRatio(bad, '#fff')).toBeNull();
      expect(contrastRatio('#fff', bad)).toBeNull();
    },
  );
});

describe('contrastProblems: the registry pairs below their minimum', () => {
  const vars = (over: Record<string, string> = {}): Record<string, string> => ({
    '--c-bg': '#ffffff',
    '--c-fg': '#000000',
    '--c-ring': '#2563eb',
    '--c-only': '#123456',
    '--gap': '8px',
    ...over,
  });

  it('is empty when every pair meets its minimum', () => {
    expect(contrastProblems(vars(), REG)).toEqual([]);
  });

  it('reports a pair below the default 4.5 with its ratio and minimum', () => {
    const problems = contrastProblems(vars({ '--c-fg': '#777777' }), REG);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ key: 'theme.c.fg', against: 'theme.c.bg', min: 4.5 });
    expect(problems[0]?.ratio).toBeCloseTo(4.48, 2);
  });

  it('a pair just above its minimum is not a problem', () => {
    expect(contrastProblems(vars({ '--c-fg': '#767676' }), REG)).toEqual([]);
  });

  it('uses the pair’s contrast_min when set (3 for the ring)', () => {
    // #949494 on white is about 3.03: fine at 3, and would fail at 4.5.
    expect(contrastProblems(vars({ '--c-ring': '#949494' }), REG)).toEqual([]);
    const problems = contrastProblems(vars({ '--c-ring': '#aaaaaa' }), REG);
    expect(problems).toEqual([
      expect.objectContaining({ key: 'theme.c.ring', against: 'theme.c.bg', min: 3 }),
    ]);
  });

  it('works on resolveTheme’s vars directly', () => {
    const r = resolveTheme(input({ overrides: { 'base/light': { 'theme.c.fg': '#cccccc' } } }));
    expect(contrastProblems(r.vars, REG).map((p) => p.key)).toEqual(['theme.c.fg']);
  });

  it('does not throw on a value it cannot parse', () => {
    expect(() => contrastProblems(vars({ '--c-fg': 'var(--x)' }), REG)).not.toThrow();
  });
});
