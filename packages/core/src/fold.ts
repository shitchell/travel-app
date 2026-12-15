/**
 * The fold: ops into tables (DESIGN §13.1-§13.3, §11.4 "Relayed ops", §2.5; residue C7-01..C7-11;
 * `design:D106`, `D120`-`D124`, `D126`-`D128`, `D194`, `D210`).
 *
 * - `foldOps` is the op-level fold the app's local fold uses: validate, dedupe by op id, apply in
 *   (hlc, id) order under LWW, the machine-made rule (C7-05) and the direct-edit hold (C7-06).
 * - `foldFiles` is the file-level fold CI's apply-ops and the goldens use: it reads op files past
 *   the line-count watermark plus every quarantined line, folds them, and returns the files to
 *   write (`state/clock.json`, `state/watermark.json`, `state/quarantine.json` and every table the
 *   fold changed), `foldedThrough` and the run's diagnostics (C7-08, C7-09).
 * - `isRetired` is the outbox's retirement rule (DESIGN §13.1; C7-09).
 *
 * Pure, no `node:` imports: the app runs it too (`travel-app:P24`). Ops are checked against the
 * shape `schema/ops.json` declares by `opShapeFits` (see its note), not by compiling the schema
 * here, since runtime schema compilation is refused under the app's CSP (DESIGN §9; R3-10).
 */
import { CLOCK_SKEW_BOUND_MS, compareHlc, parseHlc } from './hlc.js';
import { EDITABLE_FIELDS, fitsType, fromPointer, isObject, locate, newTable } from './registry.js';
import type { FieldRegistration, Op, QuarantineReason } from './registry.js';

/** One field's winning op (C7-05, C7-06, C7-08). Authored fields also record the value set. */
export interface ClockEntry {
  hlc: string;
  op: string;
  machine?: true;
  value?: unknown;
  unset?: true;
}
export interface ClockFile {
  $schema: 'urn:trip:schema:clock';
  /** Keyed `<file>#<JSON pointer>`, paths relative to the user root. */
  fields: Record<string, ClockEntry>;
}
export interface WatermarkFile {
  $schema: 'urn:trip:schema:watermark';
  /** Op file path to the count of lines folded. */
  files: Record<string, number>;
  /**
   * The op log's rebase generation (C19; R7-11): the epoch the line counts belong to, which the
   * op-log rebase increments (DESIGN §10, §13.2). Absent reads as 0; the fold keeps it.
   */
  generation?: number;
}
export interface QuarantineFile {
  $schema: 'urn:trip:schema:quarantine';
  ops: Record<string, { reason: QuarantineReason; file: string; line: number }>;
  /** Lines with no usable op id, or `device-mismatch` (C7-13), keyed `<file>:<line>` (1-based). */
  lines: Record<string, { reason: QuarantineReason }>;
}

export interface FoldState {
  /** File path to parsed JSON: editable tables and the authored files the ops touch. */
  tables: Record<string, unknown>;
  clock: ClockFile;
}
export interface FoldOpsOptions {
  /** The user root being folded (`~demo`); an op whose actor differs is `actor-mismatch`. */
  user: string;
  /** The folding clock, for the clock-skew bound (C7-01). */
  nowMs: number;
  /** Importer device ids: their ops are machine-made (C7-02). */
  machineDevices?: ReadonlySet<string>;
  registry?: readonly FieldRegistration[];
}
export interface OpOutcome {
  id: string;
  outcome: 'applied' | 'lost' | 'duplicate' | 'skipped' | 'quarantined';
  reason?: QuarantineReason;
  /** `<file>#<pointer>` for applied, lost and skipped ops. */
  field?: string;
}

const CLOCK_SCHEMA = 'urn:trip:schema:clock';
const WATERMARK_SCHEMA = 'urn:trip:schema:watermark';
const QUARANTINE_SCHEMA = 'urn:trip:schema:quarantine';
const CLOCK_FILE = 'state/clock.json';
const WATERMARK_FILE = 'state/watermark.json';
const QUARANTINE_FILE = 'state/quarantine.json';
/** `schema/ops.json`'s `id` pattern. */
const ID_RE = /^[0-9A-Z]{26}$/;
/** An op file: `ops/<device>/<name>.jsonl` (DESIGN §13.1); the bundle's tail uses it too (C10). */
export const OP_FILE_RE = /^ops\/([^/]+)\/([^/]+)\.jsonl$/;

// ---------- small helpers ----------

/** Code-point order (C7-08's key order). */
function byCodePoint(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0) ?? 0);
  const y = Array.from(b, (c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Table data is read and written through own properties only (C7-13, review CR1): a plain
 * `node[key] = value` with key `__proto__` would set the prototype instead of a key, and a plain
 * read would reach `Object.prototype`. So an own `"__proto__"` key in table data survives.
 */
function getOwn(node: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(node, key) ? node[key] : undefined;
}

function setOwn(node: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(node, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Keys sorted by code point, `$schema` first, recursively: the same state gives the same bytes. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  const keys = Object.keys(value)
    .filter((k) => k !== '$schema')
    .sort(byCodePoint);
  const out: Record<string, unknown> = {};
  if (Object.hasOwn(value, '$schema')) setOwn(out, '$schema', canonical(value['$schema']));
  for (const k of keys) setOwn(out, k, canonical(getOwn(value, k)));
  return out;
}

/** JSON equality, key order ignored; `undefined` (absent) equals only itself. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** The op id when it is usable (a string of `schema/ops.json`'s id pattern). */
function usableId(raw: unknown): string | undefined {
  if (!isObject(raw)) return undefined;
  const { id } = raw;
  return typeof id === 'string' && ID_RE.test(id) ? id : undefined;
}

/**
 * The shape `schema/ops.json` declares, written out (C7-07 `invalid`): required `v` (integer
 * ≥ 1), `id` (26 of `[0-9A-Z]`), `dev`, `actor`, `hlc`, `op` (strings) and `target` (an object with
 * a string `collection` and an object `key`); optional `field` (string) and `seeded_from`
 * (object); `value` and `base` any JSON. The schema itself is the reference: `ops.json` and this
 * check change together.
 */
function opShapeFits(raw: unknown): raw is Op {
  if (!isObject(raw)) return false;
  const { v, dev, actor, hlc, op, target, field } = raw;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return false;
  if (usableId(raw) === undefined) return false;
  if (![dev, actor, hlc, op].every((s) => typeof s === 'string')) return false;
  if (!isObject(target)) return false;
  if (typeof target['collection'] !== 'string' || !isObject(target['key'])) return false;
  if (field !== undefined && typeof field !== 'string') return false;
  if (Object.hasOwn(raw, 'seeded_from') && !isObject(raw['seeded_from'])) return false;
  return true;
}

function getAt(doc: unknown, parts: readonly string[]): unknown {
  let node = doc;
  for (const p of parts) {
    if (!isObject(node) || !Object.hasOwn(node, p)) return undefined;
    node = node[p];
  }
  return node;
}

function setAt(doc: Record<string, unknown>, parts: readonly string[], value: unknown): void {
  let node = doc;
  for (const p of parts.slice(0, -1)) {
    const next = getOwn(node, p);
    if (isObject(next)) node = next;
    else {
      const created: Record<string, unknown> = {};
      setOwn(node, p, created);
      node = created;
    }
  }
  const leaf = parts.at(-1);
  if (leaf !== undefined) setOwn(node, leaf, value);
}

/**
 * Deletes the key and prunes the parent objects it leaves empty, down to `keep` segments (never
 * the table's top level; for an authored file, never the record either: C7-06).
 */
function unsetAt(doc: Record<string, unknown>, parts: readonly string[], keep: number): void {
  const chain: Record<string, unknown>[] = [doc];
  for (const p of parts.slice(0, -1)) {
    const top = chain.at(-1);
    const next = top === undefined ? undefined : getOwn(top, p);
    if (!isObject(next)) return;
    chain.push(next);
  }
  const leaf = parts.at(-1);
  const parent = chain.at(-1);
  if (leaf === undefined || parent === undefined) return;
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a JSON pointer's key
  delete parent[leaf];
  for (let depth = chain.length - 1; depth > keep; depth--) {
    const node = chain[depth];
    const above = chain[depth - 1];
    const name = parts[depth - 1];
    if (node === undefined || above === undefined || name === undefined) return;
    if (Object.keys(node).length > 0) return;
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a JSON pointer's key
    delete above[name];
  }
}

// ---------- the op-level fold ----------

interface Checked {
  op: Op;
  file: string;
  pointer: string;
  registration: FieldRegistration;
}

/** C7-07's reasons that need no file context, in order; or the op located. */
function check(raw: unknown, options: FoldOpsOptions): Checked | { reason: QuarantineReason } {
  if (!opShapeFits(raw)) return { reason: 'invalid' };
  // v0 has no upcasters or aliases (C7-07, C7-11).
  if (raw.v !== 1) return { reason: 'unknown-version' };
  const stamp = parseHlc(raw.hlc);
  if (stamp === null) return { reason: 'bad-hlc' };
  // C7-01: more than the bound ahead is held; exactly at it applies.
  if (stamp.ms - options.nowMs > CLOCK_SKEW_BOUND_MS) return { reason: 'clock-skew' };
  if (raw.actor !== options.user) return { reason: 'actor-mismatch' };
  const where = locate(raw, options.registry ?? EDITABLE_FIELDS);
  if ('reason' in where) return where;
  // v0.1 registers no list fields, so only set and unset (C7-07).
  if (raw.op !== 'set' && raw.op !== 'unset') return { reason: 'unsupported-op' };
  if (raw.op === 'set' && !fitsType(where.registration, raw.value)) return { reason: 'bad-value' };
  // C7-13: the fold never writes a file its schema rejects, so a required field is never unset.
  if (raw.op === 'unset' && where.registration.required === true) return { reason: 'bad-value' };
  return { op: raw, ...where };
}

/** Machine-made: carries `seeded_from`, or comes from an importer device (C7-02, C7-05). */
function isMachine(op: Op, machineDevices: ReadonlySet<string> | undefined): boolean {
  const { dev } = op;
  return Object.hasOwn(op, 'seeded_from') || machineDevices?.has(dev) === true;
}

/** (hlc, id) order (C7-10). */
function compareStamp(a: { hlc: string; id: string }, b: { hlc: string; id: string }): number {
  return compareHlc(a.hlc, b.hlc) || byString(a.id, b.id);
}

/**
 * Applies one located op to `tables` and `clock` (both already copies), by C7-05 and C7-06 as
 * amended by C7-13:
 *
 * | field state                         | person op                           | machine op                     |
 * | ----------------------------------- | ----------------------------------- | ------------------------------ |
 * | entry.op == op.id                   | duplicate                           | duplicate                      |
 * | entry person, op not later          | lost                                | skipped                        |
 * | entry person, op later              | (direct-edit check, below)          | skipped                        |
 * | entry machine                       | (direct-edit check, below)          | op earlier ? (below) : skipped |
 * | no entry, no value                  | applies (authored: no base)         | applies                        |
 * | no entry, value (authored)          | base == file ? applies : stale-base | skipped                        |
 * | authored, file != entry.value       | base == file ? applies : stale-base | skipped                        |
 *
 * C7-13: the entry's `(hlc, id)` decides first (duplicate, lost, skipped), so a late copy of an op
 * that was folded and then superseded never reaches the direct-edit hold. A person's op over a
 * machine entry counts as newer whatever its HLC (C7-05: a person beats a machine value).
 */
function applyOne(
  tables: Record<string, unknown>,
  clock: ClockFile,
  checked: Checked,
  machineDevices: ReadonlySet<string> | undefined,
): OpOutcome {
  const { op, file, pointer, registration } = checked;
  const { id } = op;
  const field = `${file}#${pointer}`;
  const entry = Object.hasOwn(clock.fields, field) ? clock.fields[field] : undefined;
  const machine = isMachine(op, machineDevices);
  const later = entry === undefined || compareStamp(op, { hlc: entry.hlc, id: entry.op }) > 0;
  if (entry !== undefined) {
    if (entry.op === id) return { id, outcome: 'duplicate' };
    // C7-05: a machine op never replaces a person's value, nor an earlier machine value.
    if (machine && (entry.machine !== true || later)) return { id, outcome: 'skipped', field };
    // C7-13: a person's op not later than a person's entry loses, before the direct-edit check.
    if (!machine && entry.machine !== true && !later) return { id, outcome: 'lost', field };
  }

  const authored = registration.kind === 'authored';
  const parts = fromPointer(pointer);
  const doc = tables[file];
  // C7-06: the fold never creates authored records.
  if (authored && !isObject(getAt(doc, parts.slice(0, 1)))) {
    return { id, outcome: 'quarantined', reason: 'no-record' };
  }
  const current = getAt(doc, parts);
  // C7-06: no entry, or the file no longer holds the entry's value, is a direct edit.
  const edited =
    authored &&
    (entry === undefined || !sameJson(current, entry.unset === true ? undefined : entry.value));

  if (machine) {
    // C7-05: machine values fill only what is unset (no entry), or replace a later machine value
    // the file still holds.
    const fills = entry === undefined ? current === undefined : !edited;
    if (!fills) return { id, outcome: 'skipped', field };
  } else if (edited) {
    // C7-06: the op applies only if it saw the file's value (absent equals absent).
    const base = Object.hasOwn(op, 'base') ? op.base : undefined;
    if (!sameJson(base, current)) return { id, outcome: 'quarantined', reason: 'stale-base' };
  }

  const unset = op.op === 'unset';
  if (unset) {
    // C7-13: a rating's `v` takes its whole leaf with it (a leaf is always `{v, note?}`).
    const target = registration.unsetRemovesRecord === true ? parts.slice(0, -1) : parts;
    if (isObject(doc)) unsetAt(doc, target, authored ? 1 : 0);
  } else {
    let table = doc;
    if (!isObject(table)) {
      table = newTable(registration);
      tables[file] = table;
    }
    setAt(table as Record<string, unknown>, parts, structuredClone(op.value));
  }
  const next: ClockEntry = { hlc: op.hlc, op: id };
  if (machine) next.machine = true;
  if (authored) {
    if (unset) next.unset = true;
    else next.value = structuredClone(op.value);
  }
  clock.fields[field] = next;
  return { id, outcome: 'applied', field };
}

/**
 * Folds `ops` into a copy of `state` (DESIGN §13.3; C7-05..C7-07). Never mutates `state`.
 * Validates each op (reasons needing no file context), dedupes by id (the first valid occurrence
 * in input order wins; DESIGN §11.4; a copy that fails validation claims nothing, C7-13), applies
 * the valid ones one at a time in (hlc, id) order.
 * Outcomes are in input order, one per op; an op with no usable id is `quarantined`, `invalid`,
 * id ''.
 */
export function foldOps(
  state: FoldState,
  ops: readonly unknown[],
  options: FoldOpsOptions,
): { state: FoldState; outcomes: OpOutcome[] } {
  const { state: next, outcomes } = foldBatch(state, ops, options);
  return { state: next, outcomes };
}

/**
 * `foldOps`, plus `repeatOf`: for an in-batch repeat of an id (outcome `duplicate`), the index of
 * that id's first valid copy, whose outcome it takes for leaving the quarantine (C7-14, SF2-1).
 */
function foldBatch(
  state: FoldState,
  ops: readonly unknown[],
  options: FoldOpsOptions,
): { state: FoldState; outcomes: OpOutcome[]; repeatOf: Map<number, number> } {
  const tables = structuredClone(state.tables);
  const clock: ClockFile = {
    $schema: CLOCK_SCHEMA,
    fields: isObject(state.clock.fields) ? structuredClone(state.clock.fields) : {},
  };
  const outcomes: OpOutcome[] = [];
  const seen = new Map<string, number>();
  const repeatOf = new Map<number, number>();
  const valid: { index: number; checked: Checked }[] = [];
  ops.forEach((raw, index) => {
    const id = usableId(raw);
    if (id === undefined) {
      outcomes[index] = { id: '', outcome: 'quarantined', reason: 'invalid' };
      return;
    }
    const first = seen.get(id);
    if (first !== undefined) {
      outcomes[index] = { id, outcome: 'duplicate' };
      repeatOf.set(index, first);
      return;
    }
    const checked = check(raw, options);
    if ('reason' in checked) {
      // C7-13: a copy that fails validation never claims its id; a later valid copy folds.
      outcomes[index] = { id, outcome: 'quarantined', reason: checked.reason };
      return;
    }
    seen.set(id, index);
    valid.push({ index, checked });
  });
  valid.sort((a, b) => compareStamp(a.checked.op, b.checked.op));
  for (const { index, checked } of valid) {
    outcomes[index] = applyOne(tables, clock, checked, options.machineDevices);
  }
  // C7-14 (CR2-2): an op held stale-base whose field's final entry is a person's later op lost to
  // that op (which saw the file), as it would if folded again; so a second fold changes nothing.
  for (const { index, checked } of valid) {
    const o = outcomes[index];
    if (o?.outcome !== 'quarantined' || o.reason !== 'stale-base') continue;
    const field = `${checked.file}#${checked.pointer}`;
    const entry = Object.hasOwn(clock.fields, field) ? clock.fields[field] : undefined;
    if (entry === undefined || entry.machine === true) continue;
    if (compareStamp(checked.op, { hlc: entry.hlc, id: entry.op }) < 0) {
      outcomes[index] = { id: o.id, outcome: 'lost', field };
    }
  }
  return { state: { tables, clock }, outcomes, repeatOf };
}

// ---------- the file-level fold ----------

export interface FoldFilesInput {
  user: string;
  nowMs: number;
  /** Every file under the user root, path to raw text. */
  files: Record<string, string>;
  registry?: readonly FieldRegistration[];
}
export interface FoldDiagnostics {
  applied: number;
  /** Machine ops on set fields, this run (C7-05, C7-09). */
  skipped: { count: number; ops: { id: string; file: string; line: number; field: string }[] };
  /** Entries in the new quarantine file (ops + lines). */
  quarantined: { count: number };
  /** Op files whose last line has no '\n' (not folded), sorted. */
  unterminated: string[];
}
export interface FoldFilesResult {
  /** Parsed JSON to write: the three state files, always, and every table the fold changed. */
  files: Record<string, unknown>;
  foldedThrough: Record<string, string>;
  machineDevices: string[];
  diagnostics: FoldDiagnostics;
}

interface OpFile {
  device: string;
  relayed: boolean;
  /** The '\n'-terminated lines. */
  lines: string[];
  unterminated: boolean;
}

function readOpFile(path: string, text: string): OpFile | undefined {
  const m = OP_FILE_RE.exec(path);
  if (m === null) return undefined;
  const [, device = '', name = ''] = m;
  const parts = text.split('\n');
  const tail = parts.pop() ?? '';
  return { device, relayed: name.startsWith('relayed-'), lines: parts, unterminated: tail !== '' };
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The importer device ids (C7-02): devices whose directory holds at least one
 * `ops/<device>/import-*.jsonl` file. Sorted, unique.
 */
export function importerDevices(paths: readonly string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    const m = OP_FILE_RE.exec(p);
    if (m?.[1] !== undefined && (m[2] ?? '').startsWith('import-')) out.add(m[1]);
  }
  return [...out].sort(byString);
}

/**
 * `folded_through` per device (DESIGN §13.1; C7-09): the largest op id on the lines below the
 * watermark in `ops/<d>/` files that are not `relayed-*` (quarantined lines included: retirement
 * excludes them separately). `import-*` files count: they are the importer's own. A device with
 * no such line gets no entry. Keys are sorted, like every other output (C7-13, review CR6).
 */
export function foldedThrough(
  files: Record<string, string>,
  watermark: WatermarkFile,
): Record<string, string> {
  const best = new Map<string, string>();
  for (const [path, text] of Object.entries(files)) {
    const file = readOpFile(path, text);
    if (file === undefined || file.relayed) continue;
    const count = Object.hasOwn(watermark.files, path) ? (watermark.files[path] ?? 0) : 0;
    for (const line of file.lines.slice(0, count)) {
      if (line.trim() === '') continue;
      const id = usableId(parseJson(line));
      const top = best.get(file.device);
      if (id !== undefined && (top === undefined || id > top)) best.set(file.device, id);
    }
  }
  return Object.fromEntries([...best].sort(([a], [b]) => byString(a, b)));
}

/** What the outbox reads from the bundle to retire ops (C7-09; C11 calls `isRetired`). */
export interface BundleView {
  foldedThrough: Record<string, string>;
  quarantine: ReadonlySet<string> | readonly string[];
}

/**
 * The retirement rule (DESIGN §13.1 "Outbox retirement"; `design:D124`; C7-09): an outbox op is
 * dropped only once delivered, at or below this device's `folded_through`, and not quarantined.
 */
export function isRetired(
  opId: string,
  delivered: boolean,
  self: string,
  bundle: BundleView,
): boolean {
  if (!delivered) return false;
  const through = bundle.foldedThrough[self];
  if (through === undefined || opId > through) return false;
  const held = bundle.quarantine;
  const quarantined = 'has' in held ? held.has(opId) : held.includes(opId);
  return !quarantined;
}

function readClock(text: string | undefined): ClockFile {
  const doc = parseJson(text);
  const fields = isObject(doc) && isObject(doc['fields']) ? doc['fields'] : {};
  return { $schema: CLOCK_SCHEMA, fields: fields as Record<string, ClockEntry> };
}

function readWatermark(text: string | undefined): Record<string, number> {
  const doc = parseJson(text);
  const files = isObject(doc) && isObject(doc['files']) ? doc['files'] : {};
  const out: Record<string, number> = {};
  for (const [path, n] of Object.entries(files)) {
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out[path] = n;
  }
  return out;
}

/** `watermark.json`'s rebase generation, or `undefined` when absent or not an integer >= 0 (C19). */
export function readGeneration(doc: unknown): number | undefined {
  const g = isObject(doc) ? doc['generation'] : undefined;
  return typeof g === 'number' && Number.isInteger(g) && g >= 0 ? g : undefined;
}

function readQuarantine(text: string | undefined): Omit<QuarantineFile, '$schema'> {
  const doc = parseJson(text);
  const ops = isObject(doc) && isObject(doc['ops']) ? doc['ops'] : {};
  const lines = isObject(doc) && isObject(doc['lines']) ? doc['lines'] : {};
  return { ops: ops as QuarantineFile['ops'], lines: lines as QuarantineFile['lines'] };
}

interface Candidate {
  file: string;
  line: number;
}

/**
 * The file-level fold (C7-07..C7-09; DESIGN §13.1, §11.4). The batch is every line past
 * `state/watermark.json`'s count (a missing file or entry is 0) plus every entry of
 * `state/quarantine.json`, re-read from its file and line. Lines are taken own files first, then
 * `relayed-*` ones, then by path, then by line, so the first copy of an op id is the one folded.
 * A blank line counts toward the watermark and line numbers but is neither folded nor
 * quarantined; an unterminated last line is not folded and the watermark stops before it.
 * A `device-mismatch` line is held under `lines`, and an id some copy folds in the run is not
 * held under `ops` (C7-13).
 */
export function foldFiles(input: FoldFilesInput): FoldFilesResult {
  const { user, nowMs, files } = input;
  const registry = input.registry ?? EDITABLE_FIELDS;
  const paths = Object.keys(files).sort(byString);
  const opFiles = new Map<string, OpFile>();
  for (const path of paths) {
    const file = readOpFile(path, files[path] ?? '');
    if (file !== undefined) opFiles.set(path, file);
  }
  const machineDevices = importerDevices(paths);
  const oldWatermark = readWatermark(files[WATERMARK_FILE]);
  const generation = readGeneration(parseJson(files[WATERMARK_FILE]));
  const oldQuarantine = readQuarantine(files[QUARANTINE_FILE]);
  const clock = readClock(files[CLOCK_FILE]);

  // The batch: new lines, plus quarantined ones (C7-08). Entries naming no readable line stay.
  const batch = new Map<string, Candidate>();
  const add = (file: string, line: number): boolean => {
    const f = opFiles.get(file);
    if (f === undefined || !Number.isInteger(line) || line < 1 || line > f.lines.length) {
      return false;
    }
    batch.set(`${file}\n${String(line)}`, { file, line });
    return true;
  };
  for (const [path, f] of opFiles) {
    for (let line = (oldWatermark[path] ?? 0) + 1; line <= f.lines.length; line++) add(path, line);
  }
  const keptOps: QuarantineFile['ops'] = {};
  const keptLines: QuarantineFile['lines'] = {};
  for (const [id, held] of Object.entries(oldQuarantine.ops)) {
    const { file, line } = held as Partial<Record<string, unknown>>;
    if (typeof file !== 'string' || typeof line !== 'number' || !add(file, line)) {
      keptOps[id] = held;
    }
  }
  for (const [key, held] of Object.entries(oldQuarantine.lines)) {
    const cut = key.lastIndexOf(':');
    if (cut < 0 || !add(key.slice(0, cut), Number(key.slice(cut + 1)))) keptLines[key] = held;
  }
  const relayedRank = (file: string): number => (opFiles.get(file)?.relayed === true ? 1 : 0);
  const ordered = [...batch.values()].sort(
    (a, b) =>
      relayedRank(a.file) - relayedRank(b.file) || byString(a.file, b.file) || a.line - b.line,
  );

  const newOps: QuarantineFile['ops'] = {};
  const newLines: QuarantineFile['lines'] = {};
  const toFold: { raw: unknown; at: Candidate }[] = [];
  for (const at of ordered) {
    const f = opFiles.get(at.file);
    const text = f?.lines[at.line - 1] ?? '';
    if (text.trim() === '') continue;
    const raw = parseJson(text);
    const lineKey = `${at.file}:${String(at.line)}`;
    if (!isObject(raw)) {
      newLines[lineKey] = { reason: 'unparseable' };
      continue;
    }
    const id = usableId(raw);
    if (id === undefined) {
      newLines[lineKey] = { reason: 'invalid' };
      continue;
    }
    // C7-07: a device's own files hold only its own ops; relayed-* files hold others' (§11.4).
    // C7-13: held by file and line, since its id may be another device's good op.
    const { dev } = raw;
    if (f !== undefined && !f.relayed && typeof dev === 'string' && dev !== f.device) {
      newLines[lineKey] = { reason: 'device-mismatch' };
      continue;
    }
    toFold.push({ raw, at });
  }

  // The tables the ops touch, as they stand (authored files keep their key order).
  const tables: Record<string, unknown> = {};
  const authoredFiles = new Set<string>();
  for (const { raw } of toFold) {
    const where = locate(raw as Op, registry);
    if ('reason' in where || Object.hasOwn(tables, where.file)) continue;
    if (where.registration.kind === 'authored') authoredFiles.add(where.file);
    const text = files[where.file];
    if (text === undefined) continue;
    const doc = parseJson(text);
    if (doc === undefined) throw new Error(`fold: ${where.file} is not JSON`);
    tables[where.file] = doc;
  }
  const before = structuredClone(tables);

  const { state, outcomes, repeatOf } = foldBatch(
    { tables, clock },
    toFold.map((t) => t.raw),
    { user, nowMs, machineDevices: new Set(machineDevices), registry },
  );

  let applied = 0;
  const skipped: FoldDiagnostics['skipped']['ops'] = [];
  /**
   * Ids whose first valid copy folded this run (applied, lost, skipped, or a duplicate of the
   * clock entry's op; C7-13). A repeat in the batch takes its first copy's outcome (C7-14, SF2-1).
   */
  const folded = new Set<string>();
  outcomes.forEach((o, i) => {
    const at = toFold[i]?.at;
    if (at === undefined) return;
    const first = repeatOf.get(i);
    const decides = first === undefined ? o : outcomes[first];
    if (decides !== undefined && decides.outcome !== 'quarantined') folded.add(o.id);
    if (o.outcome === 'applied') applied++;
    else if (o.outcome === 'skipped') {
      skipped.push({ id: o.id, file: at.file, line: at.line, field: o.field ?? '' });
    } else if (o.outcome === 'quarantined' && o.reason !== undefined) {
      if (o.id === '') newLines[`${at.file}:${String(at.line)}`] = { reason: o.reason };
      else newOps[o.id] ??= { reason: o.reason, file: at.file, line: at.line };
    }
  });
  skipped.sort((a, b) => byString(a.file, b.file) || a.line - b.line);

  const watermarkFiles: Record<string, number> = { ...oldWatermark };
  for (const [path, f] of opFiles) watermarkFiles[path] = f.lines.length;
  const watermark: WatermarkFile = { $schema: WATERMARK_SCHEMA, files: watermarkFiles };
  // C19 (R7-11): the rebase generation is carried, never set, by the fold.
  if (generation !== undefined) watermark.generation = generation;
  // C7-13: an id any copy folded this run is not held under `ops`.
  const heldOps = Object.entries({ ...keptOps, ...newOps }).filter(([id]) => !folded.has(id));
  const quarantine: QuarantineFile = {
    $schema: QUARANTINE_SCHEMA,
    ops: Object.fromEntries(heldOps),
    lines: { ...keptLines, ...newLines },
  };

  const out: Record<string, unknown> = {
    [CLOCK_FILE]: canonical(state.clock),
    [WATERMARK_FILE]: canonical(watermark),
    [QUARANTINE_FILE]: canonical(quarantine),
  };
  for (const [path, doc] of Object.entries(state.tables)) {
    if (sameJson(doc, before[path])) continue;
    // C7-08: fold-owned tables are written canonically; an authored file keeps its key order.
    out[path] = authoredFiles.has(path) ? doc : canonical(doc);
  }

  return {
    files: out,
    foldedThrough: foldedThrough(files, watermark),
    machineDevices,
    diagnostics: {
      applied,
      skipped: { count: skipped.length, ops: skipped },
      quarantined: {
        count: Object.keys(quarantine.ops).length + Object.keys(quarantine.lines).length,
      },
      unterminated: [...opFiles]
        .filter(([, f]) => f.unterminated)
        .map(([p]) => p)
        .sort(byString),
    },
  };
}
