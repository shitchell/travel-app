/**
 * `trip-drive`'s basic verbs and gestures (plan v0.1 C12; BUILD 5.3; design:D196): `tap`, `fill`,
 * `tab`, `back`, `scroll-to`; `swipe`, `long-press`, `drag`, `pull-to-refresh`. Targets resolve by
 * accessible role and exact name only; `tap` hit-tests, so an obscured control fails. Each verb is
 * watched taking effect by the `screen` diff after it (residue R4-17: "the previous step" is the
 * previous `screen` of the same session), on `tests/e2e/fixtures/drive/verbs.html`, whose
 * "Events" list grows when a verb's handler runs (gestures listen to touch events only).
 */
import { expect, test } from '@playwright/test';
import {
  addedEvent,
  added,
  openVerbSession,
  removed,
  serveFixtures,
  type FixtureServer,
  type Target,
  type VerbSession,
} from './support/verbs.js';

const NO_CHANGE = '(no change)';
/** How long a verb expected to fail may wait for its target. */
const SHORT = { timeout: 2_000 };

let server: FixtureServer | undefined;

test.beforeAll(async () => {
  server = await serveFixtures();
});

test.afterAll(async () => {
  await server?.close();
});

/** Opens a session on the verb fixture and takes the first (whole-tree) `screen`. */
async function open(browser: import('@playwright/test').Browser): Promise<VerbSession> {
  if (server === undefined) throw new Error('the fixture server did not start');
  const s = await openVerbSession({ browser, baseURL: server.url, path: 'verbs.html' });
  await expect(s.page.getByRole('heading', { level: 1, name: 'Verbs' })).toBeVisible();
  const first = await s.screen();
  expect(first).toContain('list "Events"');
  return s;
}

test.describe('basic verbs', () => {
  test('tap: a button found by role and name runs its handler; the screen diff adds "Tapped Go"', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.tap({ role: 'button', name: 'Go' });
      const diff = await s.screen();
      expect(addedEvent(diff, 'Tapped Go')).toHaveLength(1);
      // The name is exact: "Go" is not "Go back".
      expect(addedEvent(diff, 'Tapped Go back')).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('tap: a control under an overlay fails the tap (real hit-testing, no forced click) and its handler never runs', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await expect(s.page.getByRole('button', { name: 'Buy' })).toBeVisible();
      await expect(s.tap({ role: 'button', name: 'Buy' }, SHORT)).rejects.toThrow();
      expect(await s.screen()).toBe(NO_CHANGE);
    } finally {
      await s.close();
    }
  });

  test('tap: a clickable element with no button role cannot be targeted as a button, so the tap fails', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await expect(s.tap({ role: 'button', name: 'Fake' }, SHORT)).rejects.toThrow(/Fake/);
      expect(await s.screen()).toBe(NO_CHANGE);
    } finally {
      await s.close();
    }
  });

  test('targets: a CSS selector or test-id target is rejected; only { role, name } resolves', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      const bad: unknown[] = ['#go', { selector: '#go' }, { testId: 'go' }, { role: 'button' }];
      for (const target of bad) {
        await expect(s.tap(target as Target, SHORT), JSON.stringify(target)).rejects.toThrow();
      }
      expect(await s.screen()).toBe(NO_CHANGE);
    } finally {
      await s.close();
    }
  });

  test('targets: a role and name matching two controls fails rather than picking one (hypothesis: strict resolution)', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await expect(s.tap({ role: 'button', name: 'Twin' }, SHORT)).rejects.toThrow();
      expect(await s.screen()).toBe(NO_CHANGE);
    } finally {
      await s.close();
    }
  });

  test('targets: two links with one name and one address are one destination; the tap takes it (chunk 47: the tab bar and the menu)', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.tap({ role: 'link', name: 'Same place' }, SHORT);
      const diff = await s.screen();
      expect(addedEvent(diff, 'Route details')).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  test('targets: two links with one name and different addresses still fail rather than picking one', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await expect(s.tap({ role: 'link', name: 'Two places' }, SHORT)).rejects.toThrow();
      expect(await s.screen()).toBe(NO_CHANGE);
    } finally {
      await s.close();
    }
  });

  test('fill: replaces the textbox value; the diff swaps textbox "Name": Old for Demo and logs "Name is Demo"', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.fill({ role: 'textbox', name: 'Name' }, 'Demo');
      const diff = await s.screen();
      expect(added(diff).filter((l) => l.endsWith('textbox "Name": Demo'))).toHaveLength(1);
      expect(removed(diff).filter((l) => l.endsWith('textbox "Name": Old'))).toHaveLength(1);
      expect(addedEvent(diff, 'Name is Demo')).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  test('tab: moves focus in document order; the diffs log "Focused Go", then "Focused Go back"', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.tab();
      const first = await s.screen();
      expect(addedEvent(first, 'Focused Go')).toHaveLength(1);
      await s.tab();
      const second = await s.screen();
      expect(addedEvent(second, 'Focused Go back')).toHaveLength(1);
      expect(addedEvent(second, 'Focused Go')).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('back: after a tap on link "Details", back returns to Home; the diff swaps heading "Details" for "Home"', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.tap({ role: 'link', name: 'Details' });
      const forward = await s.screen();
      expect(added(forward).filter((l) => l.endsWith('heading "Details" [level=2]'))).toHaveLength(
        1,
      );
      await s.back();
      const diff = await s.screen();
      expect(added(diff).filter((l) => l.endsWith('heading "Home" [level=2]'))).toHaveLength(1);
      expect(removed(diff).filter((l) => l.endsWith('heading "Details" [level=2]'))).toHaveLength(
        1,
      );
      expect(addedEvent(diff, 'Route home')).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  test('scroll-to: brings button "Bottom" into the viewport; the diff logs "Seen Bottom"', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await expect(s.page.getByRole('button', { name: 'Bottom' })).not.toBeInViewport();
      await s.scrollTo({ role: 'button', name: 'Bottom' });
      await expect(s.page.getByRole('button', { name: 'Bottom' })).toBeInViewport();
      const diff = await s.screen();
      expect(addedEvent(diff, 'Seen Bottom')).toHaveLength(1);
      // Scrolling is not tapping.
      expect(addedEvent(diff, 'Tapped Bottom')).toEqual([]);
    } finally {
      await s.close();
    }
  });
});

test.describe('gestures (touch input)', () => {
  test('swipe: left then right across region "Card"; each diff logs that direction', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.swipe({ role: 'region', name: 'Card' }, 'left');
      const left = await s.screen();
      expect(addedEvent(left, 'Swiped left')).toHaveLength(1);
      await s.swipe({ role: 'region', name: 'Card' }, 'right');
      const right = await s.screen();
      expect(addedEvent(right, 'Swiped right')).toHaveLength(1);
      expect(addedEvent(right, 'Swiped left')).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('long-press: a held touch on button "Hold" logs "Long pressed Hold", not a short touch', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.longPress({ role: 'button', name: 'Hold' });
      const diff = await s.screen();
      expect(addedEvent(diff, 'Long pressed Hold')).toHaveLength(1);
      expect(addedEvent(diff, 'Short touch Hold')).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('drag: button "Alpha" dropped on "Gamma" swaps them; the diff logs the move and the list reads Gamma, Beta, Alpha', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.drag({ role: 'button', name: 'Alpha' }, { role: 'button', name: 'Gamma' });
      const diff = await s.screen();
      expect(addedEvent(diff, 'Moved Alpha onto Gamma')).toHaveLength(1);
      const order = await s.page.getByRole('list', { name: 'Order' }).ariaSnapshot();
      const names = [...order.matchAll(/button "(\w+)"/g)].map((m) => m[1]);
      expect(names).toEqual(['Gamma', 'Beta', 'Alpha']);
    } finally {
      await s.close();
    }
  });

  test('pull-to-refresh: a downward pull from the top of the page logs "Refreshed 1"', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.pullToRefresh();
      const diff = await s.screen();
      expect(addedEvent(diff, 'Refreshed 1')).toHaveLength(1);
      // The pull is its own gesture, not a swipe or a drag.
      expect(added(diff).filter((l) => /Swiped|Moved/.test(l))).toEqual([]);
    } finally {
      await s.close();
    }
  });
});
