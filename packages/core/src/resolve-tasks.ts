/**
 * Task assembly (DESIGN §5.2; design:D42..D45; residue C6-07, C6-08, C6-09, C6-15; contract pinned
 * items 4-6, 11, 13): triggered and restock Tasks are inserted, then the trip's `tasks` list them,
 * amend them or switch them off. Fields layer template, inserted copy, listing, each replacing
 * whole fields; `text` and `due` are evaluated. Browser-safe.
 */
import { checkRepeat, untilAfterEnd } from './repeat.js';
import {
  endpoint,
  evalCel,
  evalWhen,
  fileOf,
  isObject,
  own,
  relationsWith,
  token,
} from './resolve-common.js';
import type { Obj, Scope, Where } from './resolve-common.js';
import { present } from './resolve-loadout.js';
import type { Packed } from './resolve-loadout.js';
import type { ResolvedTime } from './time.js';
import { TimeError } from './time.js';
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
    const target = endpoint(own(rel, 'to'));
    const task = Array.isArray(target) ? target.find((e) => e.kind === 'task') : undefined;
    if (!Array.isArray(source) || task === undefined) continue;
    if (!present(s, packed, source) || !evalWhen(s, own(rel, 'when'), at)) continue;
    const d = inserted.get(task.id) ?? draft(s, task.id, task.id, 'triggered');
    addBy(d, id);
    inserted.set(task.id, d);
  }
  for (const id of relationsWith(s, 'restock-task')) {
    const rel = s.relations[id];
    const at = { file: fileOf(s.load, 'relations', id), path: `/${token(id)}` };
    const source = endpoint(own(rel, 'from'));
    if (!Array.isArray(source) || !present(s, packed, source)) continue;
    if (!evalWhen(s, own(rel, 'when'), at)) continue;
    const target = endpoint(own(rel, 'to'));
    const role = Array.isArray(target) && target.length === 1 ? target[0] : undefined;
    if (role?.kind !== 'role') {
      s.warnings.push({
        check: 'resolve',
        code: 'restock-target',
        ...at,
        message: `${id}: a restock Task needs a role as the consumes target`,
      });
      continue;
    }
    const taskId = `restock.${role.id}`;
    const template = templateOf(s, taskId) === undefined ? 'restock' : taskId;
    const d = inserted.get(taskId) ?? draft(s, taskId, template, 'restock');
    const record = Object.hasOwn(s.roles, role.id) ? s.roles[role.id] : undefined;
    d.role = { ...(isObject(record) ? record : {}), id: role.id };
    addBy(d, id);
    inserted.set(taskId, d);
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
    // An unreadable literal (an impossible day) is findResolveFindings' impossible-date (pinned
    // item 13); a CEL due that fails is cel-eval.
    if (typeof v === 'string' && err instanceof TimeError) return null;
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
  return out;
}

interface TripEnd {
  date: string;
  zone: string;
}

/** A resolved Task's `repeat` findings (C6-09; pinned item 13). */
function repeatFindings(s: Scope, d: Draft, end: TripEnd, listingAt?: Where): void {
  const rule = d.fields['repeat'];
  const at = d.from['repeat'];
  if (typeof rule !== 'string' || at === undefined) return;
  const fromListing = listingAt !== undefined && at.path.startsWith(`${listingAt.path}/`);
  const check = checkRepeat(rule);
  if (!check.ok) {
    // A template's own rule is reported once, by findResolveFindings.
    if (fromListing) {
      s.errors.push({ check: 'repeat', code: 'repeat-unsupported', ...at, message: check.message });
    }
    return;
  }
  if (untilAfterEnd(rule, end.date, end.zone)) {
    s.errors.push({
      check: 'repeat',
      code: 'repeat-until-after-trip',
      ...at,
      message: `the repeat's UNTIL is after the trip's end (${end.date} 23:59:59)`,
    });
  }
}

export interface TasksResult {
  tasks: ResolvedTask[];
  tasksOff: TaskOff[];
}

/** The trip's Tasks (C6-07): `tasks` is the merged trip's list, `file` the trip's file. */
export function assembleTasks(s: Scope, packed: Packed, tasks: unknown, file: string): TasksResult {
  const inserted = insert(s, packed);
  const listed: { d: Draft; at: Where }[] = [];
  const tasksOff: TaskOff[] = [];
  const end = { date: s.ctx.trip.end, zone: zoneFor(s.ctx, { kind: 'place' }, s.ctx.trip.end) };
  const listedIds = new Set<string>();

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
    if (explicit !== undefined && explicit !== template && templateOf(s, explicit) !== undefined) {
      fail('task-id-clash', `${explicit} is another Task template's ID`);
    }
    const ins = inserted.get(id);
    if (template === 'restock' && ins?.source !== 'restock') {
      fail('restock-unrelated', `${id} lists the restock template with no consumes behind it`);
    }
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
      repeatFindings(s, ins, end, at);
      if (entry['off'] === true) {
        inserted.delete(id);
        tasksOff.push({ id, by: [...(ins.by ?? [])].sort() });
      }
      return;
    }
    if (ins !== undefined) {
      ins.listed = true;
      layer(ins, entry, fieldAt);
      listedIds.add(id);
      listed.push({ d: ins, at });
      return;
    }
    const d = draft(s, id, template, template === undefined ? 'one-off' : 'listed');
    layer(d, entry, fieldAt);
    listed.push({ d, at });
  });

  for (const { d, at } of listed) repeatFindings(s, d, end, at);
  const rest = [...inserted.values()]
    .filter((d) => !listedIds.has(d.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const d of rest) if (!d.amended) repeatFindings(s, d, end);

  const ordered = [...listed.map((x) => x.d), ...rest];
  return { tasks: ordered.map((d) => finish(s, d)), tasksOff };
}
