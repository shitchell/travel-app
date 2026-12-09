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
import type { Browser, BrowserContext, Page } from '@playwright/test';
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
  close(): Promise<void>;
}

type ServeApp = (opts: {
  dir: string;
  port?: number;
  owner: string;
  repo: string;
}) => Promise<ServedApp>;

export interface AppServer extends ServedApp {
  /** Every path known to be on `main`: the fixture's, each PUT's, and what folds wrote. */
  readonly mainPaths: Set<string>;
  /** The fold-and-build harness over `main`, publishing a new bundle (C11-10). */
  fold(): Promise<FoldBuildResult>;
}

/** Starts the server and seeds the fixture; with `bundle` (the default) also a first bundle. */
export async function startApp(opts: { bundle?: boolean } = {}): Promise<AppServer> {
  if (!existsSync(join(TEST_BUILD, 'index.html'))) {
    throw new Error(`the test build is missing: ${TEST_BUILD}/index.html (pnpm run build:test)`);
  }
  const serveApp = (drive as unknown as { serveApp?: ServeApp }).serveApp;
  if (typeof serveApp !== 'function') {
    throw new Error('@trip/trip-drive does not export serveApp yet');
  }
  const served = await serveApp({ dir: TEST_BUILD, owner: OWNER, repo: REPO });
  const mainPaths = new Set(await seedFiles(served.mock, 'main', readDataDir()));
  const app: AppServer = {
    url: served.url,
    mock: served.mock,
    puts: () => served.puts(),
    requests: () => served.requests(),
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

export async function openApp(browser: Browser, app: AppServer): Promise<AppSession> {
  const session = await openSession({ browser, baseURL: app.url });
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

/** The UTC month (`yyyy-mm`) of now, as the flush names its op file (C11-06). */
export function utcMonth(date: Date = new Date()): string {
  return date.toISOString().slice(0, 7);
}
