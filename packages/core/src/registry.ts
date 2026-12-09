/**
 * The editable-fields registry and where each field lives (DESIGN §13.2 "Registered editable
 * fields", §13.1 op targets, §4.1; residue C7-03, C7-04, C7-07; `design:D126`, `design:D125`,
 * `design:D127`).
 *
 * Pure, no `node:` imports: the app's local fold runs it too (`travel-app:P24`).
 */
import { isUlid, ulidTime } from './ulid.js';

export type FieldType = 'boolean' | 'number' | 'string' | 'date' | 'object';

export interface FieldRegistration {
  /** The op target's registered collection name; `ratings/*` matches `ratings/<dimension>`. */
  collection: string;
  field: string;
  type: FieldType;
  /** A null value is allowed. */
  nullable?: boolean;
  policy: 'lww';
  /** `authored`: the field lives in a hand-written file and gets the direct-edit hold (C7-06). */
  kind: 'editable' | 'authored';
}

/** Why an op is held in `state/quarantine.json` (residue C7-07). */
export type QuarantineReason =
  | 'unparseable'
  | 'invalid'
  | 'unknown-version'
  | 'bad-hlc'
  | 'clock-skew'
  | 'device-mismatch'
  | 'actor-mismatch'
  | 'unknown-collection'
  | 'unknown-field'
  | 'bad-key'
  | 'bad-value'
  | 'unsupported-op'
  | 'stale-base'
  | 'no-record';

/** One op (DESIGN §13.1; `schema/ops.json`). Unknown fields are preserved. */
export interface Op {
  v: number;
  id: string;
  dev: string;
  actor: string;
  hlc: string;
  target: { collection: string; key: Record<string, unknown> };
  field?: string;
  op: string;
  value?: unknown;
  base?: unknown;
  seeded_from?: unknown;
  [extra: string]: unknown;
}

const editable = (collection: string, field: string, type: FieldType): FieldRegistration => ({
  collection,
  field,
  type,
  policy: 'lww',
  kind: 'editable',
});

/**
 * The v0.1 registry, exactly C7-03's list. Settings and layouts are C13's (C7-03), and so is the
 * per-widget position field (C7-04).
 */
export const EDITABLE_FIELDS: readonly FieldRegistration[] = Object.freeze([
  editable('state/ticks', 'done', 'boolean'),
  editable('ratings/*', 'v', 'number'),
  editable('ratings/*', 'note', 'string'),
  editable('visits', 'activity', 'string'),
  editable('visits', 'at', 'string'),
  editable('visits', 'trip', 'string'),
  editable('visits', 'user', 'string'),
  editable('visits', 'source', 'string'),
  editable('visits', 'note', 'string'),
  editable('visits', 'enjoyment', 'number'),
  editable('visits', 'fix', 'object'),
  { collection: 'trips', field: 'name', type: 'string', policy: 'lww', kind: 'authored' },
  {
    collection: 'trips',
    field: 'notes',
    type: 'string',
    nullable: true,
    policy: 'lww',
    kind: 'authored',
  },
  { collection: 'trips', field: 'start', type: 'date', policy: 'lww', kind: 'authored' },
  { collection: 'trips', field: 'end', type: 'date', policy: 'lww', kind: 'authored' },
]);

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A key part usable as a path segment and a file name part. */
const isPart = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isFileName = (value: unknown): value is string =>
  isPart(value) && !value.includes('/') && value !== '.' && value !== '..';

interface Place {
  file: string;
  /** Pointer segments to the record that holds the field. */
  path: string[];
}

interface Layout {
  /** The `$schema` of a table the fold creates. */
  schema: string;
  place: (collection: string, key: Record<string, unknown>) => Place | null;
}

/** Each registered collection's table layout (C7-03). */
const LAYOUTS: Readonly<Record<string, Layout>> = {
  // state/ticks.json at /<trip>/<type>/<id>/<instance|_>/<occurrence|_>/done.
  'state/ticks': {
    schema: 'urn:trip:schema:ticks',
    place: (_collection, key) => {
      const { trip, item } = key;
      if (!isPart(trip) || !isObject(item)) return null;
      const { type, id, instance = '_', occurrence = '_' } = item;
      if (!isPart(type) || !isPart(id) || !isPart(instance) || !isPart(occurrence)) return null;
      return { file: 'state/ticks.json', path: [trip, type, id, instance, occurrence] };
    },
  },
  // ratings/<dimension>.json at /<trip>/<role>/<model>/<instance|_>/<field>.
  'ratings/*': {
    schema: 'urn:trip:schema:ratings',
    place: (collection, key) => {
      const { trip, role, model, instance = '_' } = key;
      if (!isPart(trip) || !isPart(role) || !isPart(model) || !isPart(instance)) return null;
      return { file: `${collection}.json`, path: [trip, role, model, instance] };
    },
  },
  // visits/<yyyy>.json, the UTC year of the visit id's ULID time, at /<id>/<field>.
  visits: {
    schema: 'urn:trip:schema:visits',
    place: (_collection, key) => {
      const { id } = key;
      if (typeof id !== 'string' || !isUlid(id)) return null;
      const year = new Date(ulidTime(id)).getUTCFullYear();
      if (Number.isNaN(year)) return null;
      return { file: `visits/${String(year)}.json`, path: [id] };
    },
  },
  // trips/<id>.json at /<id>/<field> (authored: the fold never creates the record, C7-06).
  trips: {
    schema: 'urn:trip:schema:trips',
    place: (_collection, key) => {
      const { id } = key;
      if (!isFileName(id)) return null;
      return { file: `trips/${id}.json`, path: [id] };
    },
  },
};

/** Names a `<prefix>/*` registration doesn't match: ratings/dimensions is a catalog (C7-03). */
const NOT_MATCHED: Readonly<Record<string, readonly string[]>> = { 'ratings/*': ['dimensions'] };

function matches(registered: string, collection: string): boolean {
  if (!registered.endsWith('/*')) return registered === collection;
  const prefix = registered.slice(0, -1);
  if (!collection.startsWith(prefix)) return false;
  const rest = collection.slice(prefix.length);
  return isFileName(rest) && !(NOT_MATCHED[registered] ?? []).includes(rest);
}

/** The `$schema` a new table at this registration gets. */
export function tableSchema(registration: FieldRegistration): string | undefined {
  return LAYOUTS[registration.collection]?.schema;
}

const escapePart = (part: string): string => part.replace(/~/g, '~0').replace(/\//g, '~1');

/** An RFC 6901 pointer from its segments. */
export function toPointer(parts: readonly string[]): string {
  return parts.map((p) => `/${escapePart(p)}`).join('');
}

/** The segments of an RFC 6901 pointer. */
export function fromPointer(pointer: string): string[] {
  return pointer
    .split('/')
    .slice(1)
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/**
 * Where an op's field lives: a file path relative to the user root and an RFC 6901 pointer, or
 * the quarantine reason (C7-03, C7-07): `unknown-collection`, `unknown-field` or `bad-key`.
 */
export function locate(
  op: Op,
  registry: readonly FieldRegistration[] = EDITABLE_FIELDS,
):
  | { file: string; pointer: string; registration: FieldRegistration }
  | { reason: QuarantineReason } {
  const target: unknown = isObject(op) ? op.target : undefined;
  const collection = isObject(target) ? target['collection'] : undefined;
  if (typeof collection !== 'string') return { reason: 'unknown-collection' };
  const candidates = registry.filter(
    (r) => matches(r.collection, collection) && LAYOUTS[r.collection] !== undefined,
  );
  if (candidates.length === 0) return { reason: 'unknown-collection' };
  const registration = candidates.find((r) => r.field === op.field);
  if (registration === undefined) return { reason: 'unknown-field' };
  const key = isObject(target) ? target['key'] : undefined;
  const layout = LAYOUTS[registration.collection];
  const place = isObject(key) && layout !== undefined ? layout.place(collection, key) : null;
  if (place === null) return { reason: 'bad-key' };
  return {
    file: place.file,
    pointer: toPointer([...place.path, registration.field]),
    registration,
  };
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isDate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (m === null) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Whether a set op's value fits the registration's type (C7-07 `bad-value`). */
export function fitsType(registration: FieldRegistration, value: unknown): boolean {
  if (value === null) return registration.nullable === true;
  switch (registration.type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'string':
      return typeof value === 'string';
    case 'date':
      return isDate(value);
    case 'object':
      return isObject(value);
  }
}
