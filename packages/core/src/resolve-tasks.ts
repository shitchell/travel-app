/**
 * Task assembly (DESIGN §5.2; design:D42..D45; residue C6-07, C6-08, C6-09, C6-15; contract pinned
 * items 4-6, 11, 13): triggered and restock Tasks are inserted, then the trip's `tasks` list them,
 * amend them or switch them off. Fields layer template, inserted copy, listing, each replacing
 * whole fields; `text` and `due` are evaluated. Browser-safe.
 */
import { checkSeries, occurrences, staleTicks } from './occurrences.js';
import { checkRepeat, readRule, untilAfterEnd } from './repeat.js';
import {
  endpoint,
  evalCel,
  evalWhen,
  fileOf,
  impossibleDay,
  isObject,
  own,
  relationsWith,
  token,
} from './resolve-common.js';
import type { Obj, Scope, Where } from './resolve-common.js';
import { present } from './resolve-loadout.js';
import type { Packed } from './resolve-loadout.js';
import type { ResolvedTime } from './time.js';
import { resolveDue, zoneFor } from './zones.js';
import type { Owner } from './zones.js';

export interface ResolvedTask {
  id: string;
  template?: string;
  source: 'one-off' | 'listed' | 'triggered' | 'restock';
  listed?: true;
  amended?: true;
  by?: string[];
  text?: string | null;
  due?: ResolvedTime | null;
  [field: string]: unknown;
}

export interface TaskOff {
  id: string;
  by: string[];
}

/** A Task being assembled, with where each field came from (for finding paths). */
interface Draft {
  id: string;
  template?: string;
  source: ResolvedTask['source'];
  listed: boolean;
  amended: boolean;
  by?: Set<string>;
  role?: Obj;
  fields: Obj;
  from: Record<string, Where>;
}

/** Fields an entry carries that aren't Task fields. */
const CONTROL = new Set(['id', 'template', 'amends', 'off']);

const BUILTIN_TASKS_FILE = 'defaults/tasks.json';

function templateOf(s: Scope, id: string | undefined): Obj | undefined {
  if (id === undefined || !Object.hasOwn(s.templates, id)) return undefined;
  const t = s.templates[id];
  return isObject(t) ? t : undefined;
}

function templateFile(s: Scope, id: string): string {
  const file = fileOf(s.load, 'tasks', id);
  return file === '' ? BUILTIN_TASKS_FILE : file;
}

/** Layers `fields` onto the draft, each replacing a whole field, and notes where it came from. */
function layer(d: Draft, fields: Obj, at: (field: string) => Where): void {
  for (const [k, v] of Object.entries(fields)) {
    if (CONTROL.has(k)) continue;
    d.fields[k] = v;
    d.from[k] = at(k);
  }
}

function draft(s: Scope, id: string, template: string | undefined, source: Draft['source']): Draft {
  const d: Draft = { id, source, listed: false, amended: false, fields: {}, from: {} };
  if (template === undefined) return d;
  d.template = template;
  const t = templateOf(s, template);
  if (t !== undefined) {
    const file = templateFile(s, template);
    layer(d, t, (k) => ({ file, path: `/${token(template)}/${token(k)}` }));
  }
  return d;
}

function addBy(d: Draft, rel: string): void {
  d.by ??= new Set();
  d.by.add(rel);
}

/** The include-task and restock-task insertions (C6-07 (1), (2); C6-08 trigger-source). */
function insert(s: Scope, packed: Packed): Map<string, Draft> {
  const inserted = new Map<string, Draft>();
  for (const id of relationsWith(s, 'include-task')) {
    const rel = s.relations[id];
    const at = { file: fileOf(s.load, 'relations', id), path: `/${token(id)}` };
    const source = endpoint(own(rel, 'from'));
    if (Array.isArray(source) && source.some((e) => e.kind === 'task' || e.kind === 'trip')) {
      s.errors.push({
        check: 'resolve',
        code: 'trigger-source',
        ...at,
        message: `${id}: a trigger's source is a role, model, kit, location or activity, not a task or trip`,
      });
      continue;
    }
    // A list `to` inserts every task entity of it (review round 1, CR4).
    const target = endpoint(own(rel, 'to'));
    const tasks = Array.isArray(target) ? target.filter((e) => e.kind === 'task') : [];
    if (!Array.isArray(source) || tasks.length === 0) continue;
    if (!present(s, packed, source) || !evalWhen(s, own(rel, 'when'), at)) continue;
    for (const task of tasks) {
      const d = inserted.get(task.id) ?? draft(s, task.id, task.id, 'triggered');
      addBy(d, id);
      inserted.set(task.id, d);
    }
  }
  for (const id of relationsWith(s, 'restock-task')) {
    const rel = s.relations[id];
    const at = { file: fileOf(s.load, 'relations', id), path: `/${token(id)}` };
    const source = endpoint(own(rel, 'from'));
    if (!Array.isArray(source) || !present(s, packed, source)) continue;
    if (!evalWhen(s, own(rel, 'when'), at)) continue;
    // Each role entity of a list `to` gets its restock Task (review round 1, CR4).
    const target = endpoint(own(rel, 'to'));
    if (!Array.isArray(target) || target.some((e) => e.kind !== 'role')) {
      s.warnings.push({
        check: 'resolve',
        code: 'restock-target',
        ...at,
        message: `${id}: a restock Task needs a role as the consumes target`,
      });
    }
    for (const role of Array.isArray(target) ? target.filter((e) => e.kind === 'role') : []) {
      const taskId = `restock.${role.id}`;
      const template = templateOf(s, taskId) === undefined ? 'restock' : taskId;
      const d = inserted.get(taskId) ?? draft(s, taskId, template, 'restock');
      const record = Object.hasOwn(s.roles, role.id) ? s.roles[role.id] : undefined;
      d.role = { ...(isObject(record) ? record : {}), id: role.id };
      addBy(d, id);
      inserted.set(taskId, d);
    }
  }
  return inserted;
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function placeList(where: unknown): string[] {
  return Array.isArray(where) ? where.filter((w): w is string => typeof w === 'string') : [];
}

function ownerOf(where: unknown): Owner {
  const list = placeList(where);
  return list.length > 0 ? { kind: 'place', location: list } : { kind: 'none' };
}

type Vars = { role: Obj } | undefined;

function evalText(s: Scope, v: unknown, at: Where, owner: Owner, vars: Vars): string | null {
  if (typeof v === 'string') return v;
  const cel = own(v, 'cel');
  if (typeof cel !== 'string') return null;
  const res = evalCel(s, cel, at, { owner, vars });
  if (!res.ok) return null;
  if (typeof res.value === 'string') return res.value;
  s.errors.push({
    check: 'resolve',
    code: 'cel-eval',
    ...at,
    message: `the text ${JSON.stringify(cel)} did not give a string`,
  });
  return null;
}

function evalDue(s: Scope, v: unknown, where: unknown, at: Where, vars: Vars) {
  try {
    const due = { due: v, where: placeList(where) };
    return resolveDue(s.ctx, due, s.evaluator, s.nowMs, vars) ?? null;
  } catch (err) {
    // An impossible day is findResolveFindings' impossible-date (pinned item 13); any other
    // literal that can't be read (a zone Intl rejects, say) is due-unreadable (review round 1,
    // CR5); a CEL due that fails is cel-eval.
    if (typeof v === 'string') {
      if (!impossibleDay(v)) {
        s.errors.push({
          check: 'resolve',
          code: 'due-unreadable',
          ...at,
          message: `the due ${JSON.stringify(v)} can't be read: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return null;
    }
    s.errors.push({
      check: 'resolve',
      code: 'cel-eval',
      ...at,
      message: `the due failed to evaluate: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }
}

/** The Task as JSON: `text` and `due` evaluated, other fields carried (C6-07, C6-15). */
function finish(s: Scope, d: Draft): ResolvedTask {
  const out: ResolvedTask = { id: d.id, source: d.source };
  if (d.template !== undefined) out.template = d.template;
  if (d.listed) out.listed = true;
  if (d.amended) out.amended = true;
  if (d.by !== undefined) out.by = [...d.by].sort();
  const vars = d.role === undefined ? undefined : { role: d.role };
  const where = d.fields['where'];
  for (const [k, v] of Object.entries(d.fields)) {
    const at = d.from[k] ?? { file: '', path: '' };
    if (k === 'text') out.text = evalText(s, v, at, ownerOf(where), vars);
    else if (k === 'due') out.due = evalDue(s, v, where, at, vars);
    else out[k] = v;
  }
  if (typeof d.fields['repeat'] === 'string' && readRule(d.fields['repeat']) !== undefined) {
    try {
      out['occurrences'] = occurrences({ ...d.fields, id: d.id, text: out.text }, s.ctx, {
        ticks: s.ticks,
      });
    } catch {
      out['occurrences'] = [];
    }
  }
  return out;
}

/**
 * `repeat-unsupported` for a trip Task entry's own `repeat` (C6-09; pinned item 13), checked per
 * entry as it is layered, so the finding doesn't depend on the entry's place (review round 2,
 * CR2-4). A template's rule is reported once, by findResolveFindings.
 */
function unsupportedRepeat(s: Scope, rule: unknown, at: Where): void {
  if (typeof rule !== 'string') return;
  const check = checkRepeat(rule);
  if (!check.ok) {
    s.errors.push({ check: 'repeat', code: 'repeat-unsupported', ...at, message: check.message });
  }
}

/**
 * A resolved Task's `repeat-until-after-trip` (C6-09). A UTC `UNTIL` is bounded by `trip.end`
 * 23:59:59 in the zone of the Task's `where` chain, or of the trip's end date without a `where`
 * (review round 1, SF3). A zone Intl rejects gives no finding here; findResolveFindings reports it
 * as `unknown-zone` (review round 1, CR5).
 */
function repeatFindings(s: Scope, d: Draft): void {
  const rule = d.fields['repeat'];
  const at = d.from['repeat'];
  if (typeof rule !== 'string' || at === undefined) return;
  if (!checkRepeat(rule).ok) return;
  const end = s.ctx.trip.end;
  const where = placeList(d.fields['where']);
  const owner: Owner = where.length > 0 ? { kind: 'place', location: where } : { kind: 'place' };
  let after: boolean;
  try {
    after = untilAfterEnd(rule, end, zoneFor(s.ctx, owner, end));
  } catch {
    return;
  }
  if (after) {
    s.errors.push({
      check: 'repeat',
      code: 'repeat-until-after-trip',
      ...at,
      message: `the repeat's UNTIL is after the trip's end (${end} 23:59:59)`,
    });
  }
  seriesFindings(s, d, at);
}

/**
 * C18 (DESIGN-v25 §5.2): a series the trip and window leave without an occurrence, and override
 * keys matching no occurrence, are warnings; an override `at` outside [trip.start, trip.end] ∩
 * the window is an error at that `at`. Data `occurrences()` would ignore is an error too (C18 fix
 * round): an unreadable `window.from`/`to` (`window-unreadable`), an override `at` that is a bare
 * date or unreadable (`override-at-unreadable`), an override `zone` unknown here
 * (`override-unknown-zone`).
 */
function seriesFindings(s: Scope, d: Draft, at: Where): void {
  let check;
  try {
    check = checkSeries({ ...d.fields, id: d.id }, s.ctx);
  } catch {
    return;
  }
  if (check === undefined) return;
  if (!check.occurs) {
    s.warnings.push({
      check: 'repeat',
      code: 'repeat-no-occurrence',
      ...(d.from['window'] ?? at),
      message: `${d.id}: the trip and the window leave the series no occurrence; it is skipped`,
    });
  }
  const window = d.from['window'];
  for (const bound of check.badWindow) {
    if (window === undefined) break;
    s.errors.push({
      check: 'repeat',
      code: 'window-unreadable',
      file: window.file,
      path: `${window.path}/${bound}`,
      message: `${d.id}: the window's ${bound} can't be read as a date, local date-time or instant`,
    });
  }
  const overrides = d.from['overrides'];
  if (overrides === undefined) return;
  for (const key of check.badAt) {
    s.errors.push({
      check: 'repeat',
      code: 'override-at-unreadable',
      file: overrides.file,
      path: `${overrides.path}/${token(key)}/at`,
      message: `${d.id}: the override ${key}'s at is not a local date-time or instant`,
    });
  }
  for (const key of check.badZone) {
    s.errors.push({
      check: 'repeat',
      code: 'override-unknown-zone',
      file: overrides.file,
      path: `${overrides.path}/${token(key)}/zone`,
      message: `${d.id}: the override ${key}'s zone is not a time zone this platform knows`,
    });
  }
  for (const key of check.orphans) {
    s.warnings.push({
      check: 'repeat',
      code: 'override-orphan',
      file: overrides.file,
      path: `${overrides.path}/${token(key)}`,
      message: `${d.id}: the override ${key} matches no occurrence and changes nothing`,
    });
  }
  for (const key of check.outside) {
    s.errors.push({
      check: 'repeat',
      code: 'override-outside-trip',
      file: overrides.file,
      path: `${overrides.path}/${token(key)}/at`,
      message: `${d.id}: the override ${key} moves it outside the trip and the window`,
    });
  }
}

/** SQ7-08: a `_` tick on a recurring Task ticks no occurrence; each is a `tick-stale` warning. */
function staleTickFindings(s: Scope, tasks: readonly ResolvedTask[]): void {
  const file = fileOf(s.load, 'ticks', s.tripId);
  for (const t of staleTicks(s.tripId, tasks, s.ticks)) {
    s.warnings.push({
      check: 'ticks',
      code: 'tick-stale',
      file,
      path: `/${token(t.trip)}/task/${token(t.id)}/${token(t.instance)}/_/done`,
      message: `${t.id}: a tick with no occurrence on a recurring Task ticks nothing`,
    });
  }
}

export interface TasksResult {
  tasks: ResolvedTask[];
  tasksOff: TaskOff[];
}

/**
 * The trip's Tasks (C6-07): `tasks` is the merged trip's list, `file` the trip's file. Review
 * round 1: an id-only entry over an inserted Task is never a `task-id-clash` (SF1); `off` wins for
 * an inserted id whatever the order, and later entries for it are inert (CR3); an id listed twice
 * is `task-duplicate-id` at the second listing, which is merged over the first (CR6).
 */
export function assembleTasks(s: Scope, packed: Packed, tasks: unknown, file: string): TasksResult {
  const inserted = insert(s, packed);
  const listed = new Map<string, Draft>();
  const offIds = new Set<string>();
  const tasksOff: TaskOff[] = [];

  (Array.isArray(tasks) ? tasks : []).forEach((entry: unknown, i) => {
    if (!isObject(entry)) return;
    const at = { file, path: `/${token(s.tripId)}/tasks/${String(i)}` };
    const fieldAt = (k: string): Where => ({ file, path: `${at.path}/${token(k)}` });
    const fail = (code: string, message: string): void => {
      s.errors.push({ check: 'resolve', code, ...at, message });
    };
    const template = asString(entry['template']);
    const explicit = asString(entry['id']);
    const id = explicit ?? template;
    if (id === undefined) {
      fail('task-no-id', 'a trip Task needs an id or a template');
      return;
    }
    const amends = entry['amends'] === true;
    if (entry['off'] === true && !amends) {
      fail('off-without-amends', `${id}: off needs amends: true; the entry is ignored`);
      return;
    }
    const ins = inserted.get(id);
    // The entry's template is its own, else the inserted Task's; an id an inserted Task has is
    // never a clash, nor is an amends entry (review round 2, CR2-1).
    if (
      explicit !== undefined &&
      !amends &&
      ins === undefined &&
      explicit !== template &&
      templateOf(s, explicit) !== undefined
    ) {
      fail('task-id-clash', `${explicit} is another Task template's ID`);
    }
    if (template === 'restock' && ins?.source !== 'restock') {
      fail('restock-unrelated', `${id} lists the restock template with no consumes behind it`);
    }
    // Every entry is checked whatever its place relative to an off; off only decides, at the
    // end, whether the Task is in `tasks` (review round 2, CR2-4).
    if (!amends || ins !== undefined) unsupportedRepeat(s, entry['repeat'], fieldAt('repeat'));
    if (amends) {
      if (ins === undefined) {
        s.warnings.push({
          check: 'resolve',
          code: 'amends-untriggered',
          ...at,
          message: `${id}: nothing inserted this Task here, so the amends does nothing`,
        });
        return;
      }
      layer(ins, entry, fieldAt);
      ins.amended = true;
      if (entry['off'] === true && !offIds.has(id)) {
        offIds.add(id);
        tasksOff.push({ id, by: [...(ins.by ?? [])].sort() });
      }
      return;
    }
    const prior = listed.get(id);
    if (prior !== undefined) {
      fail('task-duplicate-id', `${id} is listed twice; this listing is merged over the first`);
      layer(prior, entry, fieldAt);
      return;
    }
    if (ins !== undefined) {
      ins.listed = true;
      layer(ins, entry, fieldAt);
      listed.set(id, ins);
      return;
    }
    const d = draft(s, id, template, template === undefined ? 'one-off' : 'listed');
    layer(d, entry, fieldAt);
    listed.set(id, d);
  });

  const rest = [...inserted.values()]
    .filter((d) => !listed.has(d.id) && !offIds.has(d.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const off = [...inserted.values()].filter((d) => offIds.has(d.id));
  const ordered = [...[...listed.values()].filter((d) => !offIds.has(d.id)), ...rest];
  for (const d of [...ordered, ...off]) repeatFindings(s, d);
  const done = ordered.map((d) => finish(s, d));
  staleTickFindings(s, done);
  return { tasks: done, tasksOff };
}
