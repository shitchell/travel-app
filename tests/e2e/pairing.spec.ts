/**
 * The pairing screen (plan v0.1 C15 part 2; DESIGN §10.1 "Entered at pairing", "Chosen at
 * pairing"; §10 "Meta-CSP limits"; §11.4 "PAT handoff"; design:D88, design:D109; residue R4-07,
 * R6-01).
 *
 * The interface these tests fix (the implementer builds to it):
 * - route `#/pair`, heading "Pair this device";
 * - textboxes "Data repo" (`owner/repo`) and "Bundle branch", empty before C16's `config.json`;
 * - the token by scan: button "Scan QR code" opens the camera (`BarcodeDetector` where present,
 *   jsQR otherwise; headless Chromium has none, so the fake camera runs jsQR), or by paste:
 *   textbox "Token payload" (masked, `type=password`) + button "Use pasted token"; an accepted
 *   payload shows the text "Token ready"; a refused one shows an `alert` and stores nothing;
 * - button "Connect" makes the first fetch, then one button per `users` record (named by the
 *   record's `name`) picks the current user, after which the start route's trip list renders;
 * - what pairing stores is the source the shell reads, `__trip.source.get()` (R4-07): `owner`,
 *   `repo`, `bundleBranch` as entered, `user` as picked, and `branch` (where ops go) the repo's
 *   default branch, never the bundle branch (R6-01; the mock's default here is `trunk`).
 *
 * No test here calls `__trip.source.set` or `injectToken`: the screen does the pairing.
 *
 * Time: one journey (fake camera → repo → user → trip list → an op PUT to `main`) and cheap
 * page-level tests for paste, the refusals, the empty prefill and framing, on one served app.
 */
import { join } from 'node:path';
import { chromium, devices, expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import * as core from '@trip/core';
import { openSession, type Session } from './support/drive.js';
import {
  type AppServer,
  type AppWindow,
  OWNER,
  REPO,
  TRIP_NAME,
  USER,
  enqueue,
  ready,
  startApp,
  tickIntent,
} from './support/app.js';
import { ROOT } from './support/spawn.js';
import { FIXTURES, serveDir } from './support/sw-session.js';

// Not serial: each test opens its own context, so one failing doesn't hide the others.
test.describe.configure({ timeout: 120_000 });
// A missing control fails its step in seconds, not at the test's timeout.
test.use({ actionTimeout: 15_000 });

/** Synthetic tokens: no real token's prefix or shape (residue R4-11). */
const SCAN_TOKEN = 'not-a-real-token-c15-scan';
const PASTE_TOKEN = 'not-a-real-token-c15-paste';
const BAD_TOKEN = 'not-a-real-token-c15-refused';
const BUNDLE_BRANCH = 'bundle';
/**
 * The repo's default branch on the mock, where ops go (R6-01): not `main`, so only a read of the
 * repo's real default branch puts ops there (the app falls back to `main` when it can't read one).
 */
const OPS_BRANCH = 'trunk';
/** A second user, so the pick is a real choice. */
const OTHER_USER = '~sample';
const OTHER_NAME = 'Sample';
const DEMO_NAME = 'Demo';

const HEADING = { level: 2, name: 'Pair this device' } as const;

interface Pat {
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
}
const { encodePatPayload } = core as unknown as Pat;

interface QrFixture {
  writeQrY4m: (payload: string, path: string) => Promise<{ path: string }>;
}

let app: AppServer | undefined;
const started = (): AppServer => {
  if (app === undefined) throw new Error('the app server did not start');
  return app;
};

test.beforeAll(async () => {
  app = await startApp({ bundle: false, defaultBranch: OPS_BRANCH });
  // Two users in `users`, so the screen offers a choice (DESIGN §10.1 "Chosen at pairing").
  await app.mock.seed(
    'main',
    'catalog/users.json',
    JSON.stringify({
      $schema: 'urn:trip:schema:users',
      [USER]: { name: DEMO_NAME, email: 'demo@example.org' },
      [OTHER_USER]: { name: OTHER_NAME, email: 'sample@example.org' },
    }),
  );
  await app.fold();
});

test.afterAll(async () => {
  await app?.close();
});

/** The `Authorization` header of every request to the mock (`/gh/`), page and worker alike. */
function watchAuth(context: BrowserContext): { list(): string[]; stop(): void } {
  const seen: string[] = [];
  const onRequest = (req: { url(): string; headers(): Record<string, string> }): void => {
    if (new URL(req.url()).pathname.startsWith('/gh/')) {
      seen.push(req.headers()['authorization'] ?? '');
    }
  };
  context.on('request', onRequest);
  return {
    list: () => [...seen],
    stop: () => {
      context.off('request', onRequest);
    },
  };
}

function storedSource(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const bridge = (window as unknown as AppWindow).__trip;
    if (bridge?.source === undefined) throw new Error('the bridge has no source calls');
    return (await bridge.source.get()) ?? null;
  });
}

async function openPairing(browser: Browser, a: AppServer): Promise<Session> {
  const s = await openSession({ browser, baseURL: a.url });
  await s.page.goto(new URL('#/pair', a.url).href);
  await ready(s.page);
  return s;
}

/** Repo and bundle branch entered on screen, then the first fetch. */
async function enterRepoAndConnect(page: Page): Promise<void> {
  await page.getByRole('textbox', { name: 'Data repo' }).fill(`${OWNER}/${REPO}`);
  await page.getByRole('textbox', { name: 'Bundle branch' }).fill(BUNDLE_BRANCH);
  await page.getByRole('button', { name: 'Connect' }).click();
}

async function expectTripList(page: Page): Promise<void> {
  const items = page.getByRole('list', { name: 'Trips' }).getByRole('listitem');
  await expect(items.first()).toContainText(TRIP_NAME, { timeout: 15_000 });
}

test.describe('pairing journey (fake camera, no bridge-set source)', () => {
  test('scan the PAT QR with the fake camera (jsQR), enter repo and bundle branch, pick the user: the trip list renders, the source is stored, ops go to the default branch', async ({
    browserName,
  }, testInfo) => {
    // The fake-camera flags are Chromium's own.
    expect(browserName).toBe('chromium');
    test.setTimeout(150_000);
    const a = started();
    const mod = (await import(
      join(ROOT, 'packages', 'trip-drive', 'src', 'qr-fixture.ts')
    )) as QrFixture;
    // A real `trip pair --github` payload, encoded by core, as the fake camera's video.
    const payload = encodePatPayload({ token: SCAN_TOKEN, expires: '2027-01-31' });
    const video = testInfo.outputPath('pair.y4m');
    await mod.writeQrY4m(payload, video);

    const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      viewport,
      userAgent,
      deviceScaleFactor,
      args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
    });
    await context.grantPermissions(['camera'], { origin: new URL(a.url).origin });
    for (const p of context.pages()) await p.close();
    const onTheRecord = { newContext: () => Promise.resolve(context) } as unknown as Browser;
    const auth = watchAuth(context);
    const s = await openSession({ browser: onTheRecord, baseURL: a.url });
    try {
      const page = s.page;
      await page.goto(new URL('#/pair', a.url).href);
      await ready(page);
      await expect(page.getByRole('heading', HEADING)).toBeVisible();
      expect(await storedSource(page)).toBeNull();

      // Scan: headless Chromium has no BarcodeDetector, so this is the in-page jsQR fallback.
      expect(await page.evaluate(() => 'BarcodeDetector' in window)).toBe(false);
      await page.getByRole('button', { name: 'Scan QR code' }).click();
      await expect(page.getByText('Token ready')).toBeVisible({ timeout: 30_000 });

      await enterRepoAndConnect(page);
      // After the first fetch, `users` is offered; both users, picked by name.
      await expect(page.getByRole('button', { name: DEMO_NAME })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: OTHER_NAME })).toBeVisible();
      await page.getByRole('button', { name: DEMO_NAME }).click();

      await expectTripList(page);
      expect(await s.screen()).toContain(TRIP_NAME);

      // R4-07: pairing wrote the source the shell reads; R6-01: ops branch ≠ bundle branch.
      const src = (await storedSource(page)) as Record<string, unknown>;
      expect(src).toMatchObject({
        kind: 'github',
        owner: OWNER,
        repo: REPO,
        bundleBranch: BUNDLE_BRANCH,
        user: USER,
        branch: OPS_BRANCH,
      });
      expect(src['branch']).not.toBe(src['bundleBranch']);

      // The scanned token is the one the app sends.
      const sent = auth.list();
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.filter((h) => h !== '')).toContain(`Bearer ${SCAN_TOKEN}`);
      expect(sent.filter((h) => h !== '' && h !== `Bearer ${SCAN_TOKEN}`)).toEqual([]);

      // An op lands on the default branch, never the bundle branch.
      const before = a.puts().length;
      await enqueue(page, tickIntent('task-a'));
      await expect
        .poll(() => a.puts().slice(before).length, { timeout: 30_000 })
        .toBeGreaterThan(0);
      const branches = a
        .puts()
        .slice(before)
        .map((p) => p.branch);
      expect(branches).not.toContain(BUNDLE_BRANCH);
      expect(new Set(branches)).toEqual(new Set([OPS_BRANCH]));
    } finally {
      auth.stop();
      await s.close();
    }
  });
});

test.describe('pairing screen (page level)', () => {
  test('before config.json (C16) the data repo and bundle branch fields are empty', async ({
    browser,
  }) => {
    const s = await openPairing(browser, started());
    try {
      await expect(s.page.getByRole('heading', HEADING)).toBeVisible();
      await expect(s.page.getByRole('textbox', { name: 'Data repo' })).toHaveValue('');
      await expect(s.page.getByRole('textbox', { name: 'Bundle branch' })).toHaveValue('');
    } finally {
      await s.close();
    }
  });

  test('the token payload field is masked, and a payload pasted but not used is cleared when the route is left (SEC-2)', async ({
    browser,
  }) => {
    const s = await openPairing(browser, started());
    try {
      const page = s.page;
      const box = page.getByRole('textbox', { name: 'Token payload' });
      await expect(box).toHaveAttribute('type', 'password');
      await box.fill(encodePatPayload({ token: PASTE_TOKEN, expires: null }));
      await page.evaluate(() => {
        location.hash = '#/';
      });
      await expect(page.getByRole('heading', HEADING)).toHaveCount(0);
      await page.evaluate(() => {
        location.hash = '#/pair';
      });
      await expect(page.getByRole('heading', HEADING)).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Token payload' })).toHaveValue('');
    } finally {
      await s.close();
    }
  });

  test('a pasted payload pairs as a scanned one does: token sent, source stored, trip list renders', async ({
    browser,
  }) => {
    const a = started();
    const s = await openPairing(browser, a);
    const auth = watchAuth(s.context);
    try {
      const page = s.page;
      await page
        .getByRole('textbox', { name: 'Token payload' })
        .fill(encodePatPayload({ token: PASTE_TOKEN, expires: null }));
      await page.getByRole('button', { name: 'Use pasted token' }).click();
      await expect(page.getByText('Token ready')).toBeVisible();
      await enterRepoAndConnect(page);
      await page.getByRole('button', { name: DEMO_NAME }).click({ timeout: 15_000 });
      await expectTripList(page);
      expect(await storedSource(page)).toMatchObject({
        kind: 'github',
        owner: OWNER,
        repo: REPO,
        bundleBranch: BUNDLE_BRANCH,
        user: USER,
        branch: OPS_BRANCH,
      });
      expect(auth.list()).toContain(`Bearer ${PASTE_TOKEN}`);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  const refused: [string, string][] = [
    ['a wrong prefix', `trippat2:${JSON.stringify({ v: 1, token: BAD_TOKEN, expires: null })}`],
    ['no prefix at all', JSON.stringify({ v: 1, token: BAD_TOKEN, expires: null })],
    ['the prefix with a body that is not JSON', `trippat1:{"v":1,"token":"${BAD_TOKEN}"`],
    ['a wrong version', `trippat1:${JSON.stringify({ v: 2, token: BAD_TOKEN, expires: null })}`],
    ['no token', `trippat1:${JSON.stringify({ v: 1, expires: null })}`],
  ];
  for (const [what, text] of refused) {
    test(`refusal: a pasted payload with ${what} shows an alert, is not accepted, and stores nothing`, async ({
      browser,
    }) => {
      const s = await openPairing(browser, started());
      const auth = watchAuth(s.context);
      try {
        const page = s.page;
        await page.getByRole('textbox', { name: 'Token payload' }).fill(text);
        await page.getByRole('button', { name: 'Use pasted token' }).click();
        const alert = page.getByRole('alert');
        await expect(alert).toBeVisible();
        expect((await alert.innerText()).trim().length).toBeGreaterThan(0);
        // The refusal never echoes the token.
        expect(await alert.innerText()).not.toContain(BAD_TOKEN);
        await expect(page.getByText('Token ready')).toHaveCount(0);
        expect(await storedSource(page)).toBeNull();
        // Nothing paired: back on the start route the shell is still not paired.
        await page.goto(new URL('#/', started().url).href);
        await page.reload();
        await ready(page);
        await expect(page.getByText('Not paired')).toBeVisible();
        expect(auth.list().filter((h) => h.includes(BAD_TOKEN))).toEqual([]);
      } finally {
        auth.stop();
        await s.close();
      }
    });
  }

  /** The framing fixture at `?app=<app>`, both frames loaded and their app settled. */
  async function openFramed(
    browser: Browser,
    a: AppServer,
  ): Promise<{ s: Session; close(): Promise<void> }> {
    const fixture = await serveDir(join(FIXTURES, 'framing'));
    const s = await openSession({ browser, baseURL: fixture.url });
    const page = s.page;
    const url = new URL(fixture.url);
    url.searchParams.set('app', a.url);
    await page.goto(url.href);
    for (const name of ['control', 'pairing']) {
      await expect(page.locator(`iframe[name="${name}"]`)).toHaveCount(1);
      await expect.poll(() => page.frame({ name })?.url() ?? '').toContain(a.url);
      const frame = page.frame({ name });
      if (frame === null) throw new Error(`no ${name} frame`);
      await frame.waitForLoadState('load');
      // The test build's bridge is there framed too; only the pairing screen refuses to render.
      await frame.waitForFunction(
        () => typeof (window as unknown as AppWindow).__trip?.state?.ready === 'function',
        undefined,
        { timeout: 10_000 },
      );
      await frame.evaluate(async () => {
        await (
          window as unknown as { __trip: { state: { ready(): Promise<void> } } }
        ).__trip.state.ready();
      });
    }
    return {
      s,
      close: async () => {
        await s.close();
        await fixture.close();
      },
    };
  }

  test("trip-drive's screen reads into frames: a framed start route's own text is in the tree", async ({
    browser,
  }) => {
    const framed = await openFramed(browser, started());
    try {
      const tree = await framed.s.screen();
      expect(tree).toContain('iframe');
      expect(tree).toContain('Not paired');
    } finally {
      await framed.close();
    }
  });

  test('framing refused (top !== self): the pairing screen framed on a fixture page renders nothing of its own', async ({
    browser,
  }) => {
    const framed = await openFramed(browser, started());
    try {
      const tree = await framed.s.screen();
      // Not vacuous: the tree does reach into the frames (the control frame's text is there).
      expect(tree).toContain('Not paired');
      for (const own of [
        'Pair this device',
        'Data repo',
        'Bundle branch',
        'Token payload',
        'Scan QR code',
        'Use pasted token',
        'Connect',
      ]) {
        expect(tree, own).not.toContain(own);
      }
      const pairing = framed.s.page.frameLocator('iframe[name="pairing"]');
      await expect(pairing.getByRole('heading', HEADING)).toHaveCount(0);
      await expect(pairing.getByRole('textbox')).toHaveCount(0);
      await expect(pairing.getByRole('button')).toHaveCount(0);
    } finally {
      await framed.close();
    }
  });
});
