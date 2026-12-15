/**
 * `trip occurrences` (plan-v0.2 C18; BUILD-v2 §5.1; DESIGN-v25 §5.2, §5.5): one Task's
 * occurrences as the resolver gives them (core's `occurrences()`).
 *
 *   trip occurrences [--json] [--user ~name] [--seed N] [--at <iso>] [--tz <zone>]
 *                    <trip> <task> <demo | data dir>
 *
 * `--tz` is the device zone a floating series reads in, the process's zone by default, as for
 * `trip resolve` (residue C6-13). An unknown trip or task is a usage error (exit 2); a dataset
 * that doesn't load prints its errors (exit 1), as `trip resolve` does.
 */
import { resolveTrip } from '@trip/core';
import type { Finding, Occurrence, Refusal } from '@trip/core';
import { meta } from '@trip/core-plugins';
import { UsageError, parseAt, parseSeed, parseTz } from './options.js';
import { ResolveInputError, dataset, loadDataset, pickUser, targetFiles } from './resolve.js';

export interface OccurrencesOptions {
  trip: string;
  task: string;
  target: string;
  user: string | undefined;
  seed: number;
  atMs: number;
  tz: string;
}

export type OccurrencesOutput =
  | { ok: true; trip: string; task: string; occurrences: Occurrence[] }
  | { ok: false; errors: Finding[] }
  | { ok: false; refusal: Refusal };

export function parseOccurrencesOptions(args: string[]): OccurrencesOptions {
  let user: string | undefined;
  let seed = 1;
  let atMs = Date.now();
  let tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--user' || arg === '--tz' || arg === '--seed' || arg === '--at') {
      const value = args[i + 1];
      i++;
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      if (arg === '--user') user = value;
      else if (arg === '--tz') tz = parseTz(value);
      else if (arg === '--seed') seed = parseSeed(value);
      else atMs = parseAt(value);
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError('bad-option', `unknown option ${arg}`);
    positional.push(arg);
  }
  if (positional.length > 3) {
    throw new UsageError('bad-option', `unexpected argument ${positional[3] ?? ''}`);
  }
  const [trip, task, target] = positional;
  if (trip === undefined || task === undefined || target === undefined) {
    throw new UsageError(
      'missing-target',
      'occurrences needs a trip, a task and a target: demo or a data dir',
    );
  }
  return { trip, task, target, user, seed, atMs, tz };
}

/** Runs `trip occurrences` and returns what it prints as JSON. */
export async function occurrencesCommand(opts: OccurrencesOptions): Promise<OccurrencesOutput> {
  let res;
  try {
    const data = dataset(targetFiles(opts.target, opts.seed, opts.atMs).files);
    res = await loadDataset(data, pickUser(data, opts.user));
  } catch (err) {
    if (err instanceof ResolveInputError) throw new UsageError('bad-input', err.message);
    throw err;
  }
  if (!res.ok) {
    return res.refusal !== undefined
      ? { ok: false, refusal: res.refusal }
      : { ok: false, errors: res.errors };
  }
  const trips = res.collections['trips'] ?? {};
  if (!Object.hasOwn(trips, opts.trip)) {
    throw new UsageError('unknown-trip', `there is no trip ${opts.trip}`);
  }
  const resolved = resolveTrip(
    { load: res, nowMs: opts.atMs, deviceZone: opts.tz, builtinTasks: meta.tasks },
    opts.trip,
  );
  const task = resolved.derived.tasks.find((t) => t.id === opts.task);
  if (task === undefined) {
    throw new UsageError('unknown-task', `trip ${opts.trip} has no task ${opts.task}`);
  }
  const occurrences = Array.isArray(task['occurrences'])
    ? (task['occurrences'] as Occurrence[])
    : [];
  return { ok: true, trip: opts.trip, task: opts.task, occurrences };
}

/** The output as human text. */
export function occurrencesText(out: OccurrencesOutput): string {
  if (out.ok) {
    const lines = [`${out.task} in ${out.trip}: ${String(out.occurrences.length)} occurrence(s)`];
    for (const o of out.occurrences) {
      const marks = [o.overridden ? 'overridden' : '', o.ticked ? 'ticked' : ''].filter(Boolean);
      const text = o.text === null ? '' : `: ${o.text}`;
      const tail = marks.length === 0 ? '' : ` (${marks.join(', ')})`;
      lines.push(`  ${o.key} -> ${o.at} ${o.zone}${text}${tail}`);
    }
    return `${lines.join('\n')}\n`;
  }
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  const lines = ['errors:'];
  for (const f of out.errors) lines.push(`  ${f.file}#${f.path}: ${f.message}`);
  return `${lines.join('\n')}\n`;
}
