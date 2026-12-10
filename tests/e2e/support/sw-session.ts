/**
 * C12's service-worker, install-prompt and fake-camera support (plan v0.1 C12; BUILD 5.3): a
 * static server for a fixture directory, a `trip-drive` session in full on-the-record Chromium,
 * and the session verbs these specs fix, read off the session at run time so the specs compile
 * before C12's implementation exists (they fail at run time until it does).
 *
 * Contract (what the specs define; session verbs, not bridge calls, residue R4-26):
 * - `firePush(payload: string): Promise<void>`: delivers `payload` as a push message's data to the
 *   page origin's service worker over CDP (`ServiceWorker.deliverPushMessage`) once its
 *   registration has an active worker, resolving once the push event has completed (issue #18).
 *   Rejects when the origin has no service worker registration, or it is deleted before it has an
 *   active worker.
 * - `fireSync(tag?: string, opts?): Promise<void>`: C11's verb (residue C11-09), typed here too for
 *   the specs that fire it at this fixture.
 * - `firePeriodicSync(tag: string): Promise<void>`: dispatches a periodic-sync event with `tag`
 *   over CDP (`ServiceWorker.dispatchPeriodicSyncEvent`).
 * - `notifications(): Promise<ShownNotification[]>`: the notifications the origin's registration
 *   is showing, read through `registration.getNotifications()`, in that call's order.
 * - `installPrompt(opts?: { timeout?: number }): Promise<InstallPromptResult>`: whether
 *   `beforeinstallprompt` fired on the session's current page (listening from document start,
 *   reloading the page if it must), waiting up to `timeout` ms (default the verb's own).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { devices, type Browser, type BrowserContext } from '@playwright/test';
import { openSession, type Session } from './drive.js';
import { ROOT } from './spawn.js';

export interface ShownNotification {
  title: string;
  body: string;
  tag: string;
}

export interface InstallPromptResult {
  fired: boolean;
  /** The event's `platforms` when it fired, else `[]`. */
  platforms: string[];
}

export interface SwSession extends Session {
  firePush(payload: string): Promise<void>;
  fireSync(tag?: string, opts?: { lastChance?: boolean }): Promise<void>;
  firePeriodicSync(tag: string): Promise<void>;
  notifications(): Promise<ShownNotification[]>;
  installPrompt(opts?: { timeout?: number }): Promise<InstallPromptResult>;
}

export const SW_VERBS = [
  'firePush',
  'fireSync',
  'firePeriodicSync',
  'notifications',
  'installPrompt',
] as const;

export const FIXTURES = join(ROOT, 'tests', 'e2e', 'fixtures');

export interface DirServer {
  /** Base URL ending in `/`. */
  url: string;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
};

/** Serves every file directly in `dir` (`/` is `index.html`) on 127.0.0.1, uncached. */
export async function serveDir(dir: string): Promise<DirServer> {
  const files = new Map<string, { body: Buffer; type: string }>();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!statSync(path).isFile()) continue;
    files.set(`/${name}`, {
      body: readFileSync(path),
      type: TYPES[extname(name)] ?? 'application/octet-stream',
    });
  }
  const base = new URL('http://127.0.0.1/');
  const server = createServer((req, res) => {
    let pathname = new URL(req.url ?? '/', base).pathname;
    if (pathname === '/') pathname = '/index.html';
    const file = files.get(pathname);
    if (file === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' });
    res.end(file.body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, base.hostname, () => {
      resolve();
    });
  });
  base.port = String((server.address() as AddressInfo).port);
  return {
    url: base.href,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}

/**
 * Opens a `trip-drive` session at `url` in a persistent (on-the-record) full Chromium context, as
 * `openApp` does: push, periodic sync and the install prompt need a real profile. `prepare` runs
 * on the context before the page opens (routes, permissions). Checks the session has C12's
 * service-worker verbs.
 */
export async function openSwSession(
  browser: Browser,
  url: string,
  prepare?: (context: BrowserContext) => Promise<unknown>,
): Promise<SwSession> {
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser
    .browserType()
    .launchPersistentContext('', { channel: 'chromium', viewport, userAgent, deviceScaleFactor });
  for (const page of context.pages()) await page.close();
  if (prepare !== undefined) await prepare(context);
  const onTheRecord = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const session = await openSession({ browser: onTheRecord, baseURL: url });
  const missing = SW_VERBS.filter(
    (v) => typeof (session as unknown as Record<string, unknown>)[v] !== 'function',
  );
  if (missing.length > 0) {
    await session.close();
    throw new Error(`trip-drive sessions do not have these verbs yet: ${missing.join(', ')}`);
  }
  return session as SwSession;
}
