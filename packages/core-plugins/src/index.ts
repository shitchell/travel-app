/**
 * `@trip/core-plugins`: the built-in plugin package (DESIGN §10.1; CP14). `meta` is its static
 * descriptor, read by the build; `meta.manifest` is the built-in collection manifest,
 * `defaults/manifest.json`, generated into this package at build time (residue C3-01), so it
 * stays browser-safe.
 */
import { manifest } from './manifest.generated.js';

export type { BuiltinManifest, BuiltinRegistration } from './manifest-types.js';

/** Package identity for `@trip/core-plugins`. */
export const packageName = '@trip/core-plugins';

/** The static descriptor the build reads (DESIGN §10.1): the built-in manifest. */
export const meta = { manifest };
