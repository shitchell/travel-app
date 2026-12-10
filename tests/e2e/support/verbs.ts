/**
 * C12's `trip-drive` verbs (plan v0.1 C12; BUILD 5.3): the session methods the verb specs drive,
 * read off the session at run time so the specs compile before C12's implementation exists (they
 * fail at run time until it does), and a static server for `tests/e2e/fixtures/drive/`.
 *
 * Contract (what the specs define):
 * - A target is `{ role, name }` only: an ARIA role and an exact accessible name. Anything else (a
 *   CSS selector string, a `{ selector }` or `{ testId }` object) is rejected.
 * - `tap` hit-tests like a person: no forced clicks, so a control under an overlay fails.
 * - Each verb resolves when its input has been delivered; the gestures send touch input
 *   (Playwright touchscreen or CDP `Input.dispatchTouchEvent`), not mouse input.
 * - `opts.timeout` (ms) bounds how long a verb waits for its target to be actionable.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { openSession, type OpenSessionOptions, type Session } from './drive.js';
import { ROOT } from './spawn.js';

export interface Target {
  role: string;
  name: string;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

export interface VerbOptions {
  timeout?: number;
}

export interface VerbSession extends Session {
  tap(target: Target, opts?: VerbOptions): Promise<void>;
  fill(target: Target, value: string, opts?: VerbOptions): Promise<void>;
  tab(): Promise<void>;
  back(): Promise<void>;
  scrollTo(target: Target, opts?: VerbOptions): Promise<void>;
  swipe(target: Target, direction: Direction, opts?: VerbOptions): Promise<void>;
  longPress(target: Target, opts?: VerbOptions): Promise<void>;
  drag(from: Target, to: Target, opts?: VerbOptions): Promise<void>;
  pullToRefresh(opts?: VerbOptions): Promise<void>;
}

export const VERBS = [
  'tap',
  'fill',
  'tab',
  'back',
  'scrollTo',
  'swipe',
  'longPress',
  'drag',
  'pullToRefresh',
] as const;

/** Opens a `trip-drive` session and checks it has C12's verbs. */
export async function openVerbSession(opts: OpenSessionOptions): Promise<VerbSession> {
  const session = await openSession(opts);
  const missing = VERBS.filter(
    (v) => typeof (session as unknown as Record<string, unknown>)[v] !== 'function',
  );
  if (missing.length > 0) {
    await session.close();
    throw new Error(`trip-drive sessions do not have these verbs yet: ${missing.join(', ')}`);
  }
  return session as VerbSession;
}

/** The `+ ` lines of a `screen` diff. */
export function added(diff: string): string[] {
  return diff.split('\n').filter((l) => l.startsWith('+ '));
}

/** The `- ` lines of a `screen` diff. */
export function removed(diff: string): string[] {
  return diff.split('\n').filter((l) => l.startsWith('- '));
}

/** The diff's `+ ` lines that log `event` in the fixture's "Events" list. */
export function addedEvent(diff: string, event: string): string[] {
  return added(diff).filter((l) => l.endsWith(`listitem: ${event}`));
}

export const DRIVE_FIXTURES = join(ROOT, 'tests', 'e2e', 'fixtures', 'drive');

export interface FixtureServer {
  /** The server's base URL, ending in `/`. */
  url: string;
  close(): Promise<void>;
}

/** Serves `dir`'s `.html` files on 127.0.0.1 at a free port (no caching). */
export async function serveFixtures(dir: string = DRIVE_FIXTURES): Promise<FixtureServer> {
  const files = new Map<string, Buffer>();
  for (const name of readdirSync(dir)) {
    if (extname(name) === '.html') files.set(`/${name}`, readFileSync(join(dir, name)));
  }
  const base = new URL('http://127.0.0.1/');
  const server = createServer((req, res) => {
    const body = files.get(new URL(req.url ?? '/', base).pathname);
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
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
