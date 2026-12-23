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
import { settingLabel } from './settings-pages.js';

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
  /**
   * The `"<scheme>/<mode>"` pair; `selectors` for a selector the file sets wrongly; `''` for a
   * top-level key the envelope doesn't have.
   */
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
/** The envelope's own top-level keys. */
const TOP_KEYS: ReadonlySet<string> = new Set(['kind', 'version', ...SELECTOR_KEYS, 'overrides']);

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
  // Top-level keys the envelope doesn't have are listed and skipped (S6; review SC-4).
  for (const key of Object.keys(doc)) {
    if (!TOP_KEYS.has(key)) plan.refused.push({ pair: '', key, reason: 'unknown-key' });
  }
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

/** A selector's setting key (`ui.theme.<selector>`). */
const selectorKey = (key: string): string => `ui.theme.${key}`;

/** A setting's shown name: its label (settings pages' rule), or `key` when it isn't registered. */
function nameOf(registry: SettingsRegistry, key: string): string {
  const decl = registry.get(key);
  return decl === undefined ? key : settingLabel(decl);
}

/** A `"<scheme>/<mode>"` pair in words: "Aqua · Dark" (the scheme's choice label), else as is. */
export function pairWords(registry: SettingsRegistry, pair: string): string {
  const m = /^([A-Za-z0-9_-]+)\/(light|dark)$/.exec(pair);
  if (m === null) return pair;
  const scheme = m[1] ?? '';
  const name = registry.get(selectorKey('scheme'))?.enum_labels?.[scheme] ?? scheme;
  return `${name} · ${m[2] === 'dark' ? 'Dark' : 'Light'}`;
}

const THEME_REFUSAL: Record<ThemeImportRefusal, string> = {
  'unknown-key': 'not a known setting',
  'not-a-token': 'not part of a theme',
  'refused-value': 'not a value it can take',
  'bad-pair': 'not a color scheme with light or dark',
};

/**
 * A skipped entry in plain words (review UX-04, as `refusalText` for settings): a token by its
 * label, a selector by its setting label, with the scheme and mode it was for.
 */
export function themeRefusalText(registry: SettingsRegistry, r: ThemeRefused): string {
  if (r.pair === '') return `${r.key}: not part of a theme file`;
  if (r.pair === 'selectors') {
    return `${nameOf(registry, selectorKey(r.key))}: ${THEME_REFUSAL[r.reason]}`;
  }
  if (r.reason === 'bad-pair') return `${r.pair}: ${THEME_REFUSAL['bad-pair']}`;
  return `${nameOf(registry, r.key)} (${pairWords(registry, r.pair)}): ${THEME_REFUSAL[r.reason]}`;
}

/**
 * What applying a plan changes, in plain words (review UX-03): each selector it sets ("Color
 * scheme: Aqua"), and each (scheme, mode) whose edits it replaces.
 */
export function themeImportChanges(registry: SettingsRegistry, plan: ThemeImportPlan): string[] {
  const out: string[] = [];
  for (const key of SELECTOR_KEYS) {
    const value = plan.selectors[key];
    if (value === undefined) continue;
    const decl = registry.get(selectorKey(key));
    out.push(`${nameOf(registry, selectorKey(key))}: ${decl?.enum_labels?.[value] ?? value}`);
  }
  for (const [pair, entries] of Object.entries(plan.overrides)) {
    const n = Object.keys(entries).length;
    const where = pairWords(registry, pair);
    out.push(
      n === 0
        ? `${where}: this device's edits are cleared`
        : `${where}: ${String(n)} ${n === 1 ? 'edit replaces' : 'edits replace'} this device's edits`,
    );
  }
  return out;
}
