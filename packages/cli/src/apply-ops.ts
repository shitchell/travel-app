/**
 * `trip apply-ops` (plan v0.1 C8; residue C8-01, C8-02, C8-03; DESIGN §11.4, §13.1-§13.3).
 *
 *   trip apply-ops [--json] [--dry-run | --write] [--user ~name] [--at <iso>] <data dir>
 *
 * Folds each `~<name>/` overlay (or only `--user`'s) with core's `foldFiles` at `--at`, every
 * overlay before anything is written, with the settings fields beside `EDITABLE_FIELDS` (C13). A dry run (the default) prints the files the fold would
 * change; `--write` writes exactly those. It never runs git and never validates (CI does both).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { foldFiles, newerSchemaRefusal } from '@trip/core';
import type { FoldDiagnostics, Refusal } from '@trip/core';
import { fieldRegistry } from './builtins.js';
import { readTree } from './files.js';
import { UsageError, dataDirTarget, parseAt, parseFlags } from './options.js';
import { dataset } from './resolve.js';

export interface ApplyOpsOptions {
  target: string;
  write: boolean;
  user: string | undefined;
  atMs: number;
}

export interface UserFold {
  changed: string[];
  files: Record<string, unknown>;
  diagnostics: FoldDiagnostics;
  foldedThrough: Record<string, string>;
  machineDevices: string[];
}

export type ApplyOpsOutput =
  | { ok: true; write: boolean; at: string; users: Record<string, UserFold> }
  | { ok: false; refusal: Refusal }
  | { ok: false; errors: { user: string; file?: string; message: string }[] };

export function parseApplyOpsOptions(args: readonly string[]): ApplyOpsOptions {
  const parsed = parseFlags(args, {
    '--dry-run': 'bool',
    '--write': 'bool',
    '--user': 'value',
    '--at': 'value',
  });
  if (parsed.flags.has('--dry-run') && parsed.flags.has('--write')) {
    throw new UsageError('bad-option', "--dry-run and --write can't be used together");
  }
  const at = parsed.values.get('--at');
  return {
    target: dataDirTarget(parsed, 'apply-ops'),
    write: parsed.flags.has('--write'),
    user: parsed.values.get('--user'),
    atMs: at === undefined ? Date.now() : parseAt(at),
  };
}

const decoder = new TextDecoder();

/** A file's text whether the tree held bytes or a parsed value. */
export function textOf(value: unknown): string {
  if (value instanceof Uint8Array) return decoder.decode(value);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** The bytes a folded file is written as (C8-02). */
export const fileBytes = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;

/** The file's text on disk, or `undefined` when there is none. */
function onDisk(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * The symlinks (data-dir paths, from `readTree`) under an overlay: `user`'s, or every `~<name>`'s
 * when `user` is undefined, the overlay directory itself included (C8-14, CR3).
 */
export function overlaySymlinks(
  symlinks: readonly string[],
  user: string | undefined,
): { user: string; file: string; message: string }[] {
  const out: { user: string; file: string; message: string }[] = [];
  for (const link of symlinks) {
    const top = link.split('/')[0] ?? '';
    if (!top.startsWith('~') || (user !== undefined && top !== user)) continue;
    out.push({
      user: top,
      file: link,
      message: `${link} is a symlink; symlinks in a data dir are not followed, so ${top} is not folded or written`,
    });
  }
  return out;
}

/** Runs the fold; with `write`, writes the changed files once every overlay has folded. */
export function applyOps(opts: ApplyOpsOptions): ApplyOpsOutput {
  const tree = readTree(opts.target);
  const data = dataset(tree.files);
  const refusal = data.manifest === undefined ? undefined : newerSchemaRefusal(data.manifest);
  if (refusal !== undefined) return { ok: false, refusal };
  // A symlink under an overlay being folded: the fold would read the overlay without it and the
  // write would go through it, so nothing is folded or written (C8-14, CR3; C3-09).
  const linked = overlaySymlinks(tree.symlinks, opts.user);
  if (linked.length > 0) return { ok: false, errors: linked };
  const names = [...data.overlays.keys()].sort();
  if (opts.user !== undefined && !data.overlays.has(opts.user)) {
    const have = names.length === 0 ? 'none' : names.join(', ');
    throw new UsageError('bad-input', `--user ${opts.user}: no such overlay (present: ${have})`);
  }
  const users = opts.user === undefined ? names : [opts.user];

  const registry = fieldRegistry();
  const out: Record<string, UserFold> = {};
  const errors: { user: string; file?: string; message: string }[] = [];
  for (const user of users) {
    const files: Record<string, string> = {};
    for (const [path, value] of Object.entries(data.overlays.get(user) ?? {})) {
      files[path] = textOf(value);
    }
    let result;
    try {
      result = foldFiles({ user, nowMs: opts.atMs, files, registry });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const named = /^fold: (.+) is not JSON$/.exec(message)?.[1];
      errors.push({ user, ...(named === undefined ? {} : { file: `${user}/${named}` }), message });
      continue;
    }
    const changed: string[] = [];
    const shown: Record<string, unknown> = {};
    for (const [path, doc] of Object.entries(result.files).sort(([a], [b]) => (a < b ? -1 : 1))) {
      const at = `${user}/${path}`;
      if (onDisk(join(opts.target, at)) === fileBytes(doc)) continue;
      changed.push(at);
      shown[at] = doc;
    }
    out[user] = {
      changed,
      files: shown,
      diagnostics: result.diagnostics,
      foldedThrough: result.foldedThrough,
      machineDevices: result.machineDevices,
    };
  }
  if (errors.length > 0) return { ok: false, errors };

  if (opts.write) {
    for (const [user, fold] of Object.entries(out)) {
      for (const path of writeOrder(user, Object.keys(fold.files))) {
        const full = join(opts.target, ...path.split('/'));
        try {
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, fileBytes(fold.files[path]));
        } catch (err) {
          const message = `${path} can't be written: ${err instanceof Error ? err.message : String(err)}`;
          return { ok: false, errors: [{ user, file: path, message }] };
        }
      }
    }
  }
  return { ok: true, write: opts.write, at: new Date(opts.atMs).toISOString(), users: out };
}

/** The state files, written after the tables in this order, the watermark last (C8-15). */
const STATE_ORDER = ['state/clock.json', 'state/quarantine.json', 'state/watermark.json'];

/**
 * An overlay's changed files in write order: its tables first, then its state files, the
 * watermark last, so a write that fails part-way leaves the watermark where it was and the next
 * fold re-reads the same ops (C8-15, CR2-1).
 */
function writeOrder(user: string, paths: readonly string[]): string[] {
  const rank = (path: string): number => {
    const i = STATE_ORDER.indexOf(path.slice(user.length + 1));
    return i === -1 ? 0 : i + 1;
  };
  return [...paths].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** The output as human text. */
export function applyOpsText(out: ApplyOpsOutput): string {
  if (out.ok) {
    const lines = [`${out.write ? 'folded and wrote' : 'dry run'} at ${out.at}:`];
    for (const [user, fold] of Object.entries(out.users)) {
      const d = fold.diagnostics;
      lines.push(
        `  ${user}: ${String(d.applied)} applied, ${String(d.skipped.count)} skipped, ` +
          `${String(d.quarantined.count)} quarantined; ${String(fold.changed.length)} file(s) changed`,
      );
      for (const path of fold.changed) lines.push(`    ${path}`);
    }
    return `${lines.join('\n')}\n`;
  }
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  const lines = ['not folded:'];
  for (const e of out.errors) lines.push(`  ${e.user}: ${e.message}`);
  return `${lines.join('\n')}\n`;
}
