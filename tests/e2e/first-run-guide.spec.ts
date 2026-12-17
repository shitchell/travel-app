/**
 * The not-paired shell as a first-run guide (chunk 25, issue #25, spec Part C.2; ruling R5).
 *
 * One `startApp` (test build + GitHub mock, demo data) for the file; each test opens a fresh
 * context on the start route. Assertions read the page's accessibility tree and attributes. The
 * shell's other states are in tests/e2e/app-shell.spec.ts; the token link's parameters in
 * packages/app/src/first-run.test.ts.
 */
import { expect, test } from '@playwright/test';
import type { Browser } from '@playwright/test';
import { type AppServer, OWNER, REPO, ready, startApp } from './support/app.js';
import { openSession, type Session } from './support/drive.js';

test.describe.configure({ timeout: 120_000 });

let app: AppServer | undefined;
const started = (): AppServer => {
  if (app === undefined) throw new Error('the app server did not start');
  return app;
};

test.beforeAll(async () => {
  app = await startApp();
});

test.afterAll(async () => {
  await app?.close();
});

/*
 * Chunk 25 (issue #25, spec Part C.2; ruling R5): the not-paired shell is a first-run guide. After
 * `h1` "Trip", a `main` holds `h2` "Not paired yet", one paragraph, and an `ol` of three steps:
 * 1. link "Create a GitHub token" to GitHub's token form (`tokenLink`, R5), in a new tab
 *    (`target="_blank"`, `rel` with noopener and noreferrer);
 * 2. which repository to pick: the configured `owner/repo` (config.json's `source`), or "your data
 *    repository" with no config;
 * 3. link "Pair this device" to `#/pair`, which a tap follows to the pairing screen.
 * The configured repo is served by a context route on `config.json` before the first load, as
 * tests/e2e/pairing.spec.ts does for the prefill.
 */
const GUIDE_TEXT =
  'This app keeps your trips in a GitHub repository. To connect this device, create a GitHub token that can read and write that repository, then tap Pair this device and paste it there.';
const TOKEN_FORM = 'https://github.com/settings/personal-access-tokens/new';
const SOURCE_CONFIG = JSON.stringify({
  v: 1,
  source: { kind: 'github', repo: `${OWNER}/${REPO}`, branch: 'bundle' },
});

/** A fresh context on the start route, `config.json` naming the demo repo when `configured`. */
async function openShell(browser: Browser, a: AppServer, configured: boolean): Promise<Session> {
  const context = await browser.newContext();
  if (configured) {
    await context.route('**/config.json', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: SOURCE_CONFIG }),
    );
  }
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({ browser: via, baseURL: a.url });
  await ready(s.page);
  return s;
}

test.describe('the not-paired first-run guide (chunk 25, spec Part C.2)', () => {
  test('a main holds h2 "Not paired yet" and the paragraph saying what to do, after h1 "Trip"', async ({
    browser,
  }) => {
    const s = await openShell(browser, started(), false);
    try {
      const page = s.page;
      await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
      const main = page.getByRole('main');
      await expect(main).toHaveCount(1);
      await expect(main.getByRole('heading', { level: 2, name: 'Not paired yet' })).toBeVisible();
      await expect(main.getByText(GUIDE_TEXT, { exact: true })).toBeVisible();
      // The h1 is outside main, before it.
      await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('the steps are an ordered list of three, in order: create a token, pick the repo, pair', async ({
    browser,
  }) => {
    const s = await openShell(browser, started(), false);
    try {
      const main = s.page.getByRole('main');
      await expect(main.locator('ol')).toHaveCount(1);
      const items = main.locator('ol > li');
      await expect(items).toHaveCount(3);
      await expect(items.nth(0)).toHaveText(
        "Create a GitHub token (GitHub opens with the token's name and permissions filled in).",
      );
      await expect(items.nth(0).getByRole('link', { name: 'Create a GitHub token' })).toHaveCount(
        1,
      );
      await expect(items.nth(1)).toContainText(
        'Under Repository access, choose Only select repositories',
      );
      await expect(items.nth(1)).toContainText('Then choose Generate token and copy it.');
      await expect(items.nth(2)).toHaveText(
        'Pair this device and paste the token, or scan a QR code.',
      );
      await expect(items.nth(2).getByRole('link', { name: 'Pair this device' })).toHaveCount(1);
    } finally {
      await s.close();
    }
  });

  test('"Create a GitHub token" opens GitHub\'s token form (R5) in a new tab, noopener and noreferrer; no config: no target_name', async ({
    browser,
  }) => {
    const s = await openShell(browser, started(), false);
    try {
      const link = s.page.getByRole('main').getByRole('link', { name: 'Create a GitHub token' });
      await expect(link).toHaveAttribute('target', '_blank');
      const rel = ((await link.getAttribute('rel')) ?? '').split(/\s+/);
      expect(rel).toContain('noopener');
      expect(rel).toContain('noreferrer');
      const url = new URL((await link.getAttribute('href')) ?? '');
      expect(`${url.origin}${url.pathname}`).toBe(TOKEN_FORM);
      expect(url.searchParams.get('name')).toBe('Trip app');
      expect(url.searchParams.get('expires_in')).toBe('366');
      expect(url.searchParams.get('contents')).toBe('write');
      expect(url.searchParams.get('description') ?? '').not.toBe('');
      expect(url.searchParams.has('target_name')).toBe(false);
    } finally {
      await s.close();
    }
  });

  test('with config.json naming the repo, the token link targets its owner', async ({
    browser,
  }) => {
    const s = await openShell(browser, started(), true);
    try {
      const link = s.page.getByRole('main').getByRole('link', { name: 'Create a GitHub token' });
      const url = new URL((await link.getAttribute('href')) ?? '');
      expect(`${url.origin}${url.pathname}`).toBe(TOKEN_FORM);
      expect(url.searchParams.get('target_name')).toBe(OWNER);
    } finally {
      await s.close();
    }
  });

  test('step 2 names the configured repo when config.json names one', async ({ browser }) => {
    const s = await openShell(browser, started(), true);
    try {
      await expect(s.page.getByRole('main').locator('ol > li').nth(1)).toHaveText(
        `Under Repository access, choose Only select repositories and pick ${OWNER}/${REPO}. Then choose Generate token and copy it.`,
      );
    } finally {
      await s.close();
    }
  });

  test('step 2 says "your data repository" with no config', async ({ browser }) => {
    const s = await openShell(browser, started(), false);
    try {
      await expect(s.page.getByRole('main').locator('ol > li').nth(1)).toHaveText(
        'Under Repository access, choose Only select repositories and pick your data repository. Then choose Generate token and copy it.',
      );
    } finally {
      await s.close();
    }
  });

  test('"Pair this device" links to #/pair, and a tap on it reaches the pairing screen', async ({
    browser,
  }) => {
    const s = await openShell(browser, started(), false);
    try {
      const page = s.page;
      const link = page.getByRole('main').getByRole('link', { name: 'Pair this device' });
      await expect(link).toHaveAttribute('href', '#/pair');
      await link.click();
      await expect(page.getByRole('heading', { level: 2, name: 'Pair this device' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Token or code' })).toBeVisible();
      expect(new URL(page.url()).hash).toBe('#/pair');
    } finally {
      await s.close();
    }
  });
});
