/**
 * The built-ins as the app's data paths see them (DESIGN §10.1; design:D97; C13 GAP-S1), as the
 * CLI's `builtins.ts` does: core-plugins' `register(api)` loaded through core's `loadPlugins`, and
 * the editable-field registry the fold and the outbox use, `EDITABLE_FIELDS` plus the user-level
 * settings. No widgets here: the service worker runs these paths too and has no UI.
 */
import { EDITABLE_FIELDS, loadPlugins, settingsFields } from '@trip/core';
import type { FieldRegistration, PluginHost } from '@trip/core';
import { register } from '@trip/core-plugins';

let host: PluginHost | undefined;
let fields: FieldRegistration[] | undefined;

/** The built-in plugin host (loaded once). */
export function builtins(): PluginHost {
  host ??= loadPlugins([{ name: 'core-plugins', register }]);
  return host;
}

/** The fields an op can edit: the static registry plus the registered user-level settings. */
export function fieldRegistry(): FieldRegistration[] {
  fields ??= [...EDITABLE_FIELDS, ...settingsFields(builtins().settings)];
  return fields;
}
