/**
 * The broker suite's fold comparison (plan v0.2 C21; BUILD §4.5; DESIGN §12.3, §13.1; spec
 * C21-03, C21-05 `fold-equals-published`, `applied-once`).
 *
 * Both sides are `trip apply-ops --json` objects: the fold of git (`main`) and the fold of the
 * oracle (the seed plus one phone file holding each published op once). `state/watermark.json`
 * is left out: its keys are op file paths, which differ between the two by design. Every check
 * fails when it compared nothing, so a run can't pass vacuously.
 */
import { isDeepStrictEqual } from 'node:util';
import type { ApplyOpsJson, CheckResult, Op, UserFold } from './types.js';

const WATERMARK = '/state/watermark.json';

function userFold(fold: ApplyOpsJson, user: string): UserFold | undefined {
  if (!fold.ok) return undefined;
  return fold.users?.[user];
}

function result(failures: string[], assertions: number): CheckResult {
  if (assertions === 0) return { result: 'fail', assertions, detail: 'nothing to compare' };
  if (failures.length > 0) return { result: 'fail', assertions, detail: failures.join('; ') };
  return { result: 'pass', assertions };
}

/** Whether `node` holds `field: value` at any depth (a tick's cell sits under the item's id). */
function holds(node: unknown, field: string, value: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false;
  const rec = node as Record<string, unknown>;
  if (field in rec && isDeepStrictEqual(rec[field], value)) return true;
  return Object.values(rec).some((v) => holds(v, field, value));
}

/** Whether `files` holds `op`'s tick: `<user>/state/ticks.json` → trip → item type → item id. */
function tickPresent(files: Record<string, unknown>, user: string, op: Op): boolean {
  const key = op.target.key as { trip?: string; item?: { type?: string; id?: string } };
  if (key.trip === undefined || key.item?.type === undefined || key.item.id === undefined) {
    return false;
  }
  const ticks = files[`${user}/state/ticks.json`] as
    Record<string, Record<string, Record<string, unknown>> | undefined> | undefined;
  const cell = ticks?.[key.trip]?.[key.item.type]?.[key.item.id];
  return holds(cell, op.field ?? '', op.value);
}

/**
 * `fold-equals-published`: `users[user].files` deep-equal on both sides, watermark left out (one
 * assertion per file compared), and each published op's tick present on both (one per op).
 */
export function compareFolds(
  main: ApplyOpsJson,
  oracle: ApplyOpsJson,
  published: readonly Op[],
  user = '~demo',
): CheckResult {
  const m = userFold(main, user);
  const o = userFold(oracle, user);
  if (m === undefined || o === undefined) {
    return {
      result: 'fail',
      assertions: 0,
      detail: `no ${user} fold (main ok ${String(main.ok)}, oracle ok ${String(oracle.ok)})`,
    };
  }
  if (published.length === 0) {
    return { result: 'fail', assertions: 0, detail: 'nothing published' };
  }
  const failures: string[] = [];
  let assertions = 0;
  const keys = [...new Set([...Object.keys(m.files), ...Object.keys(o.files)])]
    .filter((k) => !k.endsWith(WATERMARK))
    .sort();
  for (const k of keys) {
    assertions++;
    if (!(k in m.files)) failures.push(`${k}: only in the oracle's fold`);
    else if (!(k in o.files)) failures.push(`${k}: only in main's fold`);
    else if (!isDeepStrictEqual(m.files[k], o.files[k])) failures.push(`${k}: differs`);
  }
  const seen = new Set<string>();
  for (const op of published) {
    if (seen.has(op.id)) continue;
    seen.add(op.id);
    assertions++;
    const inMain = tickPresent(m.files, user, op);
    const inOracle = tickPresent(o.files, user, op);
    if (!inMain || !inOracle) {
      failures.push(
        `tick of ${op.id} missing (main ${String(inMain)}, oracle ${String(inOracle)})`,
      );
    }
  }
  return result(failures, assertions);
}

/**
 * `applied-once`: `diagnostics.applied` equals the unique published ids and `quarantined.count`
 * is 0, on both sides (two assertions per side).
 */
export function checkAppliedOnce(
  main: ApplyOpsJson,
  oracle: ApplyOpsJson,
  uniqueIds: number,
  user = '~demo',
): CheckResult {
  if (uniqueIds === 0) return { result: 'fail', assertions: 0, detail: 'nothing published' };
  const failures: string[] = [];
  let assertions = 0;
  for (const [side, fold] of [
    ['main', main],
    ['oracle', oracle],
  ] as const) {
    const u = userFold(fold, user);
    assertions += 2;
    if (u === undefined) {
      failures.push(`${side}: no ${user} fold`);
      continue;
    }
    const { applied, quarantined } = u.diagnostics;
    if (applied !== uniqueIds) {
      failures.push(`${side}: applied ${String(applied)}, unique ids ${String(uniqueIds)}`);
    }
    if (quarantined.count !== 0) {
      failures.push(`${side}: ${String(quarantined.count)} quarantined`);
    }
  }
  return result(failures, assertions);
}
