/**
 * Theme export and import (chunk 44; spec `.ai/reports/44-themes-spec.md` S6), in
 * `settings-transfer.ts`'s plan-then-apply style. Pure: the theme editor shows the plan, then
 * applies it to the device theme record (the overrides for each (scheme, mode) pair the file holds
 * are replaced, and the selectors are set at the device level).
 *
 * The file: `{kind: 'trip-theme', version: 1, scheme, mode, density, overrides}`, `overrides`
 * being `"<scheme>/<mode>"` → {tokenKey: value}.
 */
import { themeValue } from '@trip/core';
import type { SettingsRegistry } from '@trip/core';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const THEME_EXPORT_KIND = 'trip-theme';
const VERSION = 1;

/** The three selectors, as the device theme record holds them. */
export interface ThemeSelectors {
  scheme?: string;
  mode?: string;
  density?: string;
}

/** The device's token overrides: `"<scheme>/<mode>"` → {tokenKey: value}. */
export type ThemeOverrides = Record<string, Record<string, string>>;

const SELECTOR_KEYS = ['scheme', 'mode', 'density'] as const;

/** `{fileName, text}`: `trip-theme-<UTC time, digits only>.json` and the envelope. */
export function exportTheme(input: {
  selectors: ThemeSelectors;
  overrides: ThemeOverrides;
  nowMs: number;
}): { fileName: string; text: string } {
  const doc: Obj = { kind: THEME_EXPORT_KIND, version: VERSION };
  for (const key of SELECTOR_KEYS) {
    const value = input.selectors[key];
    if (value !== undefined) doc[key] = value;
  }
  doc['overrides'] = input.overrides;
  const stamp = new Date(input.nowMs).toISOString().replace(/\D/g, '');
  return { fileName: `trip-theme-${stamp}.json`, text: `${JSON.stringify(doc, null, 2)}\n` };
}

export type ThemeImportRefusal = 'unknown-key' | 'not-a-token' | 'refused-value' | 'bad-pair';

export interface ThemeRefused {
  /** The `"<scheme>/<mode>"` pair; `selectors` for a selector the file sets wrongly. */
  pair: string;
  key: string;
  reason: ThemeImportRefusal;
}

export interface ThemeImportPlan {
  selectors: ThemeSelectors;
  /** The accepted entries of each pair the file holds (applying replaces those pairs). */
  overrides: ThemeOverrides;
  refused: ThemeRefused[];
  /** Set when the whole file is refused (unparseable, wrong `kind` or `version`): nothing planned. */
  error?: string;
}

const PAIR = /^[A-Za-z0-9_-]+\/(light|dark)$/;

export function planThemeImport(input: {
  text: string;
  registry: SettingsRegistry;
}): ThemeImportPlan {
  const { registry } = input;
  const refuse = (error: string): ThemeImportPlan => ({
    selectors: {},
    overrides: {},
    refused: [],
    error,
  });
  let doc: unknown;
  try {
    doc = JSON.parse(input.text);
  } catch {
    return refuse('the file is not JSON');
  }
  if (!isObj(doc)) return refuse('the file is not a theme export');
  if (doc['kind'] !== THEME_EXPORT_KIND) return refuse('the file is not a theme export');
  if (doc['version'] !== VERSION) return refuse(`theme export version ${String(doc['version'])}`);

  const plan: ThemeImportPlan = { selectors: {}, overrides: {}, refused: [] };
  for (const key of SELECTOR_KEYS) {
    const value = doc[key];
    if (value === undefined) continue;
    const allowed = registry.get(`ui.theme.${key}`)?.enum;
    if (typeof value === 'string' && (allowed === undefined || allowed.includes(value))) {
      plan.selectors[key] = value;
    } else {
      plan.refused.push({ pair: 'selectors', key, reason: 'refused-value' });
    }
  }

  const overrides = isObj(doc['overrides']) ? doc['overrides'] : {};
  for (const [pair, entries] of Object.entries(overrides)) {
    if (!PAIR.test(pair) || !isObj(entries)) {
      plan.refused.push({ pair, key: '', reason: 'bad-pair' });
      continue;
    }
    const kept: Record<string, string> = {};
    for (const [key, raw] of Object.entries(entries)) {
      const decl = registry.get(key);
      const value = themeValue(raw);
      if (decl === undefined) plan.refused.push({ pair, key, reason: 'unknown-key' });
      else if (decl.type !== 'css-token') plan.refused.push({ pair, key, reason: 'not-a-token' });
      else if (value === undefined) plan.refused.push({ pair, key, reason: 'refused-value' });
      else kept[key] = value;
    }
    plan.overrides[pair] = kept;
  }
  return plan;
}
