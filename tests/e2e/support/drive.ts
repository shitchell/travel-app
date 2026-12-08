/**
 * Contract E's `trip-drive` library and contract B's bridge marker, read off their modules so the
 * specs compile before C0's implementation exists (they fail at run time until it does).
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import * as bridge from '../../../packages/test-bridge/src/index.js';
import * as drive from '../../../packages/trip-drive/src/index.js';

/** One `trip-drive` session: one browser context held for one test (residue R4-17). */
export interface Session {
  readonly context: BrowserContext;
  /** The session's current page (a new one after `kill()`). */
  readonly page: Page;
  screen(): Promise<string>;
  offline(): Promise<void>;
  online(): Promise<void>;
  kill(): Promise<void>;
  clearStorage(): Promise<void>;
  injectToken(token: string): Promise<void>;
  close(): Promise<void>;
}

export interface OpenSessionOptions {
  browser: Browser;
  baseURL: string;
  path?: string;
}

type OpenSession = (opts: OpenSessionOptions) => Promise<Session>;

export async function openSession(opts: OpenSessionOptions): Promise<Session> {
  const fn = (drive as unknown as { openSession?: OpenSession }).openSession;
  if (typeof fn !== 'function') throw new Error('@trip/trip-drive does not export openSession yet');
  return fn(opts);
}

export function bridgeMarker(): string {
  const marker = (bridge as unknown as { BRIDGE_MARKER?: unknown }).BRIDGE_MARKER;
  if (typeof marker !== 'string' || marker.length === 0) {
    throw new Error('@trip/test-bridge does not export a BRIDGE_MARKER string yet');
  }
  return marker;
}
