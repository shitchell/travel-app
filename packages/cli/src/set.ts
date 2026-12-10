/**
 * `trip set` (plan v0.1 C8; residue C8-04, C8-05, C8-06, C8-07; DESIGN §11.4, §13.1-§13.3).
 *
 *   trip set [--json] [--user ~name] [--at <iso>] [--config-dir <dir>] <data dir>
 *            --collection <name> --key <json object> --field <name> (--value <json> | --unset)
 *
 * Appends one op to `~<user>/ops/<device>/<yyyy-mm>[.<n>].jsonl`. A preview fold (core's
 * `foldFiles`) of the overlay gives the field's value after pending ops (the op's `base`) and its
 * clock entry (which the op's HLC observes); then core's `foldOps` judges the op against that
 * preview at the real clock, and an op it would quarantine is refused with the fold's reason, one
 * it would rate `lost` with `lost`. The CLI checks nothing the fold already checks (C8-07,
 * C8-14). `device.json` is saved before the op is appended; a file-system error is reported as
 * `errors`, and a symlink under the overlay refuses the write (C8-14).
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  compareHlc,
  foldFiles,
  foldOps,
  hlcObserve,
  hlcTick,
  isUlid,
  locate,
  newerSchemaRefusal,
  nextUlid,
  parseHlc,
} from '@trip/core';
import type { ClockFile, Op, Refusal } from '@trip/core';
import {
  DEVICE_FILE,
  DeviceError,
  configDirFor,
  mintDevice,
  readDevice,
  writeDevice,
} from './device.js';
import type { DeviceState } from './device.js';
import { overlaySymlinks, textOf } from './apply-ops.js';
import { fieldRegistry } from './builtins.js';
import { readTree } from './files.js';
import { UsageError, dataDirTarget, parseAt, parseFlags } from './options.js';
import { dataset, pickUser } from './resolve.js';

export interface SetOptions {
  target: string;
  user: string | undefined;
  atMs: number;
  configDir: string;
  collection: string;
  key: Record<string, unknown>;
  field: string;
  /** The value to set, or `unset` for `--unset`. */
  change: { op: 'set'; value: unknown } | { op: 'unset' };
}

export type SetOutput =
  | { ok: true; op: Op; file: string; line: number }
  | { ok: false; denial: { code: string; message: string } }
  | { ok: false; refusal: Refusal }
  | { ok: false; errors: { file?: string; user?: string; message: string }[] };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonFlag(flag: string, text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UsageError('bad-option', `${flag} must be JSON, not ${text}`);
  }
}

export function parseSetOptions(args: readonly string[]): SetOptions {
  const parsed = parseFlags(args, {
    '--user': 'value',
    '--at': 'value',
    '--config-dir': 'value',
    '--collection': 'value',
    '--key': 'value',
    '--field': 'value',
    '--value': 'value',
    '--unset': 'bool',
  });
  const need = (flag: string): string => {
    const value = parsed.values.get(flag);
    if (value === undefined) throw new UsageError('bad-option', `set needs ${flag}`);
    return value;
  };
  const collection = need('--collection');
  const keyText = need('--key');
  const field = need('--field');
  const valueText = parsed.values.get('--value');
  const unset = parsed.flags.has('--unset');
  if ((valueText === undefined) === !unset) {
    throw new UsageError('bad-option', 'set needs exactly one of --value and --unset');
  }
  const key = parseJsonFlag('--key', keyText);
  if (!isObject(key))
    throw new UsageError('bad-option', `--key must be a JSON object, not ${keyText}`);
  const change: SetOptions['change'] =
    valueText === undefined
      ? { op: 'unset' }
      : { op: 'set', value: parseJsonFlag('--value', valueText) };
  const at = parsed.values.get('--at');
  return {
    target: dataDirTarget(parsed, 'set'),
    user: parsed.values.get('--user'),
    atMs: at === undefined ? Date.now() : parseAt(at),
    configDir: configDirFor(parsed.values.get('--config-dir')),
    collection,
    key,
    field,
    change,
  };
}

/** Appends roll to the next part at this size (DESIGN §11.4; C8-06). */
const PART_LIMIT = 512 * 1024;

/** An op file of `device`: `ops/<device>/<name>.jsonl`, not `relayed-*` (C7-07). */
function ownOpFile(path: string, device: string): boolean {
  const prefix = `ops/${device}/`;
  if (!path.startsWith(prefix) || !path.endsWith('.jsonl')) return false;
  const name = path.slice(prefix.length);
  return !name.includes('/') && !name.startsWith('relayed-');
}

/** The later of the device state's last id and HLC and the device's ops in its own files. */
function lastOf(
  state: DeviceState,
  texts: Record<string, string>,
): { lastId: string | null; lastHlc: string | null } {
  let { lastId, lastHlc } = state;
  for (const [path, text] of Object.entries(texts)) {
    if (!ownOpFile(path, state.device)) continue;
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      let op: unknown;
      try {
        op = JSON.parse(line) as unknown;
      } catch {
        continue;
      }
      if (!isObject(op) || op['dev'] !== state.device) continue;
      const { id, hlc } = op;
      if (typeof id === 'string' && isUlid(id) && (lastId === null || id > lastId)) lastId = id;
      if (typeof hlc === 'string' && parseHlc(hlc) !== null) {
        if (lastHlc === null || compareHlc(hlc, lastHlc) > 0) lastHlc = hlc;
      }
    }
  }
  return { lastId, lastHlc };
}

/** The value at an RFC 6901 pointer, or `undefined`. */
function valueAt(doc: unknown, pointer: string): unknown {
  let node = doc;
  for (const raw of pointer.split('/').slice(1)) {
    const part = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isObject(node) || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

/**
 * Where the op goes: the latest part of the HLC's UTC month, or the next part when the append
 * would take it to 512 KB or more (C8-06). `unterminated` when that file's last line has no `\n`.
 */
function placeOp(
  texts: Record<string, string>,
  device: string,
  month: string,
  bytes: number,
): { path: string; line: number } | 'unterminated' {
  const part = (n: number): string =>
    n === 0 ? `ops/${device}/${month}.jsonl` : `ops/${device}/${month}.${String(n)}.jsonl`;
  let latest = 0;
  const re = new RegExp(`^ops/${device}/${month}\\.([1-9]\\d*)\\.jsonl$`);
  for (const path of Object.keys(texts)) {
    const n = Number(re.exec(path)?.[1] ?? 0);
    if (n > latest) latest = n;
  }
  const text = texts[part(latest)];
  if (text === undefined) return { path: part(latest), line: 1 };
  if (text !== '' && !text.endsWith('\n')) return 'unterminated';
  const size = new TextEncoder().encode(text).length;
  if (size + bytes >= PART_LIMIT) return { path: part(latest + 1), line: 1 };
  return { path: part(latest), line: text.split('\n').length };
}

function denial(code: string, message: string): SetOutput {
  return { ok: false, denial: { code, message } };
}

/** Runs `trip set`: appends the op, or refuses it, writing nothing. */
export function setField(opts: SetOptions): SetOutput {
  const tree = readTree(opts.target);
  const data = dataset(tree.files);
  const refusal = data.manifest === undefined ? undefined : newerSchemaRefusal(data.manifest);
  if (refusal !== undefined) return { ok: false, refusal };
  // A symlink under the overlay: the preview would read the overlay without it and the append
  // could go through it, so nothing is written (C8-14, CR3; C3-09). Without --user every overlay
  // is checked before one is picked, a symlinked `~name` dir included (C8-15, CR2-2).
  const linked = overlaySymlinks(tree.symlinks, opts.user);
  if (linked.length > 0) return { ok: false, errors: linked };
  const user = pickUser(data, opts.user);
  if (user === undefined) {
    throw new UsageError(
      'bad-input',
      'set needs a ~<user> overlay in the data dir; none is present',
    );
  }
  let state: DeviceState;
  try {
    state = readDevice(opts.configDir) ?? mintDevice(opts.atMs);
  } catch (err) {
    if (!(err instanceof DeviceError)) throw err;
    return {
      ok: false,
      errors: [{ file: join(opts.configDir, 'device.json'), message: err.message }],
    };
  }

  const texts: Record<string, string> = {};
  for (const [path, value] of Object.entries(data.overlays.get(user) ?? {})) {
    texts[path] = textOf(value);
  }
  const registry = fieldRegistry();
  let preview;
  try {
    preview = foldFiles({ user, nowMs: opts.atMs, files: texts, registry });
  } catch (err) {
    return {
      ok: false,
      errors: [{ user, message: err instanceof Error ? err.message : String(err) }],
    };
  }

  const draft: Op = {
    v: 1,
    id: '',
    dev: state.device,
    actor: user,
    hlc: '',
    target: { collection: opts.collection, key: opts.key },
    field: opts.field,
    op: opts.change.op,
  };
  const where = locate(draft, registry);
  if ('reason' in where)
    return denial(where.reason, `the fold would hold this op: ${where.reason}`);

  // The preview's state: the tables after pending ops (C8-06).
  let table: unknown;
  if (Object.hasOwn(preview.files, where.file)) table = preview.files[where.file];
  else if (texts[where.file] !== undefined) {
    try {
      table = JSON.parse(texts[where.file] ?? '') as unknown;
    } catch (err) {
      const message = `${where.file} is not JSON: ${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, errors: [{ user, file: `${user}/${where.file}`, message }] };
    }
  }
  const clock = preview.files['state/clock.json'] as ClockFile;
  const field = `${where.file}#${where.pointer}`;
  const entry = Object.hasOwn(clock.fields, field) ? clock.fields[field] : undefined;
  const { lastId, lastHlc } = lastOf(state, texts);
  const hlc =
    entry === undefined
      ? hlcTick(lastHlc, opts.atMs, state.device)
      : hlcObserve(lastHlc, entry.hlc, opts.atMs, state.device);
  const base = valueAt(table, where.pointer);
  const op: Op = { ...draft, id: nextUlid(lastId, opts.atMs), hlc };
  if (opts.change.op === 'set') op.value = opts.change.value;
  if (base !== undefined) op.base = base;

  // Judged at the real clock, as CI's fold will be, not at --at: an HLC past the clock-skew bound
  // from now is held `clock-skew` (C8-14, CR2).
  const tables = table === undefined ? {} : { [where.file]: table };
  const { outcomes } = foldOps({ tables, clock }, [op], {
    user,
    nowMs: Date.now(),
    machineDevices: new Set(preview.machineDevices),
    registry,
  });
  const outcome = outcomes[0];
  if (outcome?.outcome === 'quarantined') {
    const reason = outcome.reason ?? 'invalid';
    return denial(reason, `the fold would hold this op: ${reason}`);
  }
  // An op not later than the field's entry can never apply (C8-14, CR2).
  if (outcome?.outcome === 'lost') {
    return denial(
      'lost',
      "the fold would rate this op lost: its HLC is not later than the field's last edit",
    );
  }

  const line = `${JSON.stringify(op)}\n`;
  const month = new Date(parseHlc(hlc)?.ms ?? opts.atMs).toISOString().slice(0, 7);
  const placed = placeOp(texts, state.device, month, new TextEncoder().encode(line).length);
  if (placed === 'unterminated') {
    return denial(
      'unterminated-op-file',
      `the device's op file for ${month} ends without a newline; look at it before appending`,
    );
  }
  // device.json first, so an op is never left under a device id nobody kept (C8-14, CR1).
  const deviceFile = join(opts.configDir, DEVICE_FILE);
  try {
    writeDevice(opts.configDir, { device: state.device, lastId: op.id, lastHlc: op.hlc });
  } catch (err) {
    return { ok: false, errors: [{ file: deviceFile, message: fsMessage(deviceFile, err) }] };
  }
  const file = `${user}/${placed.path}`;
  const full = join(opts.target, user, ...placed.path.split('/'));
  try {
    mkdirSync(dirname(full), { recursive: true });
    appendFileSync(full, line);
  } catch (err) {
    return { ok: false, errors: [{ user, file, message: fsMessage(file, err) }] };
  }
  return { ok: true, op, file, line: placed.line };
}

function fsMessage(file: string, err: unknown): string {
  return `${file} can't be written: ${err instanceof Error ? err.message : String(err)}`;
}

/** The output as human text. */
export function setText(out: SetOutput): string {
  if (out.ok)
    return `wrote ${out.op.op} ${out.op.field ?? ''} to ${out.file}:${String(out.line)}\n`;
  if ('denial' in out) return `refused (${out.denial.code}): ${out.denial.message}\n`;
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  return `${['errors:', ...out.errors.map((e) => `  ${e.message}`)].join('\n')}\n`;
}
