/**
 * The importer seam (DESIGN §21 "An importer seam", §13.3; residue C9-02, C9-03, C9-04;
 * `design:D194`): the types an adapter implements, and the pure helpers `trip import` builds on.
 *
 * - `checkImportResult` checks an adapter's return value against `ImportResult`'s shape (C9-03).
 * - `importPathProblem` says why a file path is one an import may not write (C9-03).
 * - `stampImportOps` stamps op intents into ops under one importer device (C9-04).
 * - `importOpFiles` names the device's `import-<yyyy-mm>[.<n>].jsonl` files and fills them,
 *   rolling before 512 KB as `trip set` rolls (C8-06).
 *
 * Pure, no `node:` imports (`travel-app:P24`). An adapter is plain JS with no dependencies, so the
 * types are for checking it, never imported by it at run time (C9-02).
 */
import { hlcTick, parseHlc } from './hlc.js';
import { isObject } from './registry.js';
import type { Op } from './registry.js';
import { nextUlid } from './ulid.js';

/** One `--input` file: its path as given on the command line and its UTF-8 text (C9-01). */
export interface ImportInput {
  path: string;
  text: string;
}
/** What an adapter is called with (C9-02). */
export interface ImportContext {
  inputs: ImportInput[];
  user: string;
}
/** An op without the parts the CLI stamps (`v`, `id`, `dev`, `actor`, `hlc`; C9-02). */
export interface ImportOpIntent {
  target: { collection: string; key: Record<string, unknown> };
  field: string;
  op: 'set' | 'unset';
  value?: unknown;
}
/**
 * What an adapter returns (C9-02): `files` maps a data-dir path (`/`-separated, relative) to a
 * JSON value (written as `JSON.stringify(v, null, 2) + "\n"`) or a string (written verbatim).
 */
export interface ImportResult {
  files: Record<string, unknown>;
  ops: ImportOpIntent[];
}
/** An adapter module's default export (C9-02). */
export type ImportAdapter = (ctx: ImportContext) => ImportResult | Promise<ImportResult>;

/** A present value: an own key not holding `undefined`. */
const has = (o: Record<string, unknown>, key: string): boolean =>
  Object.hasOwn(o, key) && o[key] !== undefined;

/** Why op intent `raw` (at `i`) is not an `ImportOpIntent`, or undefined. */
function intentProblem(raw: unknown, i: number): string | undefined {
  const at = `ops[${String(i)}]`;
  if (!isObject(raw)) return `${at} is not an object`;
  const { target, field, op } = raw;
  if (!isObject(target)) return `${at}.target is not an object`;
  if (typeof target['collection'] !== 'string') return `${at}.target.collection is not a string`;
  if (!isObject(target['key'])) return `${at}.target.key is not an object`;
  if (typeof field !== 'string') return `${at}.field is not a string`;
  if (op !== 'set' && op !== 'unset') return `${at}.op is neither set nor unset`;
  if (op === 'set' && !has(raw, 'value')) return `${at} is a set without a value`;
  if (op === 'unset' && has(raw, 'value')) return `${at} is an unset with a value`;
  return undefined;
}

/**
 * Checks an adapter's return value (C9-03): an object with exactly `files` (an object whose values
 * are strings or JSON values) and `ops` (an array of op intents; `value` required for a set,
 * absent for an unset).
 */
export function checkImportResult(
  value: unknown,
): { ok: true; result: ImportResult } | { ok: false; message: string } {
  const fail = (message: string): { ok: false; message: string } => ({
    ok: false,
    message: `the adapter's result is not an ImportResult: ${message}`,
  });
  if (!isObject(value)) return fail('not an object with files and ops');
  const extra = Object.keys(value).filter((k) => k !== 'files' && k !== 'ops');
  if (extra.length > 0) return fail(`unexpected key(s) ${extra.join(', ')}`);
  const { files, ops } = value;
  if (!isObject(files)) return fail('files is not an object');
  if (!Array.isArray(ops)) return fail('ops is not an array');
  for (const [path, v] of Object.entries(files)) {
    // JSON.stringify returns undefined for undefined, a function or a symbol (its type says string).
    if (typeof v !== 'string' && (JSON.stringify(v) as string | undefined) === undefined) {
      return fail(`files[${JSON.stringify(path)}] is neither a string nor a JSON value`);
    }
  }
  for (let i = 0; i < ops.length; i++) {
    const problem = intentProblem(ops[i], i);
    if (problem !== undefined) return fail(problem);
  }
  return { ok: true, result: value as unknown as ImportResult };
}

/** An overlay directory's name: `~` and a lower-case name. */
const OVERLAY_RE = /^~[a-z0-9][a-z0-9-]*$/;

/**
 * The reason an import may not write `path`, or undefined (C9-03): it must be relative, `/`-
 * separated with no empty, `.` or `..` segment, and be `travel.json`, under `catalog/` or under a
 * `~<name>/` overlay, but not in a machine-written namespace (`ops/` and `state/` directly under an
 * overlay: ops are the CLI's to write, fold outputs CI's; DESIGN §13.2).
 */
export function importPathProblem(path: string): string | undefined {
  if (path === '') return 'the path is empty';
  if (path.startsWith('/')) return `${path} is absolute; paths are relative to the data dir`;
  if (path.includes('\\')) return `${path} has a backslash; paths are /-separated`;
  const parts = path.split('/');
  if (parts.includes('')) return `${path} has an empty segment`;
  if (parts.some((p) => p === '.' || p === '..')) return `${path} has a . or .. segment`;
  if (path === 'travel.json') return undefined;
  const [top = '', second = ''] = parts;
  if (top === 'catalog' && parts.length > 1) return undefined;
  if (OVERLAY_RE.test(top) && parts.length > 1) {
    if (second === 'ops' || second === 'state') {
      return `${path} is under ${top}/${second}/, which only the CLI and the fold write`;
    }
    return undefined;
  }
  return `${path} is not travel.json, under catalog/ or under a ~<name>/ overlay`;
}

/**
 * Stamps op intents as ops of importer device `dev` for `actor` (C9-04): `{v: 1, id, dev, actor,
 * hlc, target, field, op, value?}` in that key order, no `base` (a machine op fills only unset
 * fields). Ids (`nextUlid`) and HLCs (`hlcTick`) increase strictly from `atMs`, in intent order.
 */
export function stampImportOps(
  intents: readonly ImportOpIntent[],
  { dev, actor, atMs }: { dev: string; actor: string; atMs: number },
): Op[] {
  let lastId: string | null = null;
  let lastHlc: string | null = null;
  return intents.map((intent) => {
    const id = nextUlid(lastId, atMs);
    const hlc = hlcTick(lastHlc, atMs, dev);
    lastId = id;
    lastHlc = hlc;
    const op: Op = {
      v: 1,
      id,
      dev,
      actor,
      hlc,
      target: intent.target,
      field: intent.field,
      op: intent.op,
    };
    if (intent.op === 'set') op.value = intent.value;
    return op;
  });
}

/** Files roll to the next part before this size (DESIGN §11.4; C8-06). */
const PART_LIMIT = 512 * 1024;

/**
 * The importer device's op files (C9-04): `import-<yyyy-mm>.jsonl` (the UTC month of the first
 * op's HLC), then `import-<yyyy-mm>.<n>.jsonl`, each line `JSON.stringify(op)`, rolling to the next
 * part when a line would take the file (lines joined by `\n`, plus a trailing `\n`) to 512 KB or
 * more. The `import-` prefix is what makes the fold treat the device as an importer (C7-02).
 */
export function importOpFiles(ops: readonly Op[]): { name: string; lines: string[] }[] {
  const first = ops[0];
  if (first === undefined) return [];
  const month = new Date(parseHlc(first.hlc)?.ms ?? 0).toISOString().slice(0, 7);
  const encoder = new TextEncoder();
  const out: { name: string; lines: string[] }[] = [];
  let size = 0;
  for (const op of ops) {
    const line = JSON.stringify(op);
    const bytes = encoder.encode(line).length + 1;
    let current = out.at(-1);
    if (current === undefined || size + bytes >= PART_LIMIT) {
      const n = out.length;
      const name = n === 0 ? `import-${month}.jsonl` : `import-${month}.${String(n)}.jsonl`;
      current = { name, lines: [] };
      out.push(current);
      size = 0;
    }
    current.lines.push(line);
    size += bytes;
  }
  return out;
}
