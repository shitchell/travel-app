/**
 * The settings stack and the layout the app resolves for one route (DESIGN §15.5 "One layer
 * stack", §15.2 "`#/safe` … loads defaults only"; design:D142, design:D156; spec-gate digest
 * `.ai/c13-spec.md` S3, S7, W6, §5, GAP-SF1, GAP-L3). Pure: the combined view's files in, the
 * stack and the resolved layout out. The UI and the bridge both read this (BUILD-v2 §5.2).
 *
 * Stored levels: catalog `catalog/{settings,layouts}/*.json`, user `<user>/{settings,layouts}/*.json`,
 * each directory's files merged in path order (as `trip settings` reads them). The trip layer is
 * skipped (no page in phase 1 sets a trip context). The device level holds the three theme
 * selectors (`ui.theme.*`) from the device theme record (chunk 44 S3); the stack's qualifiers
 * `{scheme, mode}` are the resolved selectors, mode `auto` read as the system's.
 */
import { buildSettingsStack, resolveLayout, resolveSetting } from '@trip/core';
import type {
  PluginHost,
  ProfileRecord,
  ResolvedLayout,
  SettingsRegistry,
  SettingsStack,
  StackQualifiers,
} from '@trip/core';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every `<dir>/*.json` object in `files` (sorted by path), merged in order, `$schema` dropped. */
export function mergedDir(files: Obj, dir: string): Obj {
  const out: Obj = {};
  for (const path of Object.keys(files).sort()) {
    const rest = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : undefined;
    if (rest === undefined || rest.includes('/') || !rest.endsWith('.json')) continue;
    const doc = files[path];
    if (!isObj(doc)) continue;
    for (const [key, value] of Object.entries(doc)) if (key !== '$schema') out[key] = value;
  }
  return out;
}

export interface Resolved {
  stack: SettingsStack;
  layout: ResolvedLayout;
  /** The user level's settings as stored (`$schema`, `v` dropped): the raw editor's text. */
  userSettings: Obj;
  /** The user layout files as held, by file stem (the settings export's `layouts`; chunk 43). */
  userLayouts: Obj;
  /** The profiles collection merged (built-in, then catalog, then user over it): the theme's. */
  profiles: Record<string, ProfileRecord>;
}

/** The device level's input (chunk 44 S3): its values and whether the system is dark. */
export interface DeviceInput {
  /** The device level's settings (only the `ui.theme.*` selectors are kept there). */
  values: Obj;
  /** `prefers-color-scheme: dark`, for mode `auto`. */
  prefersDark: boolean;
}

/** The current qualifiers from a stack: the scheme, and the mode with `auto` resolved. */
export function themeQualifiers(stack: SettingsStack, prefersDark: boolean): StackQualifiers {
  const scheme = resolveSetting(stack, 'ui.theme.scheme')?.value;
  const mode = resolveSetting(stack, 'ui.theme.mode')?.value;
  const out: StackQualifiers = {};
  if (typeof scheme === 'string') out.scheme = scheme;
  out.mode = mode === 'light' || mode === 'dark' ? mode : prefersDark ? 'dark' : 'light';
  return out;
}

/**
 * The stack and layout for `files` (the combined view; `{}` with none) under `user`. `registry` is
 * the stack's registry: the host's built-ins unless given (the app passes the param-extended one,
 * chunk 43 S1).
 */
export function resolveFor(
  host: PluginHost,
  files: Obj,
  user: string | undefined,
  safe: boolean,
  registry: SettingsRegistry = host.settings,
  device?: DeviceInput,
): Resolved {
  const userDir = (dir: string): Obj =>
    user === undefined ? {} : mergedDir(files, `${user}/${dir}`);
  const userSettings = userDir('settings');
  delete userSettings['v'];
  const homes = {
    'built-in': host.defaults('profiles') as Record<string, ProfileRecord>,
    catalog: mergedDir(files, 'catalog/profiles') as Record<string, ProfileRecord>,
    user: userDir('profiles') as Record<string, ProfileRecord>,
  };
  const input = {
    registry,
    levels: {
      catalog: mergedDir(files, 'catalog/settings'),
      user: userSettings,
      ...(device === undefined ? {} : { device: device.values }),
    },
    profiles: homes,
    safe,
  };
  let stack = buildSettingsStack(input);
  // A selected profile may be qualified by scheme or mode: the stack again under the current ones.
  if (device !== undefined && stack.selection.value.length > 0) {
    stack = buildSettingsStack({
      ...input,
      qualifiers: themeQualifiers(stack, device.prefersDark),
    });
  }
  // The built-in layout file's top-level keys (pages, tabs, menu) are the collection's records.
  const layout = resolveLayout({
    builtin: host.defaults('layouts'),
    levels: { catalog: mergedDir(files, 'catalog/layouts'), user: userDir('layouts') },
    safe,
  });
  const userLayouts: Obj = {};
  const prefix = user === undefined ? undefined : `${user}/layouts/`;
  for (const path of Object.keys(files).sort()) {
    if (prefix === undefined || !path.startsWith(prefix) || !path.endsWith('.json')) continue;
    const stem = path.slice(prefix.length, -'.json'.length);
    if (stem !== '' && !stem.includes('/')) userLayouts[stem] = files[path];
  }
  // Safe mode resolves the theme from built-in profiles only, as the settings stack does (SC-R2-3).
  const profiles = safe
    ? { ...homes['built-in'] }
    : { ...homes['built-in'], ...homes.catalog, ...homes.user };
  return { stack, layout, userSettings, userLayouts, profiles };
}
