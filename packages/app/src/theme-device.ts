/**
 * The device's theme (chunk 44; spec `.ai/reports/44-themes-spec.md` S3, S9): the device theme
 * record, what it resolves to, and applying that to the page.
 *
 * - The record, one IndexedDB `kv` entry `theme`: `{selectors: {scheme?, mode?, density?},
 *   overrides: {"<scheme>/<mode>": {tokenKey: value}}, contrastWarnings?}`. Device-only: never in
 *   the outbox, never synced.
 * - `themeNow`: the selectors as the settings stack resolves them (the device level holds the
 *   record's selectors), mode `auto` read as the system's, and core's `resolveTheme` for that
 *   (scheme, mode, density) with the record's overrides.
 * - `applyTheme`: each var through `style.setProperty` on `<html>` (CSSOM, allowed under
 *   `style-src 'self'`), `data-mode` and `color-scheme` to match.
 * - `bootCache`: the no-flash boot script's `localStorage['trip.theme.v1']`, both modes of the
 *   current scheme and density (`deploy/allowlist.ts` reads it before first paint).
 */
import { resolveSetting, resolveTheme } from '@trip/core';
import type {
  ProfileRecord,
  SettingsRegistry,
  SettingsStack,
  ThemeMode,
  ThemeSource,
  ThemeWarning,
} from '@trip/core';
import type { ThemeImportPlan, ThemeOverrides, ThemeSelectors } from './theme-transfer.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The `kv` key of the device theme record. */
export const THEME_KV = 'theme';
/** The boot script's cache key (S3, S7). */
export const BOOT_CACHE_KEY = 'trip.theme.v1';

/** The three selectors' setting keys, by selector. */
export const SELECTOR_KEYS = {
  scheme: 'ui.theme.scheme',
  mode: 'ui.theme.mode',
  density: 'ui.theme.density',
} as const;
export type Selector = keyof typeof SELECTOR_KEYS;
const SELECTORS = Object.keys(SELECTOR_KEYS) as Selector[];

/** The selector a setting key is, or undefined for any other key. */
export function selectorOf(key: string): Selector | undefined {
  return SELECTORS.find((s) => SELECTOR_KEYS[s] === key);
}

/** The device theme record. */
export interface DeviceTheme {
  selectors: ThemeSelectors;
  overrides: ThemeOverrides;
  /** The contrast warnings in the token editor (default on). */
  contrastWarnings?: boolean;
}

/** A stored record read defensively: anything malformed is left out. */
export function asDeviceTheme(raw: unknown): DeviceTheme {
  const out: DeviceTheme = { selectors: {}, overrides: {} };
  if (!isObj(raw)) return out;
  const sel = isObj(raw['selectors']) ? raw['selectors'] : {};
  for (const s of SELECTORS) {
    const v = sel[s];
    if (typeof v === 'string' && v !== '') out.selectors[s] = v;
  }
  const overrides = isObj(raw['overrides']) ? raw['overrides'] : {};
  for (const [pair, entries] of Object.entries(overrides)) {
    if (!isObj(entries)) continue;
    const kept: Record<string, string> = {};
    for (const [k, v] of Object.entries(entries)) if (typeof v === 'string') kept[k] = v;
    out.overrides[pair] = kept;
  }
  if (typeof raw['contrastWarnings'] === 'boolean') out.contrastWarnings = raw['contrastWarnings'];
  return out;
}

/** A copy of `obj` without `key`. */
function without<T extends object>(obj: T, key: string): T {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key)) as T;
}

/** The device level's settings: the record's selectors, by setting key. */
export function deviceLevel(theme: DeviceTheme): Obj {
  const out: Obj = {};
  for (const s of SELECTORS) {
    const v = theme.selectors[s];
    if (v !== undefined) out[SELECTOR_KEYS[s]] = v;
  }
  return out;
}

/** The record with one selector set, or cleared with undefined. */
export function withSelector(
  theme: DeviceTheme,
  selector: Selector,
  value: string | undefined,
): DeviceTheme {
  const selectors: ThemeSelectors = without(theme.selectors, selector);
  if (value !== undefined) selectors[selector] = value;
  return { ...theme, selectors };
}

/** The `overrides` key of a (scheme, mode). */
export const pairOf = (scheme: string, mode: ThemeMode): string => `${scheme}/${mode}`;

/** The record with one override set for (scheme, mode), or removed with undefined. */
export function withOverride(
  theme: DeviceTheme,
  pair: string,
  key: string,
  value: string | undefined,
): DeviceTheme {
  const entries = without(theme.overrides[pair] ?? {}, key);
  if (value !== undefined) entries[key] = value;
  const overrides = without(theme.overrides, pair);
  if (Object.keys(entries).length > 0) overrides[pair] = entries;
  return { ...theme, overrides };
}

/** The record without the overrides of one (scheme, mode) pair (the editor's "Reset all"). */
export function withoutPair(theme: DeviceTheme, pair: string): DeviceTheme {
  return { ...theme, overrides: without(theme.overrides, pair) };
}

/** The record with an import plan applied: its selectors set, its pairs' overrides replaced. */
export function withImport(theme: DeviceTheme, plan: ThemeImportPlan): DeviceTheme {
  return {
    ...theme,
    selectors: { ...theme.selectors, ...plan.selectors },
    overrides: { ...theme.overrides, ...plan.overrides },
  };
}

/** What `state.theme.current()` returns (S9). */
export interface ThemeNow {
  scheme: string;
  mode: ThemeMode;
  modeSetting: string;
  density: string;
  vars: Record<string, string>;
  sources: Record<string, ThemeSource>;
  /**
   * What the resolution dropped or fell back from (core's `resolveTheme` warnings: a profile key
   * that isn't a token, a refused value, an unknown scheme or density; review SC-3).
   */
  warnings: ThemeWarning[];
}

/** The theme in effect, with the other mode's vars for the boot cache. */
export interface ThemeState extends ThemeNow {
  /** The other mode's vars (same scheme, density and overrides). */
  otherVars: Record<string, string>;
  /**
   * The vars set inline on `<html>`. With mode `auto`, the built-in defaults are left to
   * `tokens.css` (its `prefers-color-scheme` query switches them with the system at once, with no
   * wait for the `matchMedia` listener); an explicit mode sets every var.
   */
  inline: Record<string, string>;
}

const asString = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

/** The theme for a resolved stack (S2, S3): its selectors, then core's resolution. */
export function themeNow(input: {
  registry: SettingsRegistry;
  stack: SettingsStack;
  profiles: Record<string, ProfileRecord>;
  overrides: ThemeOverrides;
  prefersDark: boolean;
}): ThemeState {
  const { stack } = input;
  const pick = (s: Selector, fallback: string): string =>
    asString(resolveSetting(stack, SELECTOR_KEYS[s])?.value, fallback);
  const scheme = pick('scheme', 'base');
  const modeSetting = pick('mode', 'auto');
  const density = pick('density', 'comfortable');
  const mode: ThemeMode =
    modeSetting === 'light' || modeSetting === 'dark'
      ? modeSetting
      : input.prefersDark
        ? 'dark'
        : 'light';
  const catalogValues: Obj = {};
  for (const [key, entry] of stack.layers.find((l) => l.layer === 'catalog')?.values ?? []) {
    catalogValues[key] = entry.value;
  }
  const resolve = (m: ThemeMode): ReturnType<typeof resolveTheme> =>
    resolveTheme({
      registry: input.registry,
      catalogValues,
      profiles: input.profiles,
      scheme,
      mode: m,
      density,
      overrides: input.overrides,
    });
  const here = resolve(mode);
  const other = resolve(mode === 'dark' ? 'light' : 'dark');
  const inline: Record<string, string> = {};
  const auto = modeSetting !== 'light' && modeSetting !== 'dark';
  for (const [key, source] of Object.entries(here.sources)) {
    const name = input.registry.get(key)?.['var'];
    if (typeof name !== 'string') continue;
    const value = here.vars[name];
    if (value !== undefined && !(auto && source === 'built-in')) inline[name] = value;
  }
  return {
    scheme,
    mode,
    modeSetting,
    density,
    vars: here.vars,
    sources: here.sources,
    warnings: here.warnings,
    otherVars: other.vars,
    inline,
  };
}

/** The bridge's view of a theme state (S9): without the other mode's vars. */
export function publicTheme(t: ThemeState): ThemeNow {
  return {
    scheme: t.scheme,
    mode: t.mode,
    modeSetting: t.modeSetting,
    density: t.density,
    vars: { ...t.vars },
    sources: structuredClone(t.sources),
    warnings: structuredClone(t.warnings),
  };
}

/** The boot script's cache text for a theme state (S3). */
export function bootCache(t: ThemeState): string {
  const light = t.mode === 'light' ? t.vars : t.otherVars;
  const dark = t.mode === 'dark' ? t.vars : t.otherVars;
  return JSON.stringify({ v: 1, mode: t.modeSetting, light, dark });
}

/**
 * Sets the theme's inline vars on `root` and removes the other registered ones (the boot script
 * may have set them), then `data-mode`, and `color-scheme` for an explicit mode (with `auto`, the
 * stylesheet's `light dark` stands). CSSOM only (S3).
 */
export function applyTheme(root: HTMLElement, t: ThemeState): void {
  for (const name of Object.keys(t.vars)) {
    const value = t.inline[name];
    if (value === undefined) root.style.removeProperty(name);
    else if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  }
  root.dataset['mode'] = t.mode;
  root.style.colorScheme = t.modeSetting === t.mode ? t.mode : '';
}

/**
 * What a failed theme write (a picker, an edit, an import, a reset) shows, in a `role="alert"`
 * where the change was made, as the page's other failed saves do (review SC-2).
 */
export const THEME_NOT_SAVED = 'This theme change could not be saved on this device. Try again.';

/** UI › Theme's one line in `#/safe` (review SC-R2-2). */
export const THEME_SAFE_TEXT = 'Safe mode shows the default theme. Theme edits are off here.';
