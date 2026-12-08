/**
 * `trip-drive screen` on the blank page (plan v0.1 C0 acceptance "`trip-drive screen` reads a
 * blank page"; design:D196; residue R4-17: a session's first `screen` is the whole tree, each
 * later one a diff against the previous step; a standalone call is a one-step session).
 */
import { expect, test } from '@playwright/test';
import { requireBaseURL, waitForBlankReady } from './support/blank.js';
import { openSession } from './support/drive.js';
import { spawnRoot } from './support/spawn.js';

function diffLines(out: string, sign: '+' | '-', needle: string): string[] {
  return out.split('\n').filter((l) => l.startsWith(`${sign} `) && l.includes(needle));
}

test.describe('session screen()', () => {
  test('screen: a session\'s first call prints the whole tree, containing main "blank"', async ({
    browser,
    baseURL,
  }) => {
    const s = await openSession({ browser, baseURL: requireBaseURL(baseURL) });
    try {
      await waitForBlankReady(s.page);
      const first = await s.screen();
      expect(first).toContain('main "blank"');
      expect(first).not.toBe('(no change)');
      // The whole tree, verbatim: not a diff against an empty tree.
      expect(first).toBe(await s.page.locator(':root').ariaSnapshot());
    } finally {
      await s.close();
    }
  });

  test('screen: a later call with nothing changed prints exactly (no change)', async ({
    browser,
    baseURL,
  }) => {
    const s = await openSession({ browser, baseURL: requireBaseURL(baseURL) });
    try {
      await waitForBlankReady(s.page);
      await s.screen();
      expect(await s.screen()).toBe('(no change)');
    } finally {
      await s.close();
    }
  });

  test('screen: a button added to main shows as a "+ " line with button "Go"', async ({
    browser,
    baseURL,
  }) => {
    const s = await openSession({ browser, baseURL: requireBaseURL(baseURL) });
    try {
      await waitForBlankReady(s.page);
      const first = await s.screen();
      expect(first).not.toContain('button "Go"');
      await s.page.evaluate(() => {
        const b = document.createElement('button');
        b.textContent = 'Go';
        document.querySelector('main')?.append(b);
      });
      const diff = await s.screen();
      expect(diffLines(diff, '+', 'button "Go"').length).toBe(1);
      expect(diff).not.toBe('(no change)');
    } finally {
      await s.close();
    }
  });

  test('screen: a diff prints only changed lines, each "+ " or "- ", leaving a kept paragraph out', async ({
    browser,
    baseURL,
  }) => {
    const s = await openSession({ browser, baseURL: requireBaseURL(baseURL) });
    try {
      await waitForBlankReady(s.page);
      await s.page.evaluate(() => {
        const p = document.createElement('p');
        p.textContent = 'Stay';
        document.querySelector('main')?.append(p);
      });
      const withStay = await s.screen();
      expect(withStay).toContain('paragraph: Stay');
      await s.page.evaluate(() => {
        const b = document.createElement('button');
        b.textContent = 'Go';
        document.querySelector('main')?.append(b);
      });
      const diff = await s.screen();
      expect(diff).not.toBe('(no change)');
      const out = diff.split('\n');
      expect(out.filter((l) => !l.startsWith('+ ') && !l.startsWith('- '))).toEqual([]);
      expect(out.filter((l) => l.includes('paragraph: Stay'))).toEqual([]);
      expect(diffLines(diff, '+', 'button "Go"').length).toBe(1);
    } finally {
      await s.close();
    }
  });

  test('screen: a button removed from main shows as a "- " line with button "Go"', async ({
    browser,
    baseURL,
  }) => {
    const s = await openSession({ browser, baseURL: requireBaseURL(baseURL) });
    try {
      await waitForBlankReady(s.page);
      await s.page.evaluate(() => {
        const b = document.createElement('button');
        b.textContent = 'Go';
        document.querySelector('main')?.append(b);
      });
      expect(await s.screen()).toContain('button "Go"');
      await s.page.evaluate(() => {
        document.querySelector('main button')?.remove();
      });
      const diff = await s.screen();
      expect(diffLines(diff, '-', 'button "Go"').length).toBe(1);
      expect(diffLines(diff, '+', 'button "Go"')).toEqual([]);
    } finally {
      await s.close();
    }
  });
});

test.describe('trip-drive screen (the bin)', () => {
  test.setTimeout(180_000);

  test('trip-drive screen: with no URL it serves the blank page itself, prints main "blank", exit 0', async () => {
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'screen']);
    expect(res.code, res.stderr).toBe(0);
    expect(res.stdout).toContain('main "blank"');
  });

  test('trip-drive screen --url: reads the page at that URL instead of the blank page', async () => {
    const html = '<title>Other</title><main aria-label="other"><button>Go</button></main>';
    const url = `data:text/html,${encodeURIComponent(html)}`;
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'screen', '--url', url]);
    expect(res.code, res.stderr).toBe(0);
    expect(res.stdout).toContain('main "other"');
    expect(res.stdout).toContain('button "Go"');
    expect(res.stdout).not.toContain('main "blank"');
  });
});
