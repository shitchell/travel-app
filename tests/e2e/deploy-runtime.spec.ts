/**
 * C16 part 3 · the runtime `config.json` (DESIGN §10.1 "Enforced", "Entered at pairing"; plan
 * v0.1 C16 "Added at stage 6's second pre-flight"; L0 ruling C16-R10; residue R4-07, R6-01,
 * R6-04; SQ6-03, SC6-09, SQ6-05).
 *
 * The interface these tests fix (the implementer builds to it):
 * - At start the page fetches `./config.json`, relative to the page (design:D187). A missing,
 *   unreadable or not-JSON file is the empty config: the app boots normally (C16-R10).
 * - `source` `{repo, branch}` prefills the pairing form's "Data repo" and "Bundle branch"
 *   (C15's `prefill`); ops still go to the repo's default branch read at pairing (R6-01), which
 *   the stored source (`__trip.source.get()`) carries as `branch`, never `bundle`.
 * - **Seam: `TRIP_OUT_DIR`.** The app's build writes to the directory `TRIP_OUT_DIR` names
 *   (unset or empty: `dist/`, or `dist-test/` for `build:test`, as now); a relative path resolves
 *   as `TRIP_CONFIG`'s does (`envPath`, against the directory pnpm was run from). This spec
 *   passes an absolute path. The example-values test build goes there, so it never clobbers the
 *   shared `dist-test/` the other specs serve.
 *
 * The empty-config boot test runs on the shared `dist-test/`, which the web server's
 * `build:test` makes with `TRIP_CONFIG` unset: the empty config, through the same per-config
 * build path as production (C16-R1; deploy-build.spec.ts shows its `config.json` and CSP are the
 * empty config's). It differs from the production build only in its `__TRIP_TEST__` branches
 * (R6-04): the page bridge, face B's service-worker messages, and the GitHub source pointed at the
 * same-origin `/gh` mock (listed in packages/app/vite.config.ts).
 *
 * No test here calls `__trip.source.set` or `injectToken`: the pairing screen does the pairing.
 * Time: one extra build (the example config, `build:test` of the app only), two served apps.
 */
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { devices, expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page, Request } from '@playwright/test';
import * as core from '@trip/core';
import { openSession, type Session } from './support/drive.js';
import {
  type AppServer,
  type AppWindow,
  TEST_BUILD,
  TRIP_NAME,
  USER,
  outbox,
  ready,
  startApp,
} from './support/app.js';
import { readDataDir, seedFiles } from './support/fold-build.js';
import { ROOT } from './support/spawn.js';

type Deploy = typeof import('../../packages/app/src/deploy/index.js');

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 15_000 });

const APP = join(ROOT, 'packages', 'app');
const EXAMPLE_CONFIG = join(ROOT, 'tests', 'fixtures', 'deploy', 'example-config.json');
/** The trip-page overlay: a trip with Tasks, so the offline edit is a real tick on screen. */
const OVERLAY = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-overlays', 'trip-page');
const KIT_TRIP = '2026-12-kit-check';
const KIT_NAME = 'Kit check';
const TASK_TEXT = 'Pack the bag';
const TASK_ID = 'task-bag';

/** Synthetic tokens: no real token's prefix or shape (residue R4-11). */
const BOOT_TOKEN = 'not-a-real-token-c16-boot';
const EXAMPLE_TOKEN = 'not-a-real-token-c16-example';
/** The example config's `source` (tests/fixtures/deploy/example-config.json). */
const EX_OWNER = 'someone';
const EX_REPO = 'travel-data';
const EX_BUNDLE = 'bundle';
/** The example repo's default branch on the mock: neither `bundle` nor the `main` fallback. */
const EX_OPS_BRANCH = 'trunk';

const HEADING = { level: 2, name: 'Pair this device' } as const;

interface Pat {
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
}
const { encodePatPayload } = core as unknown as Pat;

let deploy: Deploy | undefined;
async function deployModule(): Promise<Deploy> {
  deploy ??= (await import(pathToFileURL(join(APP, 'src', 'deploy', 'index.ts')).href)) as Deploy;
  return deploy;
}

/** The config as the build writes it to `config.json` (parsed, schema defaults applied). */
async function parsed(raw: unknown): Promise<unknown> {
  const d = await deployModule();
  return JSON.parse(JSON.stringify(d.parseDeployConfig(raw))) as unknown;
}

/** GETs a file from the served app, as any client would. */
async function served(app: AppServer, path: string): Promise<{ status: number; text: string }> {
  const res = await fetch(new URL(path, app.url));
  return { status: res.status, text: await res.text() };
}

/** Records every request the context's pages (not its service workers) make for `config.json`. */
function watchConfigFetch(context: BrowserContext): () => string[] {
  const seen: string[] = [];
  context.on('request', (req: Request) => {
    if (req.serviceWorker() !== null) return;
    if (new URL(req.url()).pathname.endsWith('/config.json')) seen.push(req.url());
  });
  return () => [...seen];
}

/**
 * Opens the app in a persistent (on-the-record) context, as `openApp` does (Background Sync is
 * off in off-the-record contexts), with the `config.json` watch attached before the first load.
 */
async function openWatched(
  browser: Browser,
  app: AppServer,
): Promise<{ s: Session; configFetches: () => string[] }> {
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser
    .browserType()
    .launchPersistentContext('', { channel: 'chromium', viewport, userAgent, deviceScaleFactor });
  for (const page of context.pages()) await page.close();
  const configFetches = watchConfigFetch(context);
  const onTheRecord = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({ browser: onTheRecord, baseURL: app.url });
  return { s, configFetches };
}

function storedSource(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(async () => {
    const bridge = (window as unknown as AppWindow).__trip;
    if (bridge?.source === undefined) throw new Error('the bridge has no source calls');
    return ((await bridge.source.get()) ?? null) as Record<string, unknown> | null;
  });
}

async function openPair(page: Page): Promise<void> {
  await page.evaluate((h) => {
    location.hash = h;
  }, '#/pair');
  await expect(page.getByRole('heading', HEADING)).toBeVisible();
}

/**
 * The token by paste, as core's `trippat1:` payload. `waitReady` false: on a prefilled form the
 * token connects at once, so its "Token ready" status may already be gone.
 */
async function pasteToken(page: Page, token: string, waitReady = true): Promise<void> {
  await page
    .getByRole('textbox', { name: 'Token or code' })
    .fill(encodePatPayload({ token, expires: null }));
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  if (waitReady) await expect(page.getByText('Token ready')).toBeVisible();
}

function tripList(page: Page) {
  return page.getByRole('list', { name: 'Trips' }).getByRole('listitem');
}

test.describe('the empty-config boot test (DESIGN §10.1 "Enforced"; SC6-09, SQ6-05, R6-04)', () => {
  let app: AppServer | undefined;

  test.beforeAll(async () => {
    // The shared test build, which build:test makes with TRIP_CONFIG unset (the empty config).
    expect(existsSync(join(TEST_BUILD, 'index.html'))).toBe(true);
    app = await startApp({ bundle: false });
    // The trip-page overlay on top of the demo data, before the first bundle.
    for (const path of await seedFiles(app.mock, 'main', readDataDir(OVERLAY))) {
      app.mainPaths.add(path);
    }
    const res = await app.fold();
    expect(res.build.ok).toBe(true);
  });

  test.afterAll(async () => {
    await app?.close();
  });

  test('with no config at all: config.json is the empty config, the app fetches it at start, pairs through the UI, renders, ticks offline and flushes back online', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = app;
    if (a === undefined) throw new Error('the app server did not start');

    // The served config.json is the empty config's parsed form.
    const cfg = await served(a, 'config.json');
    expect(cfg.status).toBe(200);
    expect(JSON.parse(cfg.text)).toEqual(await parsed({}));

    const { s, configFetches } = await openWatched(browser, a);
    try {
      const page = s.page;
      await ready(page);
      // C16-R10: the page itself fetched ./config.json, relative to the page.
      expect(configFetches()).toContain(new URL('config.json', a.url).href);

      // Pairs through the UI, with no prefill (the empty config has no source).
      await openPair(page);
      expect(await storedSource(page)).toBeNull();
      await expect(page.getByRole('textbox', { name: 'Data repo' })).toHaveValue('');
      await expect(page.getByRole('textbox', { name: 'Bundle branch' })).toHaveValue('');
      await pasteToken(page, BOOT_TOKEN);
      await page.getByRole('textbox', { name: 'Data repo' }).fill('demo-owner/demo-data');
      await page.getByRole('textbox', { name: 'Bundle branch' }).fill('bundle');
      await page.getByRole('button', { name: 'Connect' }).click();
      // The demo data has one user: Connect finishes with them, no pick (chunk 25, Part B). The
      // first pairing on this device lands on the first-run page (chunk 46 S2), skipped here.
      await page
        .getByRole('button', { name: 'Skip setup', exact: true })
        .click({ timeout: 15_000 });

      // Renders: the trip list, then the trip.
      await expect(tripList(page).filter({ hasText: KIT_NAME })).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(tripList(page).filter({ hasText: TRIP_NAME })).toHaveCount(1);
      expect(await storedSource(page)).toMatchObject({ user: USER, branch: 'main' });
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await page.getByRole('link', { name: KIT_NAME, exact: true }).click();
      await expect(page.getByRole('heading', { name: KIT_NAME, exact: true })).toBeVisible();
      const task = page.getByRole('checkbox', { name: TASK_TEXT, exact: true });
      await expect(task).not.toBeChecked();

      // An edit offline: a tick, held in the outbox, nothing sent.
      const putsBefore = a.puts().length;
      await s.offline();
      await task.click();
      await expect(task).toBeChecked();
      const held = await outbox(page);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({
        delivered: false,
        op: {
          target: {
            collection: 'state/ticks',
            key: { trip: KIT_TRIP, item: { type: 'task', id: TASK_ID } },
          },
          field: 'done',
          op: 'set',
          value: true,
        },
      });
      expect(a.puts().slice(putsBefore)).toEqual([]);

      // Back online, it flushes: delivered, and the op reached the mock on the default branch.
      await s.online();
      await expect
        .poll(async () => (await outbox(page)).map((r) => r.delivered), { timeout: 30_000 })
        .toEqual([true]);
      const sent = a.puts().slice(putsBefore);
      expect(sent.length).toBeGreaterThan(0);
      expect(new Set(sent.map((p) => p.branch))).toEqual(new Set(['main']));
    } finally {
      await s.close();
    }
  });
});

// Tagged `@builds`: its build writes `src/tokens.css` and can put back the shared `dist-test/`,
// so it runs in the serial `builds` project before the parallel ones (playwright.config.ts).
test.describe(
  'the example-values config (SQ6-03; C16-R10; R4-07, R6-01)',
  { tag: '@builds' },
  () => {
    test.describe.configure({ timeout: 300_000 });

    let scratch = '';
    let outDir = '';
    let build: { code: number; stdout: string; stderr: string } = {
      code: -1,
      stdout: '',
      stderr: '',
    };
    /** True when the build wrote to the shared dist-test/ (the seam missing); it is put back. */
    let clobbered = false;
    let app: AppServer | undefined;

    const started = (): AppServer => {
      if (app === undefined) {
        throw new Error(
          `the example build or its server did not start: ${build.stderr.slice(-2000)}`,
        );
      }
      return app;
    };

    test.beforeAll(async () => {
      scratch = mkdtempSync(join(tmpdir(), 'trip-deploy-runtime-'));
      outDir = join(scratch, 'example');
      // A copy of the shared test build, to show it untouched (and to put it back if it isn't).
      const shared = join(scratch, 'dist-test');
      cpSync(TEST_BUILD, shared, { recursive: true });

      const env: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
      delete env['TRIP_OUTSIDE_SENDS'];
      env['TRIP_CONFIG'] = EXAMPLE_CONFIG;
      env['TRIP_OUT_DIR'] = outDir;
      build = await new Promise((resolve) => {
        execFile(
          'pnpm',
          ['--filter', '@trip/app', 'run', 'build:test'],
          { cwd: ROOT, env, timeout: 240_000, maxBuffer: 64 * 1024 * 1024 },
          (error, stdout, stderr) => {
            const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
            resolve({ code, stdout, stderr });
          },
        );
      });

      const now = (f: string): string => readFileSync(join(TEST_BUILD, f), 'utf8');
      const before = (f: string): string => readFileSync(join(shared, f), 'utf8');
      if (
        !existsSync(join(TEST_BUILD, 'config.json')) ||
        now('config.json') !== before('config.json') ||
        now('index.html') !== before('index.html')
      ) {
        clobbered = true;
        rmSync(TEST_BUILD, { recursive: true, force: true });
        cpSync(shared, TEST_BUILD, { recursive: true });
      }

      if (build.code === 0 && existsSync(join(outDir, 'index.html'))) {
        app = await startApp({
          dir: outDir,
          owner: EX_OWNER,
          repo: EX_REPO,
          defaultBranch: EX_OPS_BRANCH,
        });
      }
    });

    test.afterAll(async () => {
      await app?.close();
      if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
    });

    test('TRIP_OUT_DIR: the example test build goes to the named directory and leaves the shared dist-test/ untouched', () => {
      expect(build.code, build.stderr.slice(-2000)).toBe(0);
      expect(existsSync(join(outDir, 'index.html'))).toBe(true);
      expect(clobbered).toBe(false);
    });

    test('the served config.json is the example config, parsed; the page fetches ./config.json at start', async ({
      browser,
    }) => {
      const a = started();
      const cfg = await served(a, 'config.json');
      expect(cfg.status).toBe(200);
      expect(JSON.parse(cfg.text)).toEqual(
        await parsed(JSON.parse(readFileSync(EXAMPLE_CONFIG, 'utf8'))),
      );
      const { s, configFetches } = await openWatched(browser, a);
      try {
        await ready(s.page);
        expect(configFetches()).toContain(new URL('config.json', a.url).href);
      } finally {
        await s.close();
      }
    });

    test("the pairing form is prefilled with the config's source repo and bundle branch", async ({
      browser,
    }) => {
      const s = await openSession({ browser, baseURL: started().url });
      try {
        await ready(s.page);
        await openPair(s.page);
        // Prefilled, the fields sit in the closed Advanced section: id locators reach them.
        await expect(s.page.locator('#pair-repo')).toHaveValue(`${EX_OWNER}/${EX_REPO}`);
        await expect(s.page.locator('#pair-bundle-branch')).toHaveValue(EX_BUNDLE);
      } finally {
        await s.close();
      }
    });

    test("pairing on the prefilled form stores the config's repo and bundle branch, and the repo's default branch as the ops branch, not bundle", async ({
      browser,
    }) => {
      const a = started();
      const s = await openSession({ browser, baseURL: a.url });
      try {
        const page = s.page;
        await ready(page);
        await openPair(page);
        await pasteToken(page, EXAMPLE_TOKEN, false);
        // Nothing typed and no tap: with both fields prefilled, taking the token connects at once,
        // and the demo data's one user is picked for them (chunk 25, Part B). The first pairing on
        // this device lands on the first-run page (chunk 46 S2), skipped here.
        await page
          .getByRole('button', { name: 'Skip setup', exact: true })
          .click({ timeout: 15_000 });
        await expect(tripList(page).first()).toContainText(TRIP_NAME, { timeout: 15_000 });
        const src = await storedSource(page);
        expect(src).toMatchObject({
          kind: 'github',
          owner: EX_OWNER,
          repo: EX_REPO,
          bundleBranch: EX_BUNDLE,
          user: USER,
          branch: EX_OPS_BRANCH,
        });
        expect(src?.['branch']).not.toBe(EX_BUNDLE);
      } finally {
        await s.close();
      }
    });

    /** Opens the example build with `config.json` answered by `fulfil`; returns the page and hits. */
    async function withConfigRoute(
      browser: Browser,
      fulfil: { status: number; contentType: string; body: string },
      body: (page: Page) => Promise<void>,
    ): Promise<number> {
      const a = started();
      const context = await browser.newContext();
      let hits = 0;
      await context.route('**/config.json', async (route) => {
        hits++;
        await route.fulfill(fulfil);
      });
      const errors: string[] = [];
      try {
        const page = await context.newPage();
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(a.url);
        await ready(page);
        await body(page);
      } finally {
        await context.close();
      }
      expect(errors, 'uncaught page errors').toEqual([]);
      return hits;
    }

    const broken = [
      {
        what: 'missing (404)',
        fulfil: { status: 404, contentType: 'text/plain', body: 'not found' },
      },
      {
        what: 'not valid JSON',
        fulfil: { status: 200, contentType: 'application/json', body: '{"source": {"repo": ' },
      },
    ];
    for (const b of broken) {
      test(`config.json ${b.what} is the empty config: the app boots and offers an empty pairing form`, async ({
        browser,
      }) => {
        const hits = await withConfigRoute(browser, b.fulfil, async (page) => {
          await expect(page.getByText('Not paired')).toBeVisible();
          await openPair(page);
          // On this build the real config.json would prefill: empty shows the route's file was used.
          await expect(page.getByRole('textbox', { name: 'Data repo' })).toHaveValue('');
          await expect(page.getByRole('textbox', { name: 'Bundle branch' })).toHaveValue('');
        });
        expect(hits).toBeGreaterThan(0);
      });
    }
  },
);
