/**
 * What the trip page draws for one trip (plan v0.1 C14; DESIGN §13.1, §15.2 "QueryList", §15.6,
 * §21 phase 1; design:D33, design:D34, design:D36, design:D125, design:D146; spec-gate choices
 * `.ai/c14-spec.md` GAP-B5-GAP-B8). Pure: the combined view's files and their load in, the trip's
 * Views, Tasks (with their ticks) and rating steppers out. The UI and the bridge both read it.
 */
import {
  ROW_SOURCE_TIME_FIELDS,
  evaluateView,
  paramValues,
  resolveSetting,
  resolveTrip,
  thingsToDoRows,
  tripEvaluator,
  tripTimeContext,
  viewSources,
} from '@trip/core';
import type { LatLon, LoadOk, SettingsStack, ViewResult, ViewRow } from '@trip/core';
import { meta } from '@trip/core-plugins';
import { collectionLabel } from './names.js';
import { homeTzOf } from './view.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const child = (v: unknown, k: string): unknown =>
  isObj(v) && Object.hasOwn(v, k) ? v[k] : undefined;
const path = (v: unknown, keys: readonly string[]): unknown =>
  keys.reduce<unknown>((at, k) => child(at, k), v);

export interface TripTask {
  id: string;
  text: string;
  done: boolean;
  /** Whether `toICS()` writes it: it has a `due` or a `repeat` (DESIGN §14.2 Mapping; chunk 48). */
  calendar: boolean;
}

/** One rating stepper on a loadout row (GAP-B6, GAP-B7). */
export interface Stepper {
  dimension: string;
  /** The dimension's short label (its `abbr`, else its id). */
  abbr: string;
  /** What it rates, shown by the stepper: the dimension's `name`, else its id capitalised (chunk 31 A4). */
  label: string;
  min: number;
  max: number;
  /** The rating's `v`, or undefined when unrated. */
  value: number | undefined;
  /** The op target's collection and key (DESIGN §13.1; design:D33). */
  collection: string;
  key: Obj;
}

/** One rating of a rated item: its dimension's label (its `name`, else its id humanised) and value. */
export interface ItemRating {
  dimension: string;
  label: string;
  value: number;
  /** The dimension's scale maximum, when it declares one. */
  max: number | undefined;
}

/** One item the trip has ratings for (role, model, instance), with all its ratings (chunk 26 C3). */
export interface RatedItem {
  role: string;
  /** The rated model, or undefined when the rating names none (`_`). */
  model: string | undefined;
  instance: string;
  ratings: ItemRating[];
}

export interface TripPage {
  id: string;
  name: string;
  /** Every item the trip has ratings for, in first-rated order (chunk 26 C3). */
  ratings: RatedItem[];
  /** A View (by name) evaluated over this trip's row sources. */
  view(name: string): ViewResult;
  tasks: TripTask[];
  /** Whether the data's own Task templates (`tasks`) hold one this trip's `tasks` doesn't list (chunk 31 A6). */
  unlistedTemplates: boolean;
  /** The steppers for a loadout row: one per gear dimension, none when the row has no model. */
  steppers(row: ViewRow): Stepper[];
  /** A record's display name (its `name`, else its id). */
  label(collection: string, id: string): string;
  /** A record's own `name`, or undefined when it has none (chunk 31 A1). */
  ownName(collection: string, id: string): string | undefined;
}

/** The ratings files of `user` (dimension → file), `dimensions.json` excluded. */
export function ratingFiles(files: Obj, user: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const prefix = `${user}/ratings/`;
  for (const path of Object.keys(files).sort()) {
    if (!path.startsWith(prefix) || !path.endsWith('.json')) continue;
    const dim = path.slice(prefix.length, -'.json'.length);
    if (dim === 'dimensions' || dim.includes('/')) continue;
    out[dim] = files[path];
  }
  return out;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The gear dimensions `user` declares, with their scales, in file order. */
type Dimension = { id: string; abbr: string; label: string; min: number; max: number };

function gearDimensions(files: Obj, user: string): Dimension[] {
  const doc = files[`${user}/ratings/dimensions.json`];
  if (!isObj(doc)) return [];
  const out: Dimension[] = [];
  for (const [id, d] of Object.entries(doc)) {
    if (id === '$schema' || !isObj(d) || d['subject'] !== 'gear') continue;
    const scale = d['scale'];
    if (!Array.isArray(scale) || typeof scale[0] !== 'number' || typeof scale[1] !== 'number') {
      continue;
    }
    const abbr = typeof d['abbr'] === 'string' && d['abbr'] !== '' ? d['abbr'] : id;
    const name = d['name'];
    const label = typeof name === 'string' && name !== '' ? name : capital(id);
    out.push({ id, abbr, label, min: scale[0], max: scale[1] });
  }
  return out;
}

/** The labels and scales `user`'s rating dimensions declare, in file order (any subject). */
function dimensionLabels(files: Obj, user: string): Map<string, { label: string; max?: number }> {
  const out = new Map<string, { label: string; max?: number }>();
  const doc = files[`${user}/ratings/dimensions.json`];
  if (!isObj(doc)) return out;
  for (const [id, d] of Object.entries(doc)) {
    if (id === '$schema' || !isObj(d)) continue;
    const name = d['name'];
    const scale = d['scale'];
    const max = Array.isArray(scale) && typeof scale[1] === 'number' ? scale[1] : undefined;
    out.set(id, {
      // Its id humanised when it has no name, "usage" as "Usage" (chunk 26 UX-3).
      label: typeof name === 'string' && name !== '' ? name : collectionLabel(id),
      ...(max === undefined ? {} : { max }),
    });
  }
  return out;
}

/** The items trip `id` has ratings for, each with every dimension's rating of it (chunk 26 C3). */
export function ratedItems(files: Obj, user: string, id: string): RatedItem[] {
  const dims = dimensionLabels(files, user);
  const byDim = ratingFiles(files, user);
  // Declared dimensions first, in their file order; then any other ratings file.
  const order = [
    ...[...dims.keys()].filter((d) => Object.hasOwn(byDim, d)),
    ...Object.keys(byDim).filter((d) => !dims.has(d)),
  ];
  const items = new Map<string, RatedItem>();
  for (const dim of order) {
    const roles = child(byDim[dim], id);
    if (!isObj(roles)) continue;
    for (const [role, models] of Object.entries(roles)) {
      if (!isObj(models)) continue;
      for (const [model, instances] of Object.entries(models)) {
        if (!isObj(instances)) continue;
        for (const [instance, leaf] of Object.entries(instances)) {
          const v = child(leaf, 'v');
          if (typeof v !== 'number') continue;
          const key = JSON.stringify([role, model, instance]);
          let item = items.get(key);
          if (item === undefined) {
            item = { role, model: model === '_' ? undefined : model, instance, ratings: [] };
            items.set(key, item);
          }
          const d = dims.get(dim);
          item.ratings.push({
            dimension: dim,
            label: d?.label ?? collectionLabel(dim),
            value: v,
            max: d?.max,
          });
        }
      }
    }
  }
  return [...items.values()];
}

/** The trip page's data for trip `id`, or undefined when there is no such trip. */
export function tripPage(input: {
  loaded: LoadOk;
  files: Obj;
  user: string;
  /** The Views collection (built-in under loaded). */
  views: Obj;
  id: string;
  nowMs: number;
  deviceZone: string;
  /**
   * The current settings stack, over the param-extended registry (`withParamSettings`): a View's
   * params resolve through it (C23a S8; C23b-07).
   */
  stack: SettingsStack;
}): TripPage | undefined {
  const { loaded, files, user, views, id, nowMs, deviceZone, stack } = input;
  const trips = loaded.collections['trips'] ?? {};
  if (!Object.hasOwn(trips, id)) return undefined;
  // The home zone (chunk 46 S1): `zoneFor`'s step before the device zone, when set.
  const homeTz = homeTzOf(stack);
  const resolved = resolveTrip(
    {
      load: loaded,
      nowMs,
      deviceZone,
      ...(homeTz === undefined ? {} : { homeTz }),
      builtinTasks: meta.tasks,
    },
    id,
  );
  const ownName = (collection: string, rid: string): string | undefined => {
    const n = child(child(loaded.collections[collection], rid), 'name');
    return typeof n === 'string' && n !== '' ? n : undefined;
  };
  const label = (collection: string, rid: string): string => ownName(collection, rid) ?? rid;
  // The templates the trip's `tasks` entries name (`{template: <id>}`), against the data's own.
  const entries = child(trips[id], 'tasks');
  const listed = new Set(
    (Array.isArray(entries) ? entries : []).map((e: unknown) => child(e, 'template')),
  );
  const unlistedTemplates = Object.keys(loaded.collections['tasks'] ?? {}).some(
    (t) => !listed.has(t),
  );
  const ticks = child(files[`${user}/state/ticks.json`], id);
  const tasks = resolved.derived.tasks.map((t) => ({
    id: t.id,
    text: typeof t.text === 'string' && t.text !== '' ? t.text : t.id,
    // The tick of the Task itself (no instance, no occurrence): /<trip>/task/<id>/_/_/done.
    done: child(path(ticks, ['task', t.id, '_', '_']), 'done') === true,
    calendar: typeof t['repeat'] === 'string' || (t.due !== undefined && t.due !== null),
  }));
  const dims = gearDimensions(files, user);
  const ratings = ratingFiles(files, user);
  return {
    id,
    name: label('trips', id),
    ratings: ratedItems(files, user, id),
    tasks,
    unlistedTemplates,
    label,
    ownName,
    view(viewName) {
      const sources = viewSources(loaded, resolved);
      const declared = child(views[viewName], 'params');
      return evaluateView(views[viewName], {
        sources,
        evaluator: tripEvaluator(loaded, meta.tasks),
        scope: { ctx: tripTimeContext(loaded, id, deviceZone, homeTz), nowMs },
        params: isObj(declared) ? paramValues(stack, 'view', viewName, declared) : {},
      });
    },
    steppers(row) {
      const role = row['role'];
      const model = row['model'];
      if (typeof role !== 'string' || typeof model !== 'string') return [];
      const instance = typeof row['instance'] === 'string' ? row['instance'] : '_';
      return dims.map((d) => {
        const leaf = path(ratings[d.id], [id, role, model, instance]);
        const v = child(leaf, 'v');
        return {
          dimension: d.id,
          abbr: d.abbr,
          label: d.label,
          min: d.min,
          max: d.max,
          value: typeof v === 'number' ? v : undefined,
          collection: `ratings/${d.id}`,
          key: { trip: id, role, model, instance },
        };
      });
    },
  };
}

/** The setting Stuff To Do's task-relevant trips read (DESIGN §5.2; chunk 47). */
export const PREP_HORIZON_KEY = 'todo.prep_horizon_days';

/**
 * Each `order_by` scorer's params on the settings stack (C23b's params machinery): scorer id →
 * its param values, over the scorer record's own `params` defaults.
 */
function scorerParamsOf(stack: SettingsStack, scorers: Obj): Record<string, Obj> {
  const out: Record<string, Obj> = {};
  for (const [id, rec] of Object.entries(scorers)) {
    const declared = child(rec, 'params');
    if (isObj(declared)) out[id] = paramValues(stack, 'scorer', id, declared);
  }
  return out;
}

/**
 * A View evaluated outside a trip page (chunk 47, plan-v0.2 C26; spec calls 1-7): every loaded
 * collection as a source, plus `things-to-do` (Tasks of the task-relevant trips, Activities of the
 * active ones) as of `nowMs`, the device zone, the home zone and `location` (the Location
 * Service's last fix, or the manual override). Its params, the scorers' params and
 * `todo.prep_horizon_days` resolve on `stack`; `location` is CEL's `location` too.
 */
export function appView(input: {
  loaded: LoadOk;
  /** The Views and scorers collections (built-in under loaded). */
  views: Obj;
  scorers: Obj;
  viewName: string;
  nowMs: number;
  deviceZone: string;
  stack: SettingsStack;
  location: LatLon | undefined;
  showAll?: boolean;
}): ViewResult {
  const { loaded, views, scorers, viewName, nowMs, deviceZone, stack, location } = input;
  const view = views[viewName];
  const homeTz = homeTzOf(stack);
  const sources: Record<string, readonly ViewRow[]> = { ...viewSources(loaded) };
  if (child(view, 'source') === 'things-to-do') {
    const horizon = resolveSetting(stack, PREP_HORIZON_KEY)?.value;
    sources['things-to-do'] = thingsToDoRows(loaded, {
      nowMs,
      deviceZone,
      homeTz,
      location: location ?? null,
      ...(typeof horizon === 'number' ? { prepHorizonDays: horizon } : {}),
      builtinTasks: meta.tasks,
    });
  }
  const declared = child(view, 'params');
  // No trip: the time context names none (the View's CEL reads its rows, params and location).
  // A CEL date read needs a range: today, device-local.
  const today = new Date(nowMs).toLocaleDateString('en-CA', { timeZone: deviceZone });
  const ctx = {
    trip: { start: today, end: today },
    locations: (loaded.collections['locations'] ?? {}) as never,
    scheduled: (loaded.collections['calendar'] ?? {}) as never,
    deviceZone,
    ...(homeTz === undefined ? {} : { homeTz }),
  };
  return evaluateView(view, {
    sources,
    evaluator: tripEvaluator(loaded, meta.tasks),
    scope: {
      ctx,
      nowMs,
      location: location === undefined ? null : { lat: location.lat, lon: location.lon },
    },
    params: isObj(declared) ? paramValues(stack, 'view', viewName, declared) : {},
    scorers,
    scorerParams: scorerParamsOf(stack, scorers),
    timeFields: ROW_SOURCE_TIME_FIELDS,
    showAll: input.showAll === true,
  });
}
