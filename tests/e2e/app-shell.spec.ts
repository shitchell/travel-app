/**
 * The app shell's journeys (plan v0.1 C11 acceptance: "offline render; flush on reconnect;
 * reinstall (clear storage) → same state from the bundle", and the export; residue C11-01..C11-10,
 * R4-08, R4-09, R4-10; contract `.ai/reports/c11-contract.md` "Journeys").
 *
 * One `serveApp` (test build + GitHub mock, same origin) for the file, seeded with the synthetic
 * `~demo` data and a first bundle built by the fold-and-build harness. Serial: the reinstall
 * journey folds the op the flush journey delivered. Every assertion reads a face: the page's
 * accessibility tree, face B (`window.__trip`), or the mock's files and recorded PUTs.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  type AppServer,
  type AppSession,
  type OutboxRecord,
  OWNER,
  REPO,
  TRIP,
  TRIP_DATES,
  TRIP_NAME,
  USER,
  device,
  enqueue,
  openApp,
  outbox,
  pair,
  ready,
  resolvedTrip,
  startApp,
  flushLock,
  holdFlushLock,
  syncTags,
  tickIntent,
  utcMonth,
  watchMock,
  watchSends,
} from './support/app.js';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let app: AppServer | undefined;
/** The flush journey's session, carried into the reinstall journey. */
let shared: AppSession | undefined;
/** The op the flush journey delivered. */
let flushed: OutboxRecord['op'] | undefined;

const started = (): AppServer => {
  if (app === undefined) throw new Error('the app server did not start');
  return app;
};

test.beforeAll(async () => {
  app = await startApp();
});

test.afterAll(async () => {
  await shared?.close();
  await app?.close();
});

test.describe('app shell', () => {
  test('not paired: with no source the shell shows "Trip" and "Not paired", and asks the mock nothing', async ({
    browser,
  }) => {
    const a = started();
    const s = await openApp(browser, a);
    const mock = watchMock(s.context);
    try {
      await ready(s.page);
      await expect(s.page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
      await expect(s.page.getByText('Not paired')).toBeVisible();
      await expect(s.page.getByRole('list', { name: 'Trips' })).toHaveCount(0);
      expect(mock.count()).toBe(0);
    } finally {
      mock.stop();
      await s.close();
    }
  });

  test('favicon (chunk 30): the loaded page links an icon that is served as a PNG; a fresh load asks for no /favicon.ico and no request answers 404', async ({
    browser,
  }) => {
    const a = started();
    const s = await openApp(browser, a);
    const asked: string[] = [];
    const missing: string[] = [];
    const onRequest = (r: { url(): string }): void => {
      asked.push(r.url());
    };
    const onResponse = (r: { url(): string; status(): number }): void => {
      if (r.status() === 404) missing.push(r.url());
    };
    s.context.on('request', onRequest);
    s.context.on('response', onResponse);
    try {
      // A new tab's first load, watched from before it starts (openApp's own page loaded unwatched).
      const page = await s.context.newPage();
      await page.goto(a.url);
      await ready(page);
      await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
      // Headless Chromium may not ask for an icon at all, so the link itself is checked: with
      // none, a headed browser falls back to /favicon.ico and logs the 404.
      const href = await page.evaluate(
        () => document.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.href ?? null,
      );
      expect(href).not.toBeNull();
      const icon = await page.request.get(href ?? '');
      expect(icon.status()).toBe(200);
      expect(icon.headers()['content-type']).toContain('image/png');
      // The browser asks for an icon after load, if it does: give it the time.
      await page.waitForTimeout(1_500);
      expect(asked.filter((u) => new URL(u).pathname.endsWith('/favicon.ico'))).toEqual([]);
      expect(missing).toEqual([]);
      await page.close();
    } finally {
      s.context.off('request', onRequest);
      s.context.off('response', onResponse);
      await s.close();
    }
  });

  test('no data yet: a source with no bundle on the bundle branch shows "No data yet"; the export button is on the diagnostics page (chunk 26 A3)', async ({
    browser,
  }) => {
    const empty = await startApp({ bundle: false });
    const s = await openApp(browser, empty);
    try {
      await pair(s, empty);
      await expect(s.page.getByText('No data yet')).toBeVisible();
      await expect(s.page.getByRole('list', { name: 'Trips' })).toHaveCount(0);
      const button = s.page.getByRole('button', {
        name: 'Save unsynced changes to a file',
        exact: true,
      });
      await expect(button).toHaveCount(0);
      await s.page.evaluate(() => {
        location.hash = '#/p/diagnostics';
      });
      await expect(
        s.page
          .getByRole('main')
          .getByRole('button', { name: 'Save unsynced changes to a file', exact: true }),
      ).toBeVisible();
    } finally {
      await s.close();
      await empty.close();
    }
  });

  test('offline render: after a cold service worker start, offline, a reload still renders the trip list from the bundle', async ({
    browser,
  }) => {
    const a = started();
    const s = await openApp(browser, a);
    try {
      await pair(s, a);
      const items = s.page.getByRole('list', { name: 'Trips' }).getByRole('listitem');
      await expect(s.page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
      await expect(items).toHaveCount(1);
      await expect(items.first()).toContainText(TRIP_NAME);
      await expect(items.first()).toContainText(TRIP_DATES);
      // Chunk 26 A3: the export button is on the diagnostics page, not the home page.
      await expect(
        s.page.getByRole('button', { name: 'Save unsynced changes to a file', exact: true }),
      ).toHaveCount(0);

      await s.kill();
      await ready(s.page);
      const putsBefore = a.puts().length;
      const mock = watchMock(s.context);
      let requestsBefore = 0;
      let servedBefore = 0;
      try {
        await s.offline();
        requestsBefore = a.requests().length;
        servedBefore = a.served().length;
        await s.page.reload();
        await ready(s.page);
        // The worker answered the reload: it controls the page.
        expect(await s.page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
        const screen = await s.screen();
        expect(screen).toContain(TRIP_NAME);
        expect(screen).toContain('Trips');
        const offlineItems = s.page.getByRole('list', { name: 'Trips' }).getByRole('listitem');
        await expect(offlineItems).toHaveCount(1);
        await expect(offlineItems.first()).toContainText(TRIP_DATES);
        expect(mock.count()).toBe(0);
        // The server's own record: no request reached `/gh/` while offline.
        expect(a.requests().slice(requestsBefore)).toEqual([]);
        // Nor any request at all, shell files included: the precache served the reload.
        expect(a.served().slice(servedBefore)).toEqual([]);
        expect(a.puts().length).toBe(putsBefore);
      } finally {
        mock.stop();
        await s.online();
      }
    } finally {
      await s.close();
    }
  });

  test('flush on reconnect: an op enqueued offline is not sent until online and the sync event, then lands as one PUT', async ({
    browser,
  }) => {
    const a = started();
    shared = await openApp(browser, a);
    const s = shared;
    await s.context.grantPermissions(['background-sync']);
    await pair(s, a);
    const putsBefore = a.puts().length;
    const attempts = watchSends(s.context);

    await s.offline();
    const op = await enqueue(s.page, tickIntent('task-a'));
    const self = await device(s.page);
    const { dev, actor, target, field, value } = op;
    expect(dev).toBe(self);
    expect(actor).toBe(USER);
    expect(target).toEqual(tickIntent('task-a')['target']);
    expect(field).toBe('done');
    expect(value).toBe(true);
    expect(await outbox(s.page)).toEqual([{ op, delivered: false }]);

    // Offline, nothing goes out: a flush that happened early fails here.
    await s.page.waitForTimeout(2000);
    expect(a.puts().length).toBe(putsBefore);
    expect(await outbox(s.page)).toEqual([{ op, delivered: false }]);

    // Background Sync took the op: its tag is registered, so the page's `online` fallback is not
    // what will send it.
    expect(await syncTags(s.page)).toContain('outbox');
    // Every request to the mock tried so far came from the service worker, and none got through.
    expect(attempts.list().every((p) => p.fromWorker && p.outcome !== 'finished')).toBe(true);

    // Back online, Chromium dispatches the pending sync by itself (Background Sync honors the
    // emulated network): the worker's PUT lands with no fireSync and no page flush.
    await s.online();
    await expect.poll(() => a.puts().length, { timeout: 30_000 }).toBe(putsBefore + 1);
    const month = utcMonth();
    const put = a.puts()[putsBefore];
    const path = `${USER}/ops/${self}/${month}.jsonl`;
    expect(put).toEqual({ path, branch: 'main' });
    // The PUT that landed was the service worker's: no page sent one.
    await expect
      .poll(() => attempts.list().filter((p) => p.method === 'PUT' && p.outcome === 'finished'), {
        timeout: 10_000,
      })
      .toEqual([
        {
          method: 'PUT',
          path: `/gh/repos/${OWNER}/${REPO}/contents/${path}`,
          fromWorker: true,
          outcome: 'finished',
        },
      ]);
    expect(attempts.list().some((p) => !p.fromWorker)).toBe(false);
    attempts.stop();

    const text = a.mock.file('main', path)?.text ?? '';
    expect(text.endsWith('\n')).toBe(true);
    const lines = text.split('\n').filter((l) => l !== '');
    expect(JSON.parse(lines.at(-1) ?? 'null')).toEqual(op);

    await expect.poll(() => outbox(s.page), { timeout: 10_000 }).toEqual([{ op, delivered: true }]);
    // Delivered, no sync is left pending.
    expect(await syncTags(s.page)).toEqual([]);

    // fireSync itself runs the worker's sync handler. With the page holding the flush lock, the
    // handler's flush shows up waiting for it, from a client other than the page: the worker.
    // Nothing is pending, so Chromium dispatches no sync of its own: the one waiter is fireSync's.
    // (Offline, CDP's dispatchSyncEvent runs no handler: Chromium requires the network for it.)
    const lock = await holdFlushLock(s.page);
    const before = await flushLock(s.page);
    expect(before.held).toHaveLength(1);
    expect(before.waiting).toEqual([]);
    await s.fireSync('outbox');
    await expect
      .poll(async () => (await flushLock(s.page)).waiting.length, { timeout: 10_000 })
      .toBe(1);
    const during = await flushLock(s.page);
    expect(during.held).toEqual(before.held);
    expect(during.waiting[0]).not.toBe(before.held[0]);
    await lock.release();
    await expect
      .poll(async () => (await flushLock(s.page)).waiting, { timeout: 10_000 })
      .toEqual([]);

    // Exactly one PUT: that second flush found nothing left to send.
    await s.page.waitForTimeout(1500);
    expect(a.puts().length).toBe(putsBefore + 1);
    flushed = op;
  });

  test('reinstall → same state: after the fold, clear-storage and pairing again give a new device and the same resolved trip', async () => {
    const a = started();
    const s = shared;
    const op = flushed;
    if (s === undefined || op === undefined) throw new Error('the flush journey did not run');

    const folded = await a.fold();
    const before = await device(s.page);
    // The harness folded the flushed op: the new bundle has this device's folded_through at it.
    expect(folded.bundle.overlays[USER]?.foldedThrough[before]).toBe(op.id);

    await s.page.reload();
    await ready(s.page);
    await expect.poll(() => outbox(s.page), { timeout: 10_000 }).toEqual([]);
    const same = await resolvedTrip(s.page, TRIP);
    expect(same.id).toBe(TRIP);
    expect(same.resolved).toBeTruthy();
    expect(same.ticks).toEqual({ task: { 'task-a': { _: { _: { done: true } } } } });

    await s.clearStorage();
    await s.page.reload();
    await pair(s, a);

    expect(await device(s.page)).not.toBe(before);
    expect(await resolvedTrip(s.page, TRIP)).toEqual(same);
    expect(await outbox(s.page)).toEqual([]);
    const items = s.page.getByRole('list', { name: 'Trips' }).getByRole('listitem');
    await expect(items.first()).toContainText(TRIP_NAME);
  });

  test("a slow clock: the new device's edit is stamped past the field's last edit in the bundle", async () => {
    const s = shared;
    const op = flushed;
    if (s === undefined || op === undefined) throw new Error('the flush journey did not run');
    // The reinstalled device has no HLC of its own; the bundle's clock has the old device's edit
    // of task-a. Its own clock an hour slow, offline so the op stays here.
    const earlier = String(op['hlc']);
    await s.offline();
    const slow = Date.parse(earlier.slice(0, earlier.indexOf('/'))) - 3_600_000;
    await s.context.clock.setFixedTime(slow);
    await s.page.reload();
    await ready(s.page);
    expect(await s.page.evaluate(() => Date.now())).toBe(slow);

    const next = await enqueue(s.page, tickIntent('task-a', false));
    expect(next['dev']).not.toBe(op['dev']);
    // HLCs are `<ISO time>/<counter>/<device>`: fixed width up to the device, so they sort as text.
    expect(String(next['hlc']) > earlier).toBe(true);
    expect((await resolvedTrip(s.page, TRIP)).ticks).toEqual({
      task: { 'task-a': { _: { _: { done: false } } } },
    });
  });

  test('export: a click on "Save unsynced changes to a file" on the diagnostics page saves every unsynced op, read back as JSON', async ({
    browser,
  }) => {
    const a = started();
    const s = await openApp(browser, a);
    try {
      await pair(s, a);
      const putsBefore = a.puts().length;
      await s.offline();
      const first = await enqueue(s.page, tickIntent('task-b'));
      const second = await enqueue(s.page, tickIntent('task-c', false));
      const self = await device(s.page);

      // Chunk 26 A3: the button lives on the diagnostics page.
      await s.page.evaluate(() => {
        location.hash = '#/p/diagnostics';
      });
      const download = s.page.waitForEvent('download');
      await s.page
        .getByRole('main')
        .getByRole('button', { name: 'Save unsynced changes to a file', exact: true })
        .click({ timeout: 5_000 });
      const file = await download;
      expect(file.suggestedFilename()).toMatch(new RegExp(`^trip-outbox-${self}-\\d+\\.json$`));
      const path = await file.path();
      const doc = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      expect(doc['kind']).toBe('trip-outbox');
      expect(doc['v']).toBe(1);
      expect(doc['device']).toBe(self);
      expect(doc['actor']).toBe(USER);
      expect(doc['ops']).toEqual([first, second]);
      expect(a.puts().length).toBe(putsBefore);
    } finally {
      await s.close();
    }
  });

  test('no Background Sync: online, the page flushes an op at once; one left undelivered goes on the next start, once online', async ({
    browser,
  }) => {
    // Its own server: these PUTs must not reach the bundle the serial journeys fold.
    const own = await startApp();
    const s = await openApp(browser, own);
    const attempts = watchSends(s.context);
    try {
      // A browser without Background Sync: requestSync answers 'unsupported'.
      await s.context.addInitScript(() => {
        Reflect.deleteProperty(window, 'SyncManager');
      });
      await pair(s, own);
      expect(await s.page.evaluate(() => 'SyncManager' in window)).toBe(false);
      const putsBefore = own.puts().length;

      // Online: no `online` event will come, so the page flushes at once.
      const first = await enqueue(s.page, tickIntent('task-a'));
      await expect
        .poll(() => outbox(s.page), { timeout: 10_000 })
        .toEqual([{ op: first, delivered: true }]);
      expect(own.puts().length).toBe(putsBefore + 1);
      // The page sent it (no worker sync); a GET for the op file's sha may precede the PUT.
      const puts = attempts.list().filter((p) => p.method === 'PUT');
      expect(puts.map((p) => [p.fromWorker, p.outcome])).toEqual([[false, 'finished']]);

      // Offline: kept. A reload loses whatever the page held in memory; the start sequence sees
      // the undelivered op and flushes it on the next `online`.
      await s.offline();
      const second = await enqueue(s.page, tickIntent('task-b'));
      await s.page.reload();
      await ready(s.page);
      expect(own.puts().length).toBe(putsBefore + 1);
      await s.online();
      await expect
        .poll(() => outbox(s.page), { timeout: 10_000 })
        .toEqual([
          { op: first, delivered: true },
          { op: second, delivered: true },
        ]);
      expect(own.puts().length).toBe(putsBefore + 2);
    } finally {
      attempts.stop();
      await s.close();
      await own.close();
    }
  });
});
