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
  /** The named record's name (`name`, else `title`); the id itself when no record names it. */
  name(id: string, field?: string): string;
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
 * What each level of a record's keys is, for collections keyed by ids rather than field names:
 * a rating dimension's table is `/<trip>/<role>/<model>/<instance|_>` (core's registry layout).
 */
export const KEY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ratings: ['trip', 'role', 'model'],
};

/** A record's display name: a non-empty string `name`, else `title`; undefined with neither. */
export function displayName(record: unknown): string | undefined {
  if (!isObj(record)) return undefined;
  for (const k of ['name', 'title']) {
    const v = record[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  return undefined;
}

/** The name index over `data` (collection → id → record). */
export function buildNameIndex(data: Readonly<Record<string, Obj>>): NameIndex {
  const byId = new Map<string, NameTarget[]>();
  for (const collection of Object.keys(data).sort()) {
    const records = data[collection] ?? {};
    for (const [id, record] of Object.entries(records)) {
      const name = displayName(record);
      if (name === undefined) continue;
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
  return { target, name: (id, field) => target(id, field)?.name ?? id };
}

/** A collection's label: its registered one, else the id with `-`/`.`/`_` as spaces, capitalised. */
export function collectionLabel(id: string, labels?: Readonly<Record<string, string>>): string {
  const registered = labels !== undefined && Object.hasOwn(labels, id) ? labels[id] : undefined;
  if (registered !== undefined) return registered;
  const words = id.replace(/[-._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
