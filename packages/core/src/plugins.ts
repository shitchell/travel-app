/**
 * The plugin entry point's host side (DESIGN §10.1; design:D97; plan v0.1 C13, D-16; spec-gate
 * digest `.ai/c13-spec.md` S2).
 *
 * Each plugin package exports one `register(api)`; built-ins use the same entry point, from
 * `packages/core-plugins`. `loadPlugins(plugins)` calls them in plugin-list order:
 * `registerDefaults(collection, records)` stores records at the built-in level (the same id from
 * two plugins: the later replaces the earlier, no merge, and a warning names both),
 * `registerSettings(namespace, fragment)` reaches the host's settings registry, and
 * `registerWidget(spec, component)` collects widgets for the app's host, which owns their
 * rendering (core stays UI-free). Once every plugin has run, each built-in View's and scorer's
 * `params` become generated settings, `view.<name>.<param>` and `scorer.<name>.<param>`
 * (DESIGN §15.5; design:D146, design:D159).
 *
 * Pure, no `node:` imports: the app runs it too (`travel-app:P24`).
 */
import { isObject } from './registry.js';
import {
  PARAM_COLLECTIONS,
  SettingsError,
  createSettingsRegistry,
  paramFragments,
} from './settings.js';
import type { ParamKind, SettingsRegistry } from './settings.js';

type Obj = Record<string, unknown>;

/** A widget's contract (DESIGN §15.2 "Widget contract (firm)"). */
export interface WidgetSpec {
  name: string;
  version: number | string;
  propsSchema?: unknown;
  consumes?: readonly string[];
  publishes?: readonly string[];
  settings?: Record<string, unknown>;
  tokens?: readonly string[];
  migrateProps?: (props: unknown, from: number | string) => unknown;
  [extra: string]: unknown;
}

/** A registered widget: its spec, the UI's component (opaque to core) and its plugin. */
export interface WidgetEntry {
  spec: WidgetSpec;
  component: unknown;
  plugin: string;
}

/** What a plugin's `register(api)` gets. */
export interface PluginApi {
  registerDefaults(collection: string, records: Obj): void;
  registerSettings(namespace: string, fragment: Obj): void;
  registerWidget(spec: WidgetSpec, component: unknown): void;
}

export interface Plugin {
  name: string;
  register: (api: PluginApi) => void;
}

/** A registration the host kept going past. */
export interface PluginWarning {
  code: 'duplicate-default' | 'bad-settings' | 'duplicate-widget';
  message: string;
  collection?: string;
  id?: string;
  /** The plugins involved, the earlier first. */
  plugins: string[];
  key?: string;
}

export interface PluginHost {
  /** A collection's built-in records: id → record (`{}` when none). */
  defaults(collection: string): Obj;
  /** The collections that have built-in records. */
  collections(): string[];
  settings: SettingsRegistry;
  /** The registered widgets, in registration order (a later same name replaces the earlier). */
  widgets(): WidgetEntry[];
  warnings: PluginWarning[];
}

export function loadPlugins(plugins: readonly Plugin[]): PluginHost {
  const records = new Map<string, Map<string, { record: unknown; plugin: string }>>();
  const widgets = new Map<string, WidgetEntry>();
  const settings = createSettingsRegistry();
  const warnings: PluginWarning[] = [];

  for (const plugin of plugins) {
    const api: PluginApi = {
      registerDefaults(collection, given) {
        let table = records.get(collection);
        if (table === undefined) {
          table = new Map();
          records.set(collection, table);
        }
        for (const [id, record] of Object.entries(given)) {
          if (id === '$schema') continue;
          const earlier = table.get(id);
          if (earlier !== undefined) {
            warnings.push({
              code: 'duplicate-default',
              collection,
              id,
              plugins: [earlier.plugin, plugin.name],
              message: `${collection} ${id}: ${plugin.name} replaces ${earlier.plugin}'s built-in record`,
            });
          }
          table.set(id, { record: structuredClone(record), plugin: plugin.name });
        }
      },
      registerSettings(namespace, fragment) {
        try {
          settings.registerSettings(namespace, fragment);
        } catch (e) {
          if (!(e instanceof SettingsError)) throw e;
          warnings.push({
            code: 'bad-settings',
            key: e.key,
            plugins: [plugin.name],
            message: `${plugin.name}: settings fragment ${namespace} refused (${e.code}): ${e.message}`,
          });
        }
      },
      registerWidget(spec, component) {
        if (!isObject(spec) || typeof spec.name !== 'string') return;
        const earlier = widgets.get(spec.name);
        if (earlier !== undefined) {
          warnings.push({
            code: 'duplicate-widget',
            id: spec.name,
            plugins: [earlier.plugin, plugin.name],
            message: `widget ${spec.name}: ${plugin.name} replaces ${earlier.plugin}'s`,
          });
        }
        widgets.set(spec.name, { spec, component, plugin: plugin.name });
      },
    };
    plugin.register(api);
  }

  // After every plugin, so a record a later plugin replaced contributes only its replacement's.
  for (const kind of Object.keys(PARAM_COLLECTIONS) as ParamKind[]) {
    const table = records.get(PARAM_COLLECTIONS[kind]);
    if (table === undefined) continue;
    const byId = Object.fromEntries([...table].map(([id, { record }]) => [id, record]));
    for (const { namespace, id, fragment } of paramFragments(kind, byId)) {
      try {
        settings.registerSettings(namespace, fragment);
      } catch (e) {
        if (!(e instanceof SettingsError)) throw e;
        const plugin = table.get(id)?.plugin ?? '';
        warnings.push({
          code: 'bad-settings',
          key: e.key,
          plugins: [plugin],
          message: `${plugin}: the params of ${PARAM_COLLECTIONS[kind]} ${id} refused (${e.code}): ${e.message}`,
        });
      }
    }
  }

  return {
    defaults(collection) {
      const out: Obj = {};
      for (const [id, { record }] of records.get(collection) ?? [])
        out[id] = structuredClone(record);
      return out;
    },
    collections: () => [...records.keys()].filter((c) => (records.get(c)?.size ?? 0) > 0),
    settings,
    widgets: () => [...widgets.values()],
    warnings,
  };
}
