/**
 * The outbox's pure planning (residue C11-06; DESIGN §13.1, §11.4; design:D86, design:D103,
 * design:D104): stamping an intent into an op, the op file a flush appends to, the 512 KiB
 * rollover, the lines a PUT appends, and retirement through core's `isRetired`.
 */
import { hlcTick, isRetired, nextUlid } from '@trip/core';
import type { BundleView, Op } from '@trip/core';

/** A device rolls to a new part file before its op file passes this many bytes (DESIGN §11.4). */
export const ROLLOVER_BYTES = 512 * 1024;

/** One outbox record (IndexedDB `outbox`, key path `op.id`). */
export interface OutboxRecord {
  op: Op;
  delivered: boolean;
  deliveredAt?: string;
}

export interface StampContext {
  device: string;
  actor: string;
  lastUlid: string | null;
  lastHlc: string | null;
  nowMs: number;
}

/** The members the stamp sets; an intent's own copies of them are overridden. */
const STAMPED = new Set(['v', 'id', 'dev', 'actor', 'hlc']);

/**
 * Stamps `v: 1`, a monotonic ULID `id`, `dev`, `actor` and an `hlc` on a copy of the intent, and
 * returns the op with the counters to persist.
 */
export function stampOp(
  intent: Record<string, unknown>,
  ctx: StampContext,
): { op: Op; lastUlid: string; lastHlc: string } {
  const id = nextUlid(ctx.lastUlid, ctx.nowMs);
  const hlc = hlcTick(ctx.lastHlc, ctx.nowMs, ctx.device);
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(structuredClone(intent))) {
    if (!STAMPED.has(key)) rest[key] = value;
  }
  const op = { v: 1, id, dev: ctx.device, actor: ctx.actor, hlc, ...rest } as Op;
  return { op, lastUlid: id, lastHlc: hlc };
}

/** `<user>/ops/<device>/<yyyy-mm>.jsonl`, or `…/<yyyy-mm>.<part>.jsonl` for part ≥ 1 (UTC month). */
export function opFilePath(opts: {
  user: string;
  device: string;
  nowMs: number;
  part: number;
}): string {
  const month = new Date(opts.nowMs).toISOString().slice(0, 7);
  const name = opts.part >= 1 ? `${month}.${String(opts.part)}` : month;
  return `${opts.user}/ops/${opts.device}/${name}.jsonl`;
}

/** Whether appending `appendBytes` to a file of `currentBytes` would pass 512 KiB. */
export function needsRollover(currentBytes: number, appendBytes: number): boolean {
  return currentBytes + appendBytes > ROLLOVER_BYTES;
}

const byId = (a: Op, b: Op): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** One `JSON.stringify(op) + '\n'` per op, in id order. */
export function toLines(ops: readonly Op[]): string[] {
  return [...ops].sort(byId).map((op) => `${JSON.stringify(op)}\n`);
}

/**
 * A bundle view from whatever it is handed: `foldedThrough` keeps its string entries, and
 * `quarantine` its string ids; a missing or malformed member is empty.
 */
function toBundleView(view: unknown): BundleView {
  const v = typeof view === 'object' && view !== null ? (view as Record<string, unknown>) : {};
  const through: Record<string, string> = {};
  const ft = v['foldedThrough'];
  if (typeof ft === 'object' && ft !== null) {
    for (const [dev, id] of Object.entries(ft)) if (typeof id === 'string') through[dev] = id;
  }
  const q = v['quarantine'];
  const quarantine =
    q instanceof Set
      ? new Set([...(q as Set<unknown>)].filter((x): x is string => typeof x === 'string'))
      : Array.isArray(q)
        ? q.filter((x): x is string => typeof x === 'string')
        : [];
  return { foldedThrough: through, quarantine };
}

/** The records that stay: core's `isRetired` drops the rest (C7-09; design:D124). */
export function retire<R extends { op: Op; delivered: boolean }>(
  records: readonly R[],
  view: unknown,
  device: string,
): R[] {
  const bundleView = toBundleView(view);
  return records.filter((r) => !isRetired(r.op.id, r.delivered, device, bundleView));
}
