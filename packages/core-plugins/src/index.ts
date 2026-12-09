/**
 * `@trip/core-plugins`: the built-in plugin package (DESIGN §10.1; CP14). `meta` is its static
 * descriptor, read by the build; `meta.manifest` is the built-in collection manifest,
 * `defaults/manifest.json`, and `meta.tasks` the built-in Task templates, `defaults/tasks.json`'s
 * records without `$schema` (the resolver's `builtinTasks`; test-results/c6/contract.md "Core
 * API"). Both are generated into this package at build time (residue C3-01), so it stays
 * browser-safe.
 */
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
