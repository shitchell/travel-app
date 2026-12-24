/**
 * The in-app reminder layer (chunk 48, plan-v0.2 C27 half B; DESIGN §14.1 "How the location half
 * fires", Layers "In-app", "occurrence id as its tag"; design:D129, D209, D236, D238, D239).
 * Core's `dueReminders` is stateless: this layer keeps what it needs between checks, in the
 * device's kv, so it survives a reload: the last check's clock (when the app was last known open),
 * the occurrence ids it raised a notification for, the ids that fired in the app, the ids it
 * showed as missed, the ids it decided passed and the ids dismissed from the banner.
 *
 * - A check runs on open, on each location fix, within 2 s of a clock change, and at least every
 *   30 s (`TICK_MS`, `PERIOD_TICKS`); a gap over `OPEN_GAP_MS` between two checks counts as the
 *   app closed over it (design:D238); no stored check, or a clock that moved backwards, counts as
 *   closed since forever (design:D242).
 * - A time-and-location reminder decided `passed` (due while open, the user elsewhere) stays
 *   passed: reaching the target later neither notifies nor lists it (§14.1 "fires at its reminder
 *   time if the check, run then, places the user there").
 * - `fire` reminders not yet notified become notifications tagged with their occurrence id;
 *   `missed` ones go to the banner as "Missed: <text>" until dismissed, and are never notified.
 * - A reminder seen as `fire` at a check (notified or not) has fired: it is decided, so it never
 *   turns missed or passed later, and stays listed until dismissed or ticked (design:D243).
 * - The due items (fire or missed) rise to a leading `reminders` section of a things-to-do View
 *   (`raiseReminders`); the banner shows those not dismissed (design:D239).
 */
import { dueReminders, resolveTrip, thingsToDoRows } from '@trip/core';
import type { DueReminder, LatLon, LoadOk, ThingRow, ViewSection } from '@trip/core';

/** A gap between two checks longer than this counts as the app closed (design:D238). */
export const OPEN_GAP_MS = 120_000;
/** The tick that watches the clock: a change is noticed within one or two ticks. */
export const TICK_MS = 1_000;
/** The periodic check, in ticks: at least every 30 s while the page runs. */
export const PERIOD_TICKS = 30;
/** How far the clock may drift from the ticks before it counts as changed. */
const JUMP_MS = 1_500;
/** The kv key of the layer's record. */
export const REMINDERS_KV = 'reminders';
/** The resolved settings a check hands `dueReminders`. */
export const REMINDER_SETTING_KEYS: readonly string[] = [
  'calendar.task_alarm_minutes',
  'calendar.allday_alarm_time',
  'checkin.max_accuracy_m',
  'todo.prep_horizon_days',
];
/** The leading section's id and label in a things-to-do View. */
export const REMINDERS_SECTION = 'reminders';
export const REMINDERS_LABEL = 'Reminders';

/**
 * The `lastOpenMs` to hand `dueReminders` from the previous check's clock: `-Infinity` (closed
 * since forever, so every reminder time passed is unchecked; design:D242) with no record or a
 * clock that moved backwards; undefined (open throughout) for a gap of at most `OPEN_GAP_MS`;
 * else the previous check (closed over `(prevCheckMs, nowMs]`).
 */
export function lastOpenFor(
  prevCheckMs: number | null | undefined,
  nowMs: number,
): number | undefined {
  if (prevCheckMs === null || prevCheckMs === undefined) return Number.NEGATIVE_INFINITY;
  if (nowMs < prevCheckMs) return Number.NEGATIVE_INFINITY;
  return nowMs - prevCheckMs > OPEN_GAP_MS ? prevCheckMs : undefined;
}

/** The reminders to raise as notifications now, in input order: `fire` and not yet notified. */
export function toNotify(
  due: readonly DueReminder[],
  notified: ReadonlySet<string>,
): DueReminder[] {
  return due.filter((r) => r.state === 'fire' && !notified.has(r.id));
}

/** The layer's stored record. */
export interface ReminderRecord {
  /** The last check's clock (ms): the last instant the app was known open. */
  lastCheckMs: number | null;
  notified: string[];
  /** Ids seen as `fire` at a check: listed until dismissed or ticked (design:D243). */
  fired: string[];
  missed: string[];
  /** Time-and-location ids decided `passed`: final, never notified or listed (design:D242). */
  passed: string[];
  dismissed: string[];
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** A stored record read leniently: anything unreadable is an empty record. */
export function asRecord(raw: unknown): ReminderRecord {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const last = o['lastCheckMs'];
  return {
    lastCheckMs: typeof last === 'number' && Number.isFinite(last) ? last : null,
    notified: strings(o['notified']),
    fired: strings(o['fired']),
    missed: strings(o['missed']),
    passed: strings(o['passed']),
    dismissed: strings(o['dismissed']),
  };
}

/** One due reminder as the banner and Stuff To Do show it. */
export interface ReminderItem {
  /** The occurrence id (`<trip>.<task>.<occurrence>`): the notification tag. */
  id: string;
  /** The Task's text. */
  title: string;
  tripName: string;
  missed: boolean;
  dismissed: boolean;
  /** The Task's things-to-do row (absent when the source has none). */
  row?: ThingRow;
}

/** A things-to-do row's `<trip>.<task>` key (a Task row's id is `<trip>/task/<task>[@<occ>]`). */
function rowTaskKey(row: ThingRow): string | undefined {
  if (row.kind !== 'task') return undefined;
  const prefix = `${row.trip}/task/`;
  if (!row.id.startsWith(prefix)) return undefined;
  const rest = row.id.slice(prefix.length);
  const at = rest.indexOf('@');
  return `${row.trip}.${at < 0 ? rest : rest.slice(0, at)}`;
}

/** A reminder's `<trip>.<task>` key: its id less `.<occurrence>`. */
const reminderTaskKey = (r: { id: string; occurrence: string }): string =>
  r.id.slice(0, r.id.length - r.occurrence.length - 1);

/**
 * A things-to-do View's sections with the due reminders' rows raised to a leading `reminders`
 * section (one row per Task), taken out of the sections they were in; empty sections dropped.
 */
export function raiseReminders(
  sections: readonly ViewSection[],
  items: readonly ReminderItem[],
): ViewSection[] {
  const raised: ThingRow[] = [];
  const keys = new Set<string>();
  for (const item of items) {
    if (item.row === undefined) continue;
    const key = rowTaskKey(item.row);
    if (key === undefined || keys.has(key)) continue;
    keys.add(key);
    raised.push({ ...item.row, reminder: item.missed ? 'missed' : 'fire' });
  }
  if (raised.length === 0) return [...sections];
  const rest = sections
    .map((s) => ({
      ...s,
      items: s.items.filter((row) => {
        const key = rowTaskKey(row as ThingRow);
        return key === undefined || !keys.has(key);
      }),
    }))
    .filter((s) => s.items.length > 0);
  return [{ section: REMINDERS_SECTION, label: REMINDERS_LABEL, items: raised }, ...rest];
}

/**
 * A reminder's Task text and trip name from the loaded data (`key` is `<trip>.<task>`), for an
 * item no things-to-do row names: the resolved Task's text (else its id) and the trip's name
 * (else its id).
 */
export function reminderLabel(
  load: LoadOk,
  key: string,
  opts: {
    nowMs: number;
    deviceZone: string;
    homeTz?: string | undefined;
    builtinTasks?: Record<string, unknown> | undefined;
  },
): { title: string; tripName: string } {
  const trips = load.collections['trips'] ?? {};
  const trip = Object.keys(trips)
    .filter((t) => key.startsWith(`${t}.`))
    .sort((a, b) => b.length - a.length)[0];
  if (trip === undefined) return { title: key, tripName: '' };
  const task = key.slice(trip.length + 1);
  const rec = trips[trip];
  const name =
    typeof rec === 'object' && rec !== null ? (rec as Record<string, unknown>)['name'] : undefined;
  const tripName = typeof name === 'string' && name !== '' ? name : trip;
  let title = task;
  try {
    const resolved = resolveTrip(
      {
        load,
        nowMs: opts.nowMs,
        deviceZone: opts.deviceZone,
        ...(opts.homeTz === undefined ? {} : { homeTz: opts.homeTz }),
        ...(opts.builtinTasks === undefined ? {} : { builtinTasks: opts.builtinTasks }),
      },
      trip,
    );
    const text = resolved.derived.tasks.find((t) => t.id === task)?.text;
    if (typeof text === 'string' && text !== '') title = text;
  } catch {
    // Unresolvable: the Task's id stands in.
  }
  return { title, tripName };
}

/** What a check reads from the app: the loaded data and its context, or undefined with none. */
export interface CheckInput {
  load: LoadOk;
  deviceZone: string;
  homeTz?: string | undefined;
  /** The Location Service's last fix, or null when unknown or location is off. */
  location: LatLon | null;
  /** Resolved settings by full key (`calendar.*`, `checkin.max_accuracy_m`, `todo.*`). */
  settings: Readonly<Record<string, unknown>>;
  builtinTasks?: Record<string, unknown> | undefined;
}

export interface ReminderLayerOptions {
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  input(): CheckInput | undefined;
  /** Shows a notification; resolves true once shown, false when it can't be (no permission). */
  notify(n: { tag: string; title: string; body: string }): Promise<boolean>;
  /** The due items changed: redraw. */
  onChange(): void;
  /** The clock (the bridge's frozen one in test builds). */
  now?: () => number;
}

/** The in-app reminder layer: its checks, its record and its due items. */
export class ReminderLayer {
  private readonly o: ReminderLayerOptions;
  private record: ReminderRecord | undefined;
  private due: ReminderItem[] = [];
  private checks = 0;
  private running: Promise<void> | undefined;
  private again = false;
  /** The clock and tick count at the last tick and the last check (the tick loop's). */
  private lastTickWall: number | undefined;
  private ticksSinceCheck = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(o: ReminderLayerOptions) {
    this.o = o;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private async loaded(): Promise<ReminderRecord> {
    this.record ??= asRecord(await this.o.kv.get(REMINDERS_KV).catch(() => undefined));
    return this.record;
  }

  /** Runs a check now; a call while one runs queues one more after it. */
  check(): Promise<void> {
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    const run = (async () => {
      try {
        let more = true;
        while (more) {
          this.again = false;
          await this.checkOnce();
          more = this.rerun();
        }
      } finally {
        this.running = undefined;
      }
    })();
    this.running = run;
    return run;
  }

  /** Whether a check was asked for while the last one ran. */
  private rerun(): boolean {
    return this.again;
  }

  private async checkOnce(): Promise<void> {
    const input = this.o.input();
    // No data: nothing to check, and the gap since the last real check is kept.
    if (input === undefined) return;
    const rec = await this.loaded();
    const nowMs = this.now();
    const lastOpenMs = lastOpenFor(rec.lastCheckMs, nowMs);
    const opts = {
      nowMs,
      deviceZone: input.deviceZone,
      homeTz: input.homeTz,
      builtinTasks: input.builtinTasks,
    };
    const due = dueReminders(input.load, {
      ...opts,
      location: input.location,
      settings: input.settings,
      ...(lastOpenMs === undefined ? {} : { lastOpenMs }),
    });
    const horizon = input.settings['todo.prep_horizon_days'];
    const rows = new Map<string, ThingRow>();
    for (const row of thingsToDoRows(input.load, {
      ...opts,
      location: null,
      ...(typeof horizon === 'number' ? { prepHorizonDays: horizon } : {}),
    })) {
      const key = rowTaskKey(row);
      if (key !== undefined) rows.set(key, row);
    }
    // Only ids still due are kept: a ticked occurrence or a trip no longer relevant drops out.
    const live = new Set(due.map((r) => r.id));
    const keep = (ids: readonly string[]): Set<string> => new Set(ids.filter((id) => live.has(id)));
    const notified = keep(rec.notified);
    // A notified id fired too (a record from before `fired` was kept lacks it).
    const fired = new Set([...keep(rec.fired), ...notified]);
    const missed = keep(rec.missed);
    const passed = keep(rec.passed);
    const dismissed = keep(rec.dismissed);
    for (const r of due) {
      if (passed.has(r.id)) continue;
      if (r.state === 'fire') {
        if (!missed.has(r.id)) fired.add(r.id);
      } else if (fired.has(r.id)) continue;
      else if (r.state === 'missed') missed.add(r.id);
      else if (r.state === 'passed' && !missed.has(r.id)) passed.add(r.id);
    }
    const labels = new Map<string, { title: string; tripName: string }>();
    const labelOf = (key: string): { title: string; tripName: string } => {
      let l = labels.get(key);
      if (l === undefined) {
        l = reminderLabel(input.load, key, opts);
        labels.set(key, l);
      }
      return l;
    };
    const itemOf = (r: DueReminder): ReminderItem => {
      const key = reminderTaskKey(r);
      const row = rows.get(key);
      const label = row === undefined ? labelOf(key) : undefined;
      return {
        id: r.id,
        title: row?.title ?? label?.title ?? r.id,
        tripName: row?.trip_name ?? label?.tripName ?? '',
        missed: missed.has(r.id),
        dismissed: dismissed.has(r.id),
        ...(row === undefined ? {} : { row }),
      };
    };
    // A missed or passed one is decided: it is never notified, even if the user is there later.
    for (const r of toNotify(due, new Set([...notified, ...missed, ...passed]))) {
      const item = itemOf(r);
      const shown = await this.o
        .notify({ tag: r.id, title: item.title, body: item.tripName })
        .catch(() => false);
      if (shown) notified.add(r.id);
    }
    // A Dismiss made while this check awaited is kept (it wrote `this.record`).
    for (const id of this.record?.dismissed ?? []) if (live.has(id)) dismissed.add(id);
    this.record = {
      lastCheckMs: nowMs,
      notified: [...notified],
      fired: [...fired],
      missed: [...missed],
      passed: [...passed],
      dismissed: [...dismissed],
    };
    this.due = due.filter((r) => missed.has(r.id) || fired.has(r.id)).map(itemOf);
    this.checks += 1;
    this.lastTickWall = nowMs;
    this.ticksSinceCheck = 0;
    await this.o.kv.set(REMINDERS_KV, this.record).catch(() => undefined);
    this.o.onChange();
  }

  /** The due items (fire or missed), dismissed or not: Stuff To Do's `reminders` section. */
  dueItems(): readonly ReminderItem[] {
    return this.due;
  }

  /** The banner's items: the due ones not dismissed, the missed ones first (they wait on the user). */
  bannerItems(): ReminderItem[] {
    const shown = this.due.filter((i) => !i.dismissed);
    return [...shown.filter((i) => i.missed), ...shown.filter((i) => !i.missed)];
  }

  /** Dismisses an item from the banner, kept across reloads. */
  async dismiss(id: string): Promise<void> {
    const rec = await this.loaded();
    if (!rec.dismissed.includes(id)) {
      this.record = { ...rec, dismissed: [...rec.dismissed, id] };
    }
    this.due = this.due.map((i) => (i.id === id ? { ...i, dismissed: true } : i));
    this.o.onChange();
    await this.o.kv.set(REMINDERS_KV, this.record).catch(() => undefined);
  }

  /** The bridge's snapshot: `{lastOpenMs, notified, checks}`. */
  async current(): Promise<{ lastOpenMs: number | null; notified: string[]; checks: number }> {
    const rec = await this.loaded();
    return { lastOpenMs: rec.lastCheckMs, notified: [...rec.notified], checks: this.checks };
  }

  /**
   * One tick of the clock watch: a check when the clock moved more than `JUMP_MS` away from what
   * the ticks account for (set forward, backward or unfrozen), or `PERIOD_TICKS` ticks passed.
   */
  tick(): void {
    const wall = this.now();
    this.ticksSinceCheck += 1;
    const prev = this.lastTickWall;
    this.lastTickWall = wall;
    const jumped = prev !== undefined && Math.abs(wall - prev - TICK_MS) > JUMP_MS;
    if (jumped || this.ticksSinceCheck >= PERIOD_TICKS) void this.check().catch(() => undefined);
  }

  /** Starts the tick loop (idempotent). */
  start(): void {
    this.timer ??= setInterval(() => {
      this.tick();
    }, TICK_MS);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}
