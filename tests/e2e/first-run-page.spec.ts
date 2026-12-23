/**
 * Chunk 46 S2 and S4 (`.ai/reports/46-first-run-spec.md`; DESIGN §15.7, §16.1; design:D164): the
 * first-run page, reached by pairing through the pairing screen's form.
 *
 * Each test opens a fresh persistent context with a fixed `timezoneId` (the device zone the home
 * time zone field is prefilled with), pairs on screen (token, data repo, bundle branch, Connect;
 * the demo data has one user, so none is picked) and lands on `#/p/first-run`. Bridge pairing
 * (`support/app.ts` `pair`) never shows the page.
 *
 * The page (S2): `h1` "Trip" in the header, `h2` "Set up this device" in `main`, each step an `h3`
 * group (`role=group`); no menu, and no landmark beyond header and main. Steps: location (group
 * "Use location", buttons "Turn on" / "Not now", or the status alone once location is on),
 * notifications (without a join code one line naming the join code, with the link "Pair or add
 * live updates" to `#/pair`), the rating steppers switch, textbox "Home time zone", "Install the app"
 * (only with a captured `beforeinstallprompt`), then button "Done" and button "Skip setup".
 *
 * Proof is face B (`state.settings.resolve`, `state.outbox`, `state.location.current`), the URL
 * and the accessibility tree; never logs.
 */
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { devices } from '@playwright/test';
import { OWNER, REPO, ready, startApp, TRIP_NAME, type AppServer } from './support/app.js';
import { openSession, type Session } from './support/drive.js';

test.describe.configure({ timeout: 180_000 });

const KEY = 'calendar.home_tz';
const FIRST_RUN = '#/p/first-run';
const TOKEN = 'github_pat_demo_first_run_page';

interface OutboxRecord {
  op: {
    target: { collection: string; key: Record<string, unknown> };
    field: string;
    op: string;
    value?: unknown;
  };
  delivered: boolean;
}

let shared: AppServer | undefined;
const started = (): AppServer => {
  if (shared === undefined) throw new Error('the app server did not start');
  return shared;
};

test.beforeAll(async () => {
  shared = await startApp();
});

test.afterAll(async () => {
  await shared?.close();
});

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

const outbox = (page: Page): Promise<OutboxRecord[]> =>
  bridge<OutboxRecord[]>(page, 'state.outbox');
const settingOps = async (page: Page, field?: string): Promise<OutboxRecord['op'][]> =>
  (await outbox(page))
    .map((r) => r.op)
    .filter(
      (op) => op.target.collection === 'settings' && (field === undefined || op.field === field),
    );

/**
 * A fresh persistent (on-the-record) context in `timezoneId`, on the start route. With
 * `blockInstallEvent`, the browser's own `beforeinstallprompt` never reaches the app (only a
 * synthetic one marked `__synthetic` does), so the install button's absence is deterministic.
 */
async function fresh(
  browser: Browser,
  a: AppServer,
  timezoneId: string,
  opts: { blockInstallEvent?: boolean } = {},
): Promise<Session> {
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser.browserType().launchPersistentContext('', {
    channel: 'chromium',
    viewport,
    userAgent,
    deviceScaleFactor,
    timezoneId,
  });
  if (opts.blockInstallEvent === true) {
    await context.addInitScript(() => {
      window.addEventListener(
        'beforeinstallprompt',
        (e) => {
          if (!(e as Event & { __synthetic?: boolean }).__synthetic) e.stopImmediatePropagation();
        },
        true,
      );
    });
  }
  for (const p of context.pages()) await p.close();
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({ browser: via, baseURL: a.url });
  await ready(s.page);
  return s;
}

/** Navigates to a hash route and waits for the app to settle. */
async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** Pairs through the pairing screen's form: token, repo, bundle branch, then Connect. */
async function pairByForm(page: Page): Promise<void> {
  await open(page, '#/pair');
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Token or code' }).fill(TOKEN);
  await page.getByRole('textbox', { name: 'Data repo' }).fill(`${OWNER}/${REPO}`);
  await page.getByRole('textbox', { name: 'Bundle branch' }).fill('bundle');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

/** The value a key holds at the user layer, or undefined (null: the key is not registered yet). */
async function userLayerValue(page: Page, key: string): Promise<unknown> {
  const r = await bridge<{ value?: unknown; layer?: string } | null>(
    page,
    'state.settings.resolve',
    key,
  );
  return r?.layer === 'user' ? r.value : undefined;
}

const hashOf = (page: Page): Promise<string> => page.evaluate(() => window.location.hash);

/** Pairs on screen and waits for the first-run page. */
async function toFirstRun(page: Page): Promise<void> {
  await pairByForm(page);
  await expect.poll(() => hashOf(page), { timeout: 15_000 }).toBe(FIRST_RUN);
  await expect(page.getByRole('heading', { level: 2, name: 'Set up this device' })).toBeVisible();
}

/** Fires a synthetic `beforeinstallprompt` whose `prompt()` counts its calls in the page. */
async function fireInstallPrompt(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __promptCalls: number };
    w.__promptCalls = 0;
    const e = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(e, {
      __synthetic: true,
      platforms: ['web'],
      prompt: () => {
        w.__promptCalls += 1;
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }),
    });
    window.dispatchEvent(e);
  });
}

const promptCalls = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __promptCalls?: number }).__promptCalls ?? 0);

test.describe('the first-run page after pairing on screen (chunk 46 S2, S4)', () => {
  test('pairing through the form lands on #/p/first-run: h1 Trip in the header, h2 "Set up this device" in main, h3 groups, no menu', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      await expect(
        page.getByRole('banner').getByRole('heading', { level: 1, name: 'Trip' }),
      ).toBeVisible();
      const main = page.getByRole('main');
      await expect(main).toHaveCount(1);
      await expect(
        main.getByRole('heading', { level: 2, name: 'Set up this device' }),
      ).toBeVisible();
      // Location, notifications, rating steppers and home time zone, each an h3 group.
      expect(await main.getByRole('heading', { level: 3 }).count()).toBeGreaterThanOrEqual(4);
      expect(await main.getByRole('group').count()).toBeGreaterThanOrEqual(4);
      const location = main.getByRole('group', { name: 'Use location' });
      await expect(location.getByRole('button', { name: 'Turn on', exact: true })).toBeVisible();
      await expect(location.getByRole('button', { name: 'Not now', exact: true })).toBeVisible();
      // A raw token carries no join code: notifications say where to add one, with no Turn on.
      await expect(main.getByText(/join code/)).toBeVisible();
      await expect(main.getByRole('button', { name: 'Turn on', exact: true })).toHaveCount(1);
      // The way to add one (C25b UX-01): the Settings index's link to the pairing screen.
      const pairLink = main.getByRole('link', { name: 'Pair or add live updates', exact: true });
      await expect(pairLink).toHaveAttribute('href', '#/pair');
      await expect(main.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
      await expect(main.getByRole('button', { name: 'Skip setup', exact: true })).toBeVisible();
      // A setup step, drawn like #/pair: no menu, nothing outside header and main.
      await expect(page.getByRole('navigation')).toHaveCount(0);
      await expect(page.getByRole('contentinfo')).toHaveCount(0);
      await expect(page.getByRole('complementary')).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('Done with no user-level calendar.home_tz writes the device zone (Asia/Tokyo) at user level and goes home; a second device in Europe/Lisbon, Done untouched, writes nothing and the value stays Asia/Tokyo', async ({
    browser,
  }) => {
    // Its own server: the second run reads the first run's write from the data.
    const a = await startApp();
    try {
      const first = await fresh(browser, a, 'Asia/Tokyo');
      try {
        const page = first.page;
        expect(await userLayerValue(page, KEY)).toBeUndefined();
        await toFirstRun(page);
        await expect(page.getByRole('textbox', { name: 'Home time zone' })).toHaveValue(
          'Asia/Tokyo',
        );
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await expect.poll(() => hashOf(page), { timeout: 10_000 }).toMatch(/^#\/?$/);
        // The trip page is reachable: the start route lists it, its link opens it.
        await page.getByRole('link', { name: TRIP_NAME }).click({ timeout: 15_000 });
        await expect(page.getByRole('heading', { name: TRIP_NAME })).toBeVisible();
        await expect
          .poll(() => bridge(page, 'state.settings.resolve', KEY), { timeout: 5_000 })
          .toMatchObject({ key: KEY, value: 'Asia/Tokyo', layer: 'user' });
        expect(await settingOps(page, KEY)).toEqual([
          expect.objectContaining({
            target: { collection: 'settings', key: { file: 'user' } },
            field: KEY,
            op: 'set',
            value: 'Asia/Tokyo',
          }),
        ]);
        // Into the data, and a new bundle, for the second device.
        await bridge(page, 'sync.flush');
      } finally {
        await first.close();
      }
      await a.fold();

      const second = await fresh(browser, a, 'Europe/Lisbon');
      try {
        const page = second.page;
        await toFirstRun(page);
        // The stored value, not the device zone, is the prefill.
        await expect(page.getByRole('textbox', { name: 'Home time zone' })).toHaveValue(
          'Asia/Tokyo',
        );
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await expect.poll(() => hashOf(page), { timeout: 10_000 }).toMatch(/^#\/?$/);
        expect(await settingOps(page, KEY)).toEqual([]);
        expect(await bridge(page, 'state.settings.resolve', KEY)).toMatchObject({
          key: KEY,
          value: 'Asia/Tokyo',
          layer: 'user',
        });
      } finally {
        await second.close();
      }
    } finally {
      await a.close();
    }
  });

  test('with calendar.home_tz set only at the catalog level, Done untouched writes nothing at user level: the catalog value stays the one that resolves (C25b COR-4)', async ({
    browser,
  }) => {
    const a = await startApp({ bundle: false });
    try {
      const catalog = 'catalog/settings/house.json';
      await a.mock.seed(
        'main',
        catalog,
        `${JSON.stringify({ $schema: 'urn:trip:schema:settings', v: 1, [KEY]: 'America/Chicago' })}\n`,
      );
      a.mainPaths.add(catalog);
      await a.fold();
      const s = await fresh(browser, a, 'Asia/Tokyo');
      try {
        const page = s.page;
        await toFirstRun(page);
        await expect(page.getByRole('textbox', { name: 'Home time zone' })).toHaveValue(
          'America/Chicago',
        );
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await expect.poll(() => hashOf(page), { timeout: 10_000 }).toMatch(/^#\/?$/);
        expect(await settingOps(page, KEY)).toEqual([]);
        expect(await bridge(page, 'state.settings.resolve', KEY)).toMatchObject({
          key: KEY,
          value: 'America/Chicago',
          layer: 'catalog',
        });
      } finally {
        await s.close();
      }
    } finally {
      await a.close();
    }
  });

  test('an invalid home time zone is refused inline: no op, firstRun not done, still on the first-run page', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      await page.getByRole('textbox', { name: 'Home time zone' }).fill('Not/AZone');
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(
        page
          .getByRole('main')
          .getByText(/Not\/AZone|time zone/i)
          .first(),
      ).toBeVisible();
      await page.waitForTimeout(500);
      expect(await hashOf(page)).toBe(FIRST_RUN);
      expect(await settingOps(page, KEY)).toEqual([]);
      // firstRun is not done: a re-pair still lands on the page.
      await toFirstRun(page);
    } finally {
      await s.close();
    }
  });

  test('location "Not now" then Skip setup: no settings op at all, and home', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      await page
        .getByRole('group', { name: 'Use location' })
        .getByRole('button', { name: 'Not now', exact: true })
        .click();
      await page.getByRole('button', { name: 'Skip setup', exact: true }).click();
      await expect.poll(() => hashOf(page), { timeout: 10_000 }).toMatch(/^#\/?$/);
      await expect(page.getByRole('link', { name: TRIP_NAME })).toBeVisible({ timeout: 15_000 });
      expect(await settingOps(page)).toEqual([]);
      expect(await userLayerValue(page, KEY)).toBeUndefined();
    } finally {
      await s.close();
    }
  });

  test('location "Turn on" under a prompt permission writes location.enabled true at user level, and the permission becomes granted', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await bridge(page, 'world.setLocationPermission', 'prompt');
      await toFirstRun(page);
      await page
        .getByRole('group', { name: 'Use location' })
        .getByRole('button', { name: 'Turn on', exact: true })
        .click();
      await expect
        .poll(() => bridge(page, 'state.settings.resolve', 'location.enabled'), { timeout: 5_000 })
        .toMatchObject({ key: 'location.enabled', value: true, layer: 'user' });
      await expect
        .poll(
          async () =>
            (await bridge<{ permissionState: string }>(page, 'state.location.current'))
              .permissionState,
          { timeout: 5_000 },
        )
        .toBe('granted');
      expect(await settingOps(page, 'location.enabled')).toEqual([
        expect.objectContaining({ field: 'location.enabled', op: 'set', value: true }),
      ]);
      // Location on: the status alone, no Turn on / Not now (C25b UX-02), also on a later visit.
      for (const visit of ['after the tap', 'reopened']) {
        if (visit === 'reopened') await open(page, FIRST_RUN);
        const location = page.getByRole('group', { name: 'Use location' });
        await expect(location.getByRole('status')).toHaveText(
          'Location is on and allowed on this device.',
        );
        await expect(location.getByRole('button')).toHaveCount(0);
      }
    } finally {
      await s.close();
    }
  });

  test('the rating steppers switch shows the resolved value and writes ui.rating_steppers at user level', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      const main = page.getByRole('main');
      const toggle = main
        .getByRole('checkbox', { name: 'Rating steppers' })
        .or(main.getByRole('switch', { name: 'Rating steppers' }));
      await expect(toggle).toHaveCount(1);
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect
        .poll(() => bridge(page, 'state.settings.resolve', 'ui.rating_steppers'), {
          timeout: 5_000,
        })
        .toMatchObject({ key: 'ui.rating_steppers', value: true, layer: 'user' });
    } finally {
      await s.close();
    }
  });

  test('with firstRun done, a second visit to #/pair and finish lands on #/, not the first-run page', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      await page.getByRole('button', { name: 'Skip setup', exact: true }).click();
      await expect.poll(() => hashOf(page), { timeout: 10_000 }).toMatch(/^#\/?$/);
      await pairByForm(page);
      await expect(page.getByRole('link', { name: TRIP_NAME })).toBeVisible({ timeout: 15_000 });
      expect(await hashOf(page)).toMatch(/^#\/?$/);
      await expect(page.getByRole('heading', { name: 'Set up this device' })).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('the join-code link opens the pairing screen (C25b UX-01)', async ({ browser }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      await page
        .getByRole('main')
        .getByRole('link', { name: 'Pair or add live updates', exact: true })
        .click();
      await expect.poll(() => hashOf(page), { timeout: 10_000 }).toBe('#/pair');
      await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
    } finally {
      await s.close();
    }
  });

  test('the first-run page is reachable by URL at any time and re-offers the choices', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo');
    try {
      const page = s.page;
      await toFirstRun(page);
      await page.getByRole('button', { name: 'Skip setup', exact: true }).click();
      await expect.poll(() => hashOf(page), { timeout: 10_000 }).toMatch(/^#\/?$/);
      await open(page, FIRST_RUN);
      await expect(
        page.getByRole('heading', { level: 2, name: 'Set up this device' }),
      ).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Home time zone' })).toHaveValue('Asia/Tokyo');
    } finally {
      await s.close();
    }
  });
});

test.describe('"Install the app" (chunk 46 S2 step 5; BUILD §5.4)', () => {
  test('the not-paired guide: no install button without beforeinstallprompt; after a synthetic one it shows, and a tap calls prompt()', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo', { blockInstallEvent: true });
    try {
      const page = s.page;
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 2, name: 'Not paired yet' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Install the app' })).toHaveCount(0);
      await fireInstallPrompt(page);
      const install = main.getByRole('button', { name: 'Install the app' });
      await expect(install).toBeVisible({ timeout: 5_000 });
      // Above the guide's steps.
      const [buttonY, stepsY] = await Promise.all([
        install.evaluate((el) => el.getBoundingClientRect().top),
        main.locator('ol').evaluate((el) => el.getBoundingClientRect().top),
      ]);
      expect(buttonY).toBeLessThan(stepsY);
      // C25b UX-03: one line beside it says what installing first means.
      await expect(
        main.getByText(
          'Optional: install the app first, then pair this device in the installed app.',
        ),
      ).toBeVisible();
      await install.click();
      await expect.poll(() => promptCalls(page)).toBe(1);
    } finally {
      await s.close();
    }
  });

  test('the first-run page: no install button without beforeinstallprompt; after a synthetic one it shows, and a tap calls prompt()', async ({
    browser,
  }) => {
    const s = await fresh(browser, started(), 'Asia/Tokyo', { blockInstallEvent: true });
    try {
      const page = s.page;
      await toFirstRun(page);
      await expect(page.getByRole('button', { name: 'Install the app' })).toHaveCount(0);
      await fireInstallPrompt(page);
      const install = page.getByRole('main').getByRole('button', { name: 'Install the app' });
      await expect(install).toBeVisible({ timeout: 5_000 });
      await install.click();
      await expect.poll(() => promptCalls(page)).toBe(1);
    } finally {
      await s.close();
    }
  });
});
