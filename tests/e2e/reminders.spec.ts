/**
 * Chunk 48 (plan-v0.2 C27, half B; issue #48): the in-app reminder layer, through face B, the
 * accessibility tree and `trip-drive`'s `notifications()` (DESIGN §14.1 "How the location half
 * fires", Layers "In-app", "occurrence id as its tag"; design:D129, D209, D234, D236; residue
 * C27-03). The pure helpers (`lastOpenFor`, `toNotify`) are `packages/app/src/reminder-layer.test.ts`;
 * core's states are `packages/core/src/reminders.test.ts`. This file proves the app wires them.
 *
 * Data: the `reminders` overlay (`2026-11-harbor-visit`, 11-06..12, harbor (10, -40)), checked here
 * against core in Node (`support/reminders-data.ts`) so the ids and times below are core's:
 * - `ferry` (time-only) due 11-06 16:00Z, reminds 15:45Z (`calendar.task_alarm_minutes` 15);
 * - `plants` daily 11:00 New York (16:00Z), 11-06 skipped; 11-07's reminds 11-07 15:45Z;
 * - `map` (location-only) near "Night market" (10.02, -40), 200 m;
 * - `laundry` (time and location) due 11-06 18:00Z, reminds 17:45Z, near (10.05, -40), 150 m.
 *
 * Contract this file pins:
 * - Each test runs in its own fresh persistent context, `timezoneId: 'UTC'`, notifications
 *   permission granted, the page clock fixed (Playwright's `clock.setFixedTime`) before the app
 *   boots, so the check on open already sees the test clock; the bridge clock (`world.setClock`)
 *   is then frozen at the same instant, and moved by `world.setClock` / `world.advance`.
 * - `state.reminders.current()` → `{lastOpenMs, notified: string[], checks: number}`: `notified`
 *   is every occurrence id the app has raised a notification for (persisted); `checks` counts the
 *   checks run since the page loaded (used here only to wait for one to have run).
 * - Checks run on open, on each location fix, within 2 s of a clock change, and at least every
 *   30 s. A gap over 120 s between checks counts as closed (last-open = the previous check).
 *   lastOpen is persisted locally across reloads.
 * - A notification's `tag` is the reminder's occurrence id; its title or body carries the Task's
 *   text. One occurrence never notifies twice, across a reload and later checks.
 * - The banner is a region named "Reminders", shown with the due items; a missed one reads
 *   "Missed: <text>" and stays (across checks and reloads) until its "Dismiss…" button (a button
 *   in the region whose name starts with "Dismiss") is pressed.
 * - Stuff To Do's `now` View (`state.viewSections('now')`) has a first section `reminders` with
 *   the due reminders (items carrying `title`).
 */
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { devices } from '@playwright/test';
import { dueReminders } from '@trip/core';
import {
  appReady,
  pairApp,
  startDataApp,
  type DemoApp,
} from '../../packages/trip-drive/src/demo-app.js';
import { openSession, type Session } from '../../packages/trip-drive/src/index.js';
import { BUILTIN_TASKS, TRIP, loadData, reminderFiles } from './support/reminders-data.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 120_000 });

const ID = {
  ferry: `${TRIP}.ferry.2026-11-06T16:00`,
  plants06: `${TRIP}.plants.2026-11-06T11:00`,
  plants07: `${TRIP}.plants.2026-11-07T11:00`,
  map: `${TRIP}.map._`,
  laundry: `${TRIP}.laundry.2026-11-06T18:00`,
};
const TEXT = {
  ferry: 'Confirm ferry tickets',
  plants: 'Water the plants',
  map: 'Pick up a city map',
  laundry: 'Collect laundry',
};
const HARBOR = { lat: 10, lon: -40, acc_m: 20 };

interface RemindersState {
  lastOpenMs: number | null;
  notified: string[];
  checks: number;
}
interface Shown {
  title: string;
  body: string;
  tag: string;
}
type Obj = Record<string, unknown>;
interface Section {
  section: unknown;
  items: Obj[];
}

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

const reminders = (page: Page): Promise<RemindersState> =>
  bridge<RemindersState>(page, 'state.reminders.current');

/** Waits until a reminder check has run after `before` checks (the sync point after a change). */
async function nextCheck(page: Page, before: number): Promise<void> {
  await expect
    .poll(async () => (await reminders(page)).checks, { timeout: 10_000 })
    .toBeGreaterThan(before);
}

/** Runs `change` and waits for the check it triggers. */
async function changed(page: Page, change: () => Promise<unknown>): Promise<void> {
  const before = (await reminders(page)).checks;
  await change();
  await nextCheck(page, before);
}

const tags = async (s: Session): Promise<string[]> =>
  ((await s.notifications()) as Shown[]).map((n) => n.tag);

/** Closes every shown notification, so a second `showNotification` for one tag is visible. */
async function closeAll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    for (const n of (await reg?.getNotifications()) ?? []) n.close();
  });
}

const banner = (page: Page) => page.getByRole('region', { name: 'Reminders' });

async function sections(page: Page): Promise<Section[]> {
  const r = await bridge(page, 'state.viewSections', 'now');
  const list = Array.isArray(r) ? r : (r as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(list)) throw new Error(`state.viewSections('now') gave ${JSON.stringify(r)}`);
  return list as Section[];
}

let app: DemoApp | undefined;

test.beforeAll(async () => {
  app = await startDataApp(ROOT, reminderFiles());
});

test.afterAll(async () => {
  await app?.close();
});

function started(): DemoApp {
  if (app === undefined) throw new Error('the app did not start');
  return app;
}

/**
 * A fresh paired session in UTC with notifications granted, booted at `iso`: the page clock is
 * fixed before the app loads (so the check on open sees `iso`), then the bridge clock is frozen
 * there too (page and service worker).
 */
async function boot(browser: Browser, iso: string): Promise<Session> {
  const a = started();
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser.browserType().launchPersistentContext('', {
    channel: 'chromium',
    viewport,
    userAgent,
    deviceScaleFactor,
    timezoneId: 'UTC',
    permissions: ['notifications'],
  });
  await context.clock.setFixedTime(iso);
  for (const p of context.pages()) await p.close();
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({ browser: via, baseURL: a.url });
  await pairApp(s, a);
  await bridge(s.page, 'world.setClock', iso);
  await nextCheck(s.page, 0);
  return s;
}

/** Reopens the app at `iso`: a reload (or, with `kill`, the app closed and opened again). */
async function reopen(s: Session, iso: string, opts: { kill?: boolean } = {}): Promise<void> {
  await s.context.clock.setFixedTime(iso);
  if (opts.kill === true) await s.kill();
  else await s.page.reload();
  await appReady(s.page);
  await bridge(s.page, 'world.setClock', iso);
  await nextCheck(s.page, 0);
}

/** Location on as a person turns it on (stuff-to-do.spec.ts's route), then one fix at `fix`. */
async function locationOn(
  page: Page,
  fix: { lat: number; lon: number; acc_m: number },
): Promise<void> {
  await bridge(page, 'world.setLocationPermission', 'granted');
  await page.evaluate(() => {
    window.location.hash = '#/p/settings/location-check-ins';
  });
  await bridge(page, 'state.ready');
  await page.getByRole('checkbox', { name: 'Use location' }).click();
  await expect
    .poll(() => bridge<Obj>(page, 'state.location.current'), { timeout: 10_000 })
    .toMatchObject({ enabled: true, permissionState: 'granted', watching: true });
  await changed(page, () => bridge(page, 'world.setLocation', fix));
}

test('the fixture gives core the ids and times this file uses (UTC device)', async () => {
  const load = await loadData(reminderFiles());
  const at = (iso: string, location: { lat: number; lon: number } | null, lastOpenMs?: number) =>
    dueReminders(load, {
      nowMs: Date.parse(iso),
      deviceZone: 'UTC',
      location,
      ...(lastOpenMs === undefined ? {} : { lastOpenMs }),
      builtinTasks: BUILTIN_TASKS,
    });
  const byId = (list: ReturnType<typeof at>) => new Map(list.map((r) => [r.id, r]));
  const early = byId(at('2026-11-06T15:40:00Z', null));
  expect(early.get(ID.ferry)).toMatchObject({
    remindAt: '2026-11-06T15:45:00.000Z',
    state: 'pending',
  });
  expect(early.get(ID.laundry)).toMatchObject({
    remindAt: '2026-11-06T17:45:00.000Z',
    kind: 'both',
  });
  expect(early.get(ID.plants07)).toMatchObject({ remindAt: '2026-11-07T15:45:00.000Z' });
  expect(early.has(ID.plants06)).toBe(false);
  expect(early.get(ID.map)).toMatchObject({ kind: 'location', state: 'pending' });
  expect(byId(at('2026-11-06T15:46:00Z', null)).get(ID.ferry)?.state).toBe('fire');
});

test('time-only: nothing before its time; past it one notification tagged with its occurrence id, the banner lists it, Stuff To Do raises it to a top "reminders" section; never notified twice', async ({
  browser,
}) => {
  const s = await boot(browser, '2026-11-06T15:40:00.000Z');
  try {
    const p = s.page;
    expect(await tags(s)).toEqual([]);
    expect((await reminders(p)).notified).toEqual([]);
    await expect(banner(p).getByText(TEXT.ferry)).toHaveCount(0);

    await changed(p, () => bridge(p, 'world.setClock', '2026-11-06T15:46:00.000Z'));
    await expect.poll(() => tags(s), { timeout: 10_000 }).toContain(ID.ferry);
    const shown = ((await s.notifications()) as Shown[]).filter((n) => n.tag === ID.ferry);
    expect(shown).toHaveLength(1);
    expect(`${shown[0]?.title ?? ''} ${shown[0]?.body ?? ''}`).toContain(TEXT.ferry);
    expect((await reminders(p)).notified).toContain(ID.ferry);

    await expect(banner(p)).toBeVisible({ timeout: 10_000 });
    await expect(banner(p).getByText(TEXT.ferry)).toBeVisible();

    await expect
      .poll(async () => (await sections(p))[0]?.section, { timeout: 10_000 })
      .toBe('reminders');
    const top = (await sections(p))[0];
    expect(top?.items.map((i) => i['title'])).toContain(TEXT.ferry);

    // Once raised, never again: close it, then reload and advance; it must not come back.
    await closeAll(p);
    expect(await tags(s)).not.toContain(ID.ferry);
    await reopen(s, '2026-11-06T15:47:00.000Z');
    await changed(p, () => bridge(s.page, 'world.advance', 60_000));
    await changed(p, () => bridge(s.page, 'world.advance', 60_000));
    expect(await tags(s)).not.toContain(ID.ferry);
    expect((await reminders(s.page)).notified.filter((id) => id === ID.ferry)).toHaveLength(1);
  } finally {
    await s.close();
  }
});

test("a skipped occurrence raises nothing on its day; the next day's occurrence does", async ({
  browser,
}) => {
  const s = await boot(browser, '2026-11-06T16:30:00.000Z');
  try {
    const p = s.page;
    // The check on open can run before the service worker is active, and its notify then fails
    // and waits for the 30 s periodic retry (CI flake, #51): a 5 s jump forces a check now that
    // boot has waited for the worker. 16:30:05 changes nothing below.
    await changed(p, () => bridge(p, 'world.advance', 5_000));
    // Past where 11-06's (skipped) plants reminder would be (15:45Z): ferry fires, plants does not.
    await expect.poll(() => tags(s), { timeout: 10_000 }).toContain(ID.ferry);
    expect((await tags(s)).filter((t) => t.startsWith(`${TRIP}.plants.`))).toEqual([]);
    expect((await reminders(p)).notified.filter((id) => id.startsWith(`${TRIP}.plants.`))).toEqual(
      [],
    );
    await expect(banner(p).getByText(TEXT.plants)).toHaveCount(0);

    await changed(p, () => bridge(p, 'world.setClock', '2026-11-07T15:46:00.000Z'));
    await expect.poll(() => tags(s), { timeout: 10_000 }).toContain(ID.plants07);
    expect(await tags(s)).not.toContain(ID.plants06);
    expect((await reminders(p)).notified).not.toContain(ID.plants06);
  } finally {
    await s.close();
  }
});

test('location-only: nothing along the route until a fix inside 200 m of Night market, then it fires', async ({
  browser,
}) => {
  const s = await boot(browser, '2026-11-06T12:00:00.000Z');
  try {
    const p = s.page;
    await locationOn(p, HARBOR); // ~2.2 km away
    expect(await tags(s)).not.toContain(ID.map);
    for (const lat of [10.01, 10.017]) {
      // ~1.1 km, then ~330 m: still outside the 200 m radius.
      await changed(p, () => bridge(p, 'world.setLocation', { lat, lon: -40, acc_m: 20 }));
      expect(await tags(s)).not.toContain(ID.map);
      expect((await reminders(p)).notified).not.toContain(ID.map);
    }
    await changed(p, () => bridge(p, 'world.setLocation', { lat: 10.0185, lon: -40, acc_m: 20 })); // ~170 m
    await expect.poll(() => tags(s), { timeout: 10_000 }).toContain(ID.map);
    const shown = ((await s.notifications()) as Shown[]).find((n) => n.tag === ID.map);
    expect(`${shown?.title ?? ''} ${shown?.body ?? ''}`).toContain(TEXT.map);
  } finally {
    await s.close();
  }
});

test('missed: closed over a time-and-location reminder\'s time, the reopened app shows "Missed: <text>" until dismissed, and notifies nothing', async ({
  browser,
}) => {
  const s = await boot(browser, '2026-11-06T17:40:00.000Z');
  try {
    await locationOn(s.page, HARBOR); // elsewhere: ~5.5 km from the laundry
    await expect(banner(s.page).getByText(`Missed: ${TEXT.laundry}`)).toHaveCount(0);

    // Closed at 17:40, reopened at 17:50: laundry's 17:45 fell while closed.
    await reopen(s, '2026-11-06T17:50:00.000Z', { kill: true });
    const p = s.page;
    await expect(banner(p)).toBeVisible({ timeout: 10_000 });
    await expect(banner(p).getByText(`Missed: ${TEXT.laundry}`)).toBeVisible();
    expect(await tags(s)).not.toContain(ID.laundry);
    expect((await reminders(p)).notified).not.toContain(ID.laundry);

    // It stays: through a later check, and a reload.
    await changed(p, () => bridge(p, 'world.advance', 60_000));
    await expect(banner(p).getByText(`Missed: ${TEXT.laundry}`)).toBeVisible();
    await reopen(s, '2026-11-06T17:52:00.000Z');
    await expect(banner(s.page).getByText(`Missed: ${TEXT.laundry}`)).toBeVisible({
      timeout: 10_000,
    });

    // Until dismissed; and dismissed stays dismissed.
    await banner(s.page)
      .getByRole('button', { name: /^Dismiss/ })
      .first()
      .click();
    await expect(banner(s.page).getByText(`Missed: ${TEXT.laundry}`)).toHaveCount(0);
    await reopen(s, '2026-11-06T17:53:00.000Z');
    await expect(banner(s.page).getByText(`Missed: ${TEXT.laundry}`)).toHaveCount(0);
  } finally {
    await s.close();
  }
});

test('missed while the page stays loaded: a clock gap over 120 s between checks counts as closed', async ({
  browser,
}) => {
  const s = await boot(browser, '2026-11-06T17:40:00.000Z');
  try {
    const p = s.page;
    await locationOn(p, HARBOR);
    // One jump of 10 min: no check ran in between, so the app counts 17:40..17:50 as closed.
    await changed(p, () => bridge(p, 'world.setClock', '2026-11-06T17:50:00.000Z'));
    await expect(banner(p).getByText(`Missed: ${TEXT.laundry}`)).toBeVisible({ timeout: 10_000 });
    expect(await tags(s)).not.toContain(ID.laundry);
  } finally {
    await s.close();
  }
});

test('time-and-location came due while open with the user elsewhere: no notification, not missed', async ({
  browser,
}) => {
  const s = await boot(browser, '2026-11-06T17:43:00.000Z');
  try {
    const p = s.page;
    await locationOn(p, HARBOR); // ~5.5 km from the laundry's 150 m circle
    // Past 17:45 in steps under the 120 s gap, a check after each: the app was open throughout.
    for (let i = 0; i < 3; i++) await changed(p, () => bridge(p, 'world.advance', 60_000));
    expect(await tags(s)).not.toContain(ID.laundry);
    expect((await reminders(p)).notified).not.toContain(ID.laundry);
    await expect(banner(p).getByText(`Missed: ${TEXT.laundry}`)).toHaveCount(0);
  } finally {
    await s.close();
  }
});
