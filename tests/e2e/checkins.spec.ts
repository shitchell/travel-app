/**
 * Chunk 45 (plan-v0.2 C25a): the Location Service, detection, Visits and check-ins, through the
 * UI and face B (spec `.ai/reports/45-checkins-spec.md` S7 items 1-7; DESIGN §5.4, §15.5, §15.9,
 * §16.1-16.4; residue R7-03, R7P-05; design:D53, design:D119, design:D164).
 *
 * The data is the e2e fixture with the `checkin` overlay: the Activity `example.harbor.lookout`
 * ("Lighthouse lookout", geo 10.0, -40.0, radius_m 150) is on the optional list of the base trip
 * `2026-11-harbor-visit` (2026-11-06..12). The bridge clock is frozen inside the trip, so the trip
 * is active and the candidate list (scope `trip`, the default) holds the lookout.
 *
 * The bridge calls this relies on (S7):
 * - `world.setLocation({lat, lon, acc_m})`: one fix, stamped with the bridge clock, to the active
 *   watches of the fake geolocation the test build installs;
 * - `world.setLocationPermission('granted'|'prompt'|'denied')`; under `prompt`, the provider's
 *   `request()` (one `getCurrentPosition` from a tap) is answered as a person accepting the
 *   browser's dialog: the permission becomes `granted`;
 * - `state.location.current()` → `{enabled, permissionState, watching, watchCount, fixes: [{atMs,
 *   acc_m, nearest?: {activity, dist_m}}], sheet: null | {activity}}`.
 *
 * The UI names (S3, S5, S6; plain labels chosen here, the implementer matches them):
 * - Settings › Location & check-ins (`#/p/settings/location-check-ins`): checkbox "Use location"
 *   (`location.enabled`); with permission denied, text naming Chrome Android, Chrome desktop,
 *   Firefox and Safari, and a button "Check again"; each muted place a button "Ask again…" (its
 *   name starts "Ask again").
 * - The sheet: dialog "Check in at Lighthouse lookout?", radio group "How was it? (optional)" with
 *   radios "1".."5", buttons "Check in", "Not now", "Don't ask for this place"; after Check in a
 *   status "Checked in at Lighthouse lookout".
 * - The record page (`#/c/activities/example.harbor.lookout`): "Not visited yet" or "Visited N
 *   time(s) · last <date>", buttons "Check in" and "Add visit…"; the Add visit sheet is a dialog
 *   whose name starts "Add visit", with a textbox whose name starts "Note" and a submit button
 *   "Add visit".
 * - Diagnostics (`#/p/diagnostics`): a heading "Location"; each fix shows its accuracy and its
 *   distance as "<n> m" (rounded) and the nearest candidate's name.
 *
 * Proof is face B, the outbox and the accessibility tree; never logs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openApp, type AppSession } from './support/app.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 180_000 });

const OVERLAY = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-overlays', 'checkin');
const JOURNEYS = join(ROOT, 'tests', 'e2e', 'journeys');
const TRIP = '2026-11-harbor-visit';
const ACTIVITY = 'example.harbor.lookout';
const NAME = 'Lighthouse lookout';
const RECORD = `#/c/activities/${ACTIVITY}`;
const SETTINGS = '#/p/settings/location-check-ins';
const SHEET = `Check in at ${NAME}?`;
/** 10:00 in the trip's zone on its third day: the trip is active in any device zone. */
const CLOCK = '2026-11-08T15:00:00.000Z';
const MIN = 60_000;
const HOUR = 60 * MIN;
const BLOCKING = ['serious', 'critical'];

/** The place (inside the radius, ~56 m from its centre) and a point ~1.1 km away (outside). */
const INSIDE = { lat: 10.0005, lon: -40.0, acc_m: 20 };
const OUTSIDE = { lat: 10.01, lon: -40.0, acc_m: 20 };

type Obj = Record<string, unknown>;
interface Fix {
  atMs: number;
  acc_m: number;
  nearest?: { activity: string; dist_m: number };
}
interface LocationState {
  enabled: boolean;
  permissionState: string;
  watching: boolean;
  watchCount: number;
  fixes: Fix[];
  sheet: null | { activity: string };
}
interface OutboxRecord {
  op: Obj & {
    target: { collection: string; key: Obj };
    field: string;
    op: string;
    value?: unknown;
  };
  delivered: boolean;
}

/** Calls `window.__trip.<path>(...args)` in the page and returns its result. */
function bridge<T = unknown>(page: Page, path: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown>)[part];
      }
      if (typeof target !== 'function') throw new Error(`__trip.${p} is not a function`);
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

const location = (page: Page): Promise<LocationState> =>
  bridge<LocationState>(page, 'state.location.current');
const outbox = (page: Page): Promise<OutboxRecord[]> =>
  bridge<OutboxRecord[]>(page, 'state.outbox');

/** Navigates to a hash route and waits for the app to settle. */
async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** Reloads, waits for the app, and freezes the clock again (a reload drops the page's clock). */
async function reload(page: Page, at: string = CLOCK): Promise<void> {
  await page.reload();
  await page.waitForFunction(
    () => typeof (window as unknown as { __trip?: unknown }).__trip === 'object',
  );
  await bridge(page, 'state.ready');
  await bridge(page, 'world.setClock', at);
}

/** A fresh demo app with the overlay, a paired session, the clock frozen inside the trip. */
async function session(browser: Browser): Promise<{ app: DemoApp; s: AppSession; page: Page }> {
  const app = await startDemoApp(ROOT, OVERLAY);
  const s = await openApp(browser, app);
  await pairApp(s as unknown as Parameters<typeof pairApp>[0], app);
  await bridge(s.page, 'world.setClock', CLOCK);
  return { app, s, page: s.page };
}

/**
 * Delivers one fix and, when a watch is expected to take it, waits until the service has recorded
 * it (its last fix carries the bridge clock's now), so a "no sheet" check is never vacuous.
 */
async function fix(page: Page, at: Obj, opts: { recorded?: boolean } = {}): Promise<void> {
  await bridge(page, 'world.setLocation', at);
  if (opts.recorded === false) return;
  const now = await page.evaluate(() => Date.now());
  await expect
    .poll(async () => (await location(page)).fixes.at(-1)?.atMs, { timeout: 5_000 })
    .toBe(now);
}

const advance = (page: Page, ms: number): Promise<unknown> => bridge(page, 'world.advance', ms);

/** Turns location on by tapping the Settings toggle (S4: the tap is the user gesture). */
async function locationOn(page: Page, permission = 'granted'): Promise<void> {
  await bridge(page, 'world.setLocationPermission', permission);
  await open(page, SETTINGS);
  const toggle = page.getByRole('checkbox', { name: 'Use location', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.click({ timeout: 5_000 });
  await expect
    .poll(() => bridge(page, 'state.settings.resolve', 'location.enabled'), { timeout: 5_000 })
    .toMatchObject({ key: 'location.enabled', value: true, layer: 'user' });
  await expect.poll(async () => (await location(page)).watching, { timeout: 5_000 }).toBe(true);
  await open(page, '#/');
}

/** Writes user settings through the raw editor (Data & sync › Advanced). */
async function rawSettings(page: Page, json: Obj): Promise<void> {
  await open(page, '#/p/settings/data-sync');
  await page.getByRole('button', { name: 'Advanced', exact: true }).click({ timeout: 5_000 });
  await page
    .getByRole('textbox', { name: 'Settings JSON', exact: true })
    .fill(JSON.stringify(json));
  await page.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 5_000 });
  for (const [key, value] of Object.entries(json)) {
    await expect
      .poll(() => bridge(page, 'state.settings.resolve', key), { timeout: 5_000 })
      .toMatchObject({ key, value, layer: 'user' });
  }
  await open(page, '#/');
}

/**
 * The route that should prompt at the defaults (dwell 5 min, 2 fixes): one fix outside, then two
 * inside five minutes apart.
 */
async function fullDwell(page: Page): Promise<void> {
  await fix(page, OUTSIDE);
  await advance(page, MIN);
  await fix(page, INSIDE);
  await advance(page, 5 * MIN);
  await fix(page, INSIDE);
}

const sheet = (page: Page) => page.getByRole('dialog', { name: SHEET, exact: true });

async function expectSheet(page: Page): Promise<void> {
  await expect(sheet(page)).toBeVisible({ timeout: 5_000 });
  expect((await location(page)).sheet).toEqual({ activity: ACTIVITY });
}

async function expectNoSheet(page: Page): Promise<void> {
  expect((await location(page)).sheet).toBeNull();
  await expect(page.getByRole('dialog', { name: /^Check in at / })).toHaveCount(0);
}

/** The visit ops in the outbox, grouped by visit id: `{<id>: {<field>: value}}`. */
async function visits(page: Page): Promise<Record<string, Obj>> {
  const out: Record<string, Obj> = {};
  for (const r of await outbox(page)) {
    const { target, field, op, value } = r.op;
    if (target.collection !== 'visits' || op !== 'set') continue;
    const id = String(target.key['id']);
    out[id] = { ...out[id], [field]: value };
  }
  return out;
}

/** Flushes the outbox and waits until every op is delivered. */
async function flushDelivered(s: AppSession): Promise<void> {
  await s.fireSync('outbox');
  await expect
    .poll(async () => (await outbox(s.page)).every((r) => r.delivered), { timeout: 30_000 })
    .toBe(true);
}

async function screen(page: Page): Promise<string> {
  return page.locator(':root').ariaSnapshot();
}

test.describe('check-in detection (S7 item 1)', () => {
  test('location on by the Settings toggle, then a route outside → inside for the dwell and the fix count: the sheet "Check in at Lighthouse lookout?" opens', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      expect(await location(page)).toMatchObject({ enabled: false, watching: false, sheet: null });
      await locationOn(page);
      expect(await location(page)).toMatchObject({
        enabled: true,
        permissionState: 'granted',
        watching: true,
      });
      await fix(page, OUTSIDE);
      await expectNoSheet(page);
      await advance(page, MIN);
      await fix(page, INSIDE);
      await expectNoSheet(page);
      await advance(page, 5 * MIN);
      await fix(page, INSIDE);
      await expectSheet(page);
      // The fixes carry the nearest candidate and its distance (face B).
      const last = (await location(page)).fixes.at(-1);
      expect(last?.nearest?.activity).toBe(ACTIVITY);
      expect(last?.acc_m).toBe(20);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('one minute short of the dwell (enough fixes, 4 min inside) opens no sheet', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fix(page, OUTSIDE);
      await advance(page, MIN);
      for (let i = 0; i < 5; i++) {
        await fix(page, INSIDE);
        await advance(page, MIN);
      }
      // Five fixes inside spanning 4 minutes: past min_fixes, short of dwell_min.
      await expectNoSheet(page);
      expect(
        (await location(page)).fixes.filter(
          (f) => f.nearest?.dist_m !== undefined && f.nearest.dist_m <= 150,
        ),
      ).toHaveLength(5);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('one fix short of min_fixes (min_fixes 3, two fixes over 6 min) opens no sheet; the third fix opens it', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await rawSettings(page, { 'checkin.min_fixes': 3 });
      await locationOn(page);
      await fix(page, OUTSIDE);
      await advance(page, MIN);
      await fix(page, INSIDE);
      await advance(page, 6 * MIN);
      await fix(page, INSIDE);
      await expectNoSheet(page);
      await advance(page, MIN);
      await fix(page, INSIDE);
      await expectSheet(page);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('a fix outside the radius ends the run: inside, out, inside again needs the full dwell from the return', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fix(page, INSIDE);
      await advance(page, 4 * MIN);
      await fix(page, OUTSIDE);
      await advance(page, MIN);
      await fix(page, INSIDE);
      await advance(page, MIN);
      // Six minutes since the first inside fix, but the run restarted a minute ago.
      await fix(page, INSIDE);
      await expectNoSheet(page);
      await advance(page, 4 * MIN);
      await fix(page, INSIDE);
      await expectSheet(page);
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe('Check in from the sheet (S7 items 2, 3)', () => {
  test('Check in with a rating of 4 queues one visit with source geo-prompt, enjoyment 4, the trip, the user and the fix; a status confirms it', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      const before = Object.keys(await visits(page));
      expect(before).toEqual([]);
      await fullDwell(page);
      await expectSheet(page);
      const rating = page.getByRole('radiogroup', { name: 'How was it? (optional)', exact: true });
      await rating.getByRole('radio', { name: '4', exact: true }).check({ timeout: 5_000 });
      await sheet(page)
        .getByRole('button', { name: 'Check in', exact: true })
        .click({ timeout: 5_000 });
      await expect(
        page.getByRole('status').filter({ hasText: `Checked in at ${NAME}` }),
      ).toBeVisible({ timeout: 5_000 });
      await expect(sheet(page)).toHaveCount(0);
      expect((await location(page)).sheet).toBeNull();
      const queued = Object.values(await visits(page));
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        activity: ACTIVITY,
        user: '~demo',
        trip: TRIP,
        source: 'geo-prompt',
        enjoyment: 4,
        fix: { lat: INSIDE.lat, lon: INSIDE.lon, acc_m: INSIDE.acc_m },
      });
      // `at` is now as an instant with the device's offset.
      const at = String(queued[0]?.['at']);
      expect(at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/);
      expect(Date.parse(at)).toBe(Date.parse(CLOCK) + 6 * MIN);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('after the check-in is synced and folded, the record page says "Visited 1 time"', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible();
      expect(await screen(page)).toContain('Not visited yet');
      await locationOn(page);
      await fullDwell(page);
      await expectSheet(page);
      await sheet(page)
        .getByRole('button', { name: 'Check in', exact: true })
        .click({ timeout: 5_000 });
      await expect(sheet(page)).toHaveCount(0, { timeout: 5_000 });
      await flushDelivered(s);
      expect((await app.fold()).build.ok).toBe(true);
      await reload(page);
      await expect.poll(() => outbox(page), { timeout: 10_000 }).toEqual([]);
      await open(page, RECORD);
      await expect.poll(() => screen(page), { timeout: 5_000 }).toContain('Visited 1 time');
      expect(await screen(page)).toContain('2026-11-08');
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('leaving and returning to the place the same trip-day, with a full dwell, opens no sheet', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fullDwell(page);
      await expectSheet(page);
      await sheet(page)
        .getByRole('button', { name: 'Check in', exact: true })
        .click({ timeout: 5_000 });
      await expect(sheet(page)).toHaveCount(0, { timeout: 5_000 });
      await advance(page, 30 * MIN);
      await fullDwell(page);
      await advance(page, 5 * MIN);
      await fix(page, INSIDE);
      await expectNoSheet(page);
      expect(Object.keys(await visits(page))).toHaveLength(1);
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe("Not now and Don't ask (S7 item 4)", () => {
  test('Not now snoozes the place: no sheet on a return within checkin.snooze_h (4 h), the sheet again after it; no visit queued', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fullDwell(page);
      await expectSheet(page);
      await sheet(page)
        .getByRole('button', { name: 'Not now', exact: true })
        .click({ timeout: 5_000 });
      await expect(sheet(page)).toHaveCount(0, { timeout: 5_000 });
      expect((await location(page)).sheet).toBeNull();
      // A return 1 h later: still snoozed.
      await advance(page, HOUR);
      await fullDwell(page);
      await expectNoSheet(page);
      // A return past the snooze (4 h after Not now).
      await advance(page, 3 * HOUR);
      await fullDwell(page);
      await expectSheet(page);
      expect(await visits(page)).toEqual({});
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('Escape on the sheet is Not now: it closes and snoozes', async ({ browser }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fullDwell(page);
      await expectSheet(page);
      await page.keyboard.press('Escape');
      await expect(sheet(page)).toHaveCount(0, { timeout: 5_000 });
      await advance(page, 30 * MIN);
      await fullDwell(page);
      await expectNoSheet(page);
      expect(await visits(page)).toEqual({});
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('Don\'t ask for this place queues the dont_ask op, no sheet after; "Ask again" in Settings unsets it and the sheet comes back', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fullDwell(page);
      await expectSheet(page);
      await sheet(page)
        .getByRole('button', { name: "Don't ask for this place", exact: true })
        .click({ timeout: 5_000 });
      await expect(sheet(page)).toHaveCount(0, { timeout: 5_000 });
      // Review UX-07: the close is confirmed, with where to undo it.
      await expect(page.getByRole('status')).toHaveText(
        `Won't ask about ${NAME} again. Change this in Settings › Location & check-ins.`,
        { timeout: 5_000 },
      );
      await expect
        .poll(async () => (await outbox(page)).map((r) => r.op), { timeout: 5_000 })
        .toContainEqual(
          expect.objectContaining({
            target: expect.objectContaining({ collection: 'state/checkin' }),
            field: 'dont_ask',
            op: 'set',
            value: true,
          }),
        );
      const muted = (await outbox(page)).find((r) => r.op.field === 'dont_ask');
      expect(JSON.stringify(muted?.op.target.key)).toContain(ACTIVITY);
      // Muted: well past any snooze, a full dwell opens nothing.
      await advance(page, 5 * HOUR);
      await fullDwell(page);
      await expectNoSheet(page);
      // Undo in Settings › Location & check-ins.
      await open(page, SETTINGS);
      expect(await screen(page)).toContain(NAME);
      await page.getByRole('button', { name: /^Ask again/ }).click({ timeout: 5_000 });
      await expect
        .poll(async () => (await outbox(page)).map((r) => r.op), { timeout: 5_000 })
        .toContainEqual(
          expect.objectContaining({
            target: expect.objectContaining({ collection: 'state/checkin' }),
            field: 'dont_ask',
            op: 'unset',
          }),
        );
      await expect(page.getByRole('button', { name: /^Ask again/ })).toHaveCount(0, {
        timeout: 5_000,
      });
      await open(page, '#/');
      await advance(page, 10 * MIN);
      await fullDwell(page);
      await expectSheet(page);
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe('location is never read without the setting and the permission (S7 item 5)', () => {
  test('location.enabled off with permission granted: watchCount stays 0 through a full route and no sheet opens', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await bridge(page, 'world.setLocationPermission', 'granted');
      await fullDwellUnwatched(page);
      expect(await location(page)).toMatchObject({
        enabled: false,
        permissionState: 'granted',
        watching: false,
        watchCount: 0,
        fixes: [],
        sheet: null,
      });
      await expect(page.getByRole('dialog', { name: /^Check in at / })).toHaveCount(0);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('permission prompt with the setting on (set elsewhere): no watch until the Settings toggle is tapped; the tap asks, and the watch starts', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await bridge(page, 'world.setLocationPermission', 'prompt');
      // The user-level setting already on, as another device would leave it (no tap here).
      await rawSettings(page, { 'location.enabled': true });
      await fullDwellUnwatched(page);
      expect(await location(page)).toMatchObject({
        enabled: true,
        permissionState: 'prompt',
        watching: false,
        watchCount: 0,
        sheet: null,
      });
      // The page says the device isn't allowed yet; its button is the user gesture that asks.
      await open(page, SETTINGS);
      const toggle = page.getByRole('checkbox', { name: 'Use location', exact: true });
      await expect(toggle).toBeChecked();
      await expect
        .poll(() => screen(page), { timeout: 5_000 })
        .toContain("Location is on, but this device hasn't been allowed yet.");
      expect((await location(page)).watchCount).toBe(0);
      await page
        .getByRole('button', { name: 'Allow on this device', exact: true })
        .click({ timeout: 5_000 });
      await expect.poll(async () => (await location(page)).watching, { timeout: 5_000 }).toBe(true);
      expect(await location(page)).toMatchObject({
        enabled: true,
        permissionState: 'granted',
        watchCount: 1,
      });
      await expect(
        page.getByRole('button', { name: 'Allow on this device', exact: true }),
      ).toHaveCount(0);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('permission denied: the row shows the steps to re-allow per browser and "Check again"; once allowed, Check again starts the watch', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await bridge(page, 'world.setLocationPermission', 'denied');
      await open(page, SETTINGS);
      await page
        .getByRole('checkbox', { name: 'Use location', exact: true })
        .click({ timeout: 5_000 });
      await expect.poll(() => screen(page), { timeout: 5_000 }).toContain('Chrome Android');
      const tree = await screen(page);
      for (const browserName of ['Chrome desktop', 'Firefox', 'Safari']) {
        expect(tree).toContain(browserName);
      }
      // Wait for the setting's write to reach the service (enabled), so flipping the permission
      // below can't race the turn-on's own permission read.
      await expect
        .poll(() => location(page), { timeout: 5_000 })
        .toMatchObject({
          enabled: true,
          permissionState: 'denied',
          watching: false,
          watchCount: 0,
        });
      await bridge(page, 'world.setLocationPermission', 'granted');
      await page
        .getByRole('button', { name: 'Check again', exact: true })
        .click({ timeout: 5_000 });
      await expect.poll(async () => (await location(page)).watching, { timeout: 5_000 }).toBe(true);
      await expect(page.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('turning the setting off stops the watch: later fixes are not recorded and open no sheet', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fix(page, OUTSIDE);
      await open(page, SETTINGS);
      await page
        .getByRole('checkbox', { name: 'Use location', exact: true })
        .click({ timeout: 5_000 });
      await expect
        .poll(async () => (await location(page)).watching, { timeout: 5_000 })
        .toBe(false);
      const fixesBefore = (await location(page)).fixes.length;
      await open(page, '#/');
      await fullDwellUnwatched(page);
      const after = await location(page);
      expect(after.fixes).toHaveLength(fixesBefore);
      expect(after.sheet).toBeNull();
    } finally {
      await s.close();
      await app.close();
    }
  });
});

/** `fullDwell` for when no watch should take the fixes (nothing to wait for). */
async function fullDwellUnwatched(page: Page): Promise<void> {
  await fix(page, OUTSIDE, { recorded: false });
  await advance(page, MIN);
  await fix(page, INSIDE, { recorded: false });
  await advance(page, 5 * MIN);
  await fix(page, INSIDE, { recorded: false });
  await advance(page, MIN);
  await fix(page, INSIDE, { recorded: false });
}

test.describe('manual check-in on the record page (S7 item 6)', () => {
  test('Check in on the record page queues a visit with source manual, no fix, and confirms it', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Check in', exact: true }).click({ timeout: 5_000 });
      await expect(
        page.getByRole('status').filter({ hasText: `Checked in at ${NAME}` }),
      ).toBeVisible({ timeout: 5_000 });
      const queued = Object.values(await visits(page));
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({ activity: ACTIVITY, user: '~demo', source: 'manual' });
      expect(queued[0]).not.toHaveProperty('fix');
      expect(Date.parse(String(queued[0]?.['at']))).toBe(Date.parse(CLOCK));
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('Add visit… opens a sheet (date defaulting to today); adding it with a note queues a visit with source manual on that day', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await page.getByRole('button', { name: 'Add visit…', exact: true }).click({ timeout: 5_000 });
      const dialog = page.getByRole('dialog', { name: /^Add visit/ });
      await expect(dialog).toBeVisible({ timeout: 5_000 });
      await dialog
        .getByRole('textbox', { name: /^Note/ })
        .fill('Clear view from the top', { timeout: 5_000 });
      await dialog
        .getByRole('button', { name: 'Add visit', exact: true })
        .click({ timeout: 5_000 });
      await expect(dialog).toHaveCount(0, { timeout: 5_000 });
      await expect.poll(async () => Object.keys(await visits(page)).length).toBe(1);
      const [visit] = Object.values(await visits(page));
      expect(visit).toMatchObject({
        activity: ACTIVITY,
        user: '~demo',
        source: 'manual',
        note: 'Clear view from the top',
      });
      // The device-zone date of the frozen clock: today's default.
      const today = await page.evaluate(() => {
        const d = new Date();
        const p = (n: number): string => String(n).padStart(2, '0');
        return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      });
      const at = String(visit?.['at']);
      const local = await page.evaluate((iso) => {
        const d = new Date(iso);
        const p = (n: number): string => String(n).padStart(2, '0');
        return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      }, at);
      expect(Number.isNaN(Date.parse(at))).toBe(false);
      expect(local).toBe(today);
    } finally {
      await s.close();
      await app.close();
    }
  });
});

/** Chunk 45 review 1, part B: notices, busy buttons, the Visits heading, a clearable rating. */
test.describe('check-in review 1: notices, busy buttons, Visits heading, rating', () => {
  test('UX-02: the confirmation is a status above main, outside it; a route change clears it', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await page.getByRole('button', { name: 'Check in', exact: true }).click({ timeout: 5_000 });
      const status = page.getByRole('status').filter({ hasText: `Checked in at ${NAME}` });
      await expect(status).toBeVisible({ timeout: 5_000 });
      const where = await status.evaluate((el) => {
        const main = document.querySelector('main');
        return {
          inMain: main?.contains(el) ?? false,
          beforeMain:
            main !== null &&
            (el.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          inDialog: el.closest('dialog') !== null,
        };
      });
      expect(where).toEqual({ inMain: false, beforeMain: true, inDialog: false });
      await open(page, '#/');
      await expect(page.getByRole('status').filter({ hasText: /Checked in at/ })).toHaveCount(0);
      await open(page, RECORD);
      await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: /Checked in at/ })).toHaveCount(0);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test("UX-03: a double tap on the record page's Check in queues one visit", async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await page
        .getByRole('button', { name: 'Check in', exact: true })
        .dblclick({ timeout: 5_000 });
      await expect(
        page.getByRole('status').filter({ hasText: `Checked in at ${NAME}` }),
      ).toBeVisible({ timeout: 5_000 });
      await expect.poll(async () => Object.keys(await visits(page)).length).toBe(1);
      // Settled: a second write would have landed by now.
      await page.waitForTimeout(500);
      expect(Object.keys(await visits(page))).toHaveLength(1);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('UX-03, UX-12: a double tap on Add visit queues one visit; the status reads "Added a visit to"', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await page.getByRole('button', { name: 'Add visit…', exact: true }).click({ timeout: 5_000 });
      const dialog = page.getByRole('dialog', { name: /^Add visit/ });
      await expect(dialog).toBeVisible({ timeout: 5_000 });
      await dialog
        .getByRole('button', { name: 'Add visit', exact: true })
        .dblclick({ timeout: 5_000 });
      await expect(dialog).toHaveCount(0, { timeout: 5_000 });
      await expect(page.getByRole('status')).toHaveText(`Added a visit to ${NAME}`, {
        timeout: 5_000,
      });
      await page.waitForTimeout(500);
      expect(Object.keys(await visits(page))).toHaveLength(1);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('COR-7: while Check in on the sheet is busy, Not now is disabled', async ({ browser }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fullDwell(page);
      await expectSheet(page);
      // Tap Check in, then read Not now once the redraw (a microtask) has run, before the
      // write (IndexedDB, later tasks) settles.
      const notNowDisabled = await page.evaluate(async (title) => {
        const d = [...document.querySelectorAll('dialog')].find(
          (x) => x.querySelector('h2')?.textContent === title,
        );
        const btn = (name: string): HTMLButtonElement | undefined =>
          [...(d?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);
        btn('Check in')?.click();
        for (let i = 0; i < 5; i++) await Promise.resolve();
        const off = btn('Not now')?.disabled ?? null;
        btn('Not now')?.click();
        return off;
      }, SHEET);
      expect(notNowDisabled).toBe(true);
      await expect(sheet(page)).toHaveCount(0, { timeout: 5_000 });
      await expect.poll(async () => Object.keys(await visits(page)).length).toBe(1);
    } finally {
      await s.close();
      await app.close();
    }
  });

  test("UX-04: the Visits block is a region named by its h3 heading, under the record's h2", async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      const region = page.getByRole('region', { name: 'Visits', exact: true });
      await expect(region).toBeVisible({ timeout: 5_000 });
      await expect(region.getByRole('heading', { name: 'Visits', level: 3 })).toBeVisible();
      await expect(page.getByRole('heading', { name: NAME, level: 2 })).toBeVisible();
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('UX-06: the rating defaults to "No rating", its ends are labelled, and a picked rating can be cleared', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, RECORD);
      await page.getByRole('button', { name: 'Add visit…', exact: true }).click({ timeout: 5_000 });
      const dialog = page.getByRole('dialog', { name: /^Add visit/ });
      const rating = dialog.getByRole('radiogroup', {
        name: 'How was it? (optional)',
        exact: true,
      });
      // The radios render after the dialog opens: wait for all six before reading them (C26 CI race).
      await expect(rating.getByRole('radio')).toHaveCount(6);
      const names = await rating
        .getByRole('radio')
        .evaluateAll((rs) => rs.map((r) => (r.closest('label')?.textContent ?? '').trim()));
      expect(names).toEqual(['No rating', '1 (poor)', '2', '3', '4', '5 (great)']);
      await expect(rating.getByRole('radio', { name: 'No rating', exact: true })).toBeChecked();
      await rating.getByRole('radio', { name: '5 (great)', exact: true }).check({ timeout: 5_000 });
      await rating.getByRole('radio', { name: 'No rating', exact: true }).check({ timeout: 5_000 });
      await dialog
        .getByRole('button', { name: 'Add visit', exact: true })
        .click({ timeout: 5_000 });
      await expect(dialog).toHaveCount(0, { timeout: 5_000 });
      await expect.poll(async () => Object.keys(await visits(page)).length).toBe(1);
      const [visit] = Object.values(await visits(page));
      expect(visit).not.toHaveProperty('enjoyment');
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe('Diagnostics shows the Location block (S7 item 7; R7P-05)', () => {
  test('the Location block lists each fix with its accuracy and its distance from the nearest candidate, by name', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await locationOn(page);
      await fix(page, { lat: 10.0005, lon: -40.0, acc_m: 23 });
      const last = (await location(page)).fixes.at(-1);
      expect(last?.acc_m).toBe(23);
      expect(last?.nearest?.activity).toBe(ACTIVITY);
      // ~55.6 m north of the centre (haversine).
      const dist = last?.nearest?.dist_m ?? -1;
      expect(dist).toBeGreaterThan(54);
      expect(dist).toBeLessThan(57);
      await open(page, '#/p/diagnostics');
      await expect(page.getByRole('heading', { name: 'Location', exact: true })).toBeVisible({
        timeout: 5_000,
      });
      const tree = await screen(page);
      expect(tree).toContain(NAME);
      expect(tree).toContain('23 m');
      expect(tree).toContain(`${String(Math.round(dist))} m`);
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe('Settings › Location & check-ins with no muted places (review UX-11)', () => {
  test('the muted-places heading shows with a line saying how to add one', async ({ browser }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, SETTINGS);
      await expect(
        page.getByRole('heading', {
          name: 'Places you asked not to be prompted about',
          exact: true,
        }),
      ).toBeVisible({ timeout: 5_000 });
      expect(await screen(page)).toContain(
        'None. Use "Don\'t ask for this place" on a check-in prompt to add one.',
      );
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe('Diagnostics with location off (review UX-05)', () => {
  test('the row reads "Use location", and the empty state links to Settings › Location & check-ins', async ({
    browser,
  }) => {
    const { app, s, page } = await session(browser);
    try {
      await open(page, '#/p/diagnostics');
      await expect(page.getByRole('heading', { name: 'Location', exact: true })).toBeVisible({
        timeout: 5_000,
      });
      await expect(page.getByRole('rowheader', { name: 'Use location', exact: true })).toHaveCount(
        1,
      );
      await expect(page.getByRole('rowheader', { name: 'Setting', exact: true })).toHaveCount(0);
      await expect(page.getByText('No location readings yet.')).toHaveText(
        'No location readings yet. Turn on Use location in Settings › Location & check-ins.',
      );
      await expect(
        page.getByRole('link', { name: 'Settings › Location & check-ins', exact: true }),
      ).toHaveAttribute('href', '#/p/settings/location-check-ins');
    } finally {
      await s.close();
      await app.close();
    }
  });
});

test.describe('the checkins journey (S8)', () => {
  test('journey checkins.yaml replays through trip-drive journey, passing every step and axe at settings-location, checkin-sheet and activity-checkin', async () => {
    const rel = join('tests', 'e2e', 'journeys', 'checkins.yaml');
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 170_000);
    const report = JSON.parse(res.stdout || '{}') as {
      ok?: boolean;
      failed?: unknown;
      steps?: { ok: boolean }[];
      checkpoints?: { name: string; violations: { impact: string }[] }[];
    };
    expect(report.failed ?? null, JSON.stringify(report.failed)).toBeNull();
    expect(report.ok).toBe(true);
    expect(res.code).toBe(0);
    const text = readFileSync(join(JOURNEYS, 'checkins.yaml'), 'utf8');
    const steps = text
      .slice(text.indexOf('\nsteps:\n'))
      .split('\n')
      .filter((l) => l.startsWith('  - '));
    expect(report.steps).toHaveLength(steps.length);
    expect((report.checkpoints ?? []).map((c) => c.name)).toEqual([
      'settings-location',
      'settings-location',
      'checkin-sheet',
      'checkin-sheet',
      'activity-checkin',
      'activity-checkin',
    ]);
    for (const cp of report.checkpoints ?? []) {
      expect(cp.violations.filter((v) => BLOCKING.includes(v.impact))).toEqual([]);
    }
  });
});
