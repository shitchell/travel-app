/**
 * `trip-drive` (face C; plan v0.1 C0; design:D196): a session over one browser context, with
 * `screen` and C0's world verbs (`offline`/`online`, `kill`, `clear-storage`, token injection
 * through the bridge). One session is one context, held for one journey file or one test
 * (residue R4-17); `tap`/`fill`/`tab`/`back`/`scroll-to` are C12's.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';

/** Package identity for `@trip/trip-drive`. */
export const packageName = '@trip/trip-drive';

/** What `screen()` prints when nothing changed since the previous step. */
export const NO_CHANGE = '(no change)';

export interface OpenSessionOptions {
  browser: Browser;
  /** The page to open, or the base a `path` is resolved against. */
  baseURL: string;
  path?: string;
}

export interface Session {
  readonly context: BrowserContext;
  /** The session's current page (a new one after `kill()`). */
  readonly page: Page;
  /** The accessibility tree: whole on the first call, then a diff against the previous one. */
  screen(): Promise<string>;
  offline(): Promise<void>;
  online(): Promise<void>;
  /** Stops the service worker, closes every page, and opens a new one at the same URL. */
  kill(): Promise<void>;
  /** Clears the origin's data as a reinstall would. */
  clearStorage(): Promise<void>;
  /** Stores `token` through the test bridge (`window.__trip.token.set`). */
  injectToken(token: string): Promise<void>;
  /**
   * Fires a Background Sync event at the page origin's service worker over CDP (residue C11-09):
   * `ServiceWorker.enable`, the registration from `workerRegistrationUpdated`, then
   * `ServiceWorker.dispatchSyncEvent`.
   */
  fireSync(tag?: string, opts?: { lastChance?: boolean }): Promise<void>;
  close(): Promise<void>;
}

export { serveApp } from './serve-app.js';
export type { ServeAppOptions, ServedApp } from './serve-app.js';

/** How long `fireSync` waits for the origin's service worker registration. */
const REGISTRATION_TIMEOUT_MS = 10_000;

interface RegistrationEvent {
  registrations: { registrationId: string; scopeURL: string; isDeleted: boolean }[];
}

/**
 * A line diff of two screens: each changed line as `+ <line>` or `- <line>`, in tree order, or
 * `(no change)`. Unchanged lines are left out.
 */
export function diffScreens(before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  // common[i][j]: how many lines a[i..] and b[j..] keep in common, at most, in order.
  const common: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  const at = (i: number, j: number): number => common[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    const row = common[i];
    if (row === undefined) continue;
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < b.length && (i >= a.length || at(i, j + 1) > at(i + 1, j))) {
      // On a tie the removal goes first, so a changed line reads `- old` then `+ new`.
      out.push(`+ ${b[j] ?? ''}`);
      j++;
    } else {
      out.push(`- ${a[i] ?? ''}`);
      i++;
    }
  }
  return out.length === 0 ? NO_CHANGE : out.join('\n');
}

interface BridgeWindow {
  __trip?: { token: { set(value: string): Promise<void> } };
}

class DriveSession implements Session {
  private current: Page;
  private previous: string | undefined;

  constructor(
    readonly context: BrowserContext,
    page: Page,
  ) {
    this.current = page;
  }

  get page(): Page {
    return this.current;
  }

  async screen(): Promise<string> {
    const tree = await this.current.locator(':root').ariaSnapshot();
    const previous = this.previous;
    this.previous = tree;
    return previous === undefined ? tree : diffScreens(previous, tree);
  }

  async offline(): Promise<void> {
    await this.context.setOffline(true);
  }

  async online(): Promise<void> {
    await this.context.setOffline(false);
  }

  async kill(): Promise<void> {
    const url = this.current.url();
    const old = this.context.pages();
    // The new page opens first, so the context never has zero pages while the old ones close.
    const fresh = await this.context.newPage();
    for (const p of old) await p.close();
    const cdp = await this.context.newCDPSession(fresh);
    try {
      await cdp.send('ServiceWorker.enable');
      await cdp.send('ServiceWorker.stopAllWorkers');
    } finally {
      await cdp.detach();
    }
    this.current = fresh;
    await fresh.goto(url);
  }

  async clearStorage(): Promise<void> {
    const origin = new URL(this.current.url()).origin;
    const cdp = await this.context.newCDPSession(this.current);
    try {
      await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    } finally {
      await cdp.detach();
    }
    await this.context.clearCookies();
  }

  async injectToken(token: string): Promise<void> {
    await this.current.evaluate(async (value) => {
      const bridge = (window as unknown as BridgeWindow).__trip;
      if (!bridge) throw new Error('the test bridge (window.__trip) is not installed');
      await bridge.token.set(value);
    }, token);
  }

  async fireSync(tag = 'outbox', opts: { lastChance?: boolean } = {}): Promise<void> {
    const origin = new URL(this.current.url()).origin;
    const cdp = await this.context.newCDPSession(this.current);
    try {
      const live = new Map<string, string>();
      let found: (id: string) => void = () => undefined;
      const registration = new Promise<string>((resolve) => {
        found = resolve;
      });
      cdp.on('ServiceWorker.workerRegistrationUpdated', (event: RegistrationEvent) => {
        for (const r of event.registrations) {
          if (r.isDeleted) live.delete(r.registrationId);
          else live.set(r.registrationId, r.scopeURL);
        }
        for (const [id, scope] of live) {
          if (new URL(scope).origin === origin) found(id);
        }
      });
      await cdp.send('ServiceWorker.enable');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const seen = [...live.values()].join(', ') || 'none';
          reject(new Error(`no service worker registration for ${origin} (seen: ${seen})`));
        }, REGISTRATION_TIMEOUT_MS);
      });
      try {
        const registrationId = await Promise.race([registration, timeout]);
        await cdp.send('ServiceWorker.dispatchSyncEvent', {
          origin,
          registrationId,
          tag,
          lastChance: opts.lastChance ?? false,
        });
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await cdp.detach();
    }
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

/** Opens a session: a new context with one page at `path` (resolved against `baseURL`). */
export async function openSession(opts: OpenSessionOptions): Promise<Session> {
  const url = opts.path === undefined ? opts.baseURL : new URL(opts.path, opts.baseURL).href;
  const context = await opts.browser.newContext();
  const page = await context.newPage();
  await page.goto(url);
  return new DriveSession(context, page);
}
