/**
 * `trip settings` (plan v0.1 C13, deviation D-12; DESIGN §15.5; design:D155, design:D156;
 * spec-gate digest `.ai/c13-spec.md` S6, GAP-S1, GAP-S3, GAP-S6).
 *
 *   trip settings list  [--json] [--user ~name] [--trip <id>] <data dir>
 *   trip settings get   [--json] [--user ~name] [--trip <id>] <key> <data dir>
 *   trip settings set   [--json] [--user ~name] [--at <iso>] [--config-dir <dir>]
 *                       [--level user|catalog|trip|device] <key> <json value> <data dir>
 *   trip settings reset [--json] [--user ~name] [--at <iso>] [--config-dir <dir>]
 *                       [--level user|catalog|trip|device] <key> <data dir>
 *   trip settings diff  [--json] [--user ~name] [--trip <id>] <data dir>
 *
 * Reading builds core's layer stack over the built-in fragments, `catalog/settings/*.json`,
 * `~<user>/settings/*.json` and, with `--trip`, the trip record's `settings` block and `profiles`
 * list (profiles from the built-in, catalog and user `profiles`). Writing (`set`/`reset`) at the
 * user level appends one `set`/`unset` op through `trip set`'s path (GAP-S1: `target {collection:
 * "settings", key: {file: "user"}}`, `field: <key>`); catalog and trip are authored files and are refused with a pointer
 * to the file (GAP-S3); `device` is refused (§15.5: the CLI "reaches every level except
 * `device`"). Nothing is written on any refusal.
 */
import {
  PROFILES_KEY,
  buildSettingsStack,
  resolveSetting,
  validateSettingsChange,
  withParamSettings,
} from '@trip/core';
import type {
  LoadOk,
  ProfileRecord,
  ResolvedSetting,
  SettingsRegistry,
  SettingsStack,
  SettingsStackInput,
  SettingsWarning,
} from '@trip/core';
import { builtins } from './builtins.js';
import { configDirFor } from './device.js';
import { readTree } from './files.js';
import { UsageError, dataDirTarget, parseAt, parseFlags } from './options.js';
import type { Parsed } from './options.js';
import { dataset, loadDataset, pickUser } from './resolve.js';
import type { Dataset } from './resolve.js';
import { setField, setText } from './set.js';
import type { SetOutput } from './set.js';

export const SUBCOMMANDS = ['list', 'get', 'set', 'reset', 'diff'] as const;
type Sub = (typeof SUBCOMMANDS)[number];

const WRITE_LEVELS = ['user', 'catalog', 'trip', 'device'] as const;
type WriteLevel = (typeof WRITE_LEVELS)[number];

/** The file a user-level settings op folds into (`~<user>/settings/user.json`; GAP-S1). */
const USER_FILE = 'user';

interface ReadOptions {
  target: string;
  user: string | undefined;
  trip: string | undefined;
}

interface WriteOptions {
  sub: 'set' | 'reset';
  target: string;
  user: string | undefined;
  atMs: number;
  configDir: string;
  level: WriteLevel;
  key: string;
  /** `set`'s value; absent for `reset`. */
  value?: unknown;
}

export type SettingsOptions =
  | ({ sub: 'list' | 'diff' } & ReadOptions)
  | ({ sub: 'get'; key: string } & ReadOptions)
  | WriteOptions;

const isWrite = (opts: SettingsOptions): opts is WriteOptions =>
  opts.sub === 'set' || opts.sub === 'reset';

const subMessage = `settings needs a subcommand: ${SUBCOMMANDS.join(', ')}`;

/** The positionals before the data dir, which `dataDirTarget` checks. */
function split(parsed: Parsed, sub: Sub, count: number): { args: string[]; target: string } {
  const args = parsed.positionals.slice(0, count);
  if (args.length < count) {
    const what = sub === 'set' ? '<key> <json value>' : '<key>';
    throw new UsageError('bad-option', `settings ${sub} needs ${what} and a data dir`);
  }
  const rest = { ...parsed, positionals: parsed.positionals.slice(count) };
  return { args, target: dataDirTarget(rest, `settings ${sub}`) };
}

export function parseSettingsOptions(args: readonly string[]): SettingsOptions {
  const withoutJson = args.filter((a) => a !== '--json');
  const sub = withoutJson[0];
  if (sub === undefined || !(SUBCOMMANDS as readonly string[]).includes(sub)) {
    throw new UsageError(
      'bad-option',
      sub === undefined ? subMessage : `${subMessage}; not ${sub}`,
    );
  }
  const rest = withoutJson.slice(1);
  if (sub === 'list' || sub === 'get' || sub === 'diff') {
    const parsed = parseFlags(rest, { '--user': 'value', '--trip': 'value' });
    const { args: got, target } = split(parsed, sub, sub === 'get' ? 1 : 0);
    const read = { target, user: parsed.values.get('--user'), trip: parsed.values.get('--trip') };
    return sub === 'get' ? { sub, key: got[0] ?? '', ...read } : { sub, ...read };
  }
  const parsed = parseFlags(rest, {
    '--user': 'value',
    '--at': 'value',
    '--config-dir': 'value',
    '--level': 'value',
  });
  const levelText = parsed.values.get('--level') ?? 'user';
  if (!(WRITE_LEVELS as readonly string[]).includes(levelText)) {
    throw new UsageError(
      'bad-option',
      `--level must be one of ${WRITE_LEVELS.join(', ')}, not ${levelText}`,
    );
  }
  const { args: got, target } = split(parsed, sub as Sub, sub === 'set' ? 2 : 1);
  const at = parsed.values.get('--at');
  const out: SettingsOptions = {
    sub: sub as 'set' | 'reset',
    target,
    user: parsed.values.get('--user'),
    atMs: at === undefined ? Date.now() : parseAt(at),
    configDir: configDirFor(parsed.values.get('--config-dir')),
    level: levelText as WriteLevel,
    key: got[0] ?? '',
  };
  if (sub === 'set') {
    const text = got[1] ?? '';
    try {
      out.value = JSON.parse(text) as unknown;
    } catch {
      throw new UsageError('bad-option', `the value must be JSON, not ${text}`);
    }
  }
  return out;
}

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decoder = new TextDecoder();

/** A data-dir file as JSON, or a usage error naming it. */
function json(path: string, value: unknown): unknown {
  if (!(value instanceof Uint8Array)) return value;
  try {
    return JSON.parse(decoder.decode(value)) as unknown;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new UsageError('bad-input', `${path} is not JSON: ${why}`);
  }
}

/** Every `<dir>/*.json` object in `files` (sorted), merged in order, `$schema` dropped. */
function mergedDir(files: Obj, dir: string, prefix: string): Obj {
  const out: Obj = {};
  for (const path of Object.keys(files).sort()) {
    const rest = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : undefined;
    if (rest === undefined || rest.includes('/') || !rest.endsWith('.json')) continue;
    const doc = json(`${prefix}${path}`, files[path]);
    if (!isObject(doc)) continue;
    for (const [key, value] of Object.entries(doc)) if (key !== '$schema') out[key] = value;
  }
  return out;
}

/**
 * The trip level of trip `id`, from the user's trips then the catalog's (GAP-S6): its `settings`
 * block, and its `profiles` list as the trip's `ui.profiles` selection, after any the block names
 * (DESIGN §15.5 "Storage per level"; design:D158).
 */
function tripSettings(data: Dataset, user: string | undefined, id: string): Obj {
  const homes: [Obj, string][] = [];
  if (user !== undefined) homes.push([data.overlays.get(user) ?? {}, `${user}/`]);
  homes.push([data.catalog, 'catalog/']);
  for (const [files, prefix] of homes) {
    const trips = mergedDir(files, 'trips', prefix);
    const record = trips[id];
    if (!isObject(record)) continue;
    return tripLevel(record);
  }
  throw new UsageError('bad-input', `--trip ${id}: no such trip`);
}

/**
 * A trip record's trip level: its `settings` block, and its `profiles` list as the trip's
 * `ui.profiles` selection, after any the block names (DESIGN §15.5 "Storage per level").
 */
export function tripLevel(record: Obj): Obj {
  const level: Obj = isObject(record['settings']) ? { ...record['settings'] } : {};
  const profiles: unknown = record['profiles'];
  if (Array.isArray(profiles) && profiles.length > 0) {
    const named: unknown = level[PROFILES_KEY];
    level[PROFILES_KEY] = [
      ...(Array.isArray(named) ? (named as unknown[]) : []),
      ...(profiles as unknown[]),
    ];
  }
  return level;
}

/**
 * The stack input of a dataset under `user`: the catalog and user `settings/*.json` levels and the
 * built-in, catalog and user `profiles` (the read subcommands' and `trip validate`'s).
 */
export function datasetStackInput(
  data: Dataset,
  user: string | undefined,
  registry: SettingsRegistry,
): SettingsStackInput & { levels: Partial<Record<'catalog' | 'user' | 'trip', Obj>> } {
  const userFiles = user === undefined ? {} : (data.overlays.get(user) ?? {});
  const profiles = (files: Obj, prefix: string): Record<string, ProfileRecord> =>
    mergedDir(files, 'profiles', prefix) as Record<string, ProfileRecord>;
  return {
    registry,
    levels: {
      catalog: mergedDir(data.catalog, 'settings', 'catalog/'),
      user: mergedDir(userFiles, 'settings', `${user ?? ''}/`),
    },
    profiles: {
      'built-in': builtins().defaults('profiles') as Record<string, ProfileRecord>,
      catalog: profiles(data.catalog, 'catalog/'),
      user: profiles(userFiles, `${user ?? ''}/`),
    },
  };
}

/**
 * The data-dir file each catalog or user record id of the collection in `dir` (`profiles`,
 * `trips`) is read from (the user's copy wins).
 */
export function profileFiles(
  data: Dataset,
  user: string | undefined,
  dir = 'profiles',
): Map<string, string> {
  const out = new Map<string, string>();
  const homes: [Obj, string][] = [[data.catalog, 'catalog/']];
  if (user !== undefined) homes.push([data.overlays.get(user) ?? {}, `${user}/`]);
  for (const [files, prefix] of homes) {
    for (const path of Object.keys(files).sort()) {
      const rest = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : undefined;
      if (rest === undefined || rest.includes('/') || !rest.endsWith('.json')) continue;
      const doc = json(`${prefix}${path}`, files[path]);
      if (!isObject(doc)) continue;
      for (const id of Object.keys(doc)) if (id !== '$schema') out.set(id, `${prefix}${path}`);
    }
  }
  return out;
}

/** The registry of a loaded dataset: the built-ins plus its Views' and scorers' params (D159). */
export function paramRegistry(load: LoadOk): SettingsRegistry {
  return withParamSettings(builtins().settings, {
    view: load.collections['views'] ?? {},
    scorer: load.collections['scorers'] ?? {},
  });
}

/**
 * The registry `trip settings` checks and resolves against, the one `trip validate` uses: the
 * dataset under `user` loaded, its params added; the built-ins alone if it doesn't load (C23b
 * review F3).
 */
async function datasetRegistry(data: Dataset, user: string | undefined): Promise<SettingsRegistry> {
  const load = await loadDataset(data, user);
  return load.ok ? paramRegistry(load) : builtins().settings;
}

/** The layer stack the read subcommands resolve against. */
function stackFor(
  opts: ReadOptions,
  data: Dataset,
  user: string | undefined,
  registry: SettingsRegistry,
): SettingsStack {
  const input = datasetStackInput(data, user, registry);
  if (opts.trip !== undefined) input.levels.trip = tripSettings(data, user, opts.trip);
  return buildSettingsStack(input);
}

type Problem = { code: string; key: string; message: string };

export type SettingsOutput =
  | ({ ok: true; sub: 'get' } & ResolvedSetting)
  | { ok: true; sub: 'list'; settings: ResolvedSetting[]; warnings: SettingsWarning[] }
  | {
      ok: true;
      sub: 'diff';
      changes: (ResolvedSetting & { default: unknown })[];
      warnings: SettingsWarning[];
    }
  | ({ sub: 'set' | 'reset' } & SetOutput)
  | { ok: false; problems: Problem[] }
  | { ok: false; denial: { code: string; message: string } };

const unknownKey = (key: string): Problem => ({
  code: 'unknown-key',
  key,
  message: `${key} is not a registered setting`,
});

function denial(code: string, message: string): SettingsOutput {
  return { ok: false, denial: { code, message } };
}

/** Refuses the levels the CLI does not write (GAP-S3, §15.5). */
function levelDenial(level: WriteLevel, user: string | undefined): SettingsOutput | undefined {
  if (level === 'catalog') {
    return denial(
      'authored-level',
      'the catalog level is authored: edit a file under catalog/settings/ directly',
    );
  }
  if (level === 'trip') {
    return denial(
      'authored-level',
      `the trip level is authored: edit the settings block of the trip's file (${user ?? '~<user>'}/trips/<id>.json) directly`,
    );
  }
  if (level === 'device') {
    return denial(
      'device-level',
      'device-level settings live only on a device; trip settings does not reach them',
    );
  }
  return undefined;
}

/** Runs `trip settings`. */
export async function settingsCommand(opts: SettingsOptions): Promise<SettingsOutput> {
  if (isWrite(opts)) {
    const refused = levelDenial(opts.level, opts.user);
    if (refused !== undefined) return refused;
  }
  const data = dataset(readTree(opts.target).files);
  const user = pickUser(data, opts.user);
  const registry = await datasetRegistry(data, user);
  if (isWrite(opts)) {
    const decl = registry.get(opts.key);
    if (decl === undefined) return { ok: false, problems: [unknownKey(opts.key)] };
    // reset checks only the key and level: the default stands in for the value. A setting with
    // no default (calendar.home_tz; design:D164) has no value to check, so only its level is.
    const value = opts.sub === 'set' ? opts.value : decl.default;
    const valueChecked = opts.sub === 'set' || decl.default !== undefined;
    const problems = validateSettingsChange(registry, 'user', { [opts.key]: value }).filter(
      (p) => valueChecked || p.code === 'unknown-key' || p.code === 'level-not-allowed',
    );
    if (problems.length > 0) return { ok: false, problems };
    const out = setField({
      target: opts.target,
      user: opts.user,
      atMs: opts.atMs,
      configDir: opts.configDir,
      collection: 'settings',
      key: { file: USER_FILE },
      field: opts.key,
      change: opts.sub === 'set' ? { op: 'set', value: opts.value } : { op: 'unset' },
    });
    return { sub: opts.sub, ...out };
  }
  const stack = stackFor(opts, data, user, registry);
  if (opts.sub === 'get') {
    const resolved = resolveSetting(stack, opts.key);
    if (resolved === undefined) return { ok: false, problems: [unknownKey(opts.key)] };
    return { ok: true, sub: 'get', ...resolved };
  }
  const all = registry
    .keys()
    .map((key) => resolveSetting(stack, key))
    .filter((r): r is ResolvedSetting => r !== undefined);
  if (opts.sub === 'list') {
    return { ok: true, sub: 'list', settings: all, warnings: stack.warnings };
  }
  const changes = all
    .filter((r) => r.layer !== 'built-in')
    .map((r) => ({ ...r, default: structuredClone(registry.get(r.key)?.default) }));
  return { ok: true, sub: 'diff', changes, warnings: stack.warnings };
}

const show = (value: unknown): string => JSON.stringify(value);

/** The output as human text. */
export function settingsText(out: SettingsOutput): string {
  if ('problems' in out) {
    return `${['refused:', ...out.problems.map((p) => `  ${p.key}: ${p.message}`)].join('\n')}\n`;
  }
  if ('sub' in out && (out.sub === 'set' || out.sub === 'reset')) return setText(out);
  if ('denial' in out) return `refused (${out.denial.code}): ${out.denial.message}\n`;
  if (!('sub' in out) || !out.ok) return '';
  if (out.sub === 'get') return `${out.key} = ${show(out.value)} (${out.layer})\n`;
  const rows: string[] = [];
  const warnings: SettingsWarning[] = [];
  if (out.sub === 'list') {
    for (const s of out.settings) rows.push(`${s.key} = ${show(s.value)} (${s.layer})`);
    warnings.push(...out.warnings);
  } else if (out.sub === 'diff') {
    for (const c of out.changes) {
      rows.push(`${c.key} = ${show(c.value)} (${c.layer}; default ${show(c.default)})`);
    }
    if (rows.length === 0) rows.push('no changes from the built-in defaults');
    warnings.push(...out.warnings);
  }
  return `${[...rows, ...warnings.map((w) => `warning: ${w.message}`)].join('\n')}\n`;
}
