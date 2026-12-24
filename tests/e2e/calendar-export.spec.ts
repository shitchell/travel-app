/**
 * Chunk 48 (plan-v0.2 C27, half B; issue #48): the in-app "Add to calendar" and its settings
 * (DESIGN §14.2 "In-app Add to calendar", "Settings"; §5.2 "When trip dates change"; design:D235,
 * D237; residue C27-02, C27-04). `toICS()` itself is proven by core's goldens; this file proves
 * the app hands over exactly what `toICS()` gives for the trip it shows, as of the app's clock and
 * zone, and that it flags and re-exports a trip whose dates changed.
 *
 * Data: the `reminders` overlay (`2026-11-harbor-visit`, 11-06..12, five Tasks), loaded through
 * `@trip/core` in Node (`support/reminders-data.ts`) to compute the expected `.ics`.
 *
 * Contract this file pins:
 * - One session for the file, in a persistent context with `timezoneId: 'UTC'`, the page clock
 *   fixed (Playwright's `clock.setFixedTime`) at CLOCK before the app boots and the bridge clock
 *   (`world.setClock`) frozen at CLOCK after each load. `navigator.share` is absent, so the app
 *   hands the `.ics` over as a download (its fallback when a share with files is unavailable).
 * - The trip page (`#/t/<trip>`) has a button "Add to calendar" (the whole trip) and, on each
 *   Task row, a button "Add to calendar: <task text>" (that item only); the per-item buttons are
 *   hidden while `calendar.add_on_items` resolves false (Settings › Notifications & calendar,
 *   checkbox "Add to calendar on every item").
 * - The download is a `.ics` file whose body equals `toICS(load, {trip, items?, nowMs: CLOCK,
 *   deviceZone: 'UTC', settings: the resolved calendar.* (here the built-in defaults),
 *   builtinTasks, sequence})` (compared after CRLF normalisation).
 * - After a whole-trip export, when the trip's `start`/`end` change, opening the trip page shows the text
 *   "Trip dates changed: re-export" and a button "Re-export"; taking it downloads the trip's
 *   `.ics` as of the new dates, with SEQUENCE one higher than before (0 on the first export; per
 *   trip, kept locally), and the prompt goes, also across a reload. A plain export never bumps
 *   SEQUENCE; a trip never exported whole shows no prompt when its dates change.
 * - An event's record page has a button "Add to calendar: <name>" (that item only), while
 *   `calendar.add_on_items` is on: a Scheduled Activity's (`#/c/calendar/<id>`, `toICS` item kind
 *   `scheduled`, the trip whose events hold it) and an Activity with its own `at` on a trip's
 *   `optional_activities` (`#/c/activities/<id>`, kind `activity`). Its download equals `toICS()`
 *   for that trip and item (review round 1, UX-01).
 * - After a download the shell shows the notice "Downloaded <file>: open it to add it to your
 *   calendar" (UX-08).
 * - Only a whole-trip export arms the prompt: a trip whose only export was one item shows none
 *   when its dates change (UX-07; design:D240).
 * - Settings › Notifications & calendar (`#/p/settings/notifications-calendar`) has, under its
 *   "Advanced" disclosure (a button), a combobox "Calendar output" with exactly one option,
 *   value `export`.
 */
import { readFileSync } from 'node:fs';
import { devices, expect, test } from '@playwright/test';
import type { Browser, Download, Page } from '@playwright/test';
import { toICS } from '@trip/core';
import { pairApp, startDataApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openSession, type Session } from '../../packages/trip-drive/src/index.js';
import {
  BUILTIN_TASKS,
  TRIP,
  TRIP_FILE,
  USER,
  loadData,
  reminderFiles,
  withTripDates,
} from './support/reminders-data.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 120_000 });

const CLOCK = '2026-11-05T12:00:00.000Z';
const ZONE = 'UTC';
const TRIP_PAGE = `#/t/${TRIP}`;
const SETTINGS = '#/p/settings/notifications-calendar';
const PROMPT = 'Trip dates changed: re-export';
/** The dates the trip moves to: the 11-07 "Water the plants" goes, 11-13 and 11-14 come. */
const NEW_DATES = { start: '2026-11-08', end: '2026-11-14' };
/** A second trip, added by this file only, one item of it exported (never the whole): its dates
 * change too, no prompt (UX-07). */
const OTHER_TRIP = '2026-12-quiet-week';
const CONCERT = 'example.harbor.concert';
const CONCERT_NAME = 'Harbor concert';
const OTHER_FILE = `${USER}/trips/${OTHER_TRIP}.json`;
const OTHER_TEXT = `${JSON.stringify(
  {
    $schema: 'urn:trip:schema:trips',
    [OTHER_TRIP]: {
      name: 'Quiet week',
      start: '2026-12-01',
      end: '2026-12-05',
      legs: [{ location: 'example.harbor', from: '2026-12-01', to: '2026-12-05' }],
      optional_activities: [CONCERT],
    },
  },
  null,
  2,
)}\n`;
/** A Scheduled Activity inside the harbor trip (an event: `toICS` item kind `scheduled`). */
const DINNER = 'harbor-dinner';
const DINNER_NAME = 'Harbor dinner';
const CAL_FILE = `${USER}/calendar/2026.json`;
const CAL_TEXT = `${JSON.stringify(
  {
    $schema: 'urn:trip:schema:calendar',
    [DINNER]: { name: DINNER_NAME, at: '2026-11-08T19:00', location: 'example.harbor' },
  },
  null,
  2,
)}\n`;
/** The catalog's Activities with one that has its own `at` (an event: item kind `activity`). */
const ACTIVITIES_FILE = 'catalog/activities.json';
const ACTIVITIES_TEXT = `${JSON.stringify(
  {
    $schema: 'urn:trip:schema:activities',
    'example.harbor.walk': { name: 'Harbor walk', where: ['example.harbor'] },
    [CONCERT]: { name: CONCERT_NAME, where: ['example.harbor'], at: '2026-12-02T20:00' },
  },
  null,
  2,
)}\n`;
/** The data this file serves: the reminders overlay, the second trip, the two events. */
const allFiles = (): Record<string, string> => ({
  ...reminderFiles(),
  [OTHER_FILE]: OTHER_TEXT,
  [CAL_FILE]: CAL_TEXT,
  [ACTIVITIES_FILE]: ACTIVITIES_TEXT,
});
const notice = (file: string): string => `Downloaded ${file}: open it to add it to your calendar`;

const TASK = {
  ferry: 'Confirm ferry tickets',
  plants: 'Water the plants',
  laundry: 'Collect laundry',
  bikes: 'Return rental bikes',
};

/** Calls `window.__trip.<path>(...args)` in the page and returns its result. */
function bridge<T = unknown>(page: Page, path: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown> | undefined)?.[part];
      }
      if (typeof target !== 'function') throw new Error(`__trip.${p} is not a function`);
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** Reloads, waits for the app to settle, and freezes the bridge clock at CLOCK again. */
async function reload(page: Page): Promise<void> {
  await page.reload();
  await page.waitForFunction(
    () => typeof (window as unknown as { __trip?: unknown }).__trip === 'object',
  );
  await bridge(page, 'state.ready');
  await bridge(page, 'world.setClock', CLOCK);
}

const lf = (text: string): string => text.replace(/\r\n/g, '\n');

/** Clicks `name` (exact) and returns the download it starts: its file name and body. */
async function download(page: Page, name: string): Promise<{ file: string; body: string }> {
  const pending: Promise<Download> = page.waitForEvent('download', { timeout: 10_000 });
  await page.getByRole('button', { name, exact: true }).click();
  const d = await pending;
  const path = await d.path();
  return { file: d.suggestedFilename(), body: readFileSync(path, 'utf8') };
}

/** What core gives for `files` as of CLOCK in UTC, the built-in calendar settings. */
async function expected(
  files: Record<string, string>,
  opts: {
    items?: { kind: 'task' | 'scheduled' | 'activity'; id: string }[];
    sequence: number;
    trip?: string;
  },
): Promise<string> {
  return toICS(await loadData(files), {
    trip: opts.trip ?? TRIP,
    ...(opts.items === undefined ? {} : { items: opts.items }),
    nowMs: Date.parse(CLOCK),
    deviceZone: ZONE,
    settings: {},
    sequence: opts.sequence,
    builtinTasks: BUILTIN_TASKS,
  });
}

const uids = (ics: string): string[] =>
  lf(ics)
    .split('\n')
    .filter((l) => l.startsWith('UID:'))
    .map((l) => l.slice('UID:'.length));
const sequences = (ics: string): string[] =>
  lf(ics)
    .split('\n')
    .filter((l) => l.startsWith('SEQUENCE:'));

let app: DemoApp | undefined;
let s: Session | undefined;
const page = (): Page => {
  if (s === undefined) throw new Error('no session');
  return s.page;
};

async function session(browser: Browser, a: DemoApp): Promise<Session> {
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser.browserType().launchPersistentContext('', {
    channel: 'chromium',
    viewport,
    userAgent,
    deviceScaleFactor,
    timezoneId: ZONE,
    acceptDownloads: true,
  });
  await context.clock.setFixedTime(CLOCK);
  // No share sheet: the app must take its download fallback.
  await context.addInitScript(() => {
    for (const k of ['share', 'canShare']) {
      Object.defineProperty(Navigator.prototype, k, { value: undefined, configurable: true });
    }
  });
  for (const p of context.pages()) await p.close();
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  return openSession({ browser: via, baseURL: a.url });
}

test.beforeAll(async ({ browser }) => {
  app = await startDataApp(ROOT, allFiles());
  s = await session(browser, app);
  await pairApp(s, app);
  await bridge(page(), 'world.setClock', CLOCK);
  await open(page(), TRIP_PAGE);
});

test.afterAll(async () => {
  await s?.close();
  await app?.close();
});

test('the trip page has an "Add to calendar" button for the whole trip', async () => {
  await expect(page().getByRole('button', { name: 'Add to calendar', exact: true })).toBeVisible({
    timeout: 10_000,
  });
});

test('each Task row has a button "Add to calendar: <task text>"', async () => {
  for (const text of Object.values(TASK)) {
    await expect(
      page().getByRole('button', { name: `Add to calendar: ${text}`, exact: true }),
    ).toBeVisible({ timeout: 10_000 });
  }
});

test('one item: "Add to calendar: Confirm ferry tickets" downloads an .ics of that Task only, equal to toICS() for it', async () => {
  const { file, body } = await download(page(), `Add to calendar: ${TASK.ferry}`);
  expect(file).toMatch(/\.ics$/);
  expect(lf(body).startsWith('BEGIN:VCALENDAR\n')).toBe(true);
  expect(uids(body)).toEqual([`${TRIP}.ferry`]);
  expect(lf(body)).toBe(
    lf(await expected(allFiles(), { items: [{ kind: 'task', id: 'ferry' }], sequence: 0 })),
  );
  await expect(page().getByRole('status').getByText(notice(file))).toBeVisible();
});

test('whole trip: "Add to calendar" downloads an .ics equal to toICS() for the trip (DTSTAMP the clock, SEQUENCE 0)', async () => {
  const { file, body } = await download(page(), 'Add to calendar');
  expect(file).toMatch(/\.ics$/);
  const want = await expected(allFiles(), { sequence: 0 });
  // Not vacuous: the trip's export has every exportable Task, more than the one-item export.
  expect(uids(want).length).toBeGreaterThan(3);
  expect(lf(body)).toContain('DTSTAMP:20261105T120000Z');
  expect(sequences(body).every((l) => l === 'SEQUENCE:0')).toBe(true);
  expect(lf(body)).toBe(lf(want));
});

test('an event: the Scheduled Activity\'s record page "Add to calendar: Harbor dinner" downloads an .ics of it only, equal to toICS()', async () => {
  const p = page();
  await open(p, `#/c/calendar/${DINNER}`);
  const { file, body } = await download(p, `Add to calendar: ${DINNER_NAME}`);
  expect(file).toMatch(/\.ics$/);
  expect(uids(body)).toEqual([DINNER]);
  expect(lf(body)).toBe(
    lf(await expected(allFiles(), { items: [{ kind: 'scheduled', id: DINNER }], sequence: 0 })),
  );
  await expect(p.getByRole('status').getByText(notice(file))).toBeVisible();
  // The whole trip's export holds it too.
  expect(uids(await expected(allFiles(), { sequence: 0 }))).toContain(DINNER);
});

test('an event: an Activity with its own `at` on a trip\'s optional list has "Add to calendar: Harbor concert", equal to toICS() for it', async () => {
  const p = page();
  await open(p, `#/c/activities/${CONCERT}`);
  const { file, body } = await download(p, `Add to calendar: ${CONCERT_NAME}`);
  expect(uids(body)).toEqual([CONCERT]);
  expect(lf(body)).toBe(
    lf(
      await expected(allFiles(), {
        trip: OTHER_TRIP,
        items: [{ kind: 'activity', id: CONCERT }],
        sequence: 0,
      }),
    ),
  );
  await expect(p.getByRole('status').getByText(notice(file))).toBeVisible();
  // An Activity without an `at` has no such button.
  await open(p, '#/c/activities/example.harbor.walk');
  await expect(p.getByRole('heading', { name: 'Harbor walk' })).toBeVisible({ timeout: 10_000 });
  await expect(p.getByRole('button', { name: /^Add to calendar/ })).toHaveCount(0);
  await open(p, TRIP_PAGE);
});

test('a reload with the dates unchanged shows no re-export prompt', async () => {
  await reload(page());
  await open(page(), TRIP_PAGE);
  await expect(page().getByRole('button', { name: 'Add to calendar', exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page().getByText(PROMPT)).toHaveCount(0);
  await expect(page().getByRole('button', { name: 'Re-export', exact: true })).toHaveCount(0);
});

test('calendar.add_on_items false hides every per-item button; true shows them again', async () => {
  const p = page();
  const perItem = p.getByRole('button', { name: /^Add to calendar: / });
  await expect(perItem.first()).toBeVisible({ timeout: 10_000 });

  await open(p, SETTINGS);
  const box = p.getByRole('checkbox', { name: 'Add to calendar on every item', exact: true });
  await expect(box).toBeChecked({ timeout: 10_000 });
  await box.click();
  await expect
    .poll(() => bridge<{ value: unknown }>(p, 'state.settings.resolve', 'calendar.add_on_items'))
    .toMatchObject({ value: false });
  await open(p, TRIP_PAGE);
  await expect(p.getByRole('checkbox', { name: TASK.ferry, exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(perItem).toHaveCount(0);
  await open(p, `#/c/calendar/${DINNER}`);
  await expect(p.getByRole('heading', { name: DINNER_NAME })).toBeVisible({ timeout: 10_000 });
  await expect(perItem).toHaveCount(0);

  await open(p, SETTINGS);
  await box.click();
  await expect
    .poll(() => bridge<{ value: unknown }>(p, 'state.settings.resolve', 'calendar.add_on_items'))
    .toMatchObject({ value: true });
  await open(p, TRIP_PAGE);
  await expect(
    p.getByRole('button', { name: `Add to calendar: ${TASK.ferry}`, exact: true }),
  ).toBeVisible({ timeout: 10_000 });
});

test('the trip dates change after an export: opening the trip shows "Trip dates changed: re-export"', async () => {
  const a = app;
  if (a === undefined) throw new Error('no app');
  for (const [path, id] of [
    [TRIP_FILE, TRIP],
    [OTHER_FILE, OTHER_TRIP],
  ] as const) {
    const text = a.mock.file('main', path)?.text;
    expect(text, path).toBeDefined();
    const doc = JSON.parse(text ?? '{}') as Record<string, Record<string, unknown>>;
    expect(doc[id], `${path} has ${id}`).toBeDefined();
    if (doc[id]) Object.assign(doc[id], NEW_DATES);
    await a.mock.seed('main', path, `${JSON.stringify(doc, null, 2)}\n`);
  }
  const res = await a.fold();
  expect(res.build.ok).toBe(true);
  await reload(page());
  await open(page(), TRIP_PAGE);
  await expect(page().getByText(PROMPT)).toBeVisible({ timeout: 10_000 });
  await expect(page().getByRole('button', { name: 'Re-export', exact: true })).toBeVisible();
});

test('a trip only ever exported one item of (UX-07) shows no prompt when its dates change', async () => {
  await open(page(), `#/t/${OTHER_TRIP}`);
  await expect(page().getByRole('heading', { name: 'Quiet week' })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page().getByText(PROMPT)).toHaveCount(0);
  await expect(page().getByRole('button', { name: 'Re-export', exact: true })).toHaveCount(0);
  await open(page(), TRIP_PAGE);
});

test('Re-export downloads the .ics as of the new dates with SEQUENCE 1, and the prompt goes', async () => {
  const p = page();
  await expect(p.getByText(PROMPT)).toBeVisible({ timeout: 10_000 });
  const before = await expected(allFiles(), { sequence: 0 });
  const files = allFiles();
  const moved = {
    ...files,
    [TRIP_FILE]: withTripDates(files[TRIP_FILE] ?? '', NEW_DATES),
  };
  const want = await expected(moved, { sequence: 1 });

  const { file, body } = await download(p, 'Re-export');
  expect(file).toMatch(/\.ics$/);
  // The dates moved. Before, the 11-06 skip lies inside the trip, so "Water the plants" is
  // expanded and 11-07's occurrence is there. After, that skip lies outside 11-08..11-14, so the
  // Task is one TZID series (§5.2, §14.2: expanded only with skips or overrides): DTSTART is
  // 11-08 11:00 New York, and UNTIL is the UTC instant of 11-14's 11:00 (EST, UTC-5: 16:00Z).
  const day07 = 'DTSTART;TZID=America/New_York:20261107T110000';
  const day08 = 'DTSTART;TZID=America/New_York:20261108T110000';
  const until14 = 'RRULE:FREQ=DAILY;BYHOUR=11;UNTIL=20261114T160000Z';
  expect(lf(before)).toContain(day07);
  expect(lf(before)).not.toContain(until14);
  expect(lf(body)).not.toContain(day07);
  expect(lf(body)).toContain(day08);
  expect(lf(body)).toContain(until14);
  expect(sequences(body).length).toBeGreaterThan(0);
  expect(sequences(body).every((l) => l === 'SEQUENCE:1')).toBe(true);
  expect(lf(body)).toBe(lf(want));

  await expect(p.getByText(PROMPT)).toHaveCount(0, { timeout: 10_000 });
  await expect(p.getByRole('button', { name: 'Re-export', exact: true })).toHaveCount(0);
});

test('after the re-export the prompt stays gone across a reload, and a plain export keeps SEQUENCE 1', async () => {
  const p = page();
  await reload(p);
  await open(p, TRIP_PAGE);
  await expect(p.getByRole('button', { name: 'Add to calendar', exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(p.getByText(PROMPT)).toHaveCount(0);
  const { body } = await download(p, 'Add to calendar');
  expect(sequences(body).length).toBeGreaterThan(0);
  expect(sequences(body).every((l) => l === 'SEQUENCE:1')).toBe(true);
});

test('Settings: "Calendar output" is a combobox under Advanced with exactly one option, export', async () => {
  const p = page();
  await open(p, SETTINGS);
  const output = p.getByRole('combobox', { name: 'Calendar output', exact: true });
  // Advanced is closed at first: the row is not shown until it is opened.
  await expect(p.getByRole('button', { name: 'Advanced', exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(output).toBeHidden();
  await p.getByRole('button', { name: 'Advanced', exact: true }).click();
  await expect(output).toBeVisible({ timeout: 5_000 });
  const values = await output
    .locator('option')
    .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  expect(values).toEqual(['export']);
  await expect(output).toHaveValue('export');
});
