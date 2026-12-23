/**
 * The settings stack and the layout the app resolves for one route (DESIGN §15.5 "One layer
 * stack", §15.2 "`#/safe` … loads defaults only"; design:D142, design:D156; spec-gate digest
 * `.ai/c13-spec.md` S3, S7, W6, §5, GAP-SF1, GAP-L3). Pure: the combined view's files in, the
 * stack and the resolved layout out. The UI and the bridge both read this (BUILD-v2 §5.2).
 *
 * Stored levels: catalog `catalog/{settings,layouts}/*.json`, user `<user>/{settings,layouts}/*.json`,
 * each directory's files merged in path order (as `trip settings` reads them). The trip layer is
 * skipped (no page in phase 1 sets a trip context); device storage holds no settings yet.
 */
import { buildSettingsStack, resolveLayout } from '@trip/core';
import type {
  PluginHost,
  ProfileRecord,
  ResolvedLayout,
  SettingsRegistry,
  SettingsStack,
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
): Resolved {
  const userDir = (dir: string): Obj =>
    user === undefined ? {} : mergedDir(files, `${user}/${dir}`);
  const userSettings = userDir('settings');
  delete userSettings['v'];
  const stack = buildSettingsStack({
    registry,
    levels: { catalog: mergedDir(files, 'catalog/settings'), user: userSettings },
    profiles: {
      'built-in': host.defaults('profiles') as Record<string, ProfileRecord>,
      catalog: mergedDir(files, 'catalog/profiles') as Record<string, ProfileRecord>,
      user: userDir('profiles') as Record<string, ProfileRecord>,
    },
    safe,
  });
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
  return { stack, layout, userSettings, userLayouts };
}
