/**
 * `trip import` (plan v0.1 C9; residue C9-01..C9-04; DESIGN §13.3, §21 "An importer seam";
 * `design:D194`).
 *
 *   trip import [--json] [--dry-run] [--user ~name] [--at <iso>] [--input <path>]...
 *               <adapter module> <data dir>
 *
 * Runs the adapter (an ES module whose default export maps `{inputs, user}` to `{files, ops}`,
 * C9-02), then computes everything in memory before writing anything (C9-03): each file path is
 * checked (core's `importPathProblem`), compared with the data dir (same bytes: unchanged;
 * different bytes: a conflict), and the ops are stamped under a freshly minted importer device
 * (core's `stampImportOps`, `importOpFiles`; C9-04) and folded with core's `foldFiles` over the
 * overlay as it would be after the write. An op the fold would quarantine refuses the import with
 * the fold's reason; one it skips (the field already set) is counted. A path to be written that is
 * an existing directory, or whose parent chain meets a file, is refused before any write; a write
 * that still fails removes what the run had written. The device is never saved to
 * the CLI's `device.json`. Records are not validated: `trip validate` runs after (the plan's
 * command).
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkImportResult,
  foldFiles,
  importOpFiles,
  importPathProblem,
  newerSchemaRefusal,
  stampImportOps,
} from '@trip/core';
import type { ImportInput, QuarantineFile, Refusal } from '@trip/core';
import { textOf } from './apply-ops.js';
import { fieldRegistry } from './builtins.js';
import { mintDevice } from './device.js';
import { readTree } from './files.js';
import { UsageError, dataDirTarget, parseAt, parseFlags } from './options.js';
import { dataset } from './resolve.js';

export interface ImportOptions {
  adapter: string;
  target: string;
  dryRun: boolean;
  user: string | undefined;
  atMs: number;
  /** `--input` paths, in command-line order. */
  inputs: string[];
}

export type ImportOutput =
  | {
      ok: true;
      write: boolean;
      user: string;
      created: string[];
      unchanged: string[];
      device?: string;
      ops?: { files: string[]; count: number; skipped: number };
    }
  | { ok: false; refusal: Refusal }
  | { ok: false; conflicts: string[] }
  | { ok: false; denials: { index: number; code: string; message: string }[] }
  | { ok: false; errors: { file?: string; message: string }[] };

/** An overlay directory's name (`~` and a lower-case name), as core's path check reads it. */
const OVERLAY_RE = /^~[a-z0-9][a-z0-9-]*$/;

export function parseImportOptions(args: readonly string[]): ImportOptions {
  const parsed = parseFlags(args, {
    '--dry-run': 'bool',
    '--user': 'value',
    '--at': 'value',
    '--input': 'list',
  });
  const [adapter, target, extra] = parsed.positionals;
  if (extra !== undefined) throw new UsageError('bad-option', `unexpected argument ${extra}`);
  if (adapter === undefined || target === undefined) {
    throw new UsageError('missing-target', 'import needs an adapter module and a data dir');
  }
  const user = parsed.values.get('--user');
  if (user !== undefined && !OVERLAY_RE.test(user)) {
    throw new UsageError('bad-option', `--user must be ~<name>, not ${user}`);
  }
  const at = parsed.values.get('--at');
  return {
    adapter,
    target: dataDirTarget({ ...parsed, positionals: [target] }, 'import'),
    dryRun: parsed.flags.has('--dry-run'),
    user,
    atMs: at === undefined ? Date.now() : parseAt(at),
    inputs: parsed.lists.get('--input') ?? [],
  };
}

/** Each `--input` as `{path, text}`; a path that isn't a readable file is a usage error. */
function readInputs(paths: readonly string[]): ImportInput[] {
  return paths.map((path) => {
    try {
      if (!statSync(path).isFile()) throw new Error('not a file');
      return { path, text: readFileSync(path, 'utf8') };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new UsageError('bad-input', `--input ${path} is not a readable file: ${why}`);
    }
  });
}

/** The adapter module's default export; a module it can't load or use is a usage error. */
async function loadAdapter(path: string): Promise<(ctx: unknown) => unknown> {
  const full = resolve(path);
  if (!existsSync(full)) throw new UsageError('bad-input', `adapter ${path} does not exist`);
  let mod: unknown;
  try {
    mod = await import(pathToFileURL(full).href);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new UsageError('bad-input', `adapter ${path} can't be loaded: ${why}`);
  }
  const fn = (mod as { default?: unknown }).default;
  if (typeof fn !== 'function') {
    throw new UsageError('bad-input', `adapter ${path} has no default export function`);
  }
  return fn as (ctx: unknown) => unknown;
}

/** How a file's value is written (C9-02): a string verbatim, JSON pretty-printed with a newline. */
const bytesOf = (value: unknown): string =>
  typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The data paths under which a symlink could take a write elsewhere (C8-14 CR3). */
const isDataPath = (path: string): boolean => {
  const top = path.split('/')[0] ?? '';
  return top === 'travel.json' || top === 'catalog' || top.startsWith('~');
};

/** The manifest the adapter returns, parsed when it is text; `undefined` when unreadable. */
function manifestOf(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The paths among `paths` (data-dir relative, all to be created) that can't be written as files:
 * one that is an existing directory, or one whose parent chain meets a file, existing or another
 * of `paths` (C9-03; C9 CR3). Sorted by path; the deeper path of a pair is the one named.
 */
function collisionErrors(
  target: string,
  paths: readonly string[],
): { file: string; message: string }[] {
  const writing = new Set(paths);
  const errors: { file: string; message: string }[] = [];
  const problem = (file: string): string | undefined => {
    // The parent chain first, so each lstat below runs under existing directories only.
    const segments = file.split('/');
    let missing = false;
    for (let i = 1; i < segments.length; i++) {
      const parent = segments.slice(0, i).join('/');
      if (writing.has(parent)) {
        return `${file} can't be written: ${parent} is also a file this import writes`;
      }
      if (missing) continue;
      const stat = lstatSync(join(target, ...segments.slice(0, i)), { throwIfNoEntry: false });
      if (stat === undefined) missing = true;
      else if (!stat.isDirectory())
        return `${file} can't be written: ${parent} is an existing file`;
    }
    if (missing) return undefined;
    const here = lstatSync(join(target, ...segments), { throwIfNoEntry: false });
    if (here?.isDirectory() === true) {
      return `${file} is an existing directory, so it can't be written as a file`;
    }
    return here === undefined ? undefined : `${file} already exists`;
  };
  for (const file of [...paths].sort(byString)) {
    const message = problem(file);
    if (message !== undefined) errors.push({ file, message });
  }
  return errors;
}

/** Best effort: removes the files and directories a failed write had made (C9-03). */
function rollBack(written: readonly string[], madeDirs: readonly string[]): void {
  for (const path of [...written, ...madeDirs].reverse()) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      // Best effort: what can't be removed stays; the error already names the failed write.
    }
  }
}

/** Runs `trip import`: writes the adapter's files and ops, or refuses, writing nothing. */
export async function importData(opts: ImportOptions): Promise<ImportOutput> {
  const tree = readTree(opts.target);
  const data = dataset(tree.files);
  const refusal = data.manifest === undefined ? undefined : newerSchemaRefusal(data.manifest);
  if (refusal !== undefined) return { ok: false, refusal };
  // A symlink where the import may write could take the write out of the data dir (C8-14 CR3).
  const linked = tree.symlinks.filter(isDataPath).sort(byString);
  if (linked.length > 0) {
    return {
      ok: false,
      errors: linked.map((file) => ({
        file,
        message: `${file} is a symlink; symlinks in a data dir are not followed, so nothing is imported`,
      })),
    };
  }
  // C9-01: --user, else the only overlay in the data dir, decided before the adapter runs.
  const present = [...data.overlays.keys()].sort(byString);
  let user = opts.user;
  if (user === undefined) {
    if (present.length !== 1) {
      const have = present.length === 0 ? 'none' : present.join(', ');
      throw new UsageError(
        'bad-input',
        `import needs one ~<user> overlay to import for; pick one with --user (present: ${have})`,
      );
    }
    user = present[0] ?? '';
  }
  const inputs = readInputs(opts.inputs);
  const adapter = await loadAdapter(opts.adapter);

  let returned: unknown;
  try {
    returned = await adapter({ inputs, user });
  } catch (err) {
    const message = `the adapter failed: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, errors: [{ message }] };
  }
  const checked = checkImportResult(returned);
  if (!checked.ok) return { ok: false, errors: [{ message: checked.message }] };
  const { files, ops: intents } = checked.result;
  const paths = Object.keys(files).sort(byString);

  const errors: { file: string; message: string }[] = [];
  for (const file of paths) {
    const message = importPathProblem(file);
    if (message !== undefined) errors.push({ file, message });
  }
  if (errors.length > 0) return { ok: false, errors };
  if (opts.user === undefined) {
    const others = [...new Set(paths.map((p) => p.split('/')[0] ?? ''))].filter(
      (top) => top.startsWith('~') && top !== user,
    );
    if (others.length > 0) {
      throw new UsageError(
        'bad-input',
        `the adapter writes to ${[user, ...others].join(', ')}; pick the ops' user with --user`,
      );
    }
  }
  if (Object.hasOwn(files, 'travel.json')) {
    const manifest = manifestOf(files['travel.json']);
    const newer = manifest === undefined ? undefined : newerSchemaRefusal(manifest);
    if (newer !== undefined) return { ok: false, refusal: newer };
  }

  // C9-03: same bytes are unchanged, different bytes a conflict; nothing is ever overwritten.
  const created: string[] = [];
  const unchanged: string[] = [];
  const conflicts: string[] = [];
  for (const path of paths) {
    const existing = tree.files[path];
    if (existing === undefined) created.push(path);
    else if (Buffer.from(existing).equals(Buffer.from(bytesOf(files[path]), 'utf8'))) {
      unchanged.push(path);
    } else conflicts.push(path);
  }
  if (conflicts.length > 0) return { ok: false, conflicts };

  // C9-04: a new importer device every run, never saved; its ops folded in memory (C9-03).
  let ops: { device: string; files: Record<string, string>; skipped: number } | undefined;
  if (intents.length > 0) {
    const { device } = mintDevice(opts.atMs);
    if (existsSync(join(opts.target, user, 'ops', device))) {
      return { ok: false, errors: [{ message: `the minted device ${device} already has ops` }] };
    }
    const stamped = stampImportOps(intents, { dev: device, actor: user, atMs: opts.atMs });
    const opFiles: Record<string, string> = {};
    const lineIndex = new Map<string, number>();
    let index = 0;
    for (const f of importOpFiles(stamped)) {
      const path = `ops/${device}/${f.name}`;
      opFiles[path] = `${f.lines.join('\n')}\n`;
      f.lines.forEach((_, i) => lineIndex.set(`${path}:${String(i + 1)}`, index++));
    }
    // The overlay as it would be after the write, as `apply-ops` builds the fold's input.
    const overlay: Record<string, string> = {};
    for (const [path, value] of Object.entries(data.overlays.get(user) ?? {})) {
      overlay[path] = textOf(value);
    }
    for (const path of paths) {
      if (path.startsWith(`${user}/`)) overlay[path.slice(user.length + 1)] = bytesOf(files[path]);
    }
    Object.assign(overlay, opFiles);
    let folded;
    try {
      // Judged at --at, the import's clock, so ops stamped then are never held clock-skew.
      folded = foldFiles({ user, nowMs: opts.atMs, files: overlay, registry: fieldRegistry() });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const named = /^fold: (.+) is not JSON$/.exec(message)?.[1];
      return {
        ok: false,
        errors: [{ ...(named === undefined ? {} : { file: `${user}/${named}` }), message }],
      };
    }
    const quarantine = folded.files['state/quarantine.json'] as QuarantineFile;
    const denials: { index: number; code: string; message: string }[] = [];
    const deny = (i: number, code: string): void => {
      denials.push({ index: i, code, message: `the fold would hold ops[${String(i)}]: ${code}` });
    };
    stamped.forEach((op, i) => {
      const held = quarantine.ops[op.id];
      if (held !== undefined) deny(i, held.reason);
    });
    for (const [key, held] of Object.entries(quarantine.lines)) {
      const i = lineIndex.get(key);
      if (i !== undefined) deny(i, held.reason);
    }
    if (denials.length > 0) {
      return { ok: false, denials: denials.sort((a, b) => a.index - b.index) };
    }
    const skipped = folded.diagnostics.skipped.ops.filter((s) => Object.hasOwn(opFiles, s.file));
    ops = { device, files: opFiles, skipped: skipped.length };
  }

  const writes: [string, string, 'w' | 'wx'][] = created.map((p) => [p, bytesOf(files[p]), 'w']);
  for (const [path, text] of Object.entries(ops?.files ?? {})) {
    writes.push([`${user}/${path}`, text, 'wx']);
  }
  // C9-03 (C9 CR3): a file and a directory at one path fail at the write, so they are refused here.
  const collisions = collisionErrors(
    opts.target,
    writes.map(([path]) => path),
  );
  if (collisions.length > 0) return { ok: false, errors: collisions };

  if (!opts.dryRun) {
    const written: string[] = [];
    const madeDirs: string[] = [];
    for (const [path, text, flag] of writes) {
      const full = join(opts.target, ...path.split('/'));
      try {
        const made = mkdirSync(dirname(full), { recursive: true });
        if (made !== undefined) madeDirs.push(made);
        // A created path didn't exist, so even a partial write of it is this run's to remove.
        if (flag === 'w') written.push(full);
        writeFileSync(full, text, { flag });
        if (flag === 'wx') written.push(full);
      } catch (err) {
        rollBack(written, madeDirs);
        const message = `${path} can't be written: ${err instanceof Error ? err.message : String(err)}`;
        return { ok: false, errors: [{ file: path, message }] };
      }
    }
  }
  const out: ImportOutput = { ok: true, write: !opts.dryRun, user, created, unchanged };
  if (ops !== undefined) {
    out.device = ops.device;
    out.ops = {
      files: Object.keys(ops.files).map((p) => `${user}/${p}`),
      count: intents.length,
      skipped: ops.skipped,
    };
  }
  return out;
}

/** The output as human text. */
export function importText(out: ImportOutput): string {
  if (out.ok) {
    const lines = [
      `${out.write ? 'imported' : 'dry run'} for ${out.user}: ${String(out.created.length)} file(s) created, ${String(out.unchanged.length)} unchanged`,
    ];
    for (const path of out.created) lines.push(`  ${path}`);
    if (out.ops !== undefined) {
      lines.push(
        `  ${String(out.ops.count)} op(s), ${String(out.ops.skipped)} skipped, device ${String(out.device)}`,
      );
      for (const path of out.ops.files) lines.push(`    ${path}`);
    }
    return `${lines.join('\n')}\n`;
  }
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  if ('conflicts' in out) {
    return `${['refused: these files exist with other bytes:', ...out.conflicts.map((p) => `  ${p}`)].join('\n')}\n`;
  }
  if ('denials' in out) {
    return `${['refused:', ...out.denials.map((d) => `  ${d.message}`)].join('\n')}\n`;
  }
  return `${['errors:', ...out.errors.map((e) => `  ${e.message}`)].join('\n')}\n`;
}
