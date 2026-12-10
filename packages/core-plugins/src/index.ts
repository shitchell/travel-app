/**
 * `@trip/core-plugins`: the built-in plugin package (DESIGN §10.1; CP14). `meta` is its static
 * descriptor, read by the build; `meta.manifest` is the built-in collection manifest,
 * `defaults/manifest.json`, and `meta.tasks` the built-in Task templates, `defaults/tasks.json`'s
 * records without `$schema` (the resolver's `builtinTasks`; test-results/c6/contract.md "Core
 * API"). Both are generated into this package at build time (residue C3-01), so it stays
 * browser-safe.
 *
 * `register(api)` is the package's plugin entry point (DESIGN §10.1; design:D97): the built-ins
 * register the same way any plugin does. It hands every `defaults/<collection>/*.json` and
 * `defaults/tasks.json` to `registerDefaults`, and every `defaults/settings/*.json` fragment to
 * `registerSettings` (namespace: the file name); `defaults/manifest.json` goes through neither.
 * The built-in widgets are the app's (Preact components), which registers them through the same
 * `registerWidget` (C13).
 */
import type { PluginApi } from '@trip/core';
import { defaultFiles } from './defaults.generated.js';
import { manifest } from './manifest.generated.js';
import { tasksFile } from './tasks.generated.js';

export type { BuiltinManifest, BuiltinRegistration } from './manifest-types.js';

/** Package identity for `@trip/core-plugins`. */
export const packageName = '@trip/core-plugins';

const tasks: Record<string, unknown> = Object.fromEntries(
  Object.entries(tasksFile).filter(([key]) => key !== '$schema'),
);

/** The static descriptor the build reads (DESIGN §10.1): the built-in manifest and Task templates. */
export const meta = { manifest, tasks };

/** The directory of `defaults/` that holds settings fragments, not records. */
const SETTINGS_DIR = 'settings';

const withoutSchema = (doc: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(doc).filter(([key]) => key !== '$schema'));

/** The built-ins' plugin entry point (DESIGN §10.1; design:D97). */
export function register(api: PluginApi): void {
  for (const { dir, name, doc } of defaultFiles) {
    if (dir === SETTINGS_DIR) api.registerSettings(name, withoutSchema(doc));
    else api.registerDefaults(dir, withoutSchema(doc));
  }
  api.registerDefaults('tasks', tasks);
}
