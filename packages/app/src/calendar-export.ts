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

/**
 * One export of `trip` as of its dates `now`: the `SEQUENCE` it carries and the record after it.
 * A re-export bumps `SEQUENCE` and takes the new dates (the prompt goes); a plain export (the
 * trip or one item) keeps `SEQUENCE` and, once a record exists, leaves it as it is, so a prompt
 * stays until the user re-exports. The first export of a trip records its dates at `SEQUENCE` 0.
 */
export function planExport(
  state: ExportState,
  trip: string,
  now: TripDates,
  reexport: boolean,
): { sequence: number; next: ExportState } {
  const r = state[trip];
  if (r === undefined) {
    return { sequence: 0, next: { ...state, [trip]: { ...now, sequence: 0 } } };
  }
  if (!reexport) return { sequence: r.sequence, next: state };
  const sequence = r.sequence + 1;
  return { sequence, next: { ...state, [trip]: { ...now, sequence } } };
}

/** The file name: `<trip>.ics`, or `<trip>.<task>.ics` for one Task. */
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

/**
 * Hands the `.ics` over (DESIGN §14.2): through the share sheet when the platform can share
 * files, else as a download. `true` once handed over; `false` when the user dismissed the share
 * sheet (nothing is downloaded then). A share that fails otherwise falls back to the download.
 */
export async function handOver(
  file: { name: string; text: string },
  parts: HandOverParts,
): Promise<boolean> {
  const { share, canShare } = parts;
  if (typeof share === 'function' && typeof canShare === 'function' && typeof File === 'function') {
    const data: ShareData = { files: [new File([file.text], file.name, { type: ICS_TYPE })] };
    if (canShare(data)) {
      try {
        await share(data);
        return true;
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
  return true;
}
