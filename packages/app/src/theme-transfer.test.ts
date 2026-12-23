/**
 * Theme export and import (chunk 44, plan C24; spec `.ai/reports/44-themes-spec.md` S6), pure, in
 * `settings-transfer.ts`'s plan-then-apply style:
 *
 *   exportTheme({selectors: {scheme, mode, density}, overrides, nowMs}) → {fileName, text}
 *     text: `{kind: 'trip-theme', version: 1, scheme, mode, density, overrides}` as JSON, with
 *     the current selectors and **all** stored overrides (`"<scheme>/<mode>"` → {tokenKey: value});
 *     fileName `trip-theme-….json`.
 *
 *   planThemeImport({text, registry}) → {selectors, overrides, refused, error?}
 *     `selectors`: the file's scheme/mode/density (set at the device level when applied);
 *     `overrides`: per (scheme, mode) pair present in the file, the accepted entries only (applying
 *     replaces those pairs' overrides); `refused`: [{pair, key, reason}], reason 'unknown-key'
 *     (not registered), 'not-a-token' (registered, not a css-token) or 'refused-value' (S2's
 *     breakout refusal). The wrong `kind` or `version`, or text that doesn't parse: `error` set,
 *     nothing planned.
 */
import { loadPlugins } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { exportTheme, planThemeImport } from './theme-transfer.js';

const registry = loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings;
const NOW = Date.parse('2026-11-01T00:00:00Z');

const envelope = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: 'trip-theme',
    version: 1,
    scheme: 'aqua',
    mode: 'dark',
    density: 'big',
    overrides: {},
    ...over,
  });

const plan = (text: string) => planThemeImport({ text, registry });

describe('exportTheme: the trip-theme envelope', () => {
  const overrides = {
    'aqua/dark': { 'theme.color.surface': '#0a1f29' },
    'base/light': { 'theme.color.accent': '#1d4ed8' },
  };
  const out = () =>
    exportTheme({
      selectors: { scheme: 'aqua', mode: 'dark', density: 'big' },
      overrides,
      nowMs: NOW,
    });

  it('has kind trip-theme, version 1, the selectors and every stored override', () => {
    expect(JSON.parse(out().text)).toEqual({
      kind: 'trip-theme',
      version: 1,
      scheme: 'aqua',
      mode: 'dark',
      density: 'big',
      overrides,
    });
  });

  it('is named trip-theme-….json', () => {
    expect(out().fileName).toMatch(/^trip-theme-[\w.-]*\.json$/);
  });

  it('round-trips through planThemeImport unchanged, nothing refused', () => {
    const p = plan(out().text);
    expect(p.error).toBeUndefined();
    expect(p.refused).toEqual([]);
    expect(p.selectors).toEqual({ scheme: 'aqua', mode: 'dark', density: 'big' });
    expect(p.overrides).toEqual(overrides);
  });
});

describe('planThemeImport: what it accepts', () => {
  it('plans the selectors and each (scheme, mode) pair the file holds', () => {
    const p = plan(
      envelope({
        overrides: {
          'aqua/dark': { 'theme.color.surface': '#0a1f29', 'theme.size.hit-target': '3rem' },
          'aqua/light': { 'theme.color.text': '#102a33' },
        },
      }),
    );
    expect(p.error).toBeUndefined();
    expect(p.selectors).toEqual({ scheme: 'aqua', mode: 'dark', density: 'big' });
    expect(p.overrides).toEqual({
      'aqua/dark': { 'theme.color.surface': '#0a1f29', 'theme.size.hit-target': '3rem' },
      'aqua/light': { 'theme.color.text': '#102a33' },
    });
    expect(p.refused).toEqual([]);
  });

  it('a pair the file holds with no entries is planned empty (applying clears it)', () => {
    const p = plan(envelope({ overrides: { 'base/dark': {} } }));
    expect(p.overrides).toEqual({ 'base/dark': {} });
  });
});

describe('planThemeImport: refusals (listed, skipped, the rest still planned)', () => {
  it('refuses an unknown key', () => {
    const p = plan(
      envelope({
        overrides: { 'aqua/dark': { 'theme.color.nope': '#000', 'theme.color.text': '#eee' } },
      }),
    );
    expect(p.refused).toEqual([
      expect.objectContaining({
        pair: 'aqua/dark',
        key: 'theme.color.nope',
        reason: 'unknown-key',
      }),
    ]);
    expect(p.overrides).toEqual({ 'aqua/dark': { 'theme.color.text': '#eee' } });
  });

  it('refuses a registered key that is not a css-token', () => {
    const p = plan(envelope({ overrides: { 'aqua/dark': { 'ui.tab_cap': 9 } } }));
    expect(p.refused).toEqual([
      expect.objectContaining({ pair: 'aqua/dark', key: 'ui.tab_cap', reason: 'not-a-token' }),
    ]);
    expect(p.overrides['aqua/dark']).toEqual({});
  });

  it('refuses a selector key smuggled in as an override (not a css-token)', () => {
    const p = plan(envelope({ overrides: { 'aqua/dark': { 'ui.theme.scheme': 'base' } } }));
    expect(p.refused).toEqual([
      expect.objectContaining({ key: 'ui.theme.scheme', reason: 'not-a-token' }),
    ]);
  });

  it.each(['#000; background: url(x)', '#000}', '{#000', '#000 /* x */', ''])(
    'refuses the breakout value %j',
    (value) => {
      const p = plan(envelope({ overrides: { 'aqua/dark': { 'theme.color.surface': value } } }));
      expect(p.refused).toEqual([
        expect.objectContaining({
          pair: 'aqua/dark',
          key: 'theme.color.surface',
          reason: 'refused-value',
        }),
      ]);
      expect(p.overrides['aqua/dark']).toEqual({});
    },
  );

  it('refuses a non-string value', () => {
    const p = plan(envelope({ overrides: { 'aqua/dark': { 'theme.color.surface': 0 } } }));
    expect(p.refused).toEqual([
      expect.objectContaining({ key: 'theme.color.surface', reason: 'refused-value' }),
    ]);
  });
});

describe('planThemeImport: a file refused whole', () => {
  it.each([
    ['text that is not JSON', '{nope'],
    ['the wrong kind', envelope({ kind: 'trip-settings' })],
    ['the wrong version', envelope({ version: 2 })],
    ['a JSON array', '[]'],
  ])('%s: error set, nothing planned', (_what, text) => {
    const p = plan(text);
    expect(typeof p.error).toBe('string');
    expect(p.overrides).toEqual({});
    expect(p.selectors).toEqual({});
  });
});
