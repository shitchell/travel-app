/**
 * Chunk 50 (plan C29 acceptance, face C): the "how we use your data" page (DESIGN §10.2 "The list
 * is one data file, not prose", §15.1, §15.9 Privacy row; spec .ai/reports/50-data-use-page-spec.md
 * S1-S5).
 *
 * The page `#/p/data-use` (layout data; the DataUse widget) reads the build's
 * `outside-sends.json` and the runtime allowlist from `config.json`, and lists every entry once,
 * each party an h4 under one of three h3 groups, in this order: used (`GROUP_TITLES.used`), "Not
 * set up on this deployment", "Not used by this version"; an empty group is left out. Each item
 * has "When", "What it can see", "Status" (`STATUS_TEXT[status]`) and, for a used party the
 * allowlist gives origins for, "Reached at" with them. A list that can't be loaded is the widget
 * host's error state with LOAD_ERROR, never an empty page.
 *
 * The journey (tests/e2e/journeys/data-use.yaml) walks there by taps on the shared test build (the
 * empty config) and is the theme-matrix checkpoint `data-use`. The tests below open fresh contexts
 * with service workers blocked, so a `context.route` answers `outside-sends.json` or `config.json`
 * (the precache would answer first otherwise): a fixture list with an extra entry, and the example
 * config. Which heading a party sits under is read from the DOM in document order: an item belongs
 * to the h3 before it.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import {
  GROUP_DESCRIPTIONS,
  GROUP_TITLES,
  LOAD_ERROR,
  NOT_IN_THIS_VERSION_STATUS,
  SELF_ORIGIN_TEXT,
  STATUS_TEXT,
} from '../../packages/app/src/data-use.js';
import type { OutsideSendsEntry } from '../../packages/app/src/deploy/outside-sends.js';
import { THEME_VARIANTS } from '../../packages/trip-drive/src/theme-matrix.js';
import {
  type AppServer,
  type AppWindow,
  OWNER,
  REPO,
  TOKEN,
  USER,
  ready,
  startApp,
} from './support/app.js';
import { openSession, type Session } from './support/drive.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 15_000 });

const JOURNEYS = join(ROOT, 'tests', 'e2e', 'journeys');
const BLOCKING = ['serious', 'critical'];
const SCHEMES = ['light', 'dark'];
const LIST = JSON.parse(
  readFileSync(join(ROOT, 'defaults', 'outside-sends.json'), 'utf8'),
) as OutsideSendsEntry[];
const EXAMPLE: unknown = JSON.parse(
  readFileSync(join(ROOT, 'tests', 'fixtures', 'deploy', 'example-config.json'), 'utf8'),
);
const FIVE = ['calendar-feed', 'place-search', 'geocoding', 'map-tiles', 'seeders'];
const TITLE = 'How we use your data';
const party = (id: string): string => {
  const e = LIST.find((x) => x.id === id);
  if (e === undefined) throw new Error(`no entry ${id} in defaults/outside-sends.json`);
  return e.party;
};

// ---------- the journey ----------

interface Report {
  ok?: boolean;
  failed?: { index: number; step: string; error: string } | null;
  steps?: { index: number; step: string; ok: boolean }[];
  checkpoints?: {
    name: string;
    scheme: string;
    variant: string;
    violations: { id: string; impact: string }[];
    visual: { baseline: string; diffPixels: number | null };
  }[];
}

let replayRun: Promise<{ code: number; report: Report }> | undefined;
/** One replay of data-use.yaml per worker, shared by its tests. */
function replayOnce(): Promise<{ code: number; report: Report }> {
  replayRun ??= (async () => {
    const rel = relative(ROOT, join(JOURNEYS, 'data-use.yaml'));
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 220_000);
    try {
      return { code: res.code, report: JSON.parse(res.stdout) as Report };
    } catch {
      throw new Error(
        `trip-drive journey ${rel} --json printed no JSON report (exit ${String(res.code)})\n` +
          `stderr: ${res.stderr.slice(0, 2000)}`,
      );
    }
  })();
  return replayRun;
}

function journeySteps(): string[] {
  const text = readFileSync(join(JOURNEYS, 'data-use.yaml'), 'utf8');
  return text
    .slice(text.indexOf('\nsteps:\n'))
    .split('\n')
    .filter((l) => l.startsWith('  - '));
}

test.describe('the data-use journey (data-use.yaml)', () => {
  test('reaches the page by taps from Settings › Privacy, never by opening #/p/data-use', () => {
    const text = readFileSync(join(JOURNEYS, 'data-use.yaml'), 'utf8');
    expect(text).toMatch(/^matrix: theme-variants$/m);
    expect(text).toContain('- tap: { role: link, name: Privacy }');
    // Scoped to Settings: the menu lists the page too (DESIGN §15.3), and a bare name taps it first.
    expect(text).toContain(
      `- tap: { role: link, name: ${TITLE}, in: { role: region, name: Settings } }`,
    );
    expect(text).not.toMatch(/open: '#\/p\/data-use'/);
    expect(journeySteps().filter((l) => l === '  - checkpoint: data-use')).toHaveLength(1);
  });

  test('passes every step; the data-use checkpoint runs in light, dark and each theme variant, axe clean, against its baselines', async () => {
    const { code, report } = await replayOnce();
    expect(report.failed ?? null, JSON.stringify(report.failed)).toBeNull();
    expect(report.ok).toBe(true);
    expect(code).toBe(0);
    expect(report.steps).toHaveLength(journeySteps().length);
    const cps = report.checkpoints ?? [];
    expect(cps.map((c) => [c.name, c.variant])).toEqual([
      ...SCHEMES.map((s) => ['data-use', s]),
      ...THEME_VARIANTS.map((v) => ['data-use', v.name]),
    ]);
    for (const cp of cps) {
      expect(
        cp.violations.filter((v) => BLOCKING.includes(v.impact)),
        cp.variant,
      ).toEqual([]);
      expect(cp.visual.baseline).toBe(`tests/e2e/visual/data-use/data-use-${cp.variant}.png`);
      expect(cp.visual.diffPixels, cp.variant).toBe(0);
    }
  });
});

// ---------- the page, with the list and config served by route ----------

interface Item {
  group: string | null;
  party: string;
  text: string;
}
interface Read {
  /** The h3 group headings, in page order. */
  groups: string[];
  /** Every h4 under a group, with its group and the text up to the next heading. */
  items: Item[];
  /** The text before the first group heading (the lead sentence lives there). */
  lead: string;
}

/** Reads the page's groups and items in document order: an h4 belongs to the h3 before it. */
function readPage(page: Page): Promise<Read> {
  return page.evaluate((titles: string[]) => {
    const root = document.querySelector('main') ?? document.body;
    const hs = [...root.querySelectorAll('h1, h2, h3, h4')];
    const groups: string[] = [];
    const items: { group: string | null; party: string; text: string }[] = [];
    let group: string | null = null;
    let done = false;
    hs.forEach((h, i) => {
      if (done) return;
      const name = h.textContent.trim();
      if (h.tagName === 'H3' && titles.includes(name)) {
        group = name;
        groups.push(name);
        return;
      }
      if (group === null) return;
      if (h.tagName !== 'H4') {
        done = true;
        return;
      }
      const r = document.createRange();
      r.setStartAfter(h);
      const next = hs[i + 1];
      if (next === undefined) r.setEnd(root, root.childNodes.length);
      else r.setEndBefore(next);
      items.push({ group, party: name, text: r.toString() });
    });
    const first = hs.find((h) => h.tagName === 'H3' && titles.includes(h.textContent.trim()));
    let lead = '';
    if (first !== undefined) {
      const r = document.createRange();
      r.setStart(root, 0);
      r.setEndBefore(first);
      lead = r.toString();
    }
    return { groups, items, lead };
  }, Object.values(GROUP_TITLES));
}

const groupOf = (read: Read, id: string): string | null | undefined =>
  read.items.find((i) => i.party === party(id))?.group;
const itemOf = (read: Read, id: string): Item | undefined =>
  read.items.find((i) => i.party === party(id));

/** An extra entry, not in the default list (face C's "fixture list with an extra entry"). */
const EXTRA_HOSTLESS: OutsideSendsEntry = {
  id: 'fixture-hostless',
  party: 'Fixture party with no host',
  hosts: [],
  when: 'in the fixture',
  reads: 'what the fixture says',
  status: 'named-limit',
};
const EXTRA_RELAYED: OutsideSendsEntry = {
  id: 'fixture-relayed',
  party: 'Fixture party on the relay',
  hosts: ['relay.url'],
  when: 'in the fixture',
  reads: 'what the fixture says',
  status: 'opt-in',
};

type Answer = { status: number; body: string };
const json = (value: unknown): Answer => ({ status: 200, body: JSON.stringify(value) });

/**
 * A fresh context with service workers blocked, `config.json` and `outside-sends.json` answered
 * by route when given; paired through the bridge (no service worker to wait for), then on
 * `hash`.
 */
async function openOn(
  browser: Browser,
  a: AppServer,
  hash: string,
  answers: { config?: Answer; list?: Answer } = {},
): Promise<Session> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  for (const [file, answer] of [
    ['config.json', answers.config],
    ['outside-sends.json', answers.list],
  ] as const) {
    if (answer === undefined) continue;
    await context.route(`**/${file}`, (route) =>
      route.fulfill({ status: answer.status, contentType: 'application/json', body: answer.body }),
    );
  }
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({ browser: via, baseURL: a.url });
  await ready(s.page);
  const source = {
    kind: 'github',
    owner: OWNER,
    repo: REPO,
    branch: 'main',
    bundleBranch: 'bundle',
    user: USER,
    apiBase: new URL('/gh', a.url).href,
  };
  await s.page.evaluate(async (src) => {
    const bridge = (window as unknown as AppWindow).__trip;
    if (bridge?.source === undefined) throw new Error('the bridge has no source calls');
    await bridge.source.set(src);
  }, source);
  await s.injectToken(TOKEN);
  await s.page.reload();
  await ready(s.page);
  await s.page.evaluate((h) => {
    location.hash = h;
  }, hash);
  return s;
}

async function openDataUse(
  browser: Browser,
  a: AppServer,
  answers: { config?: Answer; list?: Answer } = {},
): Promise<Session> {
  const s = await openOn(browser, a, '#/p/data-use', answers);
  await expect(s.page.getByRole('heading', { name: TITLE })).toBeVisible();
  return s;
}

test.describe('the data-use page (#/p/data-use)', () => {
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

  test('the empty config: every party of the default list once, the five under "Not used by this version", relay and push sender under "Not set up on this deployment"', async ({
    browser,
  }) => {
    const s = await openDataUse(browser, started());
    try {
      await expect(
        s.page.getByRole('heading', { level: 4, name: party('relay'), exact: true }),
      ).toBeVisible();
      const read = await readPage(s.page);
      expect(read.items.map((i) => i.party).sort()).toEqual(LIST.map((e) => e.party).sort());
      for (const id of FIVE) expect(groupOf(read, id), id).toBe(GROUP_TITLES.notInThisVersion);
      for (const id of ['relay', 'push-sender', 'extra-hosts', 'plugins']) {
        expect(groupOf(read, id), id).toBe(GROUP_TITLES.notSetUp);
      }
      for (const id of ['data-host', 'static-host', 'push-service', 'browser-location']) {
        expect(groupOf(read, id), id).toBe(GROUP_TITLES.used);
      }
    } finally {
      await s.close();
    }
  });

  test('the groups come in the order used, not set up, not used by this version, after a lead sentence about the build', async ({
    browser,
  }) => {
    const s = await openDataUse(browser, started());
    try {
      await expect(
        s.page.getByRole('heading', { level: 3, name: GROUP_TITLES.notInThisVersion }),
      ).toBeVisible();
      const read = await readPage(s.page);
      expect(read.groups).toEqual([
        GROUP_TITLES.used,
        GROUP_TITLES.notSetUp,
        GROUP_TITLES.notInThisVersion,
      ]);
      expect(read.lead).toMatch(/build/i);
      // Each group says under its heading what the heading means (UX2).
      for (const g of ['used', 'notSetUp', 'notInThisVersion'] as const) {
        const heading = s.page.getByRole('heading', { level: 3, name: GROUP_TITLES[g] });
        await expect(heading.locator('xpath=following-sibling::p[1]'), g).toHaveText(
          GROUP_DESCRIPTIONS[g],
        );
      }
    } finally {
      await s.close();
    }
  });

  test('each item says when, what it can see and its status; a used party with an origin says where it is reached, the others do not', async ({
    browser,
  }) => {
    const s = await openDataUse(browser, started());
    try {
      await expect(
        s.page.getByRole('heading', { level: 4, name: party('data-host'), exact: true }),
      ).toBeVisible();
      const read = await readPage(s.page);
      for (const e of LIST) {
        const item = itemOf(read, e.id);
        expect(item, e.id).toBeDefined();
        const text = item?.text ?? '';
        expect(text, e.id).toContain('What it can see');
        expect(text, e.id).toContain(e.reads);
        expect(text, e.id).toContain('Status');
        if (FIVE.includes(e.id)) {
          // No switch exists in this build: no "When", no "turn it on" (UX1).
          expect(text, e.id).not.toContain('When');
          expect(text, e.id).toContain(NOT_IN_THIS_VERSION_STATUS);
          expect(text, e.id).not.toContain(STATUS_TEXT['opt-in']);
        } else {
          expect(text, e.id).toContain('When');
          expect(text, e.id).toContain(e.when);
          expect(text, e.id).toContain(STATUS_TEXT[e.status]);
        }
      }
      expect(itemOf(read, 'data-host')?.text).toContain('Reached at');
      expect(itemOf(read, 'data-host')?.text).toContain('https://api.github.com');
      expect(itemOf(read, 'static-host')?.text).toContain(`Reached at${SELF_ORIGIN_TEXT}`);
      for (const id of [...FIVE, 'relay', 'push-sender', 'push-service']) {
        expect(itemOf(read, id)?.text, id).not.toContain('Reached at');
      }
    } finally {
      await s.close();
    }
  });

  test('face C: a fixture list with an extra entry is shown, each extra party in its group', async ({
    browser,
  }) => {
    const s = await openDataUse(browser, started(), {
      list: json([...LIST, EXTRA_HOSTLESS, EXTRA_RELAYED]),
    });
    try {
      await expect(
        s.page.getByRole('heading', { level: 4, name: EXTRA_HOSTLESS.party, exact: true }),
      ).toBeVisible();
      const read = await readPage(s.page);
      expect(read.items.map((i) => i.party).sort()).toEqual(
        [...LIST, EXTRA_HOSTLESS, EXTRA_RELAYED].map((e) => e.party).sort(),
      );
      const hostless = read.items.find((i) => i.party === EXTRA_HOSTLESS.party);
      const relayed = read.items.find((i) => i.party === EXTRA_RELAYED.party);
      expect(hostless?.group).toBe(GROUP_TITLES.used);
      expect(hostless?.text).toContain(EXTRA_HOSTLESS.reads);
      expect(relayed?.group).toBe(GROUP_TITLES.notSetUp);
    } finally {
      await s.close();
    }
  });

  test('the example config: relay and push sender are used, reached at their origins; "Not set up" is left out; the five stay not used by this version', async ({
    browser,
  }) => {
    const s = await openDataUse(browser, started(), { config: json(EXAMPLE) });
    try {
      await expect(
        s.page.getByRole('heading', { level: 4, name: party('relay'), exact: true }),
      ).toBeVisible();
      const read = await readPage(s.page);
      expect(groupOf(read, 'relay')).toBe(GROUP_TITLES.used);
      expect(groupOf(read, 'push-sender')).toBe(GROUP_TITLES.used);
      expect(itemOf(read, 'relay')?.text).toContain('Reached at');
      expect(itemOf(read, 'relay')?.text).toContain('wss://relay.example.org');
      expect(itemOf(read, 'push-sender')?.text).toContain('https://push.example.org');
      for (const id of FIVE) expect(groupOf(read, id), id).toBe(GROUP_TITLES.notInThisVersion);
      expect(read.groups).toEqual([GROUP_TITLES.used, GROUP_TITLES.notInThisVersion]);
      expect(read.items).toHaveLength(LIST.length);
    } finally {
      await s.close();
    }
  });

  for (const [what, answer] of [
    ['missing (404)', { status: 404, body: 'not found' }],
    ['not JSON', { status: 200, body: '[{"id": ' }],
    ['an empty list', { status: 200, body: '[]' }],
  ] as const) {
    test(`outside-sends.json ${what}: the page shows the load error, never an empty list`, async ({
      browser,
    }) => {
      const s = await openDataUse(browser, started(), { list: answer });
      try {
        await expect(s.page.getByRole('alert')).toContainText(LOAD_ERROR);
        const read = await readPage(s.page);
        expect(read.items).toEqual([]);
        expect(read.groups).toEqual([]);
      } finally {
        await s.close();
      }
    });
  }

  test('Settings › Privacy links to the page and has no "no settings" line (S4)', async ({
    browser,
  }) => {
    const s = await openOn(browser, started(), '#/p/settings/privacy');
    try {
      await expect(s.page.getByRole('heading', { name: 'Privacy', exact: true })).toBeVisible();
      // The Privacy page's own link, not the menu's (DESIGN §15.3: the menu lists every page).
      const link = s.page
        .getByRole('region', { name: 'Settings' })
        .getByRole('link', { name: TITLE, exact: true });
      await expect(link).toBeVisible();
      expect(await link.getAttribute('href')).toMatch(/#\/p\/data-use$/);
      await expect(s.page.getByText('Privacy has no settings with your data.')).toHaveCount(0);
      await link.click();
      await expect(s.page.getByRole('heading', { name: TITLE })).toBeVisible();
      expect(await s.page.evaluate(() => location.hash)).toBe('#/p/data-use');
    } finally {
      await s.close();
    }
  });
});
