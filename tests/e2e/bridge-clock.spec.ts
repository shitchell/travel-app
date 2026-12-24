/**
 * The completed bridge (face B; plan v0.1 C12; BUILD 5.1-5.2; residue R4-26). R4-26's choice of
 * shipped calls: C11's, plus `world.setClock(iso)`, `world.advance(ms)` and `sync.flush()`;
 * `world.dropRelay` (phase-2 transport) and `world.expirePat` (C15) are absent, and push and
 * periodic sync are `trip-drive` session verbs (`sw-events.spec.ts`), not bridge calls.
 *
 * Contract (what the specs define):
 * - `world.setClock(iso)` freezes the world clock at `iso`, in the page and in the controlling
 *   service worker (Playwright's fake clock doesn't reach workers, BUILD 5.1-5.2); it resolves
 *   once the worker has applied it. `world.advance(ms)` moves that clock forward by `ms`, likewise.
 *   The worker's `Date` is read the way R4-26 says: evaluated inside the worker's own target.
 * - `sync.flush()` runs the app's outbox flush (the same code path as the UI's), resolving once it
 *   has settled; it rejects when the ops stay unsent.
 */
import { expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import {
  type AppServer,
  type AppSession,
  device,
  enqueue,
  openApp,
  outbox,
  pair,
  startApp,
  tickIntent,
  utcMonth,
  USER,
} from './support/app.js';

test.describe.configure({ timeout: 120_000 });

/** Every call `window.__trip` ships (C12's merge plus C13's additions), as dotted paths (functions and values). */
const SHIPPED = [
  'layout.builtinPages', // chunk 26 A6 (lens F4 from #24)
  'layout.instances', // C13 (GAP-L3)
  'layout.source', // C13 (GAP-L3)
  'marker',
  'outbox.enqueue',
  'source.get',
  'source.set',
  'state.bundle', // C20 (H14)
  'state.device',
  'state.diagnostics', // C15
  'state.location.current', // chunk 45 (S7)
  'state.outbox',
  'state.ready',
  'state.reminders.current', // chunk 48 (C27: the in-app reminder layer)
  'state.resolvedTrip',
  'state.sealedQueue.current', // chunk 49 (C28: the device secret and sync record)
  'state.settings.resolve', // C13
  'state.theme.current', // C24 (S9)
  'state.theme.set', // C24 (S9)
  'state.transport', // C20 (H14)
  'state.viewSections', // chunk 47 (C26: a View's evaluated sections)
  'sw.startInfo',
  'sync.flush',
  'token.get',
  'token.set',
  'version',
  'widgets.list', // C13 (GAP-W1)
  'world.advance',
  'world.expirePat', // C15 (design:D109)
  'world.setClock',
  'world.setLocation', // chunk 45 (S7)
  'world.setLocationPermission', // chunk 45 (S7)
  'world.setZone', // chunk 49 (C28: a zone override for deviceZone())
];

const CLOCK = '2026-11-08T09:30:00.000Z';

interface C12Bridge {
  world: { setClock(iso: string): Promise<void>; advance(ms: number): Promise<void> };
  sync: { flush(): Promise<unknown> };
}

let app: AppServer | undefined;

test.beforeAll(async () => {
  app = await startApp();
});

test.afterAll(async () => {
  await app?.close();
});

function started(): AppServer {
  if (app === undefined) throw new Error('the app server did not start');
  return app;
}

/** The app's service worker in this context (the one whose script is under the app's URL). */
async function appWorker(context: BrowserContext, base: string): Promise<Worker> {
  await expect
    .poll(() => context.serviceWorkers().filter((w) => w.url().startsWith(base)).length, {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  const worker = context.serviceWorkers().find((w) => w.url().startsWith(base));
  if (worker === undefined) throw new Error('no service worker for the app');
  return worker;
}

/** `[Date.now(), new Date().getTime()]` as the given realm sees them. */
function readClock(target: Page | Worker): Promise<[number, number]> {
  const read = (): [number, number] => [Date.now(), new Date().getTime()];
  return 'mainFrame' in target ? target.evaluate(read) : target.evaluate(read);
}

function setClock(page: Page, iso: string): Promise<void> {
  return page.evaluate(
    (at) => (window as unknown as { __trip: C12Bridge }).__trip.world.setClock(at),
    iso,
  );
}

function advance(page: Page, ms: number): Promise<void> {
  return page.evaluate(
    (by) => (window as unknown as { __trip: C12Bridge }).__trip.world.advance(by),
    ms,
  );
}

function flush(page: Page): Promise<unknown> {
  return page.evaluate(() => (window as unknown as { __trip: C12Bridge }).__trip.sync.flush());
}

async function openPaired(
  browser: import('@playwright/test').Browser,
  a: AppServer,
): Promise<AppSession> {
  const s = await openApp(browser, a);
  await pair(s, a);
  return s;
}

test.describe('the completed bridge', () => {
  test('__trip exposes exactly the shipped calls: C11’s plus world.setClock, world.advance, sync.flush, world.expirePat, state.diagnostics, state.transport and state.bundle; no dropRelay or sw.firePush', async ({
    browser,
  }) => {
    const s = await openPaired(browser, started());
    try {
      const paths = await s.page.evaluate(() => {
        const out: string[] = [];
        const walk = (value: unknown, prefix: string): void => {
          if (value !== null && typeof value === 'object') {
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
              walk(v, prefix === '' ? k : `${prefix}.${k}`);
            }
          } else {
            out.push(prefix);
          }
        };
        walk((window as unknown as { __trip: unknown }).__trip, '');
        return out.sort();
      });
      expect(paths).toEqual(SHIPPED);
      expect(paths).not.toContain('world.dropRelay');
      expect(paths).not.toContain('sw.firePush');
      expect(paths).not.toContain('sw.firePeriodicSync');
    } finally {
      await s.close();
    }
  });

  test('world.setClock(iso): Date.now() and new Date() read the set clock in the page and inside the service worker', async ({
    browser,
  }) => {
    const a = started();
    const s = await openPaired(browser, a);
    try {
      const worker = await appWorker(s.context, a.url);
      const at = Date.parse(CLOCK);
      // Before: the worker's clock is the real one, nowhere near the fixed instant.
      const [before] = await readClock(worker);
      expect(Math.abs(before - at)).toBeGreaterThan(60_000);

      await setClock(s.page, CLOCK);
      expect(await readClock(worker)).toEqual([at, at]);
      expect(await readClock(s.page)).toEqual([at, at]);
    } finally {
      await s.close();
    }
  });

  test('world.advance(ms): moves the set clock forward by exactly ms in the page and inside the service worker', async ({
    browser,
  }) => {
    const a = started();
    const s = await openPaired(browser, a);
    try {
      const worker = await appWorker(s.context, a.url);
      const at = Date.parse(CLOCK);
      await setClock(s.page, CLOCK);
      await advance(s.page, 90_000);
      expect(await readClock(worker)).toEqual([at + 90_000, at + 90_000]);
      expect(await readClock(s.page)).toEqual([at + 90_000, at + 90_000]);
      await advance(s.page, 3_600_000);
      expect(await readClock(worker)).toEqual([at + 3_690_000, at + 3_690_000]);
    } finally {
      await s.close();
    }
  });

  test('sync.flush(): an op left unsent while /gh/ is blocked is sent as one PUT once unblocked', async ({
    browser,
  }) => {
    const a = started();
    const s = await openApp(browser, a);
    try {
      // No Background Sync: the page's own flush is the only route, and a failed one waits for an
      // `online` event that never comes here, so nothing but sync.flush() can send the op.
      await s.context.addInitScript(() => {
        Reflect.deleteProperty(window, 'SyncManager');
      });
      await pair(s, a);
      const putsBefore = a.puts().length;
      const blocked = (route: import('@playwright/test').Route): Promise<void> =>
        route.abort('connectionrefused');
      await s.context.route('**/gh/**', blocked);

      const op = await enqueue(s.page, tickIntent('task-c'));
      await s.page.waitForTimeout(1_500);
      expect(await outbox(s.page)).toEqual([{ op, delivered: false }]);

      // Still blocked, a flush fails and keeps the op.
      await expect(flush(s.page)).rejects.toThrow();
      expect(await outbox(s.page)).toEqual([{ op, delivered: false }]);
      expect(a.puts().length).toBe(putsBefore);

      await s.context.unroute('**/gh/**', blocked);
      await s.page.waitForTimeout(1_500);
      // Unblocked, but left unsent until asked.
      expect(a.puts().length).toBe(putsBefore);

      await flush(s.page);
      expect(await outbox(s.page)).toEqual([{ op, delivered: true }]);
      await s.page.waitForTimeout(1_000);
      expect(a.puts().length).toBe(putsBefore + 1);
      const self = await device(s.page);
      expect(a.puts()[putsBefore]).toEqual({
        path: `${USER}/ops/${self}/${utcMonth()}.jsonl`,
        branch: 'main',
      });
    } finally {
      await s.close();
    }
  });
});
