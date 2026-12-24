/**
 * What a widget component gets from the host (DESIGN §15.2 "Widget contract (firm)", page context
 * signals; design:D141): its instance id, its props (already checked against its `propsSchema`)
 * and the page context. The host renders loading, empty and error states; a widget renders only
 * its data.
 */
import type { ResolvedSetting, SettingsRegistry, ViewResult } from '@trip/core';
import type { ComponentChildren } from 'preact';
import type { CheckinActions } from '../checkin-ui.js';
import type { SettingIntent } from '../settings-raw.js';
import type { ImportPlan } from '../settings-transfer.js';
import type { ThemeNow } from '../theme-device.js';
import type { ThemeImportPlan } from '../theme-transfer.js';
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
  /** The device's theme: the picker's device level and the token editor (chunk 44 S5, S6). */
  theme?: ThemePageContext;
  /** Location & check-ins' device side (chunk 45 S2, S4). */
  location?: LocationPageContext;
}

/** What Settings › Location & check-ins reads and does beyond its rows (chunk 45). */
export interface LocationPageContext {
  /** This device's location permission as last read; undefined until read. */
  permission: 'granted' | 'prompt' | 'denied' | 'unsupported' | undefined;
  /** From the "Use location" tap turning it on: asks the browser (inside the gesture). */
  request(): void;
  /** "Check again" with the permission blocked: reads it again. */
  checkAgain(): void;
  /** The places set to "Don't ask", by name. */
  muted: readonly { activity: string; name: string }[];
  /** "Ask again": unsets a place's "Don't ask"; `[]` once queued, else the problems. */
  askAgain(activity: string): Promise<string[]>;
}

/** What UI › Theme reads and writes through (chunk 44 S5, S6): the device theme record. */
export interface ThemePageContext {
  /** The theme in effect. */
  now: ThemeNow;
  /**
   * `#/safe`: the defaults are shown, so the picks and the token editor are read-only (review
   * SC-R2-2); `device` reads nothing and `overrides` is empty there.
   */
  readOnly: boolean;
  /** The edited scheme's shown name. */
  schemeName: string;
  /** The device level's value of a selector key (`ui.theme.*`), if set. */
  device(key: string): string | undefined;
  /** Whether a synced level (catalog, user, trip) sets the selector key. */
  synced(key: string): boolean;
  /** Sets (or, with undefined, clears) a selector at the device level. */
  setSelector(key: string, value: string | undefined): Promise<void>;
  /** Clears every device selector. */
  clearSelectors(): Promise<void>;
  /** The overrides stored for the (scheme, mode) in effect: token key → value. */
  overrides: Readonly<Record<string, string>>;
  /** Stores (or, with undefined, removes) one override for the (scheme, mode) in effect. */
  setOverride(key: string, value: string | undefined): Promise<void>;
  /** Removes every override for the (scheme, mode) in effect. */
  resetOverrides(): Promise<void>;
  /** Whether the editor shows contrast warnings (the device's choice, default on). */
  contrastWarnings: boolean;
  setContrastWarnings(on: boolean): Promise<void>;
  /** Downloads the theme export. */
  exportFile(): void;
  /** Plans a theme import (nothing written). */
  planImport(text: string): ThemeImportPlan;
  /** Applies a planned import's accepted part. */
  applyImport(plan: ThemeImportPlan): Promise<void>;
}

/** The manual location override: the places it offers and the one chosen, if any. */
export interface WhereContext {
  /** The Locations with a `geo`, by name. */
  places: readonly { id: string; name: string }[];
  /** The chosen Location id; undefined: the Location Service's fix. */
  override: string | undefined;
  set(id: string | undefined): void;
}

/** Capture's offer for one trip and Activity (`HostContext.captureStatus`). */
export type CaptureStatus = 'open' | 'listed' | 'refused';

/** The page context (signals `route`, `trips`, the loaded collections, the settings). */
export interface HostContext {
  route: Route;
  /** The trips, sorted by id; `[]` with no data. */
  trips: TripRow[];
  /** The ids of the trips whose range contains today (core `activeTripIds`; chunk 47). */
  activeTrips?: readonly string[];
  /**
   * A View evaluated outside a trip page (chunk 47): its sections as of now, the context location
   * and the settings; with `showAll`, the rows its `where` drops too. Undefined with no data.
   */
  view?(viewName: string, showAll?: boolean): ViewResult | undefined;
  /** Stuff To Do's "Where you are" override (chunk 47, spec call 7). */
  where?: WhereContext;
  /** Capture (chunk 47, spec call 8): adds an Activity to a trip's `optional_activities`. */
  capture?: (trip: string, activity: string) => Promise<void>;
  /**
   * Whether `capture` can add the Activity to the trip (C26-COR-01): `open`, `listed` (the trip's
   * merged list, presets included, has it) or `refused` (the trip edits the list with operators).
   */
  captureStatus?: (trip: string, activity: string) => CaptureStatus;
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
  /** Notifications are turned on on this device (the push-only settings need it; C28 UX-01). */
  notificationsOn?: boolean;
  /** A trip's page data (`#/t/<trip>`), or undefined when there is no such trip (C14). */
  trip(id: string): TripPage | undefined;
  /** A setting's resolved value on this route's stack (undefined when unregistered). */
  setting(key: string): unknown;
  /** Enqueues one intent through the outbox (stamped, stored, flush asked, repainted). */
  enqueue(intent: unknown): Promise<void>;
  /** "Add to calendar" and the re-export prompt (chunk 48): trip page, Tasks, events. */
  calendar?: CalendarActions;
  /** The Activity record page's Check in and Add visit… (chunk 45 S6); absent where none. */
  checkins?: CheckinActions;
  /** The host's own rendering of child instances (containers) and of the empty state. */
  renderInstances(page: string, items: readonly InstanceRef[]): ComponentChildren;
  empty(): ComponentChildren;
}

/** The in-app "Add to calendar" (chunk 48; DESIGN §14.2, §5.2 "When trip dates change"). */
export interface CalendarActions {
  /** The trip was exported and its dates changed since: "Trip dates changed: re-export". */
  datesChanged(trip: string): boolean;
  /** The whole-trip export would hold an item (an event or a Task with `due` or `repeat`). */
  hasItems(trip: string): boolean;
  /** Exports the whole trip (`reexport`: with the next SEQUENCE, clearing the prompt). */
  exportTrip(trip: string, reexport?: boolean): void;
  /** Exports one Task of the trip. */
  exportTask(trip: string, task: string): void;
  /** The trip an event exports with (UX-01), or undefined when no trip holds it. */
  eventTrip(kind: EventKind, id: string): string | undefined;
  /** Exports one event (a Scheduled Activity, or an Activity with its own `at`) of its trip. */
  exportEvent(kind: EventKind, id: string): void;
}

/** An event's `toICS` item kind: a Scheduled Activity, or an Activity with its own `at`. */
export type EventKind = 'scheduled' | 'activity';

/** A widget component's input. */
export interface WidgetProps {
  id: string;
  page: string;
  props: Obj;
  ctx: HostContext;
}
