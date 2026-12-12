/**
 * The demo app a journey's `app: demo` runs against (plan v0.1 C11, C12; residue C11-02, C11-03,
 * C11-10): `serveApp` with the test build, the synthetic `~demo` fixture data seeded on the mock's
 * `main`, and a first bundle built by the fold-and-build harness; plus the bridge's `ready` and
 * the `pair` step (source + token through the bridge, then reload), as pairing (C15) would.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { foldAndBuild, readDataDir, seedFiles, type FoldBuildResult } from './fold-build.js';
import type { Session } from './index.js';
import { serveApp, type ServedApp } from './serve-app.js';

export const DEMO = {
  owner: 'demo-owner',
  repo: 'demo-data',
  user: '~demo',
  token: 'synthetic-token-c12',
} as const;

export interface DemoApp extends ServedApp {
  /** Every path known to be on `main`: the fixture's, each PUT's, and what folds wrote. */
  readonly mainPaths: Set<string>;
  /** The fold-and-build harness over `main`, publishing a new bundle (C11-10). */
  fold(): Promise<FoldBuildResult>;
  /** The latest fold's result (the first bundle's, once started). */
  readonly lastFold?: FoldBuildResult | undefined;
}

/**
 * Starts the demo app from the workspace at `root` (its test build and fixture data). `overlay`
 * (a journey's `data:`, plan v0.1 C13) is a directory whose files are laid over the fixture data,
 * path for path, before the first bundle is built.
 */
export async function startDemoApp(root: string, overlay?: string): Promise<DemoApp> {
  return startDataApp(root, {
    ...readDataDir(join(root, 'tests', 'e2e', 'fixtures', 'data')),
    ...(overlay === undefined ? {} : readDataDir(overlay)),
  });
}

/**
 * Starts the workspace's test build against the mock seeded with `files` (a data dir's files by
 * path), and builds the first bundle (`walk` serves any data dir this way; chunk 24).
 */
export async function startDataApp(root: string, files: Record<string, string>): Promise<DemoApp> {
  const dir = join(root, 'packages', 'app', 'dist-test');
  if (!existsSync(join(dir, 'index.html'))) {
    throw new Error(`the test build is missing: ${dir}/index.html (pnpm run build:test)`);
  }
  const served = await serveApp({ dir, owner: DEMO.owner, repo: DEMO.repo });
  try {
    const mainPaths = new Set(await seedFiles(served.mock, 'main', files));
    const app: DemoApp & { lastFold?: FoldBuildResult } = {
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
        app.lastFold = res;
        return res;
      },
    };
    await app.fold();
    return app;
  } catch (err) {
    await served.close();
    throw err;
  }
}

interface ReadyWindow {
  __trip?: { state?: { ready?: () => Promise<void> } };
}

/** Waits for the bridge's `state.ready`, then for the start-up render and fetch to settle. */
export async function appReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => typeof (window as unknown as ReadyWindow).__trip?.state?.ready === 'function',
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(async () => {
    await (window as unknown as ReadyWindow).__trip?.state?.ready?.();
  });
}

interface SourceWindow {
  __trip: { source: { set(src: Record<string, unknown>): Promise<void> } };
}

/**
 * Sets the source (as `user`, default the demo user) and token through the bridge, reloads, and
 * waits for the installed app.
 */
export async function pairApp(
  session: Session,
  app: Pick<DemoApp, 'url'>,
  user: string = DEMO.user,
): Promise<void> {
  await appReady(session.page);
  const source = {
    kind: 'github',
    owner: DEMO.owner,
    repo: DEMO.repo,
    branch: 'main',
    bundleBranch: 'bundle',
    user,
    apiBase: new URL('/gh', app.url).href,
  };
  await session.page.evaluate(async (src) => {
    await (window as unknown as SourceWindow).__trip.source.set(src);
  }, source);
  await session.injectToken(DEMO.token);
  await session.page.reload();
  await appReady(session.page);
  // The worker's install (its precache) has finished, so going offline next can't fail it.
  await session.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}
