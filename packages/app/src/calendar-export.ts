/**
 * The in-app "Add to calendar" (chunk 48, plan-v0.2 C27 half B; DESIGN §14.2 "In-app Add to
 * calendar", §5.2 "When trip dates change"; design:D235, D237, D240). `core`'s `toICS()` writes
 * the `.ics`; this module keeps the per-trip export record that gives it its `SEQUENCE` and flags
 * a trip whose dates changed since it was exported, and hands the file over.
 *
 * The record, per trip, is the `start`/`end` the trip had when it was last exported in full by a
 * re-export (or first exported at all) and the `SEQUENCE` it went out with. It is local to the
 * device (the kv store), like the export it describes.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The kv key the per-trip export record is stored under. */
export const EXPORT_STATE_KEY = 'calendar-exports';

/** The `calendar.*` settings `toICS()` reads, resolved and passed to it. */
export const CALENDAR_SETTING_KEYS: readonly string[] = [
  'calendar.alarm_minutes',
  'calendar.task_alarm_minutes',
  'calendar.allday_alarm_time',
  'calendar.task_component',
  'calendar.todo_window_minutes',
];

/** Whether the per-item buttons show (DESIGN §14.2 Settings: "Add to calendar" on every item). */
export const ADD_ON_ITEMS_KEY = 'calendar.add_on_items';

export interface TripDates {
  start: string;
  end: string;
}

export interface ExportRecord extends TripDates {
  sequence: number;
}

export type ExportState = Readonly<Record<string, ExportRecord>>;

/** The stored record, read leniently: an entry that isn't one is dropped. */
export function readExportState(v: unknown): ExportState {
  if (!isObj(v)) return {};
  const out: Record<string, ExportRecord> = {};
  for (const [trip, r] of Object.entries(v)) {
    if (!isObj(r)) continue;
    const { start, end, sequence } = r;
    if (typeof start !== 'string' || typeof end !== 'string') continue;
    if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 0) continue;
    out[trip] = { start, end, sequence };
  }
  return out;
}

/** "Trip dates changed: re-export": the trip was exported and its `start` or `end` moved since. */
export function datesChanged(state: ExportState, trip: string, now: TripDates): boolean {
  const r = state[trip];
  return r !== undefined && (r.start !== now.start || r.end !== now.end);
}

/** What an export writes: the whole trip, the whole trip re-exported, or one item of it. */
export type ExportMode = 'trip' | 'reexport' | 'item';

/**
 * One export of `trip` as of its dates `now`: the `SEQUENCE` it carries and the record after it.
 * A re-export bumps `SEQUENCE` and takes the new dates (the prompt goes); a plain export keeps
 * `SEQUENCE` and, once a record exists, leaves it as it is, so a prompt stays until the user
 * re-exports. The first whole-trip export records its dates at `SEQUENCE` 0; an item export (a
 * Task or an event) never creates a record, so it never arms the prompt (design:D240).
 */
export function planExport(
  state: ExportState,
  trip: string,
  now: TripDates,
  mode: ExportMode,
): { sequence: number; next: ExportState } {
  const r = state[trip];
  if (r === undefined) {
    if (mode === 'item') return { sequence: 0, next: state };
    return { sequence: 0, next: { ...state, [trip]: { ...now, sequence: 0 } } };
  }
  if (mode !== 'reexport') return { sequence: r.sequence, next: state };
  const sequence = r.sequence + 1;
  return { sequence, next: { ...state, [trip]: { ...now, sequence } } };
}

/** Whether `toICS()` writes a Task: it has a `due` or a `repeat` (DESIGN §14.2 Mapping). */
export function taskOnCalendar(task: { due?: unknown; repeat?: unknown }): boolean {
  return typeof task.repeat === 'string' || (task.due !== undefined && task.due !== null);
}

/**
 * Whether the whole-trip export of a resolved trip holds an item (DESIGN §14.2 Mapping): a
 * Scheduled Activity among its events, an optional Activity with its own `at`, or a Task with a
 * `due` or a `repeat`. The trip page offers "Add to calendar" (and its re-export prompt) only then,
 * so it never hands over an empty calendar.
 */
export function hasCalendarItems(
  resolved: {
    trip: Obj;
    derived: { events: readonly string[]; tasks: readonly { due?: unknown; repeat?: unknown }[] };
  },
  activities: Obj,
): boolean {
  if (resolved.derived.events.length > 0) return true;
  if (resolved.derived.tasks.some(taskOnCalendar)) return true;
  const optional = resolved.trip['optional_activities'];
  return (Array.isArray(optional) ? (optional as unknown[]) : []).some((o) => {
    const a = isObj(o) ? o['activity'] : o;
    if (typeof a !== 'string') return false;
    const rec = activities[a];
    return isObj(rec) && typeof rec['at'] === 'string';
  });
}

/** The file name: `<trip>.ics`, or `<trip>.<item>.ics` for one item (a Task or an event). */
export function icsFileName(trip: string, task?: string): string {
  const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '-');
  return task === undefined ? `${safe(trip)}.ics` : `${safe(trip)}.${safe(task)}.ics`;
}

/** What `handOver` needs of the platform (the real `navigator` and a download in the app). */
export interface HandOverParts {
  share?: ((data: ShareData) => Promise<void>) | undefined;
  canShare?: ((data: ShareData) => boolean) | undefined;
  download(fileName: string, text: string, type: string): void;
}

export const ICS_TYPE = 'text/calendar';

/** The shell's notice after a download (a share says nothing: the share sheet was the answer). */
export function downloadedNotice(fileName: string): string {
  return `Downloaded ${fileName}: open it to add it to your calendar`;
}

/**
 * Hands the `.ics` over (DESIGN §14.2): through the share sheet when the platform can share
 * files, else as a download. `'shared'` or `'downloaded'` once handed over; `false` when the user
 * dismissed the share sheet (nothing is downloaded then). A share that fails otherwise falls back
 * to the download.
 */
export async function handOver(
  file: { name: string; text: string },
  parts: HandOverParts,
): Promise<'shared' | 'downloaded' | false> {
  const { share, canShare } = parts;
  if (typeof share === 'function' && typeof canShare === 'function' && typeof File === 'function') {
    const data: ShareData = { files: [new File([file.text], file.name, { type: ICS_TYPE })] };
    if (canShare(data)) {
      try {
        await share(data);
        return 'shared';
      } catch (e) {
        if (
          typeof e === 'object' &&
          e !== null &&
          (e as { name?: unknown }).name === 'AbortError'
        ) {
          return false;
        }
      }
    }
  }
  parts.download(file.name, file.text, ICS_TYPE);
  return 'downloaded';
}
