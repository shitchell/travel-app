/**
 * The built-ins as the CLI sees them (DESIGN §10.1; design:D97; C13 GAP-S1): core-plugins'
 * `register(api)` loaded through core's `loadPlugins`, and the editable-field registry the fold
 * and `trip set` use, `EDITABLE_FIELDS` plus the user-level settings (`settingsFields`).
 */
import { EDITABLE_FIELDS, loadPlugins, settingsFields } from '@trip/core';
import type { FieldRegistration, PluginHost } from '@trip/core';
import { register } from '@trip/core-plugins';

let host: PluginHost | undefined;

/** The built-in plugin host (loaded once). */
export function builtins(): PluginHost {
  host ??= loadPlugins([{ name: 'core-plugins', register }]);
  return host;
}

/** The fields an op can edit: the static registry plus the registered user-level settings. */
export function fieldRegistry(): FieldRegistration[] {
  return [...EDITABLE_FIELDS, ...settingsFields(builtins().settings)];
}
