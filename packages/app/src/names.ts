/**
 * Names in place of ids (chunk 26 Part B, `.ai/reports/26-look-layout-spec.md` B1, B2;
 * design:D141-D145): one name index over the folded data, built once per bundle, and the label a
 * collection id shows as.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The named record an id points at. */
export interface NameTarget {
  collection: string;
  id: string;
  name: string;
}

export interface NameIndex {
  /** The named record's name (`name`, else `title`, else `text`); the id itself when none. */
  name(id: string, field?: string): string;
  /** The name of the record `id` in `collection`, or undefined when it has none. */
  record(collection: string, id: string): string | undefined;
  /** The named record the id points at, or undefined when no record with that id has a name. */
  target(id: string, field?: string): NameTarget | undefined;
}

/** A field that says which collection its id points at (B1). */
const FIELD_COLLECTION: Readonly<Record<string, string>> = {
  role: 'roles',
  model: 'models',
  kit: 'kits',
  trip: 'trips',
  location: 'locations',
  user: 'users',
};

/**
 * The collections the app and the fold write themselves (`state/clock.json`, `state/watermark.json`,
 * `state/quarantine.json`, the op files): machine keys, not the user's records. All data lists them
 * under "System" (chunk 31 B3). `ticks` is the user's own data and is not here. trip-drive's walk
 * keeps the same list for its raw-id exemption (`packages/trip-drive/src/detect.ts`).
 */
export const MACHINE_COLLECTIONS: readonly string[] = ['ops', 'quarantine', 'watermark', 'clock'];

/**
 * What each level of a record's keys is, for collections keyed by ids rather than field names:
 * a rating dimension's table is `/<trip>/<role>/<model>/<instance|_>` (core's registry layout).
 */
export const KEY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ratings: ['trip', 'role', 'model'],
};

/**
 * A record's display name: a non-empty string `name`, else `title`, else `text` (a task's; chunk
 * 26 UX-7); undefined with none.
 */
export function displayName(record: unknown): string | undefined {
  if (!isObj(record)) return undefined;
  for (const k of ['name', 'title', 'text']) {
    const v = record[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  return undefined;
}

/**
 * An owned item's name when it has none of its own: its model's name and its number, the part of
 * its id after the last `#` ("Backpack #1"; chunk 26 UX-7). Undefined when the model is unnamed.
 */
function ownedName(id: string, record: unknown, models: Obj): string | undefined {
  if (!isObj(record) || typeof record['model'] !== 'string') return undefined;
  const model = displayName(models[record['model']]);
  if (model === undefined) return undefined;
  const hash = id.lastIndexOf('#');
  return hash < 0 ? model : `${model} #${id.slice(hash + 1)}`;
}

/** The name index over `data` (collection → id → record). */
export function buildNameIndex(data: Readonly<Record<string, Obj>>): NameIndex {
  const byId = new Map<string, NameTarget[]>();
  const byRecord = new Map<string, string>();
  const models = data['models'] ?? {};
  for (const collection of Object.keys(data).sort()) {
    const records = data[collection] ?? {};
    for (const [id, record] of Object.entries(records)) {
      const name =
        displayName(record) ?? (collection === 'owned' ? ownedName(id, record, models) : undefined);
      if (name === undefined) continue;
      byRecord.set(`${collection}\u0000${id}`, name);
      const list = byId.get(id);
      const t = { collection, id, name };
      if (list === undefined) byId.set(id, [t]);
      else list.push(t);
    }
  }
  const target = (id: string, field?: string): NameTarget | undefined => {
    const list = byId.get(id);
    if (list === undefined) return undefined;
    const hinted = field === undefined ? undefined : FIELD_COLLECTION[field];
    return list.find((t) => t.collection === hinted) ?? list[0];
  };
  return {
    target,
    name: (id, field) => target(id, field)?.name ?? id,
    record: (collection, id) => byRecord.get(`${collection}\u0000${id}`),
  };
}

/** Labels for collections whose id reads badly as words (chunk 45 review UX-08). */
const COLLECTION_LABELS: Readonly<Record<string, string>> = {
  'checkin-state': 'Check-in preferences',
};

/**
 * A collection's label: its registered one, else the app's own (`COLLECTION_LABELS`), else the
 * id with `-`/`.`/`_` as spaces, capitalised.
 */
export function collectionLabel(id: string, labels?: Readonly<Record<string, string>>): string {
  const registered = labels !== undefined && Object.hasOwn(labels, id) ? labels[id] : undefined;
  if (registered !== undefined) return registered;
  if (Object.hasOwn(COLLECTION_LABELS, id)) return COLLECTION_LABELS[id] as string;
  const words = id.replace(/[-._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
