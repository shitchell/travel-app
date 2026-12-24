/**
 * Stuff To Do, the pure half (chunk 47, plan-v0.2 C26; spec `.ai/reports/47-stuff-to-do-spec.md`
 * calls 1, 3-6 and the amendments "Row sources", "Capture"; DESIGN-v25 §5.2 task-relevant trips,
 * §15.2, §15.4, §15.5 "Stuff To Do" row; residue R7-05). The `things-to-do` row source and the
 * shipped `now` View, evaluated with its scorer and sections, over a load built here by hand:
 * user `~demo`, synthetic coordinates near (10, -40) in America/New_York, clock T =
 * 2026-11-08 10:00 New York (15:00Z), the device at (10, -40).
 *
 * - `2026-11-harbor-visit` (11-06..11-12) is active at T. Tasks: "Confirm ferry tickets" due
 *   T+47h, "Pay harbor fees" due T+49h, "Return rental bikes" due 2026-11-11 (date-only).
 *   Optional Activities: "Near cove" 1.5 km (undated), "Far ridge" 2.5 km (undated), "Fishing
 *   pier" 0.56 km (undated, priority 5), "Sunset deck" 1.33 km (dated, T+8h). Scheduled: "Harbor
 *   boat tour" at T+1h, 0.56 km away.
 * - `2026-11-island-hop` (11-20..11-25) starts later; its prep Task "Book island lodging" is due
 *   T+24h. Task-relevant at T under `todo.prep_horizon_days` 30 (11-20 − 30 d ≤ 11-08), not under
 *   5 (11-15 > 11-08, and its earliest due is still ahead).
 * - `2026-10-old-trip` (10-01..10-05) ended, but its open Task "File expense report" is due
 *   2026-11-09: still task-relevant (§5.2, R2). `2026-09-lake-day` ended with nothing open: not.
 *
 * Contract this file pins where the spec leaves a signature open (the implementer records it in
 * the report's `hypotheses`):
 * - `thingsToDoRows(load, {nowMs, deviceZone, location?: {lat, lon} | null,
 *   prepHorizonDays?: number})` → rows; `prepHorizonDays` defaults to 30.
 * - a row has at least `id` (unique), `trip`, `kind` ('task' | 'scheduled' | 'optional'), `title`
 *   (a Task's text, an Activity's or calendar entry's name), `starts_hours`, `due_hours`,
 *   `distance_km` (null without a location or a geo), `priority`, `done`; dated / undated is read
 *   through `ROW_SOURCE_TIME_FIELDS['things-to-do']` (a field name or an accessor).
 * - `taskRelevantTrips(load, {nowMs, deviceZone, prepHorizonDays?})` and
 *   `activeTripIds(load, {nowMs, deviceZone})` → trip ids, sorted.
 * - `evaluateView` takes `scorers` and `timeFields` (see `views-sections.test.ts`).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as core from './index.js';
import {
  EDITABLE_FIELDS,
  createAjv,
  load,
  memorySource,
  paramSettings,
  tripEvaluator,
  tripTimeContext,
} from './index.js';
import type { LoadOk } from './index.js';

type Obj = Record<string, unknown>;
type Row = Obj;
interface Section {
  section: unknown;
  label?: unknown;
  items: Row[];
}
type Result = { ok: true; sections: Section[] } | { ok: false; error: Obj };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Obj;

function exported(name: string): (...args: unknown[]) => unknown {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as (...args: unknown[]) => unknown;
}
function exportedValue(name: string): Obj {
  const v = (core as unknown as Record<string, unknown>)[name];
  if (typeof v !== 'object' || v === null)
    throw new Error(`@trip/core does not export ${name} yet`);
  return v as Obj;
}

const NY = 'America/New_York';
const ACTIVE = '2026-11-harbor-visit';
const LATER = '2026-11-island-hop';
const ENDED_OPEN = '2026-10-old-trip';
const ENDED = '2026-09-lake-day';
/** 2026-11-08 10:00 in New York (EST, UTC-5). */
const T = Date.UTC(2026, 10, 8, 15, 0);
const HERE = { lat: 10, lon: -40 };

const TITLE = {
  due47: 'Confirm ferry tickets',
  due49: 'Pay harbor fees',
  dateOnly: 'Return rental bikes',
  prep: 'Book island lodging',
  expense: 'File expense report',
  lake: 'Pack the cooler',
  near: 'Near cove',
  far: 'Far ridge',
  pier: 'Fishing pier',
  deck: 'Sunset deck',
  boat: 'Harbor boat tour',
};

/** `extraTasks` join the active trip's Tasks (only the `where` cases below use them). */
async function demoLoad(extraTasks: Obj[] = [], activeTicks?: Obj): Promise<LoadOk> {
  const catalog = {
    'locations.json': {
      $schema: 'urn:trip:schema:locations',
      'example.harbor': { name: 'Harbor', tz: NY, geo: { lat: 10, lon: -40 } },
      // ~55 km north of the device: no reading of "where matches the location" takes it in.
      'example.far-port': { name: 'Far port', tz: NY, geo: { lat: 10.5, lon: -40 } },
    },
    'activities.json': {
      $schema: 'urn:trip:schema:activities',
      'demo.cove': { name: TITLE.near, geo: { lat: 10.0135, lon: -40 } },
      'demo.ridge': { name: TITLE.far, geo: { lat: 10.0225, lon: -40 } },
      'demo.pier': { name: TITLE.pier, geo: { lat: 10.005, lon: -40 }, priority: 5 },
      'demo.deck': { name: TITLE.deck, geo: { lat: 10.012, lon: -40 }, at: '2026-11-08T23:00Z' },
      'demo.boat': { name: 'Boat', geo: { lat: 10.005, lon: -40 } },
    },
  };
  const leg = (from: string, to: string): Obj => ({ location: 'example.harbor', from, to });
  const trips: Record<string, Obj> = {
    [ACTIVE]: {
      name: 'Harbor visit',
      start: '2026-11-06',
      end: '2026-11-12',
      legs: [leg('2026-11-06', '2026-11-12')],
      optional_activities: ['demo.cove', 'demo.ridge', { activity: 'demo.pier' }, 'demo.deck'],
      tasks: [
        { id: 'ferry', text: TITLE.due47, due: '2026-11-10T14:00Z' },
        { id: 'fees', text: TITLE.due49, due: '2026-11-10T16:00Z' },
        { id: 'bikes', text: TITLE.dateOnly, due: '2026-11-11' },
        ...extraTasks,
      ],
    },
    [LATER]: {
      name: 'Island hop',
      start: '2026-11-20',
      end: '2026-11-25',
      legs: [leg('2026-11-20', '2026-11-25')],
      tasks: [{ id: 'lodging', text: TITLE.prep, due: '2026-11-09T15:00Z' }],
    },
    [ENDED_OPEN]: {
      name: 'Old trip',
      start: '2026-10-01',
      end: '2026-10-05',
      legs: [leg('2026-10-01', '2026-10-05')],
      tasks: [{ id: 'expense', text: TITLE.expense, due: '2026-11-09' }],
    },
    [ENDED]: {
      name: 'Lake day',
      start: '2026-09-01',
      end: '2026-09-02',
      legs: [leg('2026-09-01', '2026-09-02')],
      tasks: [{ id: 'cooler', text: TITLE.lake, due: '2026-09-01' }],
    },
  };
  const user: Record<string, unknown> = {
    'calendar/2026.json': {
      $schema: 'urn:trip:schema:calendar',
      'evt-boat': {
        name: TITLE.boat,
        activity: 'demo.boat',
        at: '2026-11-08T11:00',
        geo: { lat: 10.005, lon: -40 },
      },
    },
  };
  for (const [id, t] of Object.entries(trips)) {
    user[`trips/${id}.json`] = { $schema: 'urn:trip:schema:trips', [id]: t };
  }
  if (activeTicks !== undefined) {
    user['state/ticks.json'] = { $schema: 'urn:trip:schema:ticks', [ACTIVE]: activeTicks };
  }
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

let loaded: LoadOk;
beforeAll(async () => {
  loaded = await demoLoad();
});

interface Ctx {
  location?: { lat: number; lon: number } | null;
  prepHorizonDays?: number;
  nowMs?: number;
}
const rowsAt = (c: Ctx = {}): Row[] =>
  exported('thingsToDoRows')(loaded, {
    nowMs: c.nowMs ?? T,
    deviceZone: NY,
    location: c.location === undefined ? HERE : c.location,
    ...(c.prepHorizonDays === undefined ? {} : { prepHorizonDays: c.prepHorizonDays }),
  }) as Row[];
const row = (rows: Row[], title: string): Row => {
  const r = rows.find((x) => x['title'] === title);
  if (r === undefined) throw new Error(`no row titled ${title}`);
  return r;
};

/** Every `defaults/scorers/*.json` record, by id. */
function scorers(): Record<string, Obj> {
  const dir = join(ROOT, 'defaults', 'scorers');
  const out: Record<string, Obj> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    for (const [id, rec] of Object.entries(readJson(`defaults/scorers/${f}`))) {
      if (id !== '$schema') out[id] = rec as Obj;
    }
  }
  return out;
}

const NOW_FILE = 'defaults/views/now.json';
const nowView = (): Obj => readJson(NOW_FILE)['now'] as Obj;

function evaluateNow(rows: Row[], params?: Obj, view: Obj = nowView()): Section[] {
  const r = exported('evaluateView')(view, {
    sources: { 'things-to-do': rows },
    evaluator: tripEvaluator(loaded),
    scope: { ctx: tripTimeContext(loaded, ACTIVE, NY), nowMs: T, location: HERE },
    scorers: scorers(),
    timeFields: exportedValue('ROW_SOURCE_TIME_FIELDS'),
    ...(params === undefined ? {} : { params }),
  }) as Result;
  if (!r.ok) throw new Error(`the now View was refused: ${JSON.stringify(r.error)}`);
  return r.sections;
}

const titlesIn = (sections: Section[], id: string | null): unknown[] =>
  sections.filter((s) => s.section === id).flatMap((s) => s.items.map((i) => i['title']));
const placements = (sections: Section[], title: string): unknown[] =>
  sections.filter((s) => s.items.some((i) => i['title'] === title)).map((s) => s.section);

// ---------- trips ----------

describe('active and task-relevant trips (DESIGN §5.2, §15.4; amendment "Row sources")', () => {
  it('activeTripIds: the trips whose range holds the device-local day', () => {
    expect(exported('activeTripIds')(loaded, { nowMs: T, deviceZone: NY })).toEqual([ACTIVE]);
  });

  it('task-relevant under the default horizon (30): the active trip, the later one, and the ended one with an open Task due ahead', () => {
    expect(exported('taskRelevantTrips')(loaded, { nowMs: T, deviceZone: NY })).toEqual(
      [ENDED_OPEN, ACTIVE, LATER].sort(),
    );
  });

  it('a horizon of 5 days drops the trip starting in 12 days (its earliest due is still ahead)', () => {
    expect(
      exported('taskRelevantTrips')(loaded, { nowMs: T, deviceZone: NY, prepHorizonDays: 5 }),
    ).toEqual([ENDED_OPEN, ACTIVE].sort());
  });

  it('a horizon of 12 days (11-20 − 12 d = 11-08, today) takes it in again', () => {
    expect(
      exported('taskRelevantTrips')(loaded, { nowMs: T, deviceZone: NY, prepHorizonDays: 12 }),
    ).toEqual([ENDED_OPEN, ACTIVE, LATER].sort());
  });

  it('todo.prep_horizon_days is a registered setting: number, default 30, levels built-in, catalog, user, trip', () => {
    const dir = join(ROOT, 'defaults', 'settings');
    const found = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => readJson(`defaults/settings/${f}`)['todo.prep_horizon_days'])
      .filter((v) => v !== undefined);
    expect(found).toHaveLength(1);
    expect(found[0]).toEqual(
      expect.objectContaining({
        type: 'number',
        default: 30,
        levels: ['built-in', 'catalog', 'user', 'trip'],
      }),
    );
  });
});

// ---------- the row source ----------

describe('thingsToDoRows: the things-to-do row source (call 3)', () => {
  it('Tasks from every task-relevant trip; Optional and Scheduled Activities from active trips only', () => {
    const rows = rowsAt();
    const brief = rows
      .map((r) => [r['title'], r['trip'], r['kind']])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(brief).toEqual(
      [
        [TITLE.prep, LATER, 'task'],
        [TITLE.due47, ACTIVE, 'task'],
        [TITLE.far, ACTIVE, 'optional'],
        [TITLE.expense, ENDED_OPEN, 'task'],
        [TITLE.pier, ACTIVE, 'optional'],
        [TITLE.boat, ACTIVE, 'scheduled'],
        [TITLE.near, ACTIVE, 'optional'],
        [TITLE.due49, ACTIVE, 'task'],
        [TITLE.dateOnly, ACTIVE, 'task'],
        [TITLE.deck, ACTIVE, 'optional'],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  });

  it('row ids are unique', () => {
    const ids = rowsAt().map((r) => r['id']);
    expect(ids.every((i) => typeof i === 'string' && i !== '')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a Task row: due_hours is the hours from the clock to its due (47), open, no distance without a where', () => {
    const r = row(rowsAt(), TITLE.due47);
    expect(r['due_hours']).toBeCloseTo(47, 6);
    expect(r['done']).toBe(false);
    expect(r['distance_km'] ?? null).toBeNull();
    expect(row(rowsAt(), TITLE.due49)['due_hours']).toBeCloseTo(49, 6);
  });

  it('a date-only due is dated (its local midnight, 2026-11-11 00:00 New York = T+62h)', () => {
    const r = row(rowsAt(), TITLE.dateOnly);
    expect(r['due_hours']).toBeCloseTo(62, 6);
    expect(isDated(r)).toBe(true);
  });

  it('an Optional Activity row: distance_km from the location to its geo; undated means null hours', () => {
    const rows = rowsAt();
    expect(row(rows, TITLE.near)['distance_km']).toBeCloseTo(1.5, 1);
    expect(row(rows, TITLE.far)['distance_km']).toBeCloseTo(2.5, 1);
    expect(row(rows, TITLE.near)['starts_hours'] ?? null).toBeNull();
    expect(row(rows, TITLE.near)['due_hours'] ?? null).toBeNull();
    expect(isDated(row(rows, TITLE.near))).toBe(false);
    expect(row(rows, TITLE.pier)['priority']).toBe(5);
  });

  it('an Optional Activity is dated by its Activity’s at (Sunset deck, T+8h)', () => {
    const r = row(rowsAt(), TITLE.deck);
    expect(r['starts_hours']).toBeCloseTo(8, 6);
    expect(isDated(r)).toBe(true);
  });

  it('a Scheduled Activity row: starts_hours to its at (T+1h), distance from its own geo', () => {
    const r = row(rowsAt(), TITLE.boat);
    expect(r['starts_hours']).toBeCloseTo(1, 6);
    expect(r['distance_km']).toBeCloseTo(0.556, 2);
    expect(isDated(r)).toBe(true);
  });

  it('with no location every distance_km is null', () => {
    const rows = rowsAt({ location: null });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r['distance_km'] ?? null).every((d) => d === null)).toBe(true);
  });

  it('the prep Task is a row under horizon 30 and not under 5', () => {
    expect(rowsAt({ prepHorizonDays: 30 }).map((r) => r['title'])).toContain(TITLE.prep);
    expect(rowsAt({ prepHorizonDays: 5 }).map((r) => r['title'])).not.toContain(TITLE.prep);
  });
});

/** Dated, through the source's declared time field (a field name or an accessor). */
function isDated(r: Row): boolean {
  const f = exportedValue('ROW_SOURCE_TIME_FIELDS')['things-to-do'];
  const t = typeof f === 'function' ? (f as (row: Row) => unknown)(r) : r[String(f)];
  return t !== null && t !== undefined;
}

// ---------- the now View ----------

describe('defaults/views/now.json (DESIGN §15.2 sketch; call 6)', () => {
  it('is one View `now` over things-to-do, by relevance, with the four sections in order', () => {
    const doc = readJson(NOW_FILE);
    expect(doc['$schema']).toBe('urn:trip:schema:views');
    expect(Object.keys(doc).filter((k) => k !== '$schema')).toEqual(['now']);
    const v = nowView();
    expect(v['source']).toBe('things-to-do');
    expect(typeof v['where']).toBe('string');
    expect(v['order_by']).toEqual([{ scorer: 'relevance' }]);
    const sections = v['sections'] as Obj[];
    expect(sections.map((s) => s['id'])).toEqual(['now-next', 'due', 'nearby', 'optional']);
    expect(sections.map((s) => s['label'])).toEqual(['Now / next', 'Due', 'Nearby', 'Optional']);
  });

  it('declares the params nearby_km 2, due_hours 48, next_hours 3, undated_last true', () => {
    const params = nowView()['params'] as Obj;
    const value = (p: unknown): unknown =>
      typeof p === 'object' && p !== null && 'default' in p ? (p as Obj)['default'] : p;
    expect(Object.fromEntries(Object.entries(params).map(([k, p]) => [k, value(p)]))).toEqual({
      nearby_km: 2,
      due_hours: 48,
      next_hours: 3,
      undated_last: true,
    });
  });

  it('labels each param in plain words: its Settings row is not named by the param id (UX47-1)', () => {
    const params = nowView()['params'] as Obj;
    const fragment = paramSettings('view', 'now', params, 'Stuff To Do');
    for (const param of Object.keys(params)) {
      const decl = fragment[`view.now.${param}`] as Obj | undefined;
      const own = decl?.['description'];
      const description = typeof own === 'string' ? own : '';
      // The Settings row's label is the description's first sentence.
      const label = /^(.*?)\.(?:\s|$)/s.exec(description)?.[1] ?? description;
      expect(label, param).not.toContain(param);
      expect(label, param).not.toMatch(/ param of /);
    }
  });

  it('is valid against schema/views.json', () => {
    const validate = createAjv().compile(readJson('schema/views.json'));
    expect(validate(readJson(NOW_FILE)), JSON.stringify(validate.errors)).toBe(true);
  });
});

describe('the now View over the row source (plan C26 acceptance, the pure half)', () => {
  it('a Task due in 47 h is in Due; one due in 49 h is not (due_hours 48)', () => {
    const s = evaluateNow(rowsAt());
    expect(titlesIn(s, 'due')).toContain(TITLE.due47);
    expect(titlesIn(s, 'due')).not.toContain(TITLE.due49);
  });

  it('a due_hours param of 50 takes the 49 h Task into Due', () => {
    expect(titlesIn(evaluateNow(rowsAt(), { due_hours: 50 }), 'due')).toContain(TITLE.due49);
  });

  it('an undated Activity 1.5 km away is in Nearby; one 2.5 km away is not (nearby_km 2)', () => {
    const s = evaluateNow(rowsAt());
    expect(titlesIn(s, 'nearby')).toContain(TITLE.near);
    expect(titlesIn(s, 'nearby')).not.toContain(TITLE.far);
  });

  it('a nearby_km param of 3 takes the 2.5 km Activity into Nearby', () => {
    expect(titlesIn(evaluateNow(rowsAt(), { nearby_km: 3 }), 'nearby')).toContain(TITLE.far);
  });

  it('with no location the 1.5 km Activity is not in Nearby', () => {
    expect(titlesIn(evaluateNow(rowsAt({ location: null })), 'nearby')).not.toContain(TITLE.near);
  });

  it('dated rows precede undated: Sunset deck (dated, 1.33 km) before Fishing pier (undated, outranks it on relevance)', () => {
    const nearby = titlesIn(evaluateNow(rowsAt()), 'nearby');
    expect(nearby).toContain(TITLE.deck);
    expect(nearby).toContain(TITLE.pier);
    expect(nearby.indexOf(TITLE.deck)).toBeLessThan(nearby.indexOf(TITLE.pier));
  });

  it('dated rows precede undated under the distance scorer too', () => {
    const v = { ...nowView(), order_by: [{ scorer: 'distance' }] };
    const nearby = titlesIn(evaluateNow(rowsAt(), undefined, v), 'nearby');
    // The pier (0.56 km) is nearer than the deck (1.33 km) and the cove (1.5 km), but undated.
    expect(nearby.indexOf(TITLE.deck)).toBeLessThan(nearby.indexOf(TITLE.pier));
    expect(nearby.indexOf(TITLE.deck)).toBeLessThan(nearby.indexOf(TITLE.near));
  });

  it('in every section no dated row follows an undated one', () => {
    for (const sec of evaluateNow(rowsAt())) {
      const dated = sec.items.map(isDated);
      const first = dated.indexOf(false);
      if (first >= 0) expect(dated.slice(first), String(sec.section)).not.toContain(true);
      else expect(first).toBe(-1);
    }
  });

  it('first match: the boat tour (scheduled, T+1h, 0.56 km) is in Now / next only, not Nearby too', () => {
    expect(placements(evaluateNow(rowsAt()), TITLE.boat)).toEqual(['now-next']);
  });

  it('first match: no row shows in two sections', () => {
    const all = evaluateNow(rowsAt()).flatMap((s) => s.items.map((i) => i['id']));
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all).size).toBe(all.length);
  });

  it('todo.prep_horizon_days 30 puts the prep Task (due T+24h, trip starting in 12 days) in Due; 5 takes it out of every section', () => {
    expect(titlesIn(evaluateNow(rowsAt({ prepHorizonDays: 30 })), 'due')).toContain(TITLE.prep);
    expect(placements(evaluateNow(rowsAt({ prepHorizonDays: 5 })), TITLE.prep)).toEqual([]);
  });
});

// ---------- capture (amendment "Capture") ----------

describe('capture: trips.optional_activities is an editable field (amendment "Capture")', () => {
  it('is registered on trips as an authored lww array', () => {
    expect(
      EDITABLE_FIELDS.filter((f) => f.collection === 'trips' && f.field === 'optional_activities'),
    ).toEqual([expect.objectContaining({ type: 'array', policy: 'lww', kind: 'authored' })]);
  });
});

// ---------- "Show all (N)" (call 2) ----------

/**
 * Pinned here (the implementer records it): `evaluateView`'s result carries `hidden`, the count of
 * the source's rows that fail the View's `where`, and `ViewInput.showAll: true` reveals them (as
 * a trailing section or merged; either way every source row then shows exactly once).
 */
describe('Show all (N): the rows the now View hides (call 2)', () => {
  // At T the now View's where fails for: the 49 h Task, the date-only Task (62 h), and the
  // undated 2.5 km Activity. The other seven rows pass it.
  const HIDDEN = [TITLE.due49, TITLE.dateOnly, TITLE.far];

  function evaluateRaw(showAll: boolean): Obj {
    const r = exported('evaluateView')(nowView(), {
      sources: { 'things-to-do': rowsAt() },
      evaluator: tripEvaluator(loaded),
      scope: { ctx: tripTimeContext(loaded, ACTIVE, NY), nowMs: T, location: HERE },
      scorers: scorers(),
      timeFields: exportedValue('ROW_SOURCE_TIME_FIELDS'),
      ...(showAll ? { showAll: true } : {}),
    }) as Obj;
    if (r['ok'] !== true) throw new Error(`the now View was refused: ${JSON.stringify(r)}`);
    return r;
  }
  const shown = (r: Obj): unknown[] =>
    (r['sections'] as Section[]).flatMap((s) => s.items.map((i) => i['title']));

  it('N (`hidden`) is the count of the source rows failing the View where (3 of 10)', () => {
    const r = evaluateRaw(false);
    expect(rowsAt()).toHaveLength(10);
    expect(r['hidden']).toBe(HIDDEN.length);
    expect(shown(r)).toHaveLength(10 - HIDDEN.length);
    for (const t of HIDDEN) expect(shown(r)).not.toContain(t);
  });

  it('showAll reveals exactly the hidden rows: every source row then shows once', () => {
    const titles = shown(evaluateRaw(true));
    expect([...titles].sort()).toEqual(
      rowsAt()
        .map((x) => x['title'])
        .sort(),
    );
    for (const t of HIDDEN) expect(titles).toContain(t);
  });
});

// ---------- undated Tasks with a where (call 6) ----------

describe('the now View keeps an undated Task whose where matches the current location (call 6, §15.4)', () => {
  const HERE_TASK = 'Check the harbor notice board';
  const AWAY_TASK = 'Ask at the far port office';
  let whereLoaded: LoadOk;
  beforeAll(async () => {
    whereLoaded = await demoLoad([
      { id: 'board', text: HERE_TASK, where: ['example.harbor'] },
      { id: 'office', text: AWAY_TASK, where: ['example.far-port'] },
    ]);
  });

  function placed(title: string): unknown[] {
    const rows = exported('thingsToDoRows')(whereLoaded, {
      nowMs: T,
      deviceZone: NY,
      location: HERE,
    }) as Row[];
    expect(rows.map((r) => r['title'])).toContain(title);
    const r = exported('evaluateView')(nowView(), {
      sources: { 'things-to-do': rows },
      evaluator: tripEvaluator(whereLoaded),
      scope: { ctx: tripTimeContext(whereLoaded, ACTIVE, NY), nowMs: T, location: HERE },
      scorers: scorers(),
      timeFields: exportedValue('ROW_SOURCE_TIME_FIELDS'),
    }) as Result;
    if (!r.ok) throw new Error(`the now View was refused: ${JSON.stringify(r.error)}`);
    return placements(r.sections, title);
  }

  it('an undated Task whose where is the Location the device is at is kept', () => {
    expect(placed(HERE_TASK)).toHaveLength(1);
  });

  it('an undated Task whose where is a Location ~55 km away is dropped', () => {
    expect(placed(AWAY_TASK)).toEqual([]);
  });
});

// ---------- repeating Tasks (C26-COR-02; DESIGN §5.2 "doesn't silently drop out") ----------

describe('a repeating Task row: its earliest unticked occurrence, overdue included', () => {
  const WATER = 'Water the plants';
  /** Daily at 08:00 New York; `until` (YYYYMMDD) ends the series. */
  const water = (until?: string): Obj => ({
    id: 'water',
    text: WATER,
    repeat: `FREQ=DAILY;BYHOUR=8${until === undefined ? '' : `;UNTIL=${until}`}`,
  });
  const tickedOn = (...days: string[]): Obj => ({
    task: { water: { _: Object.fromEntries(days.map((d) => [`${d}T08:00`, { done: true }])) } },
  });
  async function waterRow(task: Obj, ticks?: Obj): Promise<Row> {
    const l = await demoLoad([task], ticks);
    const rows = exported('thingsToDoRows')(l, { nowMs: T, deviceZone: NY, location: HERE });
    return row(rows as Row[], WATER);
  }

  it('nothing ticked: the row is the first occurrence (11-06 08:00, overdue), open', async () => {
    const r = await waterRow(water());
    expect(r['at']).toBe('2026-11-06T13:00:00.000Z');
    expect(r['due_hours']).toBe(-50);
    expect(r['done']).toBe(false);
  });

  it('ticked through today: the row is tomorrow’s occurrence', async () => {
    const r = await waterRow(water(), tickedOn('2026-11-06', '2026-11-07', '2026-11-08'));
    expect(r['at']).toBe('2026-11-09T13:00:00.000Z');
    expect(r['done']).toBe(false);
  });

  it('a missed occurrence that is the series’ last (11-07) stays open, not done', async () => {
    const r = await waterRow(water('20261107'), tickedOn('2026-11-06'));
    expect(r['at']).toBe('2026-11-07T13:00:00.000Z');
    expect(r['done']).toBe(false);
  });

  it('the missed last occurrence stays in the now View (Due)', async () => {
    const l = await demoLoad([water('20261107')], tickedOn('2026-11-06'));
    const rows = exported('thingsToDoRows')(l, { nowMs: T, deviceZone: NY, location: HERE });
    const r = exported('evaluateView')(nowView(), {
      sources: { 'things-to-do': rows },
      evaluator: tripEvaluator(l),
      scope: { ctx: tripTimeContext(l, ACTIVE, NY), nowMs: T, location: HERE },
      scorers: scorers(),
      timeFields: exportedValue('ROW_SOURCE_TIME_FIELDS'),
    }) as Result;
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(placements(r.sections, WATER)).toEqual(['due']);
  });

  it('every occurrence ticked: done', async () => {
    const r = await waterRow(water('20261107'), tickedOn('2026-11-06', '2026-11-07'));
    expect(r['done']).toBe(true);
  });

  it('a series with no occurrences (UNTIL before the trip) is never done', async () => {
    const r = await waterRow(water('20261101'));
    expect(r['at']).toBeNull();
    expect(r['done']).toBe(false);
  });
});

// ---------- Now / next has a lower bound (C26-COR-06) ----------

describe('Now / next takes a start within next_hours either side of the clock', () => {
  /** The boat tour row, its start moved to `hours` from the clock (and far away, out of Nearby). */
  const boatAt = (hours: number): Row[] =>
    rowsAt().map((r) =>
      r['title'] === TITLE.boat ? { ...r, starts_hours: hours, distance_km: 50 } : r,
    );

  it('a tour that started 1 h ago is still in Now / next', () => {
    expect(placements(evaluateNow(boatAt(-1)), TITLE.boat)).toEqual(['now-next']);
  });

  it('a tour that started 5 h ago (next_hours 3) is not in Now / next', () => {
    expect(placements(evaluateNow(boatAt(-5)), TITLE.boat)).not.toContain('now-next');
  });

  it('an Optional Activity dated weeks ago is not in Now / next', () => {
    const rows = rowsAt().map((r) =>
      r['title'] === TITLE.deck ? { ...r, starts_hours: -170 } : r,
    );
    expect(placements(evaluateNow(rows), TITLE.deck)).not.toContain('now-next');
  });
});

// ---------- capture over presets (C26-COR-01) ----------

describe('captureOptional: capture builds on the merged trip, presets included', () => {
  const TRIP = '2026-11-beach-week';
  const DEV = '01J0000000000000000000000A';
  const NOW = Date.UTC(2026, 10, 8, 15, 0);
  const catalog = {
    'activities.json': JSON.stringify({
      $schema: 'urn:trip:schema:activities',
      'demo.snorkel': { name: 'Snorkel' },
      'demo.kayak': { name: 'Kayak' },
      'demo.fish-market': { name: 'Fish market' },
    }),
    'presets.json': JSON.stringify({
      $schema: 'urn:trip:schema:presets',
      beach: { optional_activities: ['demo.snorkel', { activity: 'demo.kayak' }] },
    }),
  };
  const tripFile = (trip: Obj): Record<string, string> => ({
    [`trips/${TRIP}.json`]: JSON.stringify({
      $schema: 'urn:trip:schema:trips',
      [TRIP]: { name: 'Beach week', start: '2026-11-06', end: '2026-11-12', ...trip },
    }),
  });
  async function loadUser(user: Record<string, string>): Promise<LoadOk> {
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
  const plan = (l: LoadOk, activity = 'demo.fish-market'): Obj =>
    exported('captureOptional')(l, TRIP, activity) as Obj;
  /** Folds the planned `set` into the user's files and loads the result. */
  async function foldCapture(user: Record<string, string>, p: Obj): Promise<LoadOk> {
    const op = {
      v: 1,
      id: '01JE0000000000000000000001',
      dev: DEV,
      hlc: `${new Date(NOW).toISOString()}/0000/${DEV}`,
      actor: '~demo',
      target: { collection: 'trips', key: { id: TRIP } },
      field: 'optional_activities',
      op: 'set',
      value: p['value'],
      ...('base' in p ? { base: p['base'] } : {}),
    };
    const files = { ...user, [`ops/${DEV}/2026-11.jsonl`]: `${JSON.stringify(op)}\n` };
    const folded = core.foldFiles({ user: '~demo', nowMs: NOW, files });
    expect(folded.diagnostics.applied).toBe(1);
    const next = { ...user };
    for (const [path, doc] of Object.entries(folded.files)) next[path] = JSON.stringify(doc);
    return loadUser(next);
  }
  const optionalIds = (l: LoadOk): unknown[] =>
    (exported('thingsToDoRows')(l, { nowMs: NOW, deviceZone: NY, location: null }) as Row[])
      .filter((r) => r['trip'] === TRIP && r['kind'] === 'optional')
      .map((r) => r['activity'])
      .sort();

  it('a trip with no list of its own: the preset’s Activities stay after the fold', async () => {
    const user = tripFile({ presets: ['beach'] });
    const before = await loadUser(user);
    expect(optionalIds(before)).toEqual(['demo.kayak', 'demo.snorkel']);
    const p = plan(before);
    expect(p['ok']).toBe(true);
    expect(p).not.toHaveProperty('base');
    const after = await foldCapture(user, p);
    expect(optionalIds(after)).toEqual(['demo.fish-market', 'demo.kayak', 'demo.snorkel']);
  });

  it('an Activity a preset already lists is listed: nothing to capture', async () => {
    const l = await loadUser(tripFile({ presets: ['beach'] }));
    expect(plan(l, 'demo.kayak')).toEqual({ ok: false, reason: 'listed' });
    expect(plan(l, 'demo.snorkel')).toEqual({ ok: false, reason: 'listed' });
  });

  it('a trip with its own plain list: that list plus the Activity, based on it', async () => {
    const own = ['demo.snorkel'];
    const user = tripFile({ presets: ['beach'], optional_activities: own });
    const p = plan(await loadUser(user));
    expect(p).toEqual({
      ok: true,
      value: ['demo.snorkel', { activity: 'demo.fish-market' }],
      base: own,
    });
    expect(optionalIds(await foldCapture(user, p))).toEqual(['demo.fish-market', 'demo.snorkel']);
  });

  it('a trip editing the list with a list operator is refused', async () => {
    const l = await loadUser(
      tripFile({ presets: ['beach'], 'optional_activities+': [{ activity: 'demo.fish-market' }] }),
    );
    expect(plan(l, 'demo.kayak')).toEqual({ ok: false, reason: 'operators' });
  });
});
