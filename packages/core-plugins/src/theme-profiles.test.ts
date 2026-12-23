/**
 * The shipped theme profiles (chunk 44, plan C24; spec `.ai/reports/44-themes-spec.md` S1, S4):
 * `defaults/profiles/{base,aqua,compact,comfortable,big}.json`, registered through `register(api)`
 * as built-in profile records, so `host.defaults('profiles')` returns them. Each is resolved with
 * core's `resolveTheme` against the real token registry:
 *
 * - base (`Default`, scheme, no variants) and aqua (`Aqua`, scheme, extends base, light and dark
 *   variants); every registry `contrast_with` pair passes at its `contrast_min` in both of Aqua's
 *   modes (and base's);
 * - compact, comfortable, big (density; comfortable sets nothing); every density keeps the body
 *   font ≥ 16px and the hit target ≥ 44px; big's hit target ≥ 48px (rem at a 16px root);
 * - every scheme × density × mode resolves with no warnings (they set only css-token keys).
 */
import { contrastProblems, loadPlugins, resolveTheme } from '@trip/core';
import type { ProfileRecord } from '@trip/core';
import { describe, expect, it } from 'vitest';
import { register } from './index.js';

type Obj = Record<string, unknown>;
type Mode = 'light' | 'dark';
const MODES: Mode[] = ['light', 'dark'];
const SCHEMES = ['base', 'aqua'];
const DENSITIES = ['compact', 'comfortable', 'big'];

const host = loadPlugins([{ name: 'core-plugins', register }]);
const registry = host.settings;
const profiles = (): Record<string, ProfileRecord> =>
  host.defaults('profiles') as Record<string, ProfileRecord>;

const resolve = (over: Obj = {}) =>
  resolveTheme({
    registry,
    catalogValues: {},
    profiles: profiles(),
    scheme: 'base',
    mode: 'light',
    density: 'comfortable',
    overrides: {},
    ...over,
  });

/** A length in px: `px`, or `rem`/`em` at the default 16px root. */
function px(value: string | undefined): number {
  const m = /^(-?[\d.]+)(px|rem|em)$/.exec(String(value).trim());
  if (m === null) throw new Error(`cannot read ${String(value)} as px or rem`);
  return parseFloat(m[1] ?? 'NaN') * (m[2] === 'px' ? 1 : 16);
}

/** Every key a profile sets, its settings and every variant. */
function keysSet(p: ProfileRecord): string[] {
  const out = Object.keys(p.settings ?? {});
  for (const v of Object.values((p['variants'] ?? {}) as Record<string, Obj>))
    out.push(...Object.keys(v));
  return out;
}

describe('S1: the built-in profiles are registered', () => {
  it('host.defaults("profiles") holds base, aqua, compact, comfortable and big', () => {
    expect(Object.keys(profiles())).toEqual(
      expect.arrayContaining(['base', 'aqua', 'compact', 'comfortable', 'big']),
    );
  });

  it('base is the scheme "Default", with no variants', () => {
    expect(profiles()['base']).toMatchObject({ name: 'Default', kind: 'scheme' });
    expect(profiles()['base']?.['variants']).toBeUndefined();
  });

  it('aqua is the scheme "Aqua", extending base, with a light and a dark variant', () => {
    const aqua = profiles()['aqua'];
    expect(aqua).toMatchObject({ name: 'Aqua', kind: 'scheme', extends: 'base' });
    const variants = aqua?.['variants'] as Obj | undefined;
    expect(Object.keys(variants ?? {}).sort()).toEqual(['dark', 'light']);
  });

  it.each(MODES)("aqua's %s variant sets at least the eight core colours", (mode) => {
    const variant = (profiles()['aqua']?.['variants'] as Record<string, Obj>)[mode] ?? {};
    expect(Object.keys(variant)).toEqual(
      expect.arrayContaining([
        'theme.color.surface',
        'theme.color.surface-raised',
        'theme.color.text',
        'theme.color.muted',
        'theme.color.border',
        'theme.color.accent',
        'theme.color.on-accent',
        'theme.color.focus',
      ]),
    );
  });

  it.each(DENSITIES)('%s is a density profile with a name', (id) => {
    const p = profiles()[id];
    expect(p?.['kind']).toBe('density');
    expect(typeof p?.['name']).toBe('string');
  });

  it('comfortable sets nothing (the registry defaults are comfortable)', () => {
    expect(keysSet(profiles()['comfortable'] ?? {})).toEqual([]);
  });

  it.each([...SCHEMES, ...DENSITIES])('%s sets only css-token keys', (id) => {
    const p = profiles()[id];
    expect(p, id).toBeDefined();
    const notTokens = keysSet(p ?? {}).filter((key) => registry.get(key)?.type !== 'css-token');
    expect(notTokens).toEqual([]);
  });
});

describe('S1: every scheme × density × mode resolves cleanly', () => {
  for (const scheme of SCHEMES)
    for (const density of DENSITIES)
      it.each(MODES)(`${scheme} · ${density} · %s: no warnings`, (mode) => {
        expect(resolve({ scheme, density, mode }).warnings).toEqual([]);
      });
});

describe('S4: Aqua (and base) pass every registry contrast pair in both modes', () => {
  for (const scheme of SCHEMES)
    it.each(MODES)(`${scheme} %s: contrastProblems is empty`, (mode) => {
      expect(contrastProblems(resolve({ scheme, mode }).vars, registry)).toEqual([]);
    });

  it.each(MODES)('aqua %s actually differs from base (it is a scheme of its own)', (mode) => {
    const aqua = resolve({ scheme: 'aqua', mode }).vars;
    const base = resolve({ scheme: 'base', mode }).vars;
    expect(aqua['--color-surface']).not.toBe(base['--color-surface']);
    expect(aqua['--color-accent']).not.toBe(base['--color-accent']);
  });

  it('aqua light and aqua dark differ', () => {
    expect(resolve({ scheme: 'aqua', mode: 'light' }).vars['--color-surface']).not.toBe(
      resolve({ scheme: 'aqua', mode: 'dark' }).vars['--color-surface'],
    );
  });
});

describe('S1: the densities keep the floors (body ≥ 16px, hit target ≥ 44px)', () => {
  for (const density of DENSITIES)
    it.each(MODES)(`${density} %s: body ≥ 16px and hit target ≥ 44px`, (mode) => {
      const vars = resolve({ density, mode }).vars;
      expect(px(vars['--font-size-body'])).toBeGreaterThanOrEqual(16);
      expect(px(vars['--size-hit-target'])).toBeGreaterThanOrEqual(44);
    });

  it('big: hit target ≥ 48px (3rem at a 16px root)', () => {
    const vars = resolve({ density: 'big' }).vars;
    expect(px(vars['--size-hit-target'])).toBeGreaterThanOrEqual(48);
  });

  it('big: every font size is at least 1.25 × comfortable’s', () => {
    const big = resolve({ density: 'big' }).vars;
    const comfy = resolve({ density: 'comfortable' }).vars;
    for (const v of [
      '--font-size-sm',
      '--font-size-body',
      '--font-size-h3',
      '--font-size-h2',
      '--font-size-h1',
    ])
      expect(px(big[v]), v).toBeGreaterThanOrEqual(1.25 * px(comfy[v]) - 1e-9);
  });

  it('big: line height ≥ 1.5 and spacing up', () => {
    const big = resolve({ density: 'big' }).vars;
    const comfy = resolve({ density: 'comfortable' }).vars;
    expect(Number(big['--line-height'])).toBeGreaterThanOrEqual(1.5);
    for (const v of ['--space-1', '--space-2', '--space-3'])
      expect(px(big[v]), v).toBeGreaterThan(px(comfy[v]));
  });

  it('compact: smaller spacing, line height 1.35, smaller radius', () => {
    const compact = resolve({ density: 'compact' }).vars;
    const comfy = resolve({ density: 'comfortable' }).vars;
    for (const v of ['--space-1', '--space-2', '--space-3', '--space-page'])
      expect(px(compact[v]), v).toBeLessThan(px(comfy[v]));
    expect(Number(compact['--line-height'])).toBeCloseTo(1.35, 5);
    expect(px(compact['--radius'])).toBeLessThan(px(comfy['--radius']));
  });

  it('compact: body font and hit target unchanged from comfortable', () => {
    const compact = resolve({ density: 'compact' }).vars;
    const comfy = resolve({ density: 'comfortable' }).vars;
    expect(px(compact['--font-size-body'])).toBe(px(comfy['--font-size-body']));
    expect(px(compact['--size-hit-target'])).toBe(px(comfy['--size-hit-target']));
  });

  it.each(['compact', 'big'])('%s gives its font sizes, spaces and hit target in rem', (id) => {
    const settings = profiles()[id]?.settings ?? {};
    const sizes = Object.entries(settings).filter(([key]) =>
      /^theme\.(font-size\.|space\.|size\.hit-target$)/.test(key),
    );
    expect(sizes.length, `${id} sets some sizes`).toBeGreaterThan(0);
    expect(sizes.filter(([, value]) => !/rem$/.test(String(value)))).toEqual([]);
  });
});
