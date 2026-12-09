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
  tickIntent,
  utcMonth,
  watchMock,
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

  test('no data yet: a source with no bundle on the bundle branch shows "No data yet" and the export button', async ({
    browser,
  }) => {
    const empty = await startApp({ bundle: false });
    const s = await openApp(browser, empty);
    try {
      await pair(s, empty);
      await expect(s.page.getByText('No data yet')).toBeVisible();
      await expect(s.page.getByRole('list', { name: 'Trips' })).toHaveCount(0);
      await expect(
        s.page.getByRole('button', { name: 'Export outbox', exact: true }),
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
      await expect(
        s.page.getByRole('button', { name: 'Export outbox', exact: true }),
      ).toBeVisible();

      await s.kill();
      await ready(s.page);
      const putsBefore = a.puts().length;
      const mock = watchMock(s.context);
      let requestsBefore = 0;
      try {
        await s.offline();
        requestsBefore = a.requests().length;
        await s.page.reload();
        await ready(s.page);
        const screen = await s.screen();
        expect(screen).toContain(TRIP_NAME);
        expect(screen).toContain('Trips');
        const offlineItems = s.page.getByRole('list', { name: 'Trips' }).getByRole('listitem');
        await expect(offlineItems).toHaveCount(1);
        await expect(offlineItems.first()).toContainText(TRIP_DATES);
        expect(mock.count()).toBe(0);
        // The server's own record: no request reached `/gh/` while offline.
        expect(a.requests().slice(requestsBefore)).toEqual([]);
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
    await pair(s, a);
    const putsBefore = a.puts().length;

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

    await s.online();
    await s.fireSync('outbox');
    await expect.poll(() => a.puts().length, { timeout: 30_000 }).toBe(putsBefore + 1);
    const month = utcMonth();
    const put = a.puts()[putsBefore];
    const path = `${USER}/ops/${self}/${month}.jsonl`;
    expect(put).toEqual({ path, branch: 'main' });

    const text = a.mock.file('main', path)?.text ?? '';
    expect(text.endsWith('\n')).toBe(true);
    const lines = text.split('\n').filter((l) => l !== '');
    expect(JSON.parse(lines.at(-1) ?? 'null')).toEqual(op);

    await expect.poll(() => outbox(s.page), { timeout: 10_000 }).toEqual([{ op, delivered: true }]);
    // Exactly one PUT: a second flush finds nothing left to send.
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

  test('export: a click on "Export outbox" saves every unsynced op, read back as JSON', async ({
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

      const download = s.page.waitForEvent('download');
      await s.page.getByRole('button', { name: 'Export outbox', exact: true }).click();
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
});
