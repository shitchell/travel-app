/**
 * What a widget component gets from the host (DESIGN §15.2 "Widget contract (firm)", page context
 * signals; design:D141): its instance id, its props (already checked against its `propsSchema`)
 * and the page context. The host renders loading, empty and error states; a widget renders only
 * its data.
 */
import type { ResolvedSetting, SettingsRegistry } from '@trip/core';
import type { ComponentChildren } from 'preact';
import type { SettingIntent } from '../settings-raw.js';
import type { ImportPlan } from '../settings-transfer.js';
import type { NameIndex } from '../names.js';
import type { TripPage } from '../trip-data.js';
import type { Route } from './route.js';

type Obj = Record<string, unknown>;

export interface TripRow {
  id: string;
  name: string;
  start: string;
  end: string;
}

/** One layout instance as the host renders it. */
export interface InstanceRef {
  id: string;
  w: string;
  props: Obj;
}

/** What the generated settings pages read and write through (chunk 43). */
export interface SettingsPagesContext {
  /** The param-extended registry (S1): the pages' schema and their writes' validation. */
  registry: SettingsRegistry;
  /** A setting's resolved value and the layer it comes from. */
  resolve(key: string): ResolvedSetting | undefined;
  /** Checks and enqueues user-level intents: `[]` once enqueued, else every problem (none queued). */
  apply(intents: readonly SettingIntent[]): Promise<string[]>;
  /** Downloads the settings export (S6). */
  exportFile(): void;
  /** Imports a settings export's text (S6): what was applied and refused, or why not at all. */
  importText(text: string): Promise<ImportPlan>;
}

/** The page context (signals `route`, `trips`, the loaded collections, the settings). */
export interface HostContext {
  route: Route;
  /** The trips, sorted by id; `[]` with no data. */
  trips: TripRow[];
  /** Every collection in the effective manifest, sorted. */
  collections: string[];
  /** A collection's records, the loaded view's over the built-in level's: id → record. */
  records(collection: string): Obj;
  /** The names of the records `records` holds, built once per folded bundle (chunk 26 B1). */
  names: NameIndex;
  /** The user level's settings as stored now (`$schema`, `v` dropped). */
  userSettings: Obj;
  /** Saves the raw-JSON edit: `[]` once its ops are enqueued, else every problem (none queued). */
  saveSettings(text: string): Promise<string[]>;
  /** The generated settings pages' calls (chunk 43); absent where a host has none. */
  settingsPages?: SettingsPagesContext;
  /** The stored join code has a push block (Settings' pairing link then names notifications). */
  pushPaired?: boolean;
  /** A trip's page data (`#/t/<trip>`), or undefined when there is no such trip (C14). */
  trip(id: string): TripPage | undefined;
  /** A setting's resolved value on this route's stack (undefined when unregistered). */
  setting(key: string): unknown;
  /** Enqueues one intent through the outbox (stamped, stored, flush asked, repainted). */
  enqueue(intent: unknown): Promise<void>;
  /** The host's own rendering of child instances (containers) and of the empty state. */
  renderInstances(page: string, items: readonly InstanceRef[]): ComponentChildren;
  empty(): ComponentChildren;
}

/** A widget component's input. */
export interface WidgetProps {
  id: string;
  page: string;
  props: Obj;
  ctx: HostContext;
}
