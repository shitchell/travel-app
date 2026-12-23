/**
 * The app's check-in glue (chunk 45 S4, S5, R7P-05): the detection context from the drawn data,
 * the muted places ("Don't ask for this place"), the Diagnostics "Location" block, and the
 * check-in sheet's mount point.
 */
import { checkinCandidates, resolvedSettings } from '@trip/core';
import type { CheckinCandidate, Fix, LoadOk, SettingsStack } from '@trip/core';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { LocationContext, LocationService } from './location.js';
import type { LocationPermission } from './platform.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the context reads of the app's data (the cached view, pending outbox ops included). */
export interface CheckinData {
  user: string | undefined;
  files: Record<string, unknown>;
  collections: Record<string, Record<string, unknown>>;
  loaded?: LoadOk;
}

/** The activities `user` set to "Don't ask for this place" (`<user>/state/checkin.json`; S2). */
export function mutedPlaces(files: Record<string, unknown>, user: string): string[] {
  const doc = files[`${user}/state/checkin.json`];
  const mine = isObj(doc) ? doc[user] : undefined;
  if (!isObj(mine)) return [];
  return Object.keys(mine)
    .filter((a) => {
      const rec = mine[a];
      return isObj(rec) && rec['dont_ask'] === true;
    })
    .sort();
}

/**
 * The detection context for `data` (S4): the candidates in the `checkin.candidates` scope, the
 * settings, the user's visits and muted places. `settingsFor` reads the current settings stack:
 * the app has no trip settings layer yet, so the trip context rule (§15.5) adds nothing.
 */
export function locationContext(
  data: CheckinData,
  stack: SettingsStack,
  nowMs: number,
  deviceZone: string,
): LocationContext | undefined {
  const { loaded, user } = data;
  if (loaded === undefined || user === undefined) return undefined;
  const flat = resolvedSettings(stack);
  const scope = flat['checkin.candidates'] === 'catalog' ? 'catalog' : 'trip';
  // The home zone (chunk 46 S1), the zone chain's step before the device zone.
  const home = flat['calendar.home_tz'];
  const homeTz = typeof home === 'string' && home !== '' ? home : undefined;
  return {
    candidates: checkinCandidates(loaded, { scope, nowMs, deviceZone, homeTz }),
    settingsFor: () => flat,
    deviceZone,
    user,
    visits: Object.values(data.collections['visits'] ?? {}).filter(isObj),
    dontAsk: mutedPlaces(data.files, user),
  };
}

const PERMISSION_TEXT: Readonly<Record<LocationPermission, string>> = {
  granted: 'Allowed',
  prompt: 'Not asked yet',
  denied: 'Blocked',
  unsupported: 'Not available in this browser',
};

export function permissionText(p: LocationPermission | undefined): string {
  return p === undefined ? 'Checking…' : PERMISSION_TEXT[p];
}

/** The Diagnostics "Location" block (R7P-05): the state rows and one line per kept fix. */
export interface LocationDiagnostics {
  rows: [string, string][];
  fixes: string[];
}

export function locationDiagnostics(
  svc: LocationService,
  name: (activity: string) => string,
  zone: string,
): LocationDiagnostics {
  const time = (ms: number): string =>
    new Date(ms).toLocaleTimeString(undefined, { timeZone: zone, hour12: false });
  return {
    rows: [
      ['Use location', svc.enabledNow() ? 'On' : 'Off'],
      ['Permission', permissionText(svc.permissionNow())],
      ['Watching', svc.watching() ? 'Yes' : 'No'],
    ],
    fixes: svc.keptFixes().map((f) => {
      const near =
        f.nearest === undefined
          ? 'no place nearby'
          : `${String(Math.round(f.nearest.dist_m))} m from ${name(f.nearest.activity)}`;
      return `${time(f.atMs)} · accuracy ${String(Math.round(f.acc_m))} m · ${near}`;
    }),
  };
}

/** The Diagnostics page's "Location" section. */
export function locationBlock(d: LocationDiagnostics): ComponentChildren {
  return h('section', { 'aria-labelledby': 'diagnostics-location' }, [
    h('h3', { id: 'diagnostics-location' }, 'Location'),
    h('table', { 'aria-labelledby': 'diagnostics-location' }, [
      h(
        'tbody',
        null,
        d.rows.map(([label, value]) =>
          h('tr', { key: label }, [h('th', { scope: 'row' }, label), h('td', null, value)]),
        ),
      ),
    ]),
    d.fixes.length === 0
      ? h('p', { class: 'muted' }, [
          'No location readings yet. Turn on Use location in ',
          h('a', { href: '#/p/settings/location-check-ins' }, 'Settings › Location & check-ins'),
          '.',
        ])
      : h(
          'ol',
          { 'aria-label': 'Recent location readings' },
          d.fixes.map((f, i) => h('li', { key: String(i) }, f)),
        ),
  ]);
}

/** The open check-in prompt, as the shell holds it. */
export interface CheckinPrompt {
  candidate: CheckinCandidate;
  fix: Fix;
  name: string;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** `ms` as an instant written with the device's offset (S5: `2026-11-08T10:06:00.000-05:00`). */
export function localInstant(ms: number): string {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  const abs = Math.abs(off);
  const zone = `${off < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return (
    `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `.${pad(d.getMilliseconds(), 3)}${zone}`
  );
}

/**
 * The Add visit sheet's instant (S6): `date` (`YYYY-MM-DD`) at `time` (`HH:MM`) in the device
 * zone; with no time, now when the date is today, else noon. Undefined for a malformed date.
 */
export function visitInstant(date: string, time: string, nowMs: number): string | undefined {
  const dm = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date);
  if (dm === null) return undefined;
  const [y, m, d] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const tm = /^(\d\d):(\d\d)$/.exec(time);
  if (tm === null) {
    if (time !== '') return undefined;
    if (localInstant(nowMs).slice(0, 10) === date) return localInstant(nowMs);
    return localInstant(new Date(y, m - 1, d, 12, 0).getTime());
  }
  return localInstant(new Date(y, m - 1, d, Number(tm[1]), Number(tm[2])).getTime());
}

/**
 * The record page's revisit line (S6; `visit_count` / `last_visit` over the drawn visits, which
 * hold queued ones too): "Visited N time(s) · last <date>" or "Not visited yet". The date is the
 * latest visit's own calendar date (its instant is written with the offset where it was made).
 */
export function visitSummary(visits: Obj, activity: string): string {
  let count = 0;
  let last: { ms: number; at: string } | undefined;
  for (const v of Object.values(visits)) {
    if (!isObj(v) || v['activity'] !== activity) continue;
    count += 1;
    const at = v['at'];
    const ms = typeof at === 'string' ? Date.parse(at) : Number.NaN;
    if (typeof at === 'string' && !Number.isNaN(ms) && (last === undefined || ms > last.ms)) {
      last = { ms, at };
    }
  }
  if (count === 0) return 'Not visited yet';
  const times = `Visited ${String(count)} ${count === 1 ? 'time' : 'times'}`;
  return last === undefined ? times : `${times} · last ${last.at.slice(0, 10)}`;
}

export interface SheetProps {
  /** The dialog's accessible name (its heading). */
  title: string;
  /** Esc, the backdrop, or a cancel button: the caller closes it (by not drawing it). */
  onDismiss: () => void;
  children: ComponentChildren;
}

let sheetSeq = 0;

/**
 * The reusable sheet (S5): a bottom-anchored modal `<dialog>` opened with `showModal`; Esc and a
 * tap on the backdrop call `onDismiss`. Closing is the caller's: it stops drawing the sheet.
 */
export function Sheet({ title, onDismiss, children }: SheetProps): ComponentChildren {
  const ref = useRef<HTMLDialogElement>(null);
  const [titleId] = useState(() => `sheet-title-${String(++sheetSeq)}`);
  useEffect(() => {
    const d = ref.current;
    if (d !== null && !d.open) d.showModal();
  }, []);
  return h(
    'dialog',
    {
      ref,
      class: 'sheet',
      'aria-labelledby': titleId,
      onCancel: (e: Event) => {
        e.preventDefault();
        onDismiss();
      },
      // The dialog's own box is all backdrop: its content sits in `.sheet-body`.
      onClick: (e: MouseEvent) => {
        if (e.target === e.currentTarget) onDismiss();
      },
    },
    h('div', { class: 'sheet-body' }, [h('h2', { id: titleId }, title), children]),
  );
}

/** A rating option's label: the ends say what they mean (UX-06). */
const ratingLabel = (n: number): string =>
  n === 1 ? '1 (poor)' : n === 5 ? '5 (great)' : String(n);

/**
 * The optional 1-5 enjoyment rating, a labelled radio group. "No rating" comes first and is the
 * default; choosing it again clears a picked rating, and no rating is written (UX-06).
 */
function RatingField({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (n: number | undefined) => void;
}): ComponentChildren {
  const [base] = useState(() => `rating-${String(++sheetSeq)}`);
  const option = (key: string, n: number | undefined, label: string): ComponentChildren =>
    h('label', { key }, [
      h('input', {
        type: 'radio',
        name: base,
        value: key,
        checked: value === n,
        onChange: () => {
          onChange(n);
        },
      }),
      ` ${label}`,
    ]);
  return h('div', { role: 'radiogroup', 'aria-labelledby': `${base}-label`, class: 'rating' }, [
    h('p', { id: `${base}-label` }, 'How was it? (optional)'),
    h('div', { class: 'rating-options' }, [
      option('none', undefined, 'No rating'),
      ...[1, 2, 3, 4, 5].map((n) => option(String(n), n, ratingLabel(n))),
    ]),
  ]);
}

/**
 * A busy flag for one pending write (UX-03, COR-7): `run` starts it unless one is pending (a ref,
 * so a second tap before the redraw is refused too); `busy` disables the controls meanwhile.
 */
function useBusy(): {
  busy: boolean;
  isBusy: () => boolean;
  run: (work: () => Promise<void>) => void;
} {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const run = (work: () => Promise<void>): void => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    void work().finally(() => {
      pending.current = false;
      setBusy(false);
    });
  };
  return { busy, isBusy: () => pending.current, run };
}

/** `run`'s problems, or its error as one problem. */
const settle = (run: () => Promise<string[]>): Promise<string[]> =>
  run().catch((err: unknown) => [err instanceof Error ? err.message : String(err)]);

function problemsNode(problems: readonly string[]): ComponentChildren {
  return problems.length === 0 ? null : h('p', { role: 'alert' }, problems.join('; '));
}

export interface CheckinSheetProps {
  prompt: CheckinPrompt;
  /** "Check in": queues the visit; `[]` once queued (the shell closes the sheet), else problems. */
  onCheckIn: (enjoyment: number | undefined) => Promise<string[]>;
  /** "Not now" (also Esc and the backdrop): snoozes the place and closes. */
  onNotNow: () => void;
  /** "Don't ask for this place": queues S2's op; `[]` once queued, else problems. */
  onDontAsk: () => Promise<string[]>;
}

/** The check-in sheet (S5): a rating, Check in, Not now, Don't ask for this place. */
export function CheckinSheet({
  prompt,
  onCheckIn,
  onNotNow,
  onDontAsk,
}: CheckinSheetProps): ComponentChildren {
  const [rating, setRating] = useState<number | undefined>(undefined);
  const [problems, setProblems] = useState<string[]>([]);
  const { busy, isBusy, run } = useBusy();
  const act = (work: () => Promise<string[]>) => (): void => {
    run(async () => {
      setProblems(await settle(work));
    });
  };
  // COR-7: Not now (and Esc, the backdrop) waits while a write is pending.
  const notNow = (): void => {
    if (!isBusy()) onNotNow();
  };
  return h(Sheet, {
    title: `Check in at ${prompt.name}?`,
    onDismiss: notNow,
    children: [
      h(RatingField, { value: rating, onChange: setRating }),
      problemsNode(problems),
      h('div', { class: 'dialog-actions' }, [
        h(
          'button',
          { type: 'button', disabled: busy, onClick: act(() => onCheckIn(rating)) },
          'Check in',
        ),
        h(
          'button',
          { type: 'button', class: 'secondary', disabled: busy, onClick: notNow },
          'Not now',
        ),
        h(
          'button',
          { type: 'button', class: 'secondary', disabled: busy, onClick: act(onDontAsk) },
          "Don't ask for this place",
        ),
      ]),
    ],
  });
}

/** What the Add visit sheet hands back: the instant in the device zone, a rating, a note. */
export interface ManualVisit {
  at: string;
  enjoyment?: number;
  note?: string;
}

/** What the record page's check-in controls call (S6); the shell confirms with a status. */
export interface CheckinActions {
  /** "Check in": a visit now (`source: manual`); `[]` once queued, else problems. */
  checkIn(activity: string): Promise<string[]>;
  /** "Add visit…": a visit at a chosen time (`source: manual`); `[]` once queued, else problems. */
  addVisit(activity: string, visit: ManualVisit): Promise<string[]>;
}

/** The Add visit sheet (S6): a date (default today), an optional time, a rating and a note. */
export function AddVisitSheet({
  name,
  onAdd,
  onCancel,
}: {
  name: string;
  onAdd: (visit: ManualVisit) => Promise<string[]>;
  onCancel: () => void;
}): ComponentChildren {
  const [date, setDate] = useState(() => localInstant(Date.now()).slice(0, 10));
  const [time, setTime] = useState('');
  const [note, setNote] = useState('');
  const [rating, setRating] = useState<number | undefined>(undefined);
  const [problems, setProblems] = useState<string[]>([]);
  const { busy, run } = useBusy();
  const [base] = useState(() => `add-visit-${String(++sheetSeq)}`);
  const field = (id: string, label: string, input: ComponentChildren): ComponentChildren =>
    h('p', { class: 'sheet-field' }, [h('label', { for: `${base}-${id}` }, label), input]);
  const submit = (e: Event): void => {
    e.preventDefault();
    const at = visitInstant(date, time, Date.now());
    if (at === undefined) {
      setProblems(['Enter a date (and a time as HH:MM, or none).']);
      return;
    }
    const text = note.trim();
    run(async () => {
      setProblems(
        await settle(() =>
          onAdd({
            at,
            ...(rating === undefined ? {} : { enjoyment: rating }),
            ...(text === '' ? {} : { note: text }),
          }),
        ),
      );
    });
  };
  return h(Sheet, {
    title: `Add visit to ${name}`,
    onDismiss: onCancel,
    children: h('form', { onSubmit: submit }, [
      field(
        'date',
        'Date',
        h('input', {
          id: `${base}-date`,
          type: 'date',
          required: true,
          value: date,
          onInput: (e: Event) => {
            setDate((e.currentTarget as HTMLInputElement).value);
          },
        }),
      ),
      field(
        'time',
        'Time (optional)',
        h('input', {
          id: `${base}-time`,
          type: 'time',
          value: time,
          onInput: (e: Event) => {
            setTime((e.currentTarget as HTMLInputElement).value);
          },
        }),
      ),
      h(RatingField, { value: rating, onChange: setRating }),
      field(
        'note',
        'Note (optional)',
        h('input', {
          id: `${base}-note`,
          type: 'text',
          value: note,
          onInput: (e: Event) => {
            setNote((e.currentTarget as HTMLInputElement).value);
          },
        }),
      ),
      problemsNode(problems),
      h('div', { class: 'dialog-actions' }, [
        h('button', { type: 'submit', disabled: busy }, 'Add visit'),
        h('button', { type: 'button', class: 'secondary', onClick: onCancel }, 'Cancel'),
      ]),
    ]),
  });
}

/**
 * The Activity record page's check-in block (S6): the revisit line, "Check in" and "Add visit…".
 * The confirmation is the shell's status.
 */
export function ActivityVisits({
  activity,
  name,
  visits,
  actions,
}: {
  activity: string;
  name: string;
  visits: Obj;
  actions: CheckinActions;
}): ComponentChildren {
  const [adding, setAdding] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const { busy, run } = useBusy();
  const [headId] = useState(() => `visits-${String(++sheetSeq)}`);
  // UX-04: a region named by its heading, an h3 under the record's h2.
  return h('section', { class: 'activity-visits', 'aria-labelledby': headId }, [
    h('h3', { id: headId }, 'Visits'),
    h('p', null, visitSummary(visits, activity)),
    problemsNode(problems),
    h('div', { class: 'dialog-actions' }, [
      h(
        'button',
        {
          type: 'button',
          disabled: busy,
          onClick: () => {
            run(async () => {
              setProblems(await settle(() => actions.checkIn(activity)));
            });
          },
        },
        'Check in',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'secondary',
          onClick: () => {
            setAdding(true);
          },
        },
        'Add visit…',
      ),
    ]),
    adding
      ? h(AddVisitSheet, {
          name,
          onAdd: async (visit) => {
            const p = await actions.addVisit(activity, visit);
            if (p.length === 0) setAdding(false);
            return p;
          },
          onCancel: () => {
            setAdding(false);
          },
        })
      : null,
  ]);
}
