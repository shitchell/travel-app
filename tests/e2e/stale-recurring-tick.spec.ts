/**
 * C18, the stale recurring tick (plan-v0.2 C18 acceptance; DESIGN-v25 §5.2 "Occurrences are
 * ticked separately", SQ7-08; DESIGN §5.5 "Occurrence key"; the tick table
 * `/<trip>/<type>/<id>/<instance|_>/<occurrence|_>/done`, residue C7-03).
 *
 * Run on its own: `pnpm test:e2e -- tests/e2e/stale-recurring-tick.spec.ts`.
 *
 * The data is the e2e fixture with the `stale-tick` overlay: trip `2026-12-tide-watch`
 * (2026-12-14..2026-12-16) has a recurring Task `log-tide` (`FREQ=DAILY;BYHOUR=21`, no `where`:
 * three occurrences, keys 2026-12-1{4,5,6}T21:00) and a one-off `pack-bag`. Its ops tick both
 * without an `occurrence`, so the fold stores each at `/<trip>/task/<id>/_/_/done`. The recurring
 * one ticks no occurrence and is listed as stale in face B `state.diagnostics()`; the one-off's
 * tick is a plain tick (a one-off's tick omits `occurrence`, DESIGN §5.2) and is not stale.
 *
 * Names chosen by the C18 test author (the implementer keeps them across core, CLI and bridge):
 * `state.diagnostics().staleTicks` is a list of `{trip, type, id, instance, occurrence}`; a
 * resolved recurring Task carries `occurrences: [{key, at, zone, instant, text, overridden,
 * ticked}]`.
 *
 * Proof is face B only (`window.__trip`), never logs.
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openApp, type AppSession } from './support/app.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });

const OVERLAY = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-overlays', 'stale-tick');
const TRIP = '2026-12-tide-watch';
const KEYS = ['2026-12-14T21:00', '2026-12-15T21:00', '2026-12-16T21:00'];

type Obj = Record<string, unknown>;

interface Occurrence {
  key?: unknown;
  ticked?: unknown;
}
interface Task {
  id?: unknown;
  occurrences?: Occurrence[];
}
interface View {
  resolved?: { derived?: { tasks?: Task[] } };
  ticks?: unknown;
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
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

function taskOf(view: View, id: string): Task | undefined {
  return (view.resolved?.derived?.tasks ?? []).find((t) => t.id === id);
}

test.describe('a tick without occurrence on a recurring Task (SQ7-08; DESIGN-v25 §5.2)', () => {
  let app: DemoApp | undefined;
  let s: AppSession | undefined;

  test.beforeAll(async ({ browser }) => {
    app = await startDemoApp(ROOT, OVERLAY);
    s = await openApp(browser, app);
    await pairApp(s as unknown as Parameters<typeof pairApp>[0], app);
    await bridge(s.page, 'state.ready');
  });
  test.afterAll(async () => {
    await s?.close();
    await app?.close();
  });
  const pg = (): Page => {
    if (s === undefined) throw new Error('the session did not open');
    return s.page;
  };

  test('the fold stored both ticks with occurrence _ (the fixture is what it claims)', async () => {
    const view = await bridge<View>(pg(), 'state.resolvedTrip', TRIP);
    expect(view.ticks).toEqual({
      task: {
        'log-tide': { _: { _: { done: true } } },
        'pack-bag': { _: { _: { done: true } } },
      },
    });
  });

  test("state.resolvedTrip(id): the recurring Task's ticks show no ticked occurrence (all three listed, none ticked)", async () => {
    const view = await bridge<View>(pg(), 'state.resolvedTrip', TRIP);
    const task = taskOf(view, 'log-tide');
    expect(task, JSON.stringify(view.resolved?.derived?.tasks)).toBeDefined();
    const occ = task?.occurrences ?? [];
    expect(occ.map((o) => o.key)).toEqual(KEYS);
    expect(occ.map((o) => o.ticked)).toEqual([false, false, false]);
    // The `_` tick is not spread over the occurrences in the tick table either.
    const ticks = view.ticks as { task?: Record<string, Record<string, Obj>> } | null;
    expect(Object.keys(ticks?.task?.['log-tide']?.['_'] ?? {})).toEqual(['_']);
  });

  test('state.diagnostics() lists the recurring tick as stale, once, with occurrence _', async () => {
    const diag = await bridge<{ staleTicks?: unknown }>(pg(), 'state.diagnostics');
    expect(diag.staleTicks).toEqual([
      { trip: TRIP, type: 'task', id: 'log-tide', instance: '_', occurrence: '_' },
    ]);
  });

  test("state.diagnostics() doesn't list the one-off's tick without occurrence as stale", async () => {
    const diag = await bridge<{ staleTicks?: { id?: unknown }[] }>(pg(), 'state.diagnostics');
    expect(Array.isArray(diag.staleTicks)).toBe(true);
    expect((diag.staleTicks ?? []).map((t) => t.id)).not.toContain('pack-bag');
  });
});
