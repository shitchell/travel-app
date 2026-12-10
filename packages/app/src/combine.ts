/**
 * The shell's view (residue C11-05; design:D84; DESIGN §10 "the combining rule"): core's fold over
 * the user root's bundle files, the bundle's unfolded tail and the local outbox, the same fold CI
 * runs. Pure: no IndexedDB, no DOM.
 */
import { foldFiles } from '@trip/core';
import type { Bundle, BundleTail, FoldDiagnostics, Op } from '@trip/core';
import { fieldRegistry } from './builtins.js';

/**
 * A tail entry as its op file's text: the `from` folded lines as blank lines (they count toward
 * the watermark and are never folded), then each tail line, each ending in `\n`.
 */
export function tailText(tail: BundleTail): string {
  return '\n'.repeat(tail.from) + tail.lines.map((line) => `${line}\n`).join('');
}

export interface CombineInput {
  bundle: Bundle;
  /** The overlay root, such as `~demo`. */
  user: string;
  /** The outbox's ops not yet retired. */
  outbox: readonly Op[];
  /** This install's device ULID: the outbox folds as `ops/<device>/outbox.jsonl`. */
  device: string;
  nowMs: number;
}

export interface CombinedView {
  /** The bundle's files with the folded user-root files over them, keyed by data-dir path. */
  files: Record<string, unknown>;
  diagnostics: FoldDiagnostics;
}

/**
 * The outbox ops the view folds: every record but a delivered one CI quarantined, which is left
 * out of the local fold (DESIGN §13.1).
 */
export function outboxOps(
  records: readonly { op: Op; delivered: boolean }[],
  bundle: Bundle,
  user: string,
): Op[] {
  const held = new Set(Object.keys(bundle.overlays[user]?.quarantine.ops ?? {}));
  return records.filter((r) => !(r.delivered && held.has(r.op.id))).map((r) => r.op);
}

/** The view: `fold(bundle tables, bundle clock, bundle tail ops ∪ local outbox)`. */
export function combineView(input: CombineInput): CombinedView {
  const { bundle, user, outbox, device, nowMs } = input;
  const prefix = `${user}/`;
  const userFiles: Record<string, string> = {};
  for (const [path, doc] of Object.entries(bundle.files)) {
    if (path.startsWith(prefix)) userFiles[path.slice(prefix.length)] = JSON.stringify(doc);
  }
  const tail = bundle.overlays[user]?.tail ?? {};
  for (const [path, entry] of Object.entries(tail)) {
    if (path.startsWith(prefix)) userFiles[path.slice(prefix.length)] = tailText(entry);
  }
  if (outbox.length > 0) {
    userFiles[`ops/${device}/outbox.jsonl`] = outbox
      .map((op) => `${JSON.stringify(op)}\n`)
      .join('');
  }
  const folded = foldFiles({ user, nowMs, files: userFiles, registry: fieldRegistry() });
  const files: Record<string, unknown> = { ...bundle.files };
  for (const [path, doc] of Object.entries(folded.files)) files[`${prefix}${path}`] = doc;
  return { files, diagnostics: folded.diagnostics };
}
