/**
 * Reminder times and the in-app layer's due reminders (chunk 48, plan-v0.2 C27; DESIGN-v25 §14.1
 * "What a reminder is", "Reminder time", "How the location half fires"; §5.2 "One-offs and
 * occurrence keys", "Recurrence is bounded by the trip"; residue R7-01: the location half is the
 * Task field `remind_near`, see `remind-near.test.ts`).
 *
 * The API this file pins:
 *
 *   reminderTime(t: ResolvedTime | Occurrence | null,
 *                settings?: Record<string, unknown>): string | null
 *     timed (a local date-time, an instant, or an Occurrence): `at − calendar.task_alarm_minutes`
 *     (default 15); date-only: `calendar.allday_alarm_time` (default "08:00") on its date in the
 *     zone it resolved in, no further lead; null for no time. The result is a UTC ISO string in
 *     `Date.prototype.toISOString` form.
 *
 *   dueReminders(load: LoadOk, opts: {
 *     nowMs: number; deviceZone: string; homeTz?: string;
 *     location: { lat: number; lon: number } | null;   // the current fix, null when unknown
 *     lastOpenMs?: number;                              // see below
 *     settings?: Record<string, unknown>;               // resolved, by full key
 *     builtinTasks?: Record<string, unknown>;
 *   }): {
 *     id: string;            // `${trip}.${task}.${occurrence}`
 *     occurrence: string;    // a series: its occurrence key; a one-off: the §5.2 dedupe key (the
 *                            // due's local date-time, a date-only due at allday_alarm_time);
 *                            // location-only: `_`
 *     kind: 'time' | 'location' | 'both';
 *     remindAt: string | null;   // reminderTime(...); null for location-only
 *     near: { lat; lon; radius_m } | null;   // remindTarget(...) of `remind_near`; null if none
 *     state: 'fire' | 'missed' | 'pending' | 'passed';
 *   }[]
 *   over every Task of every task-relevant trip (§5.2; `taskRelevantTrips`), occurrences from
 *   C18's `occurrences()` (skips dropped, overrides applied). Ticked occurrences and ticked
 *   one-offs yield nothing; a Task with no time half and no location half yields nothing; `where`
 *   never makes a reminder location-gated.
 *
 * States (L0's decisions):
 * - time only: `fire` once remindAt ≤ now, else `pending`;
 * - location only: `fire` when `location` is inside the target (distance ≤ radius_m), else
 *   `pending` (outside, or location unknown);
 * - time and location: before remindAt `pending`; once remindAt ≤ now, `missed` if remindAt fell
 *   in (lastOpenMs, nowMs], else `fire` if `location` is inside the target, else `passed`
 *   (it came due while the app was open and the user was elsewhere or unlocated: it doesn't fire
 *   and isn't shown as missed).
 *
 * `lastOpenMs` semantics: the instant up to which the app is known to have been open and
 * checking location. The app was closed, so nothing could check location, over (lastOpenMs,
 * nowMs]. The in-app check passes `nowMs` (or omits it) while the app stays open; the first check
 * after an open or resume passes the instant the app was last open. Absent: the app has been
 * open throughout, nothing is missed.
 *
 * The fixture (synthetic): trip `2026-11-harbor-visit`, 2026-11-06..2026-11-08, one Leg at
 * `example.harbor` (Asia/Kolkata, +05:30); the device in UTC, so a Task with no `where` reads its
 * times as UTC wall clock.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as core from './index.js';
import { load, memorySource } from './index.js';
import type { LoadOk } from './index.js';

type Obj = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Obj;

function exported(name: string): (...args: unknown[]) => unknown {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as (...args: unknown[]) => unknown;
}

const iso = (y: number, mo: number, d: number, h: number, mi = 0): string =>
  new Date(Date.UTC(y, mo - 1, d, h, mi)).toISOString();
const ms = (y: number, mo: number, d: number, h: number, mi = 0): number =>
  Date.UTC(y, mo - 1, d, h, mi);

describe('reminderTime: one rule for every layer', () => {
  const rt = (t: unknown, settings?: Obj): unknown =>
    settings === undefined ? exported('reminderTime')(t) : exported('reminderTime')(t, settings);

  const timedKolkata = {
    type: 'local-datetime',
    wall: '2026-11-06T14:00',
    zone: 'Asia/Kolkata',
    instant: '2026-11-06T08:30:00.000Z',
  };
  const dateKolkata = {
    type: 'date',
    wall: '2026-11-07',
    zone: 'Asia/Kolkata',
    instant: '2026-11-06T18:30:00.000Z',
  };

  it('a timed due fires task_alarm_minutes (default 15) before its at', () => {
    expect(rt(timedKolkata)).toBe('2026-11-06T08:15:00.000Z');
  });

  it('an instant due fires 15 minutes before the instant', () => {
    const t = { type: 'instant', wall: null, zone: null, instant: '2026-11-06T06:00:00.000Z' };
    expect(rt(t)).toBe('2026-11-06T05:45:00.000Z');
  });

  it('calendar.task_alarm_minutes sets the lead: 90 minutes', () => {
    expect(rt(timedKolkata, { 'calendar.task_alarm_minutes': 90 })).toBe(
      '2026-11-06T07:00:00.000Z',
    );
  });

  it('calendar.task_alarm_minutes 0 fires at the due itself', () => {
    expect(rt(timedKolkata, { 'calendar.task_alarm_minutes': 0 })).toBe('2026-11-06T08:30:00.000Z');
  });

  it('a date-only due fires at allday_alarm_time (default 08:00) on its date in its zone', () => {
    // 08:00 in Kolkata (+05:30) is 02:30Z.
    expect(rt(dateKolkata)).toBe('2026-11-07T02:30:00.000Z');
  });

  it('a date-only due follows calendar.allday_alarm_time, with no further lead', () => {
    expect(
      rt(dateKolkata, { 'calendar.allday_alarm_time': '20:00', 'calendar.task_alarm_minutes': 45 }),
    ).toBe('2026-11-07T14:30:00.000Z');
  });

  it('a date-only due reads allday_alarm_time in that day’s offset (New York, DST end day)', () => {
    const t = {
      type: 'date',
      wall: '2026-11-01',
      zone: 'America/New_York',
      instant: '2026-11-01T04:00:00.000Z',
    };
    // 2026-11-01 08:00 is after the 02:00 fall-back: EST, -05:00.
    expect(rt(t)).toBe('2026-11-01T13:00:00.000Z');
  });

  it('an Occurrence fires 15 minutes before its (overridden) at', () => {
    const occ = {
      key: '2026-11-07T20:00',
      at: '2026-11-07T21:30',
      zone: 'UTC',
      instant: '2026-11-07T21:30:00.000Z',
      text: 'Take pills late',
      overridden: true,
      ticked: false,
    };
    expect(rt(occ)).toBe('2026-11-07T21:15:00.000Z');
  });

  it('no time is null', () => {
    expect(rt(null)).toBeNull();
  });
});

const TRIP = '2026-11-harbor-visit';
const ENDED = '2026-09-lake-day';
const UTC = 'UTC';
/** The fixture's default check: 2026-11-07 12:00Z, mid-trip. */
const NOW = ms(2026, 11, 7, 12);
/** `deck`'s reminder time: due 2026-11-07T18:00 UTC wall, 15 minutes before. */
const DECK_AT = ms(2026, 11, 7, 17, 45);
const AT_DECK = { lat: 10.012, lon: -40 };
const AT_MARKET = { lat: 20, lon: 20.001 }; // ~105 m from the market, inside its 300 m
const NEAR_MARKET = { lat: 20, lon: 20.005 }; // ~520 m, outside
const ELSEWHERE = { lat: 0, lon: 0 };

const TASKS: Obj[] = [
  { id: 'ferry', text: 'Confirm ferry tickets', due: '2026-11-06T14:00' },
  { id: 'bikes', text: 'Return rental bikes', due: '2026-11-07' },
  {
    id: 'pills',
    text: 'Take pills',
    repeat: 'FREQ=DAILY;BYHOUR=20',
    overrides: {
      '2026-11-06T20:00': { skip: true },
      '2026-11-07T20:00': { at: '2026-11-07T21:30', text: 'Take pills late' },
    },
  },
  { id: 'stretch', text: 'Stretch', repeat: 'FREQ=DAILY;BYHOUR=9' },
  { id: 'harbor', text: 'Pay harbor fee', due: '2026-11-06T10:00', where: ['example.harbor'] },
  { id: 'sim', text: 'Buy a SIM', remind_near: { location: 'example.market' } },
  {
    id: 'deck',
    text: 'Photograph the sunset',
    due: '2026-11-07T18:00',
    remind_near: { activity: 'demo.deck' },
  },
  { id: 'tickets', text: 'Print tickets', due: '2026-11-06T09:00' },
  { id: 'stall', text: 'Visit the spice stall', remind_near: { location: 'example.market' } },
  { id: 'souvenirs', text: 'Buy souvenirs' },
  { id: 'lookout', text: 'Find the lookout', where: ['example.harbor'] },
  { id: 'call', text: 'Call the guide', due: '2026-11-07T10:00Z' },
  { id: 'dock', text: 'Meet at the dock', due: '2026-11-07T10:00Z', where: ['example.harbor'] },
];

const TICKS: Obj = {
  task: {
    tickets: { _: { _: { done: true } } },
    stall: { _: { _: { done: true } } },
    stretch: { _: { '2026-11-07T09:00': { done: true } } },
  },
};

async function fixtureLoad(): Promise<LoadOk> {
  const catalog = {
    'locations.json': {
      $schema: 'urn:trip:schema:locations',
      'example.harbor': { name: 'Harbor', tz: 'Asia/Kolkata', geo: { lat: 10, lon: -40 } },
      'example.market': {
        name: 'Market',
        tz: 'Asia/Kolkata',
        geo: { lat: 20, lon: 20, radius_m: 300 },
      },
    },
    'activities.json': {
      $schema: 'urn:trip:schema:activities',
      'demo.deck': { name: 'Sunset deck', geo: { lat: 10.012, lon: -40 } },
    },
  };
  const user = {
    [`trips/${TRIP}.json`]: {
      $schema: 'urn:trip:schema:trips',
      [TRIP]: {
        name: 'Harbor visit',
        start: '2026-11-06',
        end: '2026-11-08',
        legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-08' }],
        tasks: TASKS,
      },
    },
    [`trips/${ENDED}.json`]: {
      $schema: 'urn:trip:schema:trips',
      [ENDED]: {
        name: 'Lake day',
        start: '2026-09-01',
        end: '2026-09-02',
        legs: [{ location: 'example.harbor', from: '2026-09-01', to: '2026-09-02' }],
        tasks: [{ id: 'cooler', text: 'Pack the cooler', due: '2026-09-01' }],
      },
    },
    'state/ticks.json': { $schema: 'urn:trip:schema:ticks', [TRIP]: TICKS },
  };
  const res = await load({
    builtin: readJson('defaults/manifest.json'),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      { root: '/~demo', source: memorySource(user) },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

interface Reminder {
  id: string;
  occurrence: string;
  kind: string;
  remindAt: string | null;
  near: unknown;
  state: string;
}

let loaded: LoadOk;
beforeAll(async () => {
  loaded = await fixtureLoad();
});

const due = (opts: Obj = {}): Reminder[] =>
  exported('dueReminders')(loaded, {
    nowMs: NOW,
    deviceZone: UTC,
    location: null,
    ...opts,
  }) as Reminder[];

const one = (list: Reminder[], id: string): Reminder | undefined => list.find((r) => r.id === id);
const ids = (list: Reminder[]): string[] => list.map((r) => r.id);
const rid = (task: string, occurrence: string): string => `${TRIP}.${task}.${occurrence}`;

describe('dueReminders: time-only Tasks', () => {
  it('a timed one-off is keyed by its due’s local date-time and reminds 15 minutes before', () => {
    expect(one(due(), rid('ferry', '2026-11-06T14:00'))).toEqual({
      id: rid('ferry', '2026-11-06T14:00'),
      occurrence: '2026-11-06T14:00',
      kind: 'time',
      remindAt: iso(2026, 11, 6, 13, 45),
      near: null,
      state: 'fire',
    });
  });

  it('it is pending a minute before its reminder time', () => {
    const r = one(due({ nowMs: ms(2026, 11, 6, 13, 44) }), rid('ferry', '2026-11-06T14:00'));
    expect(r?.state).toBe('pending');
  });

  it('it fires at exactly its reminder time', () => {
    const r = one(due({ nowMs: ms(2026, 11, 6, 13, 45) }), rid('ferry', '2026-11-06T14:00'));
    expect(r?.state).toBe('fire');
  });

  it('calendar.task_alarm_minutes moves the reminder time', () => {
    const r = one(
      due({ settings: { 'calendar.task_alarm_minutes': 5 } }),
      rid('ferry', '2026-11-06T14:00'),
    );
    expect(r?.remindAt).toBe(iso(2026, 11, 6, 13, 55));
  });

  it('a date-only one-off is keyed by its date at allday_alarm_time and reminds then', () => {
    expect(one(due(), rid('bikes', '2026-11-07T08:00'))).toMatchObject({
      occurrence: '2026-11-07T08:00',
      kind: 'time',
      remindAt: iso(2026, 11, 7, 8),
      state: 'fire',
    });
  });

  it('calendar.allday_alarm_time changes both the date-only key and its reminder time', () => {
    const list = due({ settings: { 'calendar.allday_alarm_time': '07:30' } });
    expect(one(list, rid('bikes', '2026-11-07T08:00'))).toBeUndefined();
    expect(one(list, rid('bikes', '2026-11-07T07:30'))).toMatchObject({
      remindAt: iso(2026, 11, 7, 7, 30),
    });
  });

  it('a Task with where but no remind_near is time-only in its place’s zone, never location-gated', () => {
    // 10:00 in Kolkata is 04:30Z; the user is far from the harbor and it still fires.
    expect(one(due({ location: ELSEWHERE }), rid('harbor', '2026-11-06T10:00'))).toMatchObject({
      kind: 'time',
      remindAt: iso(2026, 11, 6, 4, 15),
      near: null,
      state: 'fire',
    });
  });
});

describe('dueReminders: an instant due keeps its id when the device zone moves (§5.5, §14.1)', () => {
  const keyed = (task: string, zone: string): string[] =>
    ids(due({ deviceZone: zone })).filter((id) => id.startsWith(`${TRIP}.${task}.`));

  it('no where: keyed in UTC, the same id under UTC and Asia/Tokyo', () => {
    expect(keyed('call', UTC)).toEqual([rid('call', '2026-11-07T10:00')]);
    expect(keyed('call', 'Asia/Tokyo')).toEqual([rid('call', '2026-11-07T10:00')]);
  });

  it("with a where: keyed in the place's zone (10:00Z is 15:30 in Kolkata), under either device zone", () => {
    expect(keyed('dock', UTC)).toEqual([rid('dock', '2026-11-07T15:30')]);
    expect(keyed('dock', 'Asia/Tokyo')).toEqual([rid('dock', '2026-11-07T15:30')]);
  });
});

describe('dueReminders: recurring Tasks', () => {
  it('each occurrence gets its own id, keyed by occurrence key', () => {
    const list = ids(due());
    expect(list).toContain(rid('pills', '2026-11-07T20:00'));
    expect(list).toContain(rid('pills', '2026-11-08T20:00'));
    expect(one(due(), rid('pills', '2026-11-08T20:00'))).toMatchObject({
      occurrence: '2026-11-08T20:00',
      kind: 'time',
      remindAt: iso(2026, 11, 8, 19, 45),
      state: 'pending',
    });
  });

  it('a skipped occurrence yields no reminder', () => {
    expect(
      ids(due())
        .filter((id) => id.startsWith(`${TRIP}.pills.`))
        .sort(),
    ).toEqual([rid('pills', '2026-11-07T20:00'), rid('pills', '2026-11-08T20:00')]);
  });

  it("an override's changed at moves the reminder, keeping the original key", () => {
    // Originally 20:00 (reminder 19:45); moved to 21:30, so at 21:00 it is still pending.
    const r = one(due({ nowMs: ms(2026, 11, 7, 21) }), rid('pills', '2026-11-07T20:00'));
    expect(r).toMatchObject({ remindAt: iso(2026, 11, 7, 21, 15), state: 'pending' });
  });

  it('a ticked occurrence yields nothing; its siblings still remind', () => {
    const stretch = ids(due())
      .filter((id) => id.startsWith(`${TRIP}.stretch.`))
      .sort();
    expect(stretch).toEqual([
      rid('stretch', '2026-11-06T09:00'),
      rid('stretch', '2026-11-08T09:00'),
    ]);
  });
});

describe('dueReminders: what yields nothing', () => {
  it('a ticked one-off', () => {
    expect(ids(due()).some((id) => id.startsWith(`${TRIP}.tickets.`))).toBe(false);
  });

  it('a ticked location-only Task, even at its location', () => {
    expect(ids(due({ location: AT_MARKET })).some((id) => id.startsWith(`${TRIP}.stall.`))).toBe(
      false,
    );
  });

  it('a Task with neither a time half nor a location half', () => {
    expect(ids(due()).some((id) => id.startsWith(`${TRIP}.souvenirs.`))).toBe(false);
  });

  it('a Task with only a where (no due, no remind_near): where is not a location half', () => {
    const list = due({ location: { lat: 10, lon: -40 } });
    expect(ids(list).some((id) => id.startsWith(`${TRIP}.lookout.`))).toBe(false);
  });

  it('a Task on a trip that is not task-relevant', () => {
    const relevant = exported('taskRelevantTrips')(loaded, { nowMs: NOW, deviceZone: UTC });
    expect(relevant).not.toContain(ENDED); // the fixture's premise
    expect(ids(due()).some((id) => id.startsWith(`${ENDED}.`))).toBe(false);
  });
});

describe('dueReminders: location-only Tasks', () => {
  const SIM = rid('sim', '_');

  it('fires when the location is inside the target, with occurrence _ and no remindAt', () => {
    expect(one(due({ location: AT_MARKET }), SIM)).toEqual({
      id: SIM,
      occurrence: '_',
      kind: 'location',
      remindAt: null,
      near: { lat: 20, lon: 20, radius_m: 300 },
      state: 'fire',
    });
  });

  it('is pending when the location is outside the target', () => {
    expect(one(due({ location: NEAR_MARKET }), SIM)?.state).toBe('pending');
  });

  it('is pending when the location is unknown', () => {
    expect(one(due({ location: null }), SIM)?.state).toBe('pending');
  });

  it('is never missed: inside the target after a closed gap it fires', () => {
    expect(one(due({ location: AT_MARKET, lastOpenMs: NOW - 86_400_000 }), SIM)?.state).toBe(
      'fire',
    );
  });
});

describe('dueReminders: time-and-location Tasks', () => {
  const DECK = rid('deck', '2026-11-07T18:00');
  const at = (opts: Obj): Reminder | undefined => one(due(opts), DECK);

  it('carries kind both, its reminder time and its target', () => {
    expect(at({ nowMs: DECK_AT - 60_000, location: AT_DECK })).toEqual({
      id: DECK,
      occurrence: '2026-11-07T18:00',
      kind: 'both',
      remindAt: iso(2026, 11, 7, 17, 45),
      near: { lat: 10.012, lon: -40, radius_m: 100 },
      state: 'pending',
    });
  });

  it('before its reminder time it is pending, even at the location', () => {
    expect(at({ nowMs: ms(2026, 11, 7, 17, 30), location: AT_DECK })?.state).toBe('pending');
  });

  it('came due while the app was open (lastOpenMs = now) and the user is there: fire', () => {
    const now = ms(2026, 11, 7, 18);
    expect(at({ nowMs: now, lastOpenMs: now, location: AT_DECK })?.state).toBe('fire');
  });

  it('with lastOpenMs absent (open throughout) and the user there: fire', () => {
    expect(at({ nowMs: ms(2026, 11, 7, 18), location: AT_DECK })?.state).toBe('fire');
  });

  it('remindAt exactly at lastOpenMs is not in the closed gap: fire', () => {
    expect(at({ nowMs: ms(2026, 11, 7, 18), lastOpenMs: DECK_AT, location: AT_DECK })?.state).toBe(
      'fire',
    );
  });

  it('came due while open and the user is elsewhere: passed (not fired, not missed)', () => {
    expect(
      at({ nowMs: ms(2026, 11, 7, 18), lastOpenMs: ms(2026, 11, 7, 17, 50), location: ELSEWHERE })
        ?.state,
    ).toBe('passed');
  });

  it('came due while open and the location is unknown: passed', () => {
    expect(at({ nowMs: ms(2026, 11, 7, 18), location: null })?.state).toBe('passed');
  });

  it('remindAt passed while the app was closed (in (lastOpenMs, now]): missed, even at the location', () => {
    expect(
      at({ nowMs: ms(2026, 11, 7, 18), lastOpenMs: ms(2026, 11, 7, 17), location: AT_DECK })?.state,
    ).toBe('missed');
  });

  it('remindAt passed while the app was closed and the location is unknown: missed', () => {
    expect(
      at({ nowMs: ms(2026, 11, 7, 18), lastOpenMs: ms(2026, 11, 7, 17), location: null })?.state,
    ).toBe('missed');
  });

  it('a closed gap never makes a time-only reminder missed', () => {
    const r = one(
      due({ nowMs: ms(2026, 11, 7, 18), lastOpenMs: ms(2026, 11, 7, 17) }),
      rid('pills', '2026-11-08T20:00'),
    );
    expect(r?.state).toBe('pending');
    const ferry = one(
      due({ nowMs: ms(2026, 11, 7, 18), lastOpenMs: ms(2026, 11, 6, 12) }),
      rid('ferry', '2026-11-06T14:00'),
    );
    expect(ferry?.state).toBe('fire');
  });
});
