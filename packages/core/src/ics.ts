/**
 * `toICS()`: a trip, or some of its items, as an iCalendar (RFC 5545) file (chunk 48, plan-v0.2
 * C27; DESIGN-v25 §14.2 "Mapping", "Task component", "Time encoding", "Stable UID"; §5.2
 * "Recurrence is bounded by the trip"; §5.5 "Recurrence encoding"). Browser-safe, offline, pure:
 * the clock and zones come in. Standard iCalendar only, nothing provider-specific.
 *
 * - Scheduled Activities (UID = entry id) and dated Optional Activities (UID = Activity id) are
 *   `VEVENT`s with an alarm `calendar.alarm_minutes` before; a timed one is a UTC instant, a
 *   date-only one `VALUE=DATE` with its alarm at `calendar.allday_alarm_time`. With no `end` it
 *   lasts `calendar.todo_window_minutes`.
 * - Tasks (UID `<trip>.<task>`, `.todo` on the `VTODO` under `both`) as `calendar.task_component`
 *   says: a timed one-off at its UTC instant, a date-only one all-day, a recurring one as one
 *   bounded series (floating with no `where`, a routine with no alarm; `TZID` with one) or, with
 *   any skip or override, one component per remaining occurrence (UID `<series>.<key>`). A Task
 *   with neither `due` nor `repeat` is left out.
 * - One `VTIMEZONE` per `TZID` used, from the platform's tzdb (`Intl`; residue C5-01): a zone with
 *   no change over the years used is a single `STANDARD` block.
 * - The byte layout (header, component and property order, durations) is pinned by
 *   `goldens/ics/*.ics`.
 */
import { instantOf, ownerOf, tripDay, zoneOf } from './checkin.js';
import type { LoadOk } from './loader.js';
import { checkSeries, occurrences } from './occurrences.js';
import type { Occurrence } from './occurrences.js';
import { isObject } from './registry.js';
import { alldayMinutes, settingNumber } from './reminders.js';
import { readRule } from './repeat.js';
import { eventsOf, resolveTrip, tripTimeContext } from './resolve.js';
import type { ResolvedTask } from './resolve.js';
import { parseTime, wallMsAt } from './time.js';
import type { ResolvedTime } from './time.js';
import type { TimeContext } from './zones.js';

type Obj = Record<string, unknown>;

export type IcsItemKind = 'task' | 'scheduled' | 'activity';

export interface ToIcsOptions {
  /** The trip id. */
  trip: string;
  /** The items to export; absent: the whole trip. Filters, never reorders. */
  items?: readonly { kind: IcsItemKind; id: string }[] | undefined;
  /** `DTSTAMP`, and the resolver's clock (relative dues are evaluated now). */
  nowMs: number;
  deviceZone: string;
  homeTz?: string | undefined;
  /** Resolved settings by full key; a missing `calendar.*` key takes its built-in default. */
  settings?: Readonly<Record<string, unknown>> | undefined;
  /** `SEQUENCE` on every component; default 0. */
  sequence?: number | undefined;
  builtinTasks?: Record<string, unknown> | undefined;
  /**
   * The sealed queue carries the device's Task reminders (C28 call 12): an event for a Task
   * whose reminder the queue covers (a time-only Task, no `remind_near`; any horizon) gets no
   * `VALARM`, so the calendar and the push don't both ring. Activities keep theirs.
   */
  sealedQueue?: boolean | undefined;
}

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

/** A value in one of RFC 5545's four forms; walls are `utcMs`-style readings. */
type When =
  | { form: 'utc'; ms: number }
  | { form: 'date'; date: string }
  | { form: 'floating'; wall: number }
  | { form: 'tzid'; zone: string; wall: number };

interface Comp {
  type: 'VEVENT' | 'VTODO';
  uid: string;
  summary: string;
  props: string[];
  /** The `TRIGGER` line, if the component carries an alarm. */
  trigger?: string;
}

interface Settings {
  alarm: number;
  taskAlarm: number;
  allday: number;
  component: 'vevent' | 'vtodo' | 'both';
  window: number;
}

function readSettings(s: Readonly<Record<string, unknown>> | undefined): Settings {
  const c = s?.['calendar.task_component'];
  return {
    alarm: settingNumber(s, 'calendar.alarm_minutes', 30),
    taskAlarm: settingNumber(s, 'calendar.task_alarm_minutes', 15),
    allday: alldayMinutes(s),
    component: c === 'vtodo' || c === 'both' ? c : 'vevent',
    window: Math.max(1, settingNumber(s, 'calendar.todo_window_minutes', 60)),
  };
}

// ---------- formatting ----------

const compactIso = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '');
const utcText = (ms: number): string => `${compactIso(Math.floor(ms / 1000) * 1000)}Z`;
const dateText = (date: string): string => date.replace(/-/g, '');
const nextDate = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
/** `YYYY-MM-DDTHH:MM` (or with `:SS`) as a wall reading. */
const wallOfText = (text: string): number =>
  Date.parse(`${text.length === 16 ? `${text}:00` : text}Z`);

/** An RFC 5545 duration of whole minutes: `-PT15M`, `PT8H`, `PT7H30M`. */
export function icsDuration(minutes: number): string {
  const a = Math.abs(Math.round(minutes));
  const h = Math.floor(a / 60);
  const m = a % 60;
  const body = a === 0 ? '0M' : `${h > 0 ? `${String(h)}H` : ''}${m > 0 ? `${String(m)}M` : ''}`;
  return `${minutes < 0 && a !== 0 ? '-' : ''}PT${body}`;
}

/** RFC 5545 TEXT escaping; every line break (CRLF, LF, a lone CR) becomes `\n`. */
export const escapeText = (s: string): string =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

/** A content line folded at 75 octets, never inside a UTF-8 sequence. */
function fold(line: string): string[] {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return [line];
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) {
      out.push(out.length === 0 ? cur : ` ${cur}`);
      cur = '';
      bytes = 0;
      limit = 74;
    }
    cur += ch;
    bytes += n;
  }
  out.push(out.length === 0 ? cur : ` ${cur}`);
  return out;
}

function shift(w: When, minutes: number): When {
  if (w.form === 'utc') return { form: 'utc', ms: w.ms + minutes * MIN_MS };
  if (w.form === 'date') return { form: 'date', date: nextDate(w.date) };
  return { ...w, wall: w.wall + minutes * MIN_MS };
}

/** Tracks the `TZID`s used and the instants they cover (for each `VTIMEZONE`'s range). */
class Zones {
  readonly used = new Map<string, number[]>();
  note(zone: string, ms: number): void {
    const list = this.used.get(zone) ?? [];
    list.push(ms);
    this.used.set(zone, list);
  }
}

function prop(name: string, w: When, zones: Zones): string {
  if (w.form === 'utc') return `${name}:${utcText(w.ms)}`;
  if (w.form === 'date') return `${name};VALUE=DATE:${dateText(w.date)}`;
  if (w.form === 'floating') return `${name}:${compactIso(w.wall)}`;
  zones.note(w.zone, w.wall);
  return `${name};TZID=${w.zone}:${compactIso(w.wall)}`;
}

// ---------- VTIMEZONE ----------

const offsetMin = (ms: number, zone: string): number =>
  Math.round((wallMsAt(ms, zone) - ms) / MIN_MS);

const offsetText = (min: number): string => {
  const a = Math.abs(min);
  const hh = String(Math.floor(a / 60)).padStart(2, '0');
  const mm = String(a % 60).padStart(2, '0');
  return `${min < 0 ? '-' : '+'}${hh}${mm}`;
};

/** One `VTIMEZONE` covering the years of `walls`, its changes found through `Intl`. */
function vtimezone(zone: string, walls: readonly number[]): string[] {
  const years = walls.map((w) => new Date(w).getUTCFullYear());
  const from = Date.UTC(Math.min(...years), 0, 1);
  const to = Date.UTC(Math.max(...years) + 1, 0, 1);
  const first = offsetMin(from, zone);
  const changes: { ms: number; before: number; after: number }[] = [];
  let prev = first;
  for (let day = from + DAY_MS; day <= to; day += DAY_MS) {
    const now = offsetMin(day, zone);
    if (now === prev) continue;
    let lo = day - DAY_MS;
    let hi = day;
    while (hi - lo > MIN_MS) {
      const mid = lo + Math.floor((hi - lo) / 2 / MIN_MS) * MIN_MS;
      if (offsetMin(mid, zone) === prev) lo = mid;
      else hi = mid;
    }
    changes.push({ ms: hi, before: prev, after: now });
    prev = now;
  }
  const lowest = Math.min(first, ...changes.map((c) => c.after));
  const block = (start: string, before: number, after: number): string[] => {
    const kind = after > lowest ? 'DAYLIGHT' : 'STANDARD';
    return [
      `BEGIN:${kind}`,
      `DTSTART:${start}`,
      `TZOFFSETFROM:${offsetText(before)}`,
      `TZOFFSETTO:${offsetText(after)}`,
      `END:${kind}`,
    ];
  };
  return [
    'BEGIN:VTIMEZONE',
    `TZID:${zone}`,
    ...block('19700101T000000', first, first),
    ...changes.flatMap((c) => block(compactIso(c.ms + c.before * MIN_MS), c.before, c.after)),
    'END:VTIMEZONE',
  ];
}

// ---------- items ----------

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A time literal as a `When`: a date `VALUE=DATE`, anything else a UTC instant in `zone`. */
function whenOf(text: string | undefined, zone: string): When | undefined {
  if (text === undefined) return undefined;
  try {
    if (parseTime(text).kind === 'date') return { form: 'date', date: text };
  } catch {
    return undefined;
  }
  const ms = instantOf(text, zone);
  return ms === undefined ? undefined : { form: 'utc', ms };
}

/** An Activity-like event: start, an end that is later in the same form, or the default length. */
function eventComp(
  uid: string,
  summary: string,
  start: When,
  end: When | undefined,
  s: Settings,
  zones: Zones,
): Comp {
  let stop = shift(start, s.window);
  if (end !== undefined && end.form === start.form) {
    if (end.form === 'date' && start.form === 'date' && end.date >= start.date) {
      stop = { form: 'date', date: nextDate(end.date) };
    } else if (end.form === 'utc' && start.form === 'utc' && end.ms > start.ms) {
      stop = end;
    }
  }
  return {
    type: 'VEVENT',
    uid,
    summary,
    props: [prop('DTSTART', start, zones), prop('DTEND', stop, zones)],
    trigger:
      start.form === 'date'
        ? `TRIGGER:${icsDuration(s.allday)}`
        : `TRIGGER:${icsDuration(-s.alarm)}`,
  };
}

/** One Task variant: the component type, its UID suffix, and whether it carries the alarm. */
interface Variant {
  type: 'VEVENT' | 'VTODO';
  suffix: string;
  alarm: boolean;
}

function variants(component: Settings['component']): Variant[] {
  if (component === 'vtodo') return [{ type: 'VTODO', suffix: '', alarm: true }];
  if (component === 'both') {
    return [
      { type: 'VEVENT', suffix: '', alarm: true },
      { type: 'VTODO', suffix: '.todo', alarm: false },
    ];
  }
  return [{ type: 'VEVENT', suffix: '', alarm: true }];
}

/** A Task-shaped component: DTSTART and DTEND (VEVENT) or DUE (VTODO), an optional RRULE. */
function taskComp(
  v: Variant,
  uid: string,
  summary: string,
  start: When,
  s: Settings,
  zones: Zones,
  opts: { rrule?: string; alarm: boolean; leadMinutes: number; lengthMinutes?: number | undefined },
): Comp {
  const end = shift(start, opts.lengthMinutes ?? s.window);
  const comp: Comp = { type: v.type, uid: `${uid}${v.suffix}`, summary, props: [] };
  const dueOnly = v.type === 'VTODO' && start.form === 'utc' && opts.rrule === undefined;
  if (dueOnly) {
    comp.props.push(prop('DUE', start, zones));
  } else {
    comp.props.push(prop('DTSTART', start, zones));
    comp.props.push(prop(v.type === 'VEVENT' ? 'DTEND' : 'DUE', end, zones));
  }
  if (opts.rrule !== undefined) comp.props.push(`RRULE:${opts.rrule}`);
  if (opts.alarm && v.alarm) {
    comp.trigger =
      start.form === 'date'
        ? `TRIGGER:${icsDuration(s.allday)}`
        : dueOnly
          ? `TRIGGER;RELATED=END:${icsDuration(-opts.leadMinutes)}`
          : `TRIGGER:${icsDuration(-opts.leadMinutes)}`;
  }
  return comp;
}

function whereList(where: unknown): string[] {
  const list = Array.isArray(where) ? where : typeof where === 'string' ? [where] : [];
  return list.filter((w): w is string => typeof w === 'string');
}

/** A floating series' UNTIL: min(trip end 23:59:59, `window.to`) as a wall reading (§5.2). */
function floatingBound(ctx: TimeContext, window: unknown, zone: string): number {
  let bound = wallOfText(`${ctx.trip.end}T23:59:59`);
  const to = str(isObject(window) ? window['to'] : undefined);
  if (to !== undefined) {
    try {
      const p = parseTime(to);
      const w =
        p.kind === 'date'
          ? wallOfText(`${p.date}T23:59:59`)
          : p.kind === 'local-datetime'
            ? wallOfText(`${p.date}T${p.time}`)
            : wallMsAt(p.instant.getTime(), zone);
      bound = Math.min(bound, w);
    } catch {
      // unreadable: the trip's edge (as `occurrences()` reads it)
    }
  }
  return bound;
}

/**
 * A series' components (§5.5): one bounded series, or expanded when it has a skip or override.
 * `placed` (default: the Task has a `where`) writes it under `TZID`; `lengthMinutes` (default
 * `calendar.todo_window_minutes`) is each occurrence's length.
 */
function seriesComps(
  task: Obj,
  uid: string,
  summary: string,
  occs: readonly Occurrence[],
  ctx: TimeContext,
  s: Settings,
  zones: Zones,
  vs: readonly Variant[],
  leadMinutes: number,
  extra: { placed?: boolean; lengthMinutes?: number | undefined; noAlarm?: boolean } = {},
): Comp[] {
  const repeat = str(task['repeat']);
  const rule = repeat === undefined ? undefined : readRule(repeat);
  if (repeat === undefined || rule === undefined) return [];
  const placed = extra.placed ?? whereList(task['where']).length > 0;
  const lengthMinutes = extra.lengthMinutes;
  // A routine (no place) carries no alarm (design:D63); nor does one the sealed queue covers.
  const alarm = placed && extra.noAlarm !== true;
  const whenOfOcc = (o: Occurrence): When =>
    placed
      ? { form: 'tzid', zone: o.zone, wall: wallOfText(o.at) }
      : { form: 'floating', wall: wallOfText(o.at) };
  const overrides = task['overrides'];
  const check = checkSeries(task, ctx);
  const orphans = new Set(check?.orphans ?? []);
  const expanded = isObject(overrides) && Object.keys(overrides).some((k) => !orphans.has(k));
  const out: Comp[] = [];
  if (expanded) {
    for (const v of vs) {
      for (const o of occs) {
        out.push(
          taskComp(v, `${uid}.${o.key}`, o.text ?? summary, whenOfOcc(o), s, zones, {
            alarm,
            leadMinutes,
            lengthMinutes,
          }),
        );
      }
    }
    return out;
  }
  const first = occs[0];
  const last = occs[occs.length - 1];
  if (first === undefined || last === undefined) return [];
  let until: string;
  if (placed) {
    const lastMs = Date.parse(last.instant);
    until = utcText(lastMs);
    // The VTIMEZONE must span the whole series, through UNTIL, not just DTSTART's year.
    zones.note(first.zone, wallMsAt(lastMs, first.zone));
  } else if (rule.until !== undefined) until = compactIso(wallOfText(last.at));
  else until = compactIso(floatingBound(ctx, task['window'], first.zone));
  const parts = repeat.split(';').filter((p) => p.trim() !== '' && !/^\s*UNTIL=/i.test(p));
  const rrule = `${parts.join(';')};UNTIL=${until}`;
  for (const v of vs) {
    out.push(
      taskComp(v, uid, summary, whenOfOcc(first), s, zones, {
        rrule,
        alarm,
        leadMinutes,
        lengthMinutes,
      }),
    );
  }
  return out;
}

function oneOffWhen(due: ResolvedTime): When | undefined {
  if (due.type === 'date' && due.wall !== null) return { form: 'date', date: due.wall };
  const ms = Date.parse(due.instant);
  return Number.isNaN(ms) ? undefined : { form: 'utc', ms };
}

function taskComps(
  trip: string,
  task: ResolvedTask,
  ctx: TimeContext,
  s: Settings,
  zones: Zones,
  sealedQueue: boolean,
): Comp[] {
  const uid = `${trip}.${task.id}`;
  // The sealed queue carries a time-only Task's reminder (C28 call 12), never a remind_near one.
  const near = task['remind_near'];
  const covered = sealedQueue && (near === undefined || near === null);
  const summary = typeof task.text === 'string' && task.text !== '' ? task.text : task.id;
  const vs = variants(s.component);
  if (typeof task['repeat'] === 'string') {
    const occs = Array.isArray(task['occurrences']) ? (task['occurrences'] as Occurrence[]) : [];
    return seriesComps(task, uid, summary, occs, ctx, s, zones, vs, s.taskAlarm, {
      noAlarm: covered,
    });
  }
  const due = task.due;
  if (due === undefined || due === null) return [];
  const start = oneOffWhen(due);
  if (start === undefined) return [];
  return vs.map((v) =>
    taskComp(v, uid, summary, start, s, zones, { alarm: !covered, leadMinutes: s.taskAlarm }),
  );
}

/**
 * A recurring Scheduled Activity, written as a series that belongs to its place (§5.5): its zone
 * is the §5.5 chain read at its `at` (its own location's, else the trip Leg covering that date,
 * else the first Leg's), as a one-off entry's is; each occurrence lasts `end − at` when the entry
 * has a later `end`, else `calendar.todo_window_minutes`.
 */
function scheduledSeries(
  id: string,
  entry: Obj,
  summary: string,
  ctx: TimeContext,
  today: string,
  s: Settings,
  zones: Zones,
): Comp[] {
  const at = str(entry['at']);
  if (at === undefined) return [];
  const zone = zoneOf(ctx, ownerOf(entry, 'location'), at, today);
  const startMs = instantOf(at, zone);
  const endMs = instantOf(str(entry['end']), zone);
  const lengthMinutes =
    startMs !== undefined && endMs !== undefined && endMs > startMs
      ? Math.round((endMs - startMs) / MIN_MS)
      : undefined;
  // Read in that zone: a series with no `where` is expanded in the context's device zone.
  const zoned: TimeContext = { ...ctx, deviceZone: zone };
  const pseudo: Obj = {
    id,
    text: summary,
    repeat: entry['repeat'],
    window: { from: at },
    ...(isObject(entry['overrides']) ? { overrides: entry['overrides'] } : {}),
  };
  const occs = occurrences(pseudo, zoned);
  return seriesComps(pseudo, id, summary, occs, zoned, s, zones, variants('vevent'), s.alarm, {
    placed: true,
    lengthMinutes,
  });
}

function render(c: Comp, stamp: string, sequence: number): string[] {
  const lines = [
    `BEGIN:${c.type}`,
    `UID:${c.uid}`,
    `DTSTAMP:${stamp}`,
    `SEQUENCE:${String(sequence)}`,
    `SUMMARY:${escapeText(c.summary)}`,
    ...c.props,
  ];
  if (c.trigger !== undefined) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(c.summary)}`,
      c.trigger,
      'END:VALARM',
    );
  }
  lines.push(`END:${c.type}`);
  return lines;
}

/** The trip (or `items` of it) as an iCalendar file with CRLF line endings. */
export function toICS(load: LoadOk, opts: ToIcsOptions): string {
  const s = readSettings(opts.settings);
  const resolved = resolveTrip(
    {
      load,
      nowMs: opts.nowMs,
      deviceZone: opts.deviceZone,
      ...(opts.homeTz === undefined ? {} : { homeTz: opts.homeTz }),
      ...(opts.builtinTasks === undefined ? {} : { builtinTasks: opts.builtinTasks }),
    },
    opts.trip,
  );
  const ctx = tripTimeContext(load, opts.trip, opts.deviceZone, opts.homeTz);
  const today = tripDay(opts.nowMs, opts.deviceZone);
  const wanted =
    opts.items === undefined ? undefined : new Set(opts.items.map((i) => `${i.kind}\u0000${i.id}`));
  const want = (kind: IcsItemKind, id: string): boolean =>
    wanted === undefined || wanted.has(`${kind}\u0000${id}`);
  const zones = new Zones();
  const comps: Comp[] = [];
  const activities = load.collections['activities'] ?? {};
  const activity = (id: string | undefined): Obj =>
    id !== undefined && isObject(activities[id]) ? activities[id] : {};

  for (const id of eventsOf(ctx)) {
    const entry = ctx.scheduled?.[id];
    if (entry === undefined || !want('scheduled', id)) continue;
    const act = str(entry['activity']);
    const summary = str(entry['name']) ?? str(activity(act)['name']) ?? act ?? id;
    if (typeof entry['repeat'] === 'string') {
      comps.push(...scheduledSeries(id, entry, summary, ctx, today, s, zones));
      continue;
    }
    const at = str(entry.at);
    const end = str(entry['end']);
    const owner = ownerOf(entry, 'location');
    const start = whenOf(at, zoneOf(ctx, owner, at, today));
    if (start === undefined) continue;
    comps.push(
      eventComp(id, summary, start, whenOf(end, zoneOf(ctx, owner, end, today)), s, zones),
    );
  }

  const optional = resolved.trip['optional_activities'];
  const seen = new Set<string>();
  for (const e of Array.isArray(optional) ? optional : []) {
    const id = isObject(e) ? str(e['activity']) : str(e);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    if (!want('activity', id)) continue;
    const record = activity(id);
    const at = str(record['at']);
    const start = whenOf(at, zoneOf(ctx, ownerOf(record, 'where'), at, today));
    if (start === undefined) continue;
    comps.push(eventComp(id, str(record['name']) ?? id, start, undefined, s, zones));
  }

  for (const task of resolved.derived.tasks) {
    if (!want('task', task.id)) continue;
    comps.push(...taskComps(opts.trip, task, ctx, s, zones, opts.sealedQueue === true));
  }

  const stamp = utcText(opts.nowMs);
  const sequence = opts.sequence ?? 0;
  const body = comps.flatMap((c) => render(c, stamp, sequence));
  const tz = [...zones.used.keys()].sort().flatMap((z) => vtimezone(z, zones.used.get(z) ?? []));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//trip//core//EN',
    'CALSCALE:GREGORIAN',
    ...tz,
    ...body,
    'END:VCALENDAR',
  ];
  return `${lines.flatMap(fold).join('\r\n')}\r\n`;
}
