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
/** The refusals the screen words for the user (review UX1), distinct from GitHub's 401. */
const NOT_A_TOKEN =
  "That doesn't look like a GitHub token. Copy it from GitHub again (it starts with github_pat_).";
const DAMAGED_LINK = 'That pairing link is incomplete or damaged. Paste the token instead.';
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

/** The first pairing on a device lands on the first-run page (chunk 46 S2); these tests skip it. */
async function skipSetup(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Skip setup', exact: true }).click({ timeout: 15_000 });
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
      await page.getByRole('button', { name: 'Scan a QR code' }).click();
      await expect(page.getByText('Token ready')).toBeVisible({ timeout: 30_000 });

      await enterRepoAndConnect(page);
      // After the first fetch, `users` is offered; both users, picked by name.
      await expect(page.getByRole('button', { name: DEMO_NAME })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: OTHER_NAME })).toBeVisible();
      await page.getByRole('button', { name: DEMO_NAME }).click();

      await skipSetup(page);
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

  test('the GitHub token field is masked, and a token pasted but not used is cleared when the route is left (SEC-2)', async ({
    browser,
  }) => {
    const s = await openPairing(browser, started());
    try {
      const page = s.page;
      const box = page.getByRole('textbox', { name: 'Token or code' });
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
      await expect(page.getByRole('textbox', { name: 'Token or code' })).toHaveValue('');
    } finally {
      await s.close();
    }
  });

  test('a pasted pairing code pairs as a scanned one does: token sent, source stored, trip list renders', async ({
    browser,
  }) => {
    const a = started();
    const s = await openPairing(browser, a);
    const auth = watchAuth(s.context);
    try {
      const page = s.page;
      await page
        .getByRole('textbox', { name: 'Token or code' })
        .fill(encodePatPayload({ token: PASTE_TOKEN, expires: null }));
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(page.getByText('Token ready')).toBeVisible();
      // Review UX30-1: with the repo and branch empty, the screen says what is still needed.
      await expect(page.getByRole('alert')).toHaveText(
        'Fill in the data repo and branch under Advanced, then tap Connect.',
      );
      await enterRepoAndConnect(page);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await page.getByRole('button', { name: DEMO_NAME }).click({ timeout: 15_000 });
      await skipSetup(page);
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
    test(`refusal: a pasted token with ${what} is told it does not look like a GitHub token, is not accepted, and stores nothing`, async ({
      browser,
    }) => {
      const s = await openPairing(browser, started());
      const auth = watchAuth(s.context);
      try {
        const page = s.page;
        await page.getByRole('textbox', { name: 'Token or code' }).fill(text);
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
        const alert = page.getByRole('alert');
        await expect(alert).toBeVisible();
        expect((await alert.innerText()).trim().length).toBeGreaterThan(0);
        // Review UX1: user-facing words, never core's internal reason.
        await expect(alert).toHaveText(NOT_A_TOKEN);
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
      // "Pair this device" is not in the list: since chunk 25 the control frame's not-paired guide
      // links to pairing by that name. The pairing frame has no such text (checked below).
      // "GitHub token" neither: the guide says "create a GitHub token"; the pairing frame's
      // textbox check below covers the field, and its label "Token or code" (C20-UX1) is here.
      for (const own of [
        'Token or code',
        'Data repo',
        'Bundle branch',
        'Scan a QR code',
        'Use token',
        'Connect',
      ]) {
        expect(tree, own).not.toContain(own);
      }
      const pairing = framed.s.page.frameLocator('iframe[name="pairing"]');
      await expect(pairing.getByRole('heading', HEADING)).toHaveCount(0);
      await expect(pairing.getByText('Pair this device')).toHaveCount(0);
      await expect(pairing.getByRole('textbox')).toHaveCount(0);
      await expect(pairing.getByRole('button')).toHaveCount(0);
    } finally {
      await framed.close();
    }
  });
});

/*
 * Chunk 25 (issue #25, spec Part B; rulings R1-R4): the pairing link and the reworked screen.
 *
 * - The link is `<app url>#/pair/<encodeURIComponent(trippat1 payload)>` (core's `pairLink`). At
 *   load (and on `hashchange`) the app takes the text and at once replaces the URL with the same
 *   path and search + `#/pair`, before any render, fetch or IndexedDB access (R1).
 * - Texts: field "Token or code", then the one primary action "Connect" (chunk 30 UXP-1: no
 *   separate "Use token"; Connect takes the pasted text, and connects once repo and branch are
 *   filled), then "Scan a QR code"; once a token is taken the field and the scan are gone, status "Token ready (expires …)" / "Token ready (expiry unknown)", and "Use a
 *   different token" brings them back; `<details>` "Advanced: data repo and branch", open with no
 *   prefill, closed with both prefilled; a token with both fields filled connects at once, except
 *   a link on a paired device (R4: "Replace pairing"); one user is picked for them.
 * - The prefill is `config.json`'s `source`, served here by a context route before the first load
 *   (the shared test build's own config.json is the empty config).
 */

interface PairLinkApi {
  pairLink: (appUrl: string, payload: string) => string;
}
const { pairLink } = core as unknown as PairLinkApi;

/** Synthetic tokens, shorter than real ones and unique per test, so each auth check is its own. */
const RAW_TOKEN = 'github_pat_demo_test_2';
const LINK_EXPIRES = '2027-01-31';
const TEXT = {
  intro: 'Connect this device to your trip data on GitHub.',
  // Chunk 30 UXP-2: no bare `trip pair`. C20-UX1: it names the join code too.
  tokenHelp:
    'Paste the token you created on GitHub (it starts with github_pat_). If another device made you a pairing code, or you have a join code for live updates (it starts with trip1:), paste that instead.',
  advanced: 'Advanced: data repo and branch',
  replace: "This link will replace this device's current pairing.",
  whoAreYou: 'Who are you?',
} as const;

/** The link `trip pair --github --app <url>` puts in its QR, for `token`. */
function linkFor(a: AppServer, token: string, expires: string | null = LINK_EXPIRES): string {
  return pairLink(a.url, encodePatPayload({ token, expires }));
}

/** The `config.json` that prefills both fields, as a deployment's build writes it. */
const PREFILL_CONFIG = JSON.stringify({
  v: 1,
  source: { kind: 'github', repo: `${OWNER}/${REPO}`, branch: BUNDLE_BRANCH },
});

/**
 * Records `location.href` at every `fetch` and `indexedDB.open` the page makes, from before its
 * first script: the link's token must be gone from the URL by the first of them (R1).
 */
const PROBE = `(() => {
  const seen = [];
  Object.defineProperty(window, '__pairProbe', { value: seen });
  const f = window.fetch;
  window.fetch = function (...args) { seen.push(['fetch', location.href]); return f.apply(this, args); };
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...args) => { seen.push(['idb', location.href]); return open(...args); };
})();`;

/**
 * A fresh context (with the prefill route when asked, the probe, and the auth watch attached
 * before the first load), its first page opened at `url`: a link is then a real load, not a hash
 * change.
 */
async function openAt(
  browser: Browser,
  a: AppServer,
  url: string,
  opts: { prefill?: boolean } = {},
): Promise<{ s: Session; auth: ReturnType<typeof watchAuth> }> {
  const context = await browser.newContext();
  if (opts.prefill === true) {
    await context.route('**/config.json', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: PREFILL_CONFIG }),
    );
  }
  await context.addInitScript(PROBE);
  const auth = watchAuth(context);
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({ browser: via, baseURL: a.url, path: url });
  await ready(s.page);
  return { s, auth };
}

function bearer(auth: ReturnType<typeof watchAuth>, token: string): number {
  return auth.list().filter((h) => h === `Bearer ${token}`).length;
}

async function pasteRaw(page: Page, token: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Token or code' }).fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

async function expectLinkStripped(page: Page, token: string): Promise<void> {
  const loc = await page.evaluate(() => ({ href: location.href, hash: location.hash }));
  expect(loc.hash).toBe('#/pair');
  expect(loc.href).not.toContain(token);
  expect(loc.href).not.toContain('trippat1');
}

test.describe('the pairing link and the reworked screen (chunk 25, spec Part B)', () => {
  /** A second app whose data has one user (the demo's `~demo`), for the sole-user path. */
  let one: AppServer | undefined;
  const sole = (): AppServer => {
    if (one === undefined) throw new Error('the one-user app server did not start');
    return one;
  };

  test.beforeAll(async () => {
    one = await startApp({ bundle: false, defaultBranch: OPS_BRANCH });
    await one.mock.seed(
      'main',
      'catalog/users.json',
      JSON.stringify({
        $schema: 'urn:trip:schema:users',
        [USER]: { name: DEMO_NAME, email: 'demo@example.org' },
      }),
    );
    await one.fold();
  });

  test.afterAll(async () => {
    await one?.close();
  });

  test('R1: right after a pairing link loads, the URL holds no token and the hash is #/pair, and no fetch or IndexedDB access saw the token in the URL', async ({
    browser,
  }) => {
    const token = 'github_pat_demo_test_r1';
    const { s, auth } = await openAt(browser, sole(), linkFor(sole(), token));
    try {
      await expectLinkStripped(s.page, token);
      const seen: [string, string][] = await s.page.evaluate(
        () => (window as unknown as { __pairProbe: [string, string][] }).__pairProbe,
      );
      // Not vacuous: the app did fetch (config.json) and open IndexedDB at start.
      expect(seen.map(([what]) => what)).toEqual(expect.arrayContaining(['fetch', 'idb']));
      for (const [what, href] of seen) expect(href, what).not.toContain(token);
      // The token was taken: the screen holds it, ready.
      await expect(s.page.getByRole('status')).toHaveText(`Token ready (expires ${LINK_EXPIRES})`);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('a link with config.json prefilling repo and branch pairs with no tap: the token reached the mock, the source is stored, the trip list renders', async ({
    browser,
  }) => {
    const token = 'github_pat_demo_test_auto';
    const { s, auth } = await openAt(browser, sole(), linkFor(sole(), token), { prefill: true });
    try {
      await skipSetup(s.page);
      await expectTripList(s.page);
      expect(await storedSource(s.page)).toMatchObject({
        kind: 'github',
        owner: OWNER,
        repo: REPO,
        bundleBranch: BUNDLE_BRANCH,
        user: USER,
        branch: OPS_BRANCH,
      });
      expect(bearer(auth, token)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('a link with no prefill waits for one Connect tap after repo and branch are entered, then pairs', async ({
    browser,
  }) => {
    const token = 'github_pat_demo_test_tap';
    const { s, auth } = await openAt(browser, sole(), linkFor(sole(), token));
    try {
      const page = s.page;
      await expect(page.getByRole('status')).toHaveText(`Token ready (expires ${LINK_EXPIRES})`);
      await page.getByRole('textbox', { name: 'Data repo' }).fill(`${OWNER}/${REPO}`);
      await page.getByRole('textbox', { name: 'Bundle branch' }).fill(BUNDLE_BRANCH);
      // Nothing connected on its own before the tap.
      expect(bearer(auth, token)).toBe(0);
      expect(await storedSource(page)).toBeNull();
      await page.getByRole('button', { name: 'Connect' }).click();
      await skipSetup(page);
      await expectTripList(page);
      expect(await storedSource(page)).toMatchObject({ user: USER, repo: REPO });
      expect(bearer(auth, token)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('a link arriving by hashchange on an open page is stripped to #/pair and its token taken', async ({
    browser,
  }) => {
    const token = 'github_pat_demo_test_hash';
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      const fragment = new URL(linkFor(a, token)).hash;
      await page.evaluate((h) => {
        location.hash = h;
      }, fragment);
      await expect(page.getByRole('status')).toHaveText(`Token ready (expires ${LINK_EXPIRES})`);
      await expectLinkStripped(page, token);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('R3: a raw github_pat_ token pasted is taken with "expiry unknown" and pairs', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await pasteRaw(page, RAW_TOKEN);
      await expect(page.getByRole('status')).toHaveText('Token ready (expiry unknown)');
      await enterRepoAndConnect(page);
      await skipSetup(page);
      await expectTripList(page);
      expect(await storedSource(page)).toMatchObject({ user: USER, repo: REPO });
      expect(bearer(auth, RAW_TOKEN)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('R2: once a token is taken the token field and "Scan a QR code" are gone, Connect stays; "Use a different token" brings them back', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await pasteRaw(page, 'github_pat_demo_test_swap');
      await expect(page.getByRole('status')).toHaveText('Token ready (expiry unknown)');
      await expect(page.getByRole('textbox', { name: 'Token or code' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Scan a QR code' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(1);
      await page.getByRole('button', { name: 'Use a different token' }).click();
      await expect(page.getByRole('textbox', { name: 'Token or code' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Token or code' })).toHaveValue('');
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Scan a QR code' })).toBeVisible();
      await expect(page.getByText('Token ready')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Use a different token' })).toHaveCount(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('the screen says what it is for: h1 "Trip", the intro, the token field described as a GitHub token, the button order', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
      await expect(page.getByRole('heading', HEADING)).toBeVisible();
      await expect(page.getByText(TEXT.intro, { exact: true })).toBeVisible();
      const box = page.getByRole('textbox', { name: 'Token or code' });
      await expect(box).toHaveAttribute('type', 'password');
      await expect(box).toHaveAccessibleDescription(TEXT.tokenHelp);
      // Paste leads, scan is the alternative (R2): "Connect" comes before "Scan a QR code".
      const names = await page.getByRole('button').allInnerTexts();
      const use = names.indexOf('Connect');
      const scan = names.indexOf('Scan a QR code');
      expect(use).toBeGreaterThanOrEqual(0);
      expect(scan).toBeGreaterThan(use);
      await expect(page.getByRole('textbox', { name: 'Data repo' })).toHaveAccessibleDescription(
        'The GitHub repository that holds your trip data, as owner/repo.',
      );
      await expect(page.getByRole('textbox', { name: 'Data repo' })).toHaveAttribute(
        'placeholder',
        'owner/repo',
      );
      await expect(
        page.getByRole('textbox', { name: 'Bundle branch' }),
      ).toHaveAccessibleDescription('The branch the app reads its data bundle from.');
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('UXP-1: #/pair has one primary action, "Connect", and no "Use token" button', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await expect(page.getByRole('heading', HEADING)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Use token' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(1);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('UXP-1: "Connect" is the first button after the token field, and Advanced comes after it', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await expect(page.getByRole('heading', HEADING)).toBeVisible();
      const order = await page.evaluate(() => {
        const box = document.getElementById('pair-token');
        const details = document.querySelector('details');
        if (box === null || details === null) return null;
        const after = [...document.querySelectorAll('button')].filter(
          (b) => (box.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        );
        const first = after[0] ?? null;
        return {
          first: first?.textContent.trim() ?? null,
          detailsAfterConnect:
            first !== null &&
            (first.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        };
      });
      expect(order).toEqual({ first: 'Connect', detailsAfterConnect: true });
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('UXP-1: with repo and branch filled, a token pasted and one tap on "Connect" pairs', async ({
    browser,
  }) => {
    const token = 'github_pat_demo_test_one_tap';
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await page.getByRole('textbox', { name: 'Token or code' }).fill(token);
      await page.getByRole('textbox', { name: 'Data repo' }).fill(`${OWNER}/${REPO}`);
      await page.getByRole('textbox', { name: 'Bundle branch' }).fill(BUNDLE_BRANCH);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await skipSetup(page);
      await expectTripList(page);
      expect(await storedSource(page)).toMatchObject({ user: USER, repo: REPO });
      expect(bearer(auth, token)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('UXP-1: with the config prefilled, a token pasted and one tap on "Connect" pairs', async ({
    browser,
  }) => {
    const token = 'github_pat_demo_test_one_tap_prefill';
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href, {
      prefill: true,
    });
    try {
      const page = s.page;
      await page.getByRole('textbox', { name: 'Token or code' }).fill(token);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await skipSetup(page);
      await expectTripList(page);
      expect(bearer(auth, token)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('the Advanced section is open with no prefill', async ({ browser }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const details = s.page.locator('details', {
        has: s.page.locator('summary', { hasText: TEXT.advanced }),
      });
      await expect(details).toHaveCount(1);
      await expect(details).toHaveAttribute('open', '');
      await expect(s.page.getByRole('textbox', { name: 'Data repo' })).toBeVisible();
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('chunk 31 UX31-3: the Advanced summary takes one line of layout but is a 44 px tap target', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const summary = s.page.locator('summary', { hasText: TEXT.advanced });
      const box = await summary.evaluate((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const line = parseFloat(cs.lineHeight);
        const layout = r.height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom);
        // The middle of the box's top padding hits the summary itself, not a neighbour.
        const hit = document.elementFromPoint(r.left + 4, r.top + 2);
        return { height: r.height, line, layout, hitsSelf: hit === el || el.contains(hit) };
      });
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.layout).toBeLessThanOrEqual(box.line + 1);
      expect(box.hitsSelf).toBe(true);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('the Advanced section is closed when config.json prefills both repo and branch', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href, {
      prefill: true,
    });
    try {
      const page = s.page;
      // Id locators reach inside a closed <details>; role lookups do not (L0 ruling).
      await expect(page.locator('#pair-repo')).toHaveValue(`${OWNER}/${REPO}`);
      await expect(page.locator('#pair-bundle-branch')).toHaveValue(BUNDLE_BRANCH);
      const details = page.locator('details', {
        has: page.locator('summary', { hasText: TEXT.advanced }),
      });
      await expect(details).toHaveCount(1);
      await expect(details).not.toHaveAttribute('open');
      expect(await details.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('a sole user is picked for them: Connect finishes with that user, no "Who are you?" pick', async ({
    browser,
  }) => {
    const a = sole();
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await pasteRaw(page, 'github_pat_demo_test_sole');
      await enterRepoAndConnect(page);
      // No button is tapped after Connect.
      await skipSetup(page);
      await expectTripList(page);
      await expect(page.getByRole('heading', { name: TEXT.whoAreYou })).toHaveCount(0);
      expect(await storedSource(page)).toMatchObject({ user: USER });
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('two users are still asked "Who are you?", even when the link connects on its own; nothing is stored until the pick', async ({
    browser,
  }) => {
    const a = started();
    const token = 'github_pat_demo_test_two';
    const { s, auth } = await openAt(browser, a, linkFor(a, token), { prefill: true });
    try {
      const page = s.page;
      await expect(page.getByRole('heading', { name: TEXT.whoAreYou })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByRole('button', { name: DEMO_NAME })).toBeVisible();
      await expect(page.getByRole('button', { name: OTHER_NAME })).toBeVisible();
      expect(await storedSource(page)).toBeNull();
      // Demo is the user with trips, so the trip list proves the pick finished (L0 ruling).
      await page.getByRole('button', { name: DEMO_NAME }).click();
      await skipSetup(page);
      await expectTripList(page);
      expect(await storedSource(page)).toMatchObject({ user: USER });
      expect(bearer(auth, token)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('R4: on a paired device a link does not connect on its own; it says it will replace the pairing and "Replace pairing" connects', async ({
    browser,
  }) => {
    const a = sole();
    const first = 'github_pat_demo_test_r4a';
    const second = 'github_pat_demo_test_r4b';
    const { s, auth } = await openAt(browser, a, linkFor(a, first), { prefill: true });
    try {
      const page = s.page;
      // Paired by the first link (no tap).
      await skipSetup(page);
      await expectTripList(page);
      const paired = await storedSource(page);
      expect(paired).toMatchObject({ user: USER });

      // A second link on the paired device (a hash change: same document).
      await page.goto(linkFor(a, second));
      await expectLinkStripped(page, second);
      await expect(page.getByText(TEXT.replace, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Replace pairing' })).toBeVisible();
      // Review UX4: one way forward while the R4 notice is up.
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
      // Give an auto-connect the time it would need: none comes.
      await page.waitForTimeout(1_500);
      expect(bearer(auth, second)).toBe(0);
      expect(await storedSource(page)).toEqual(paired);

      await page.getByRole('button', { name: 'Replace pairing' }).click();
      await expectTripList(page);
      await expect.poll(() => bearer(auth, second)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('a framed #/pair/<payload> renders nothing of its own, its hash is stripped, and its token reaches nothing', async ({
    browser,
  }) => {
    const a = sole();
    const token = 'github_pat_demo_test_framed';
    const fixture = await serveDir(join(FIXTURES, 'framing'));
    const context = await browser.newContext();
    const auth = watchAuth(context);
    try {
      const page = await context.newPage();
      await page.goto(fixture.url);
      await page.evaluate(
        (src) => {
          const frame = document.createElement('iframe');
          frame.name = 'link';
          frame.title = 'link';
          frame.src = src;
          document.body.append(frame);
        },
        linkFor(a, token),
      );
      await expect.poll(() => page.frame({ name: 'link' })?.url() ?? '').toContain(a.url);
      const frame = page.frame({ name: 'link' });
      if (frame === null) throw new Error('no link frame');
      await frame.waitForLoadState('load');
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
      const loc = await frame.evaluate(() => ({ href: location.href, hash: location.hash }));
      expect(loc.hash).toBe('#/pair');
      expect(loc.href).not.toContain(token);
      const inFrame = page.frameLocator('iframe[name="link"]');
      await expect(inFrame.getByRole('heading', HEADING)).toHaveCount(0);
      await expect(inFrame.getByRole('textbox')).toHaveCount(0);
      await expect(inFrame.getByRole('button')).toHaveCount(0);
      await expect(inFrame.getByText('Token ready')).toHaveCount(0);
      expect(bearer(auth, token)).toBe(0);
    } finally {
      auth.stop();
      await context.close();
      await fixture.close();
    }
  });

  test('review SEC-1: on a paired device a pairing link pasted does not connect on its own; the R4 notice shows, Connect is hidden, and "Replace pairing" connects', async ({
    browser,
  }) => {
    const a = sole();
    const first = 'github_pat_demo_test_sec1a';
    const second = 'github_pat_demo_test_sec1b';
    const { s, auth } = await openAt(browser, a, linkFor(a, first), { prefill: true });
    try {
      const page = s.page;
      await skipSetup(page);
      await expectTripList(page);
      const paired = await storedSource(page);
      await page.goto(new URL('#/pair', a.url).href);
      await expect(page.getByRole('heading', HEADING)).toBeVisible();
      await pasteRaw(page, linkFor(a, second));
      await expect(page.getByText(TEXT.replace, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
      await page.waitForTimeout(1_500);
      expect(bearer(auth, second)).toBe(0);
      expect(await storedSource(page)).toEqual(paired);
      await page.getByRole('button', { name: 'Replace pairing' }).click();
      await expectTripList(page);
      await expect.poll(() => bearer(auth, second)).toBeGreaterThan(0);
    } finally {
      auth.stop();
      await s.close();
    }
  });

  test('review UX1: a damaged pairing link pasted is told as damaged, not as a refused token', async ({
    browser,
  }) => {
    const a = sole();
    const { s } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      for (const text of [`${a.url}#/pair/not-a-pairing-code`, `${a.url}#/pair/`]) {
        await pasteRaw(page, text);
        await expect(page.getByRole('alert')).toHaveText(DAMAGED_LINK);
        await expect(page.getByText('Token ready')).toHaveCount(0);
      }
      expect(await storedSource(page)).toBeNull();
    } finally {
      await s.close();
    }
  });

  test('review UX2: "Connect" with the token field empty says to paste or scan a token first', async ({
    browser,
  }) => {
    const a = sole();
    const { s } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(page.getByRole('alert')).toHaveText('Paste or scan a token first.');
    } finally {
      await s.close();
    }
  });

  for (const rest of ['', '%E0%A4%A']) {
    test(`review UX3: a pairing link loaded with ${rest === '' ? 'nothing' : 'bad encoding'} after #/pair/ shows the damaged-link alert on the pairing screen`, async ({
      browser,
    }) => {
      const a = sole();
      const { s } = await openAt(browser, a, `${new URL(a.url).href}#/pair/${rest}`);
      try {
        const page = s.page;
        expect(await page.evaluate(() => location.hash)).toBe('#/pair');
        await expect(page.getByRole('heading', HEADING)).toBeVisible();
        await expect(page.getByRole('alert')).toHaveText(DAMAGED_LINK);
      } finally {
        await s.close();
      }
    });
  }

  test('review UX5, SEC-3: while Connect fetches the status says "Connecting…", and a link arriving meanwhile starts no second connect', async ({
    browser,
  }) => {
    const a = sole();
    const token = 'github_pat_demo_test_ux5';
    const late = 'github_pat_demo_test_sec3';
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await s.context.route('**/gh/**', async (route) => {
      await held;
      await route.continue();
    });
    try {
      const page = s.page;
      await pasteRaw(page, token);
      await enterRepoAndConnect(page);
      await expect(page.getByText('Connecting…', { exact: true })).toBeVisible();
      await expect(page.getByText('Token ready')).toHaveCount(0);
      await page.goto(linkFor(a, late));
      await expectLinkStripped(page, late);
      await page.waitForTimeout(1_000);
      release();
      await skipSetup(page);
      await expectTripList(page);
      expect(bearer(auth, token)).toBeGreaterThan(0);
      expect(bearer(auth, late)).toBe(0);
    } finally {
      release();
      auth.stop();
      await s.close();
    }
  });

  test('a token GitHub refuses (401) is told plainly, naming the repo, never quoting the token', async ({
    browser,
  }) => {
    const a = sole();
    const token = 'github_pat_demo_test_401';
    // The served mock is `@trip/mocks`' GitHubMock: it answers this token 401 from now on.
    (a.mock as unknown as { expireToken(t: string): void }).expireToken(token);
    const { s, auth } = await openAt(browser, a, new URL('#/pair', a.url).href);
    try {
      const page = s.page;
      await pasteRaw(page, token);
      await enterRepoAndConnect(page);
      const alert = page.getByRole('alert');
      await expect(alert).toHaveText(
        `GitHub refused the token (401). Check that it can read and write ${OWNER}/${REPO}.`,
      );
      expect(await alert.innerText()).not.toContain(token);
      expect(await storedSource(page)).toBeNull();
    } finally {
      auth.stop();
      await s.close();
    }
  });
});
