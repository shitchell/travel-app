/**
 * The editable-fields registry and where each field lives (DESIGN §13.2 "Registered editable
 * fields", §13.1 op targets, §4.1; residue C7-03, C7-04, C7-07; `design:D126`, `design:D125`,
 * `design:D127`).
 *
 * Pure, no `node:` imports: the app's local fold runs it too (`travel-app:P24`).
 */
import { isUlid, ulidTime } from './ulid.js';

/**
 * A field's value type. `array` and `css-token` come from settings fragments (`settingsFields`,
 * C13 GAP-S1); `position` is a widget's `widgets@.<id>` field: exactly one of `{after}`,
 * `{before}` (a non-empty string), `{first: true}` or `{last: true}` (C13 GAP-S4; design:D144);
 * `scalar` is a boolean, a finite number or a string (a generated param key's value, C23b-05).
 */
export type FieldType =
  | 'boolean'
  | 'number'
  | 'string'
  | 'date'
  | 'object'
  | 'array'
  | 'css-token'
  | 'position'
  | 'scalar';

/** A number's allowed range, both ends inclusive (the table schema's `minimum`/`maximum`). */
export interface NumberRange {
  min?: number;
  max?: number;
}

export interface FieldRegistration {
  /** The op target's registered collection name; `ratings/*` matches `ratings/<dimension>`. */
  collection: string;
  /**
   * The field name; `<prefix>.*` matches `<prefix>.<part>` (`widgets@.*`, C13 GAP-S4),
   * `<prefix>.*.*` matches `<prefix>.<id>.<id>`, each a plain id (`view.*.*`, C23b-05), and `**`
   * matches any settings key: plain ids joined by `.`, other than a table's own `v` (C23a COR-2).
   */
  field: string;
  /** Matches only an `unset` op: a `set` finds no registration here (C23a COR-2). */
  unsetOnly?: true;
  /** Matches only an op whose target key's `file` is this (C23a COR-2). */
  file?: string;
  type: FieldType;
  /** A null value is allowed. */
  nullable?: boolean;
  policy: 'lww';
  /** `authored`: the field lives in a hand-written file and gets the direct-edit hold (C7-06). */
  kind: 'editable' | 'authored';
  /** The table schema requires the field: an `unset` of it is `bad-value` (C7-13). */
  required?: true;
  /** The values the table schema allows (its `enum`); anything else is `bad-value` (C7-13). */
  enum?: readonly unknown[];
  /**
   * For an `object` field: members that, when present, must be numbers in range (the table
   * schema's own constraints, C7-13); other members are free, as in the schema.
   */
  ranges?: Readonly<Record<string, NumberRange>>;
  /**
   * An `unset` removes the record holding the field, not just the field (C7-13: a rating leaf is
   * always `{v, note?}`, so an unset of `v` removes the leaf, a note in the table data included).
   */
  unsetRemovesRecord?: true;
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

const editable = (
  collection: string,
  field: string,
  type: FieldType,
  extra: Partial<FieldRegistration> = {},
): FieldRegistration => ({ collection, field, type, policy: 'lww', kind: 'editable', ...extra });

/**
 * The v0.1 registry: C7-03's list as amended by C7-13. A rating's `note` is not registered in
 * v0.1 (C7-13: a note set before `v` would leave a leaf `schema/ratings.json` rejects), and each
 * registration carries its table schema's own constraints (`required`, `enum`, `ranges`), so the
 * fold never writes a file `trip validate` rejects. Settings and layouts are C13's (C7-03), and
 * so is the per-widget position field (C7-04): `widgets@.<id>` is registered here (GAP-S4), and
 * the settings fields come from the settings registry (`settingsFields`, GAP-S1), since their
 * keys are whatever the fragments declare.
 */
export const EDITABLE_FIELDS: readonly FieldRegistration[] = Object.freeze([
  editable('state/ticks', 'done', 'boolean'),
  editable('ratings/*', 'v', 'number', { unsetRemovesRecord: true }),
  editable('visits', 'activity', 'string'),
  editable('visits', 'at', 'string'),
  editable('visits', 'trip', 'string'),
  editable('visits', 'user', 'string'),
  editable('visits', 'source', 'string', { enum: ['manual', 'geo-prompt', 'push', 'import'] }),
  editable('visits', 'note', 'string'),
  editable('visits', 'enjoyment', 'number'),
  editable('visits', 'fix', 'object', {
    ranges: { lat: { min: -90, max: 90 }, lon: { min: -180, max: 180 }, acc_m: { min: 0 } },
  }),
  // "Don't ask for this place" (chunk 45, S2): keyed per user and Activity, so two devices
  // muting different places both keep theirs; "Ask again" is an unset (the record goes).
  editable('state/checkin', 'dont_ask', 'boolean', { unsetRemovesRecord: true }),
  { collection: 'trips', field: 'name', type: 'string', policy: 'lww', kind: 'authored' },
  {
    collection: 'trips',
    field: 'notes',
    type: 'string',
    nullable: true,
    policy: 'lww',
    kind: 'authored',
  },
  {
    collection: 'trips',
    field: 'start',
    type: 'date',
    policy: 'lww',
    kind: 'authored',
    required: true,
  },
  {
    collection: 'trips',
    field: 'end',
    type: 'date',
    policy: 'lww',
    kind: 'authored',
    required: true,
  },
  // Capture (chunk 47, plan-v0.2 C26 amendment "Capture"): one `set` of the whole list, the
  // current one plus the Activity, deduped by `activity`; plain HLC LWW, no new op kind.
  {
    collection: 'trips',
    field: 'optional_activities',
    type: 'array',
    policy: 'lww',
    kind: 'authored',
  },
  editable('layouts', 'widgets@.*', 'position'),
]);

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Names that reach `Object.prototype` through plain property access; as a key part or record id
 * they are `bad-key` (C7-13, review CR1).
 */
const RESERVED_PARTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** A key part usable as a path segment and a file name part (C7-13: never a reserved name). */
const isPart = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && !RESERVED_PARTS.has(value);
/** A plain id: letters, digits, `_` and `-`, and not a reserved name. */
const PLAIN_ID = /^[A-Za-z0-9_-]+$/;
export const isPlainId = (value: string): boolean =>
  PLAIN_ID.test(value) && !RESERVED_PARTS.has(value);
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
  /** A new table also carries the schema version `v: 1` (DESIGN §15.5: settings and layout). */
  versioned?: true;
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
  // state/checkin.json at /<user>/<activity>/dont_ask (chunk 45, S2).
  'state/checkin': {
    schema: 'urn:trip:schema:checkin-state',
    place: (_collection, key) => {
      const { user, activity } = key;
      if (!isPart(user) || !isPart(activity)) return null;
      return { file: 'state/checkin.json', path: [user, activity] };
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
  // settings/<file>.json at /<setting key> (C13 GAP-S1).
  settings: {
    schema: 'urn:trip:schema:settings',
    versioned: true,
    place: (_collection, key) => {
      const { file } = key;
      if (!isFileName(file)) return null;
      return { file: `settings/${file}.json`, path: [] };
    },
  },
  // layouts/<file>.json at /pages/<page>/widgets@.<id> (C13 GAP-S4).
  layouts: {
    schema: 'urn:trip:schema:layouts',
    versioned: true,
    place: (_collection, key) => {
      const { file, page } = key;
      if (!isFileName(file) || !isPart(page)) return null;
      return { file: `layouts/${file}.json`, path: ['pages', page] };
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

/** A new, empty table at this registration: its `$schema`, and `v: 1` where versioned. */
export function newTable(registration: FieldRegistration): Record<string, unknown> {
  const layout = LAYOUTS[registration.collection];
  const table: Record<string, unknown> = { $schema: layout?.schema };
  if (layout?.versioned === true) table['v'] = 1;
  return table;
}

/** A table's own members, never a field (`$schema` is no plain id; `v` is the table version). */
const TABLE_MEMBERS: ReadonlySet<string> = new Set(['v']);

/**
 * Whether a registration's field names this op field: exactly, `<prefix>.*.*` by two plain ids,
 * `<prefix>.*` by one part, or `**` by plain ids joined by `.`.
 */
function fieldMatches(registered: string, field: unknown): boolean {
  if (typeof field !== 'string') return false;
  if (registered === field) return true;
  if (registered === '**') return field.split('.').every(isPlainId) && !TABLE_MEMBERS.has(field);
  if (registered.endsWith('.*.*')) {
    const prefix = registered.slice(0, -3);
    if (!field.startsWith(prefix)) return false;
    const parts = field.slice(prefix.length).split('.');
    return parts.length === 2 && parts.every(isPlainId);
  }
  if (!registered.endsWith('.*')) return false;
  const prefix = registered.slice(0, -1);
  return field.startsWith(prefix) && isPart(field.slice(prefix.length));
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
/** What `locate` reads of an op: its target, field and kind. */
export type OpPlace = Pick<Op, 'target' | 'field' | 'op'>;

/** Whether a registration takes this op: its field, and its `unsetOnly` and `file` limits. */
function takes(registration: FieldRegistration, op: OpPlace, key: unknown): boolean {
  if (registration.unsetOnly === true && op.op !== 'unset') return false;
  if (registration.file !== undefined) {
    if (!isObject(key) || key['file'] !== registration.file) return false;
  }
  return fieldMatches(registration.field, op.field);
}

export function locate(
  op: OpPlace,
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
  const key = isObject(target) ? target['key'] : undefined;
  // A field's own registration first; the unset-only catch-all (`**`) only for what's left.
  const registration =
    candidates.find((r) => r.unsetOnly !== true && takes(r, op, key)) ??
    candidates.find((r) => r.unsetOnly === true && takes(r, op, key));
  if (registration === undefined || typeof op.field !== 'string') {
    return { reason: 'unknown-field' };
  }
  const layout = LAYOUTS[registration.collection];
  const place = isObject(key) && layout !== undefined ? layout.place(collection, key) : null;
  if (place === null) return { reason: 'bad-key' };
  return {
    file: place.file,
    pointer: toPointer([...place.path, op.field]),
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

const inRange = (value: unknown, range: NumberRange): boolean =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  (range.min === undefined || value >= range.min) &&
  (range.max === undefined || value <= range.max);

function fitsBaseType(type: FieldType, value: unknown): boolean {
  switch (type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'string':
      return typeof value === 'string';
    case 'date':
      // A real calendar day (C7-13): the round trip through Date rejects 2026-02-30.
      return isDate(value);
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'css-token':
      // A CSS value, or one per qualifier value (`{light, dark}` for `mode`; C13 GAP-T2).
      return (
        typeof value === 'string' ||
        (isObject(value) &&
          Object.keys(value).length > 0 &&
          Object.values(value).every((v) => typeof v === 'string'))
      );
    case 'position':
      return isPosition(value);
    case 'scalar':
      return (
        typeof value === 'boolean' ||
        typeof value === 'string' ||
        (typeof value === 'number' && Number.isFinite(value))
      );
  }
}

/** Exactly one of `{after}`, `{before}` (a non-empty string), `{first: true}`, `{last: true}`. */
export function isPosition(value: unknown): boolean {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const [key] = keys;
  const v = key === undefined ? undefined : value[key];
  if (key === 'after' || key === 'before') return typeof v === 'string' && v !== '';
  if (key === 'first' || key === 'last') return v === true;
  return false;
}

/**
 * Whether a set op's value fits the registration (C7-07 `bad-value`): its type, and the table
 * schema's own constraints the registration carries (`enum`, `ranges`; C7-13).
 */
export function fitsType(registration: FieldRegistration, value: unknown): boolean {
  if (value === null) return registration.nullable === true;
  if (!fitsBaseType(registration.type, value)) return false;
  if (registration.enum !== undefined && !registration.enum.includes(value)) return false;
  const { ranges } = registration;
  if (ranges !== undefined && isObject(value)) {
    for (const [member, range] of Object.entries(ranges)) {
      if (Object.hasOwn(value, member) && !inRange(value[member], range)) return false;
    }
  }
  return true;
}

/**
 * The fold's own checks on an op's target, field and value (C7-07), for an op not yet written:
 * `locate`, then the op kind, then the value against the registration. The located op, or the
 * reason the fold would quarantine it.
 */
export function locateOp(
  op: OpPlace & Pick<Op, 'value'>,
  registry: readonly FieldRegistration[] = EDITABLE_FIELDS,
):
  | { file: string; pointer: string; registration: FieldRegistration }
  | { reason: QuarantineReason } {
  const where = locate(op, registry);
  if ('reason' in where) return where;
  // v0.1 registers no list fields, so only set and unset (C7-07).
  if (op.op !== 'set' && op.op !== 'unset') return { reason: 'unsupported-op' };
  if (op.op === 'set' && !fitsType(where.registration, op.value)) return { reason: 'bad-value' };
  // C7-13: the fold never writes a file its schema rejects, so a required field is never unset.
  if (op.op === 'unset' && where.registration.required === true) return { reason: 'bad-value' };
  return where;
}

/**
 * Why the fold would refuse this op's target, field or value, or undefined when it takes it
 * (C23a COR-1): what the app checks an intent against before it enqueues the op.
 */
export function opRefusal(
  op: OpPlace & Pick<Op, 'value'>,
  registry: readonly FieldRegistration[] = EDITABLE_FIELDS,
): QuarantineReason | undefined {
  const where = locateOp(op, registry);
  return 'reason' in where ? where.reason : undefined;
}
