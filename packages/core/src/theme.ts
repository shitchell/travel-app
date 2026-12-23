/**
 * The theme resolution (DESIGN §15.8; chunk 44 S1, S2, S4).
 *
 * - `resolveTheme(input)`: every registered `css-token`'s value for one (scheme, mode, density),
 *   keyed by its CSS var, each step over the one before: built-in default → catalog value →
 *   density profile (its `extends` chain, ancestors first) → scheme profile (its chain; each
 *   profile's `settings`, then its `variants[mode]`, or its only variant) → the device overrides
 *   for (scheme, mode). A value that could break out of its declaration is dropped with a warning
 *   (the step below wins), never thrown, so a bad override can't break boot.
 * - `contrastRatio(a, b)`: the WCAG 2.x contrast ratio, or null for a colour it can't read.
 * - `contrastProblems(vars, registry)`: the registry's `contrast_with` pairs below their
 *   `contrast_min` (default 4.5).
 *
 * Pure, no `node:` imports: the app runs it (`travel-app:P24`).
 */
import { isObject } from './registry.js';
import { isThemeProfile, profileChain, themeProfileKeyWarnings } from './settings.js';
import type { ProfileRecord, SettingsRegistry, SettingsWarning } from './settings.js';
import { tokenDeclarations } from './tokens.js';
import type { TokenDeclaration } from './tokens.js';

export type ThemeMode = 'light' | 'dark';

/** Which step set a token's value. */
export type ThemeSource =
  'built-in' | 'catalog' | { density: string } | { scheme: string } | 'override';

export interface ThemeWarning {
  code:
    | 'unknown-scheme'
    | 'unknown-density'
    | 'refused-value'
    | 'not-a-token'
    | 'unknown-key'
    | 'not-a-css-var'
    | SettingsWarning['code'];
  message: string;
  key?: string;
  profile?: string;
  /** Where in the profile record the key sits: `settings` (absent) or `variants/<mode>`. */
  at?: string;
}

/**
 * The problems of every scheme and density in `profiles` (S1; review SC-3), for `trip validate`:
 * keys that aren't css-tokens (`themeProfileKeyWarnings`), and token values the breakout refusal
 * drops (`refused-value`). Ordinary profiles are left to the settings stack.
 */
export function themeProfileWarnings(
  registry: SettingsRegistry,
  profiles: Record<string, ProfileRecord>,
): ThemeWarning[] {
  const out: ThemeWarning[] = [];
  for (const [id, record] of Object.entries(profiles)) {
    if (!isObject(record) || !isThemeProfile(record)) continue;
    out.push(...themeProfileKeyWarnings(registry, id, record));
    const parts: [string | undefined, unknown][] = [[undefined, record.settings]];
    if (isObject(record.variants)) {
      for (const [mode, part] of Object.entries(record.variants)) {
        parts.push([`variants/${mode}`, part]);
      }
    }
    for (const [at, part] of parts) {
      if (!isObject(part)) continue;
      const where = at === undefined ? `profile ${id}` : `profile ${id}, ${at}`;
      for (const [key, raw] of Object.entries(part)) {
        if (registry.get(key)?.type !== 'css-token') continue;
        const values = isObject(raw) ? Object.values(raw) : [raw];
        if (values.every((v) => themeValue(v) !== undefined)) continue;
        out.push({
          code: 'refused-value',
          key,
          profile: id,
          ...(at === undefined ? {} : { at }),
          message: `${key} (${where}): ${JSON.stringify(raw)} is not a CSS value it can take, so it is ignored`,
        });
      }
    }
  }
  return out;
}

export interface ResolveThemeInput {
  registry: SettingsRegistry;
  /** The catalog level's values (non-token keys are ignored). */
  catalogValues: Record<string, unknown>;
  /** The merged profiles collection: id → record. */
  profiles: Record<string, ProfileRecord>;
  scheme: string;
  mode: ThemeMode;
  density: string;
  /** The device's overrides: `"<scheme>/<mode>"` → {tokenKey: value}. */
  overrides: Record<string, Record<string, unknown>>;
}

export interface ResolvedTheme {
  vars: Record<string, string>;
  sources: Record<string, ThemeSource>;
  warnings: ThemeWarning[];
}

export const DEFAULT_SCHEME = 'base';
export const DEFAULT_DENSITY = 'comfortable';

const VAR_NAME = /^--[A-Za-z0-9_-]+$/;
/** Characters that would end a declaration or a block (as `tokens.ts`). */
const BREAKOUT = /[;{}]|\/\*|\*\//;

/** A value fit for a declaration (trimmed), or undefined (the breakout refusal). */
export function themeValue(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '' || BREAKOUT.test(value)) return undefined;
  return value.trim();
}

/** A token value for a mode: a `{light, dark, …}` object picks the mode, else light, else its first. */
function forMode(value: unknown, mode: ThemeMode): unknown {
  if (!isObject(value)) return value;
  if (Object.hasOwn(value, mode)) return value[mode];
  if (Object.hasOwn(value, 'light')) return value['light'];
  return Object.values(value)[0];
}

/** A profile's variant for a mode: `variants[mode]`, or its only variant. */
function variantFor(record: ProfileRecord, mode: ThemeMode): Record<string, unknown> {
  const variants = record.variants;
  if (!isObject(variants)) return {};
  const pick = Object.hasOwn(variants, mode)
    ? variants[mode]
    : Object.keys(variants).length === 1
      ? Object.values(variants)[0]
      : undefined;
  return isObject(pick) ? pick : {};
}

export function resolveTheme(input: ResolveThemeInput): ResolvedTheme {
  const { registry, mode } = input;
  const vars: Record<string, string> = {};
  const sources: Record<string, ThemeSource> = {};
  const warnings: ThemeWarning[] = [];
  const tokens = new Map<string, TokenDeclaration>();
  for (const token of tokenDeclarations(registry)) {
    if (!VAR_NAME.test(token.var)) {
      warnings.push({
        code: 'not-a-css-var',
        key: token.key,
        message: `token ${token.key}: ${JSON.stringify(token.var)} is not a CSS custom property`,
      });
      continue;
    }
    tokens.set(token.key, token);
  }

  /** Sets one token from one step; a refused value warns and leaves the step below. */
  const set = (key: string, raw: unknown, source: ThemeSource, where: string): void => {
    const token = tokens.get(key);
    if (token === undefined) return;
    const value = themeValue(forMode(raw, mode));
    if (value === undefined) {
      warnings.push({
        code: 'refused-value',
        key,
        message: `${key} (${where}): ${JSON.stringify(raw)} is not a CSS value it can take`,
      });
      return;
    }
    vars[token.var] = value;
    sources[key] = source;
  };

  /** Whether a theme profile or override may set `key`, warning when not. */
  const admit = (key: string, where: string, profile?: string): boolean => {
    if (tokens.has(key)) return true;
    const decl = registry.get(key);
    const at = profile === undefined ? {} : { profile };
    if (decl === undefined) {
      warnings.push({
        code: 'unknown-key',
        key,
        ...at,
        message: `${key} (${where}) is not registered`,
      });
    } else if (decl.type === 'css-token') {
      // A token with an unusable var: already warned, nothing to set.
    } else {
      warnings.push({
        code: 'not-a-token',
        key,
        ...at,
        message: `${key} (${where}) is not a css-token; a theme sets only tokens`,
      });
    }
    return false;
  };

  // 1 · built-in defaults; 2 · the catalog level.
  for (const token of tokens.values()) set(token.key, token.default, 'built-in', 'built-in');
  for (const [key, value] of Object.entries(input.catalogValues)) {
    if (tokens.has(key)) set(key, value, 'catalog', 'catalog');
  }

  /** A theme profile id of `kind`, falling back to `fallback` with a warning. */
  const pick = (id: string, kind: 'scheme' | 'density', fallback: string): string | undefined => {
    if (input.profiles[id]?.kind === kind) return id;
    warnings.push({
      code: kind === 'scheme' ? 'unknown-scheme' : 'unknown-density',
      profile: id,
      message: `no ${kind} ${id}; using ${fallback}`,
    });
    return input.profiles[fallback]?.kind === kind ? fallback : undefined;
  };

  /** Applies a theme profile's chain, ancestors first: settings, then (schemes) the variant. */
  const apply = (id: string, source: ThemeSource, withVariants: boolean): void => {
    const found = profileChain(id, (current) => {
      const record = input.profiles[current];
      return isObject(record) ? record : undefined;
    });
    if ('warning' in found) {
      warnings.push(found.warning);
      return;
    }
    for (const { id: member, record } of found.chain) {
      const parts = [isObject(record.settings) ? record.settings : {}];
      if (withVariants) parts.push(variantFor(record, mode));
      for (const part of parts) {
        for (const [key, value] of Object.entries(part)) {
          const where = `profile ${member}`;
          if (admit(key, where, member)) set(key, value, source, where);
        }
      }
    }
  };

  // 3 · the density; 4 · the scheme.
  const density = pick(input.density, 'density', DEFAULT_DENSITY);
  if (density !== undefined) apply(density, { density }, false);
  const scheme = pick(input.scheme, 'scheme', DEFAULT_SCHEME);
  if (scheme !== undefined) apply(scheme, { scheme }, true);

  // 5 · the device overrides for (scheme, mode).
  const pair = `${scheme ?? DEFAULT_SCHEME}/${mode}`;
  const overrides = input.overrides[pair];
  if (isObject(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      const where = `override ${pair}`;
      if (admit(key, where)) set(key, value, 'override', where);
    }
  }
  return { vars, sources, warnings };
}

/** A colour's sRGB channels 0–255, or undefined: `#rgb`, `#rrggbb` or `rgb(r, g, b)`. */
function parseColor(value: string): [number, number, number] | undefined {
  let v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v))
    v = `#${v[1] ?? ''}${v[1] ?? ''}${v[2] ?? ''}${v[2] ?? ''}${v[3] ?? ''}${v[3] ?? ''}`;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(v);
  if (hex !== null) {
    return [hex[1], hex[2], hex[3]].map((h) => parseInt(h ?? '', 16)) as [number, number, number];
  }
  const rgb = /^rgb\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*\)$/.exec(v);
  if (rgb !== null) {
    const channels = [rgb[1], rgb[2], rgb[3]].map((n) => Number(n));
    if (channels.every((n) => n <= 255)) return channels as [number, number, number];
  }
  return undefined;
}

/** WCAG 2.x relative luminance of sRGB channels 0–255. */
function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The WCAG 2.x contrast ratio of two colours (1–21), or null when either can't be read. */
export function contrastRatio(a: string, b: string): number | null {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (ca === undefined || cb === undefined) return null;
  const [hi, lo] = [luminance(ca), luminance(cb)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** A registry contrast pair below its minimum. */
export interface ContrastProblem {
  key: string;
  against: string;
  ratio: number;
  min: number;
}

/** The default contrast minimum (WCAG AA body text). */
export const CONTRAST_MIN = 4.5;

/**
 * Every `contrast_with` pair the registry declares whose colours in `vars` (by CSS var) are below
 * the pair's `contrast_min`; a value it can't read is skipped.
 */
export function contrastProblems(
  vars: Readonly<Record<string, string>>,
  registry: SettingsRegistry,
): ContrastProblem[] {
  const out: ContrastProblem[] = [];
  for (const key of registry.keys()) {
    const decl = registry.get(key);
    if (decl?.type !== 'css-token' || !Array.isArray(decl['contrast_with'])) continue;
    const min = typeof decl['contrast_min'] === 'number' ? decl['contrast_min'] : CONTRAST_MIN;
    const fg = vars[String(decl['var'])];
    for (const against of decl['contrast_with'] as unknown[]) {
      const other = registry.get(String(against));
      const bg = other === undefined ? undefined : vars[String(other['var'])];
      if (fg === undefined || bg === undefined) continue;
      const ratio = contrastRatio(fg, bg);
      if (ratio !== null && ratio < min) out.push({ key, against: String(against), ratio, min });
    }
  }
  return out;
}
