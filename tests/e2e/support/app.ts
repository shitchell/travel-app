/**
 * The app shell's journey support (plan v0.1 C11; residue C11-02, C11-03, C11-10): start
 * `serveApp` in-process on a free port with the test build, seed the synthetic data on the mock's
 * `main` and a first bundle on `bundle`, open a `trip-drive` session, and pair it through the
 * bridge (source + token), as pairing (C15) would.
 *
 * `serveApp` and the bridge calls are read off their modules at run time, so the specs compile
 * before C11's implementation exists (they fail at run time until it does).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { devices } from '@playwright/test';
import type { Browser, BrowserContext, Page, Request } from '@playwright/test';
import * as drive from '../../../packages/trip-drive/src/index.js';
import { openSession, type Session } from './drive.js';
import {
  foldAndBuild,
  readDataDir,
  seedFiles,
  type FoldBuildResult,
  type MockRepo,
} from './fold-build.js';
import { ROOT } from './spawn.js';

export const OWNER = 'demo-owner';
export const REPO = 'demo-data';
export const USER = '~demo';
export const TOKEN = 'synthetic-token-c11';
/** The fixture's one trip. */
export const TRIP = '2026-11-harbor-visit';
export const TRIP_NAME = 'Harbor visit';
export const TRIP_DATES = '2026-11-06 – 2026-11-12';

/** The test build (`pnpm run build:test`, run by the e2e web server command). */
export const TEST_BUILD = join(ROOT, 'packages', 'app', 'dist-test');

/** What `serveApp` returns (contract "Face C additions"). */
export interface ServedApp {
  url: string;
  mock: MockRepo;
  puts(): { path: string; branch: string }[];
  /** Every request the server answered under `/gh/`, in order (page and service worker alike). */
  requests(): { method: string; path: string }[];
  /** Every request the server answered at all, any path, in order. */
  served(): { method: string; path: string }[];
  close(): Promise<void>;
}

type ServeApp = (opts: {
  dir: string;
  port?: number;
  owner: string;
  repo: string;
  defaultBranch?: string;
}) => Promise<ServedApp>;

export interface AppServer extends ServedApp {
  /** Every path known to be on `main`: the fixture's, each PUT's, and what folds wrote. */
  readonly mainPaths: Set<string>;
  /** The fold-and-build harness over `main`, publishing a new bundle (C11-10). */
  fold(): Promise<FoldBuildResult>;
}

/**
 * Starts the server and seeds the fixture; with `bundle` (the default) also a first bundle. `dir`
 * serves another test build than the shared `dist-test/` (C16: a per-config build), and `owner` /
 * `repo` name the mock's repo (default the demo's).
 */
export async function startApp(
  opts: {
    bundle?: boolean;
    defaultBranch?: string;
    dir?: string;
    owner?: string;
    repo?: string;
  } = {},
): Promise<AppServer> {
  const dir = opts.dir ?? TEST_BUILD;
  if (!existsSync(join(dir, 'index.html'))) {
    throw new Error(`the test build is missing: ${dir}/index.html (pnpm run build:test)`);
  }
  const serveApp = (drive as unknown as { serveApp?: ServeApp }).serveApp;
  if (typeof serveApp !== 'function') {
    throw new Error('@trip/trip-drive does not export serveApp yet');
  }
  const served = await serveApp({
    dir,
    owner: opts.owner ?? OWNER,
    repo: opts.repo ?? REPO,
    ...(opts.defaultBranch === undefined ? {} : { defaultBranch: opts.defaultBranch }),
  });
  const mainPaths = new Set(await seedFiles(served.mock, 'main', readDataDir()));
  const app: AppServer = {
    url: served.url,
    mock: served.mock,
    puts: () => served.puts(),
    requests: () => served.requests(),
    served: () => served.served(),
    close: () => served.close(),
    mainPaths,
    async fold() {
      for (const put of served.puts()) if (put.branch === 'main') mainPaths.add(put.path);
      const res = await foldAndBuild({ mock: served.mock, paths: mainPaths });
      for (const path of res.changed) mainPaths.add(path);
      return res;
    },
  };
  if (opts.bundle !== false) await app.fold();
  return app;
}

/** A `trip-drive` session with C11's `fireSync` (C11-09). */
export interface AppSession extends Session {
  fireSync(tag?: string, opts?: { lastChance?: boolean }): Promise<void>;
}

/**
 * Opens the app in a persistent (on-the-record) context of its own: Chromium disables Background
 * Sync in off-the-record contexts, which is what `browser.newContext()` makes (`register` rejects
 * "Background Sync is disabled"), so there the app could only ever take its page fallback. The
 * context's own temporary profile goes when the session closes.
 */
export async function openApp(browser: Browser, app: AppServer): Promise<AppSession> {
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser
    .browserType()
    .launchPersistentContext('', { channel: 'chromium', viewport, userAgent, deviceScaleFactor });
  // `openSession` opens its page in `browser.newContext()`: handed this context instead.
  const onTheRecord = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  for (const page of context.pages()) await page.close();
  const session = await openSession({ browser: onTheRecord, baseURL: app.url });
  const fireSync = (session as Partial<AppSession>).fireSync;
  if (typeof fireSync !== 'function') {
    await session.close();
    throw new Error('@trip/trip-drive sessions do not have fireSync yet');
  }
  return session as AppSession;
}

/** The bridge's C11 calls (contract "Face B additions"), as the page sees them. */
export interface OutboxRecord {
  op: Record<string, unknown> & { id: string };
  delivered: boolean;
}
export interface ResolvedTripView {
  id: string;
  resolved: unknown;
  ticks: unknown;
}
interface AppBridge {
  token: { set(value: string): Promise<void> };
  source: { set(src: Record<string, unknown>): Promise<void>; get(): Promise<unknown> };
  outbox: { enqueue(intent: unknown): Promise<OutboxRecord['op']> };
  state: {
    ready(): Promise<void>;
    device(): Promise<string>;
    outbox(): Promise<OutboxRecord[]>;
    resolvedTrip(id: string): Promise<ResolvedTripView>;
  };
}
export interface AppWindow {
  __trip?: Partial<AppBridge>;
}

/** Waits until the bridge has C11's calls, then until the start-up render and fetch settled. */
export async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () => typeof (window as unknown as AppWindow).__trip?.state?.ready === 'function',
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(async () => {
    await (window as unknown as { __trip: AppBridge }).__trip.state.ready();
  });
}

/** Sets the source and token through the bridge, reloads, and waits for the app to settle. */
export async function pair(session: Session, app: AppServer): Promise<void> {
  await ready(session.page);
  const source = {
    kind: 'github',
    owner: OWNER,
    repo: REPO,
    branch: 'main',
    bundleBranch: 'bundle',
    user: USER,
    apiBase: new URL('/gh', app.url).href,
  };
  await session.page.evaluate(async (src) => {
    await (window as unknown as { __trip: AppBridge }).__trip.source.set(src);
  }, source);
  await session.injectToken(TOKEN);
  await session.page.reload();
  await ready(session.page);
  // An installed app: the worker's install (its precache) has finished, so a journey that goes
  // offline next doesn't fail the install and lose the registration.
  await session.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

export function device(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __trip: AppBridge }).__trip.state.device());
}

export function outbox(page: Page): Promise<OutboxRecord[]> {
  return page.evaluate(() => (window as unknown as { __trip: AppBridge }).__trip.state.outbox());
}

export function resolvedTrip(page: Page, id: string): Promise<ResolvedTripView> {
  return page.evaluate(
    (tripId) => (window as unknown as { __trip: AppBridge }).__trip.state.resolvedTrip(tripId),
    id,
  );
}

export function enqueue(page: Page, intent: unknown): Promise<OutboxRecord['op']> {
  return page.evaluate(
    (i) => (window as unknown as { __trip: AppBridge }).__trip.outbox.enqueue(i),
    intent,
  );
}

/** A tick intent: `state/ticks` `done` set on one task of the fixture trip (C7-03's layout). */
export function tickIntent(task: string, value = true): Record<string, unknown> {
  return {
    target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: task } } },
    field: 'done',
    op: 'set',
    value,
  };
}

/**
 * Counts the requests to the mock (`/gh/`) that completed, page and service worker alike, from
 * now on: a request that fails offline never reached the mock, so it is not counted.
 */
export function watchMock(context: BrowserContext): { count(): number; stop(): void } {
  let n = 0;
  const onFinished = (req: { url(): string }): void => {
    if (new URL(req.url()).pathname.startsWith('/gh/')) n++;
  };
  context.on('requestfinished', onFinished);
  return {
    count: () => n,
    stop: () => {
      context.off('requestfinished', onFinished);
    },
  };
}

/** A request to the mock as the browser made it: who sent it, and how it settled. */
export interface MockAttempt {
  method: string;
  path: string;
  /** Sent by the service worker (Playwright's `request.serviceWorker()`), not a page. */
  fromWorker: boolean;
  /** 'finished': a response came back; 'failed': none did (e.g. offline). */
  outcome: 'pending' | 'finished' | 'failed';
}

/**
 * Records every request to the mock (`/gh/`) the context's pages and service workers send, from
 * now on, with its method, sender and outcome; a request that fails offline is recorded too.
 */
export function watchSends(context: BrowserContext): { list(): MockAttempt[]; stop(): void } {
  const seen = new Map<Request, MockAttempt>();
  const onRequest = (req: Request): void => {
    const path = decodeURIComponent(new URL(req.url()).pathname);
    if (!path.startsWith('/gh/')) return;
    seen.set(req, {
      method: req.method(),
      path,
      fromWorker: req.serviceWorker() !== null,
      outcome: 'pending',
    });
  };
  const settle =
    (outcome: MockAttempt['outcome']) =>
    (req: Request): void => {
      const attempt = seen.get(req);
      if (attempt !== undefined) attempt.outcome = outcome;
    };
  const onFinished = settle('finished');
  const onFailed = settle('failed');
  context.on('request', onRequest);
  context.on('requestfinished', onFinished);
  context.on('requestfailed', onFailed);
  return {
    list: () => [...seen.values()].map((a) => ({ ...a })),
    stop: () => {
      context.off('request', onRequest);
      context.off('requestfinished', onFinished);
      context.off('requestfailed', onFailed);
    },
  };
}

/** The Web Lock every flush runs under, page and service worker alike (`outbox.ts`). */
export const FLUSH_LOCK = 'trip-outbox-flush';

interface LockWindow {
  __releaseFlushLock?: () => void;
}

/**
 * Takes the flush lock in the page and holds it until `release()`: a flush started meanwhile, by
 * the page or the service worker, waits for it, so it shows in `flushWaiters` before it can send.
 */
export async function holdFlushLock(page: Page): Promise<{ release(): Promise<void> }> {
  await page.evaluate(
    (name) =>
      new Promise<void>((held) => {
        void navigator.locks.request(name, () => {
          held();
          return new Promise<void>((release) => {
            (window as unknown as LockWindow).__releaseFlushLock = release;
          });
        });
      }),
    FLUSH_LOCK,
  );
  return {
    release: () =>
      page.evaluate(() => {
        (window as unknown as LockWindow).__releaseFlushLock?.();
      }),
  };
}

/**
 * The flush lock as the page sees it: the client ids holding it and waiting for it (any client of
 * the origin, the service worker included), and the page's own client id.
 */
export function flushLock(page: Page): Promise<{ held: string[]; waiting: string[] }> {
  return page.evaluate(async (name) => {
    const q = await navigator.locks.query();
    const ids = (list: LockInfo[] | undefined): string[] =>
      (list ?? []).filter((l) => l.name === name).map((l) => l.clientId ?? '');
    return { held: ids(q.held), waiting: ids(q.pending) };
  }, FLUSH_LOCK);
}

/** The one-off Background Sync tags registered and not yet fired, as the page sees them. */
export function syncTags(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { getTags(): Promise<string[]> };
    };
    return reg.sync === undefined ? [] : reg.sync.getTags();
  });
}

/** The UTC month (`yyyy-mm`) of now, as the flush names its op file (C11-06). */
export function utcMonth(date: Date = new Date()): string {
  return date.toISOString().slice(0, 7);
}
