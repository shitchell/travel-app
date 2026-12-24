/**
 * `trip-drive` (face C; plan v0.1 C0; design:D196): a session over one browser context, with
 * `screen` and C0's world verbs (`offline`/`online`, `kill`, `clear-storage`, token injection
 * through the bridge). One session is one context, held for one journey file or one test
 * (residue R4-17). C12 adds the basic verbs (`tap`, `fill`, `tab`, `back`, `scroll-to`) and the
 * gestures (`swipe`, `long-press`, `drag`, `pull-to-refresh`, sent as CDP touch input), each
 * aimed at a target found by accessible role and exact name only (BUILD 5.3).
 */
import type { Browser, BrowserContext, CDPSession, Frame, Locator, Page } from '@playwright/test';
import { checkTarget, describeTarget, type Target } from './target.js';

export { checkTarget, describeTarget, type Target } from './target.js';

/**
 * The control `target` names, by role and exact name. Strict: two matches fail an action, except
 * links that all go to one address (chunk 47: the tab bar's and the menu's "Home", the menu's and
 * Home's "All data"), which are one destination to the user; the first visible one is taken. A
 * target with `in` is looked for inside that one named container (strict too).
 */
export async function resolveTarget(page: Page, target: Target): Promise<Locator> {
  const t = checkTarget(target);
  type Role = Parameters<Page['getByRole']>[0];
  const scope =
    t.in === undefined ? page : page.getByRole(t.in.role as Role, { name: t.in.name, exact: true });
  const l = scope.getByRole(t.role as Role, {
    name: t.name,
    exact: true,
  });
  if (t.role !== 'link') return l;
  const hrefs = await l.evaluateAll((els) =>
    els.map((e) => (e instanceof HTMLAnchorElement ? e.href : null)),
  );
  if (hrefs.length < 2 || hrefs.some((h) => h === null || h !== hrefs[0])) return l;
  return l.filter({ visible: true }).first();
}

/** Package identity for `@trip/trip-drive`. */
export const packageName = '@trip/trip-drive';

/** What `screen()` prints when nothing changed since the previous step. */
export const NO_CHANGE = '(no change)';

/**
 * The environment `trip-drive` launches Chromium with: the host's D-Bus session bus cut off.
 * Otherwise Linux Chromium hands notifications to the desktop's notification server
 * (`org.freedesktop.Notifications`), which then owns their lifetime: when it closes one, Chromium
 * drops it from `registration.getNotifications()`, so `notifications()` depends on the desktop
 * (and spams it). Without the bus, Chromium keeps them itself, as on CI.
 */
export const BROWSER_ENV: Record<string, string | undefined> = {
  ...process.env,
  DBUS_SESSION_BUS_ADDRESS: 'disabled:',
};

export interface OpenSessionOptions {
  browser: Browser;
  /** The page to open, or the base a `path` is resolved against. */
  baseURL: string;
  path?: string;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

export interface VerbOptions {
  /** How long (ms) a verb waits for its target to be actionable. */
  timeout?: number;
}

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

export interface Session {
  readonly context: BrowserContext;
  /** The session's current page (a new one after `kill()`). */
  readonly page: Page;
  /** The accessibility tree: whole on the first call, then a diff against the previous one. */
  screen(): Promise<string>;
  /**
   * A PNG of the viewport in colour scheme `scheme` (default light), with animations disabled and
   * the caret hidden; the page is put back in the light scheme afterwards (BUILD 5.3: `screenshot`
   * shows themes and densities; v0.1 has one density).
   */
  screenshot(opts?: { scheme?: 'light' | 'dark' }): Promise<Buffer>;
  offline(): Promise<void>;
  online(): Promise<void>;
  /**
   * Network throttling on the current page (chunk 44 S8; D2-16): `slow-3g`, `fast-3g`, or `none`
   * to stop, sent as CDP `Network.emulateNetworkConditions` over a CDP session kept for the page
   * (detaching it would drop the emulation). A new page (`kill()`) starts unthrottled. Rejects an
   * unknown profile, sending nothing.
   */
  throttle(profile: ThrottleProfile): Promise<void>;
  /** Stops the service worker, closes every page, and opens a new one at the same URL. */
  kill(): Promise<void>;
  /** Clears the origin's data as a reinstall would. */
  clearStorage(): Promise<void>;
  /** Stores `token` through the test bridge (`window.__trip.token.set`). */
  injectToken(token: string): Promise<void>;
  /**
   * Fires a Background Sync event at the page origin's service worker over CDP (residue C11-09):
   * `ServiceWorker.enable`, the registration once it has an active worker, then
   * `ServiceWorker.dispatchSyncEvent`. Rejects when the origin has no such registration.
   */
  fireSync(tag?: string, opts?: { lastChance?: boolean }): Promise<void>;
  /**
   * Delivers `payload` as a push message's data over CDP (`ServiceWorker.deliverPushMessage`) to
   * the origin's registration once it has an active worker, and resolves once the worker's push
   * event has completed, so a read after it (`notifications()`) never overlaps the handler's
   * `showNotification` (issue #18). Rejects when the origin has no such registration, or the push
   * event does not complete successfully within PUSH_EVENT_TIMEOUT_MS. Calls on one session run
   * one at a time, in call order: each watches the one push-event log, so two at once would
   * interfere.
   */
  firePush(payload: string): Promise<void>;
  /**
   * Fires a periodic-sync event with `tag` over CDP (`ServiceWorker.dispatchPeriodicSyncEvent`) at
   * the origin's registration once it has an active worker. Rejects when there is none.
   */
  firePeriodicSync(tag: string): Promise<void>;
  /** The notifications the origin's registration shows, via `registration.getNotifications()`. */
  notifications(): Promise<ShownNotification[]>;
  /**
   * Whether `beforeinstallprompt` fired on the current page within `timeout` ms, listening from
   * document start (the page is reloaded the first time, so an early event is not missed).
   */
  installPrompt(opts?: { timeout?: number }): Promise<InstallPromptResult>;
  /** Clicks the target with real hit-testing (never forced): an obscured control fails. */
  tap(target: Target, opts?: VerbOptions): Promise<void>;
  /** Replaces a textbox's value. */
  fill(target: Target, value: string, opts?: VerbOptions): Promise<void>;
  /** Picks the option `value` (its value or label) of a `<select>` (role combobox). */
  select(target: Target, value: string, opts?: VerbOptions): Promise<void>;
  /** Presses Tab: focus moves on in document order. */
  tab(): Promise<void>;
  /** The browser's back (history). */
  back(): Promise<void>;
  scrollTo(target: Target, opts?: VerbOptions): Promise<void>;
  /** A one-finger swipe across the target, toward `direction`. */
  swipe(target: Target, direction: Direction, opts?: VerbOptions): Promise<void>;
  /** A touch held on the target for LONG_PRESS_MS. */
  longPress(target: Target, opts?: VerbOptions): Promise<void>;
  /** A touch from one target's centre to another's. */
  drag(from: Target, to: Target, opts?: VerbOptions): Promise<void>;
  /** A downward pull from near the top of the viewport. */
  pullToRefresh(opts?: VerbOptions): Promise<void>;
  close(): Promise<void>;
}

export { serveApp } from './serve-app.js';
export {
  FONTCONFIG_FILE,
  VISUAL_ARGS,
  compareCheckpoint,
  diffPixels,
  visualEnv,
  type VisualResult,
} from './visual.js';
export type { ServeAppOptions, ServedApp } from './serve-app.js';

/** CDP `Network.emulateNetworkConditions` parameters. */
export interface NetworkConditions {
  offline: boolean;
  /** Added round-trip latency, ms. */
  latency: number;
  /** Bytes per second; -1 means unthrottled. */
  downloadThroughput: number;
  uploadThroughput: number;
}

/** The throttling profiles, DevTools' presets (`none` turns throttling off). */
export const THROTTLE_PROFILES = {
  'slow-3g': {
    offline: false,
    latency: 2000,
    downloadThroughput: 50_000,
    uploadThroughput: 50_000,
  },
  'fast-3g': {
    offline: false,
    latency: 562.5,
    downloadThroughput: 180_000,
    uploadThroughput: 84_375,
  },
  none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
} as const satisfies Record<string, NetworkConditions>;

export type ThrottleProfile = keyof typeof THROTTLE_PROFILES;

/** Whether `name` is a throttling profile. */
export function isThrottleProfile(name: unknown): name is ThrottleProfile {
  return typeof name === 'string' && Object.hasOwn(THROTTLE_PROFILES, name);
}

/** How long a verb waits for its target by default (ms). */
const VERB_TIMEOUT_MS = 10_000;
/** How long a long press holds (ms). */
export const LONG_PRESS_MS = 800;
/** How far a swipe travels (CSS px), and in how many moves a gesture travels. */
const SWIPE_PX = 100;
const PULL_PX = 200;
const MOVES = 8;
const MOVE_GAP_MS = 16;

interface Point {
  x: number;
  y: number;
}

/** How long the CDP service-worker verbs wait for the origin's registration to have an active worker. */
const REGISTRATION_TIMEOUT_MS = 10_000;
/** How long `firePush` waits for the push event it delivered to complete. */
const PUSH_EVENT_TIMEOUT_MS = 10_000;
/** How often a verb waiting on a registration mid-install checks whether the page still has it. */
const DELETION_CHECK_MS = 100;
/**
 * The version statuses of a registration's active worker. An event sent while it is `activating`
 * is held by Chromium until activation ends, not dropped (issue #18), so either one will do.
 */
const ACTIVE_STATUSES = new Set(['activating', 'activated']);
/** How long `installPrompt` waits for `beforeinstallprompt` by default (ms). */
const INSTALL_PROMPT_TIMEOUT_MS = 10_000;
/** The window slot the install-prompt listener writes the event's platforms to. */
const INSTALL_PROMPT_KEY = '__tripDriveInstallPrompt';

interface RegistrationEvent {
  registrations: { registrationId: string; scopeURL: string; isDeleted: boolean }[];
}

interface VersionEvent {
  versions: { versionId: string; registrationId: string; status: string }[];
}

interface BackgroundServiceEvent {
  backgroundServiceEvent: {
    serviceWorkerRegistrationId: string;
    eventName: string;
    eventMetadata: { key: string; value: string }[];
  };
}

/** `promise`, or a rejection with `message()` when it has not settled within `ms`. */
async function within<T>(promise: Promise<T>, ms: number, message: () => string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message()));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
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

/** An `- iframe` line of an aria snapshot, with its indent. */
const IFRAME_LINE = /^(\s*)- iframe\b[^:]*$/;

/**
 * A frame's accessibility tree with each iframe's own tree nested under its `- iframe` line, in
 * document order (C15: `screen` reads into frames). A frame with no iframes reads exactly as
 * `ariaSnapshot` prints it; when the iframe lines and elements don't pair up one to one (one
 * hidden from the tree, say), the frames are left unexpanded rather than guessed at.
 */
export async function frameTree(frame: Frame): Promise<string> {
  const tree = await frame.locator(':root').ariaSnapshot();
  const lines = tree.split('\n');
  const slots = lines.flatMap((line, i) => (IFRAME_LINE.test(line) ? [i] : []));
  if (slots.length === 0) return tree;
  const elements = await frame.locator('iframe').elementHandles();
  if (elements.length !== slots.length) return tree;
  const inner = new Map<number, string[]>();
  for (const [n, el] of elements.entries()) {
    const child = await el.contentFrame();
    const slot = slots[n];
    if (child === null || slot === undefined) continue;
    const indent = `${IFRAME_LINE.exec(lines[slot] ?? '')?.[1] ?? ''}  `;
    const sub = await frameTree(child).catch(() => '');
    if (sub !== '')
      inner.set(
        slot,
        sub.split('\n').map((l) => indent + l),
      );
  }
  return lines
    .flatMap((line, i) => {
      const sub = inner.get(i);
      return sub === undefined ? [line] : [`${line}:`, ...sub];
    })
    .join('\n');
}

interface BridgeWindow {
  __trip?: { token: { set(value: string): Promise<void> } };
}

class DriveSession implements Session {
  private current: Page;
  private previous: string | undefined;
  /** Pages with the `beforeinstallprompt` listener installed. */
  private readonly listening = new WeakSet<Page>();
  /** The CDP session `throttle` keeps for a page, so its emulation lasts. */
  private readonly throttles = new WeakMap<Page, CDPSession>();
  /** The session's `firePush` calls, chained so they run one at a time (each watches one log). */
  private pushes: Promise<void> = Promise.resolve();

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
    const tree = await frameTree(this.current.mainFrame());
    const previous = this.previous;
    this.previous = tree;
    return previous === undefined ? tree : diffScreens(previous, tree);
  }

  async screenshot(opts: { scheme?: 'light' | 'dark' } = {}): Promise<Buffer> {
    try {
      await this.current.emulateMedia({ colorScheme: opts.scheme ?? 'light' });
      return await this.current.screenshot({ animations: 'disabled', caret: 'hide' });
    } finally {
      await this.current.emulateMedia({ colorScheme: 'light' });
    }
  }

  async offline(): Promise<void> {
    await this.context.setOffline(true);
  }

  async online(): Promise<void> {
    await this.context.setOffline(false);
  }

  async throttle(profile: ThrottleProfile): Promise<void> {
    if (!isThrottleProfile(profile)) {
      throw new Error(
        `throttle: unknown profile ${JSON.stringify(profile)}; one of ${Object.keys(THROTTLE_PROFILES).join(', ')}`,
      );
    }
    let cdp = this.throttles.get(this.current);
    if (cdp === undefined) {
      cdp = await this.context.newCDPSession(this.current);
      await cdp.send('Network.enable');
      this.throttles.set(this.current, cdp);
    }
    await cdp.send('Network.emulateNetworkConditions', { ...THROTTLE_PROFILES[profile] });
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
    await this.withRegistration((cdp, origin, registrationId) =>
      cdp.send('ServiceWorker.dispatchSyncEvent', {
        origin,
        registrationId,
        tag,
        lastChance: opts.lastChance ?? false,
      }),
    );
  }

  firePush(payload: string): Promise<void> {
    const run = this.pushes.then(() => this.pushOnce(payload));
    this.pushes = run.catch(() => undefined);
    return run;
  }

  private async pushOnce(payload: string): Promise<void> {
    await this.withRegistration(async (cdp, origin, registrationId) => {
      // `deliverPushMessage` returns before the event is dispatched. Chromium logs the push event's
      // end to the DevTools background-services log; a `getNotifications()` read before that end
      // can overlap the handler's `showNotification`, and Chromium then prunes the notification
      // as no longer on display, for good (issue #18).
      const service = 'pushMessaging';
      let ended: (status: string) => void = () => undefined;
      const completed = new Promise<string>((resolve) => {
        ended = resolve;
      });
      cdp.on(
        'BackgroundService.backgroundServiceEventReceived',
        ({ backgroundServiceEvent: e }: BackgroundServiceEvent) => {
          if (e.serviceWorkerRegistrationId !== registrationId) return;
          if (e.eventName !== 'Push event completed') return;
          ended(e.eventMetadata.find((m) => m.key === 'Status')?.value ?? 'unknown');
        },
      );
      try {
        // Cleared first, so an earlier push's logged end is not replayed as this one's.
        await cdp.send('BackgroundService.clearEvents', { service });
        await cdp.send('BackgroundService.setRecording', { shouldRecord: true, service });
        await cdp.send('BackgroundService.startObserving', { service });
        await cdp.send('ServiceWorker.deliverPushMessage', {
          origin,
          registrationId,
          data: payload,
        });
        const status = await within(
          completed,
          PUSH_EVENT_TIMEOUT_MS,
          () =>
            `the push event for ${origin} did not complete within ${String(PUSH_EVENT_TIMEOUT_MS)} ms`,
        );
        if (status !== 'Success')
          throw new Error(`the push event for ${origin} completed with status ${status}`);
      } finally {
        // Best effort, each on its own: a failure here (the target closed) never hides the
        // primary error, nor skips the other.
        await cdp
          .send('BackgroundService.setRecording', { shouldRecord: false, service })
          .catch(() => undefined);
        await cdp.send('BackgroundService.stopObserving', { service }).catch(() => undefined);
      }
    });
  }

  async firePeriodicSync(tag: string): Promise<void> {
    await this.withRegistration((cdp, origin, registrationId) =>
      cdp.send('ServiceWorker.dispatchPeriodicSyncEvent', { origin, registrationId, tag }),
    );
  }

  async notifications(): Promise<ShownNotification[]> {
    return this.current.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg === undefined) return [];
      return (await reg.getNotifications()).map((n) => ({
        title: n.title,
        body: n.body,
        tag: n.tag,
      }));
    });
  }

  async installPrompt(opts: { timeout?: number } = {}): Promise<InstallPromptResult> {
    const page = this.current;
    if (!this.listening.has(page)) {
      // From document start, so an event fired before any test code runs is still seen.
      await page.addInitScript((key) => {
        window.addEventListener('beforeinstallprompt', (event) => {
          const platforms = (event as Event & { platforms?: unknown }).platforms;
          (window as unknown as Record<string, unknown>)[key] = Array.isArray(platforms)
            ? platforms.map(String)
            : [];
        });
      }, INSTALL_PROMPT_KEY);
      this.listening.add(page);
      await page.reload();
    }
    try {
      const handle = await page.waitForFunction(
        (key) => (window as unknown as Record<string, unknown>)[key],
        INSTALL_PROMPT_KEY,
        { timeout: opts.timeout ?? INSTALL_PROMPT_TIMEOUT_MS },
      );
      const platforms = (await handle.jsonValue()) as string[];
      return { fired: true, platforms };
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError')
        return { fired: false, platforms: [] };
      throw err;
    }
  }

  /**
   * Runs `act` with the page origin's service worker registration once it has an active worker,
   * found over CDP (residue C11-09): `ServiceWorker.enable`, then the registrations from
   * `workerRegistrationUpdated` and their versions' statuses from `workerVersionUpdated`. A
   * registration exists while its worker script is still being fetched (its one version `new`),
   * and Chromium silently drops an event sent to it then (issue #18), so `act` waits for a version
   * in ACTIVE_STATUSES. Rejects as soon as the origin's registrations are all deleted, or when none
   * has an active worker within REGISTRATION_TIMEOUT_MS. CDP reports no event when a registration
   * whose script was refused is dropped, so while one is pending the page's own
   * `getRegistrations()` is read every DELETION_CHECK_MS to see it go.
   */
  private async withRegistration(
    act: (cdp: CDPSession, origin: string, registrationId: string) => Promise<unknown>,
  ): Promise<void> {
    const origin = new URL(this.current.url()).origin;
    const cdp = await this.context.newCDPSession(this.current);
    try {
      const scopes = new Map<string, string>();
      const versions = new Map<string, { registrationId: string; status: string }>();
      let seen = false;
      // Set from the CDP listeners and the wait below, read by the deletion watch.
      const state = { pending: false, waiting: true };
      const ours = (registrationId: string): boolean => {
        const scope = scopes.get(registrationId);
        return scope !== undefined && new URL(scope).origin === origin;
      };
      let found: (id: string) => void = () => undefined;
      let gone: (err: Error) => void = () => undefined;
      const registration = new Promise<string>((resolve, reject) => {
        found = resolve;
        gone = reject;
      });
      // Awaited below; this only keeps a rejection during `enable` from counting as unhandled.
      registration.catch(() => undefined);
      const deleted = (): void => {
        gone(
          new Error(
            `the service worker registration for ${origin} was deleted before it had an active worker`,
          ),
        );
      };
      const check = (): void => {
        for (const v of versions.values()) {
          if (ours(v.registrationId) && ACTIVE_STATUSES.has(v.status)) {
            found(v.registrationId);
            return;
          }
        }
        state.pending = [...versions.values()].some((v) => ours(v.registrationId));
        if (seen && ![...scopes.keys()].some(ours)) deleted();
      };
      cdp.on('ServiceWorker.workerRegistrationUpdated', (event: RegistrationEvent) => {
        for (const r of event.registrations) {
          if (new URL(r.scopeURL).origin === origin) seen = true;
          if (r.isDeleted) scopes.delete(r.registrationId);
          else scopes.set(r.registrationId, r.scopeURL);
        }
        check();
      });
      cdp.on('ServiceWorker.workerVersionUpdated', (event: VersionEvent) => {
        for (const v of event.versions) {
          if (v.status === 'redundant') versions.delete(v.versionId);
          else versions.set(v.versionId, { registrationId: v.registrationId, status: v.status });
        }
        check();
      });
      await cdp.send('ServiceWorker.enable');
      const page = this.current;
      const waiting = (): boolean => state.waiting;
      void (async () => {
        while (waiting()) {
          await new Promise((resolve) => setTimeout(resolve, DELETION_CHECK_MS));
          if (!waiting() || !state.pending) continue;
          // Only a registration CDP has shown a version of: the page sees it from then on.
          const live = await page
            .evaluate(async () =>
              (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope),
            )
            .catch(() => undefined);
          const ourScopes = [...scopes].filter(([id]) => ours(id)).map(([, scope]) => scope);
          if (waiting() && live !== undefined && !ourScopes.some((s) => live.includes(s)))
            deleted();
        }
      })();
      const registrationId = await within(registration, REGISTRATION_TIMEOUT_MS, () => {
        const seenNow = [...scopes]
          .filter(([id]) => ours(id))
          .map(([id, scope]) => {
            const statuses = [...versions.values()]
              .filter((v) => v.registrationId === id)
              .map((v) => v.status);
            return `${scope} (${statuses.join(', ') || 'no version'})`;
          });
        return `no service worker registration for ${origin} with an active worker (seen: ${seenNow.join(', ') || 'none'})`;
      }).finally(() => {
        // Not awaited: an in-flight `getRegistrations()` read (a navigation that never commits)
        // must not hold the verb past its timeout. The watch ignores what it reads from here.
        state.waiting = false;
      });
      await act(cdp, origin, registrationId);
    } finally {
      await cdp.detach();
    }
  }

  /** Runs `act` on the target, naming the target in any failure. */
  private async on<T>(target: Target, verb: string, act: (l: Locator) => Promise<T>): Promise<T> {
    try {
      const locator = await resolveTarget(this.current, target);
      return await act(locator);
    } catch (err) {
      const why = err instanceof Error ? err.message.split('\n')[0] : String(err);
      throw new Error(`${verb} ${describeTarget(target)}: ${why ?? ''}`, { cause: err });
    }
  }

  /** Lets the page's handlers and observers run after a verb (two animation frames). */
  private async settle(): Promise<void> {
    await this.current.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        }),
    );
  }

  async tap(target: Target, opts: VerbOptions = {}): Promise<void> {
    await this.on(target, 'tap', (l) => l.click({ timeout: opts.timeout ?? VERB_TIMEOUT_MS }));
    await this.settle();
  }

  async fill(target: Target, value: string, opts: VerbOptions = {}): Promise<void> {
    await this.on(target, 'fill', (l) =>
      l.fill(value, { timeout: opts.timeout ?? VERB_TIMEOUT_MS }),
    );
    await this.settle();
  }

  async select(target: Target, value: string, opts: VerbOptions = {}): Promise<void> {
    await this.on(target, 'select', (l) =>
      l.selectOption(value, { timeout: opts.timeout ?? VERB_TIMEOUT_MS }),
    );
    await this.settle();
  }

  async tab(): Promise<void> {
    await this.current.keyboard.press('Tab');
    await this.settle();
  }

  async back(): Promise<void> {
    await this.current.goBack();
    await this.settle();
  }

  async scrollTo(target: Target, opts: VerbOptions = {}): Promise<void> {
    await this.on(target, 'scroll-to', (l) =>
      l.scrollIntoViewIfNeeded({ timeout: opts.timeout ?? VERB_TIMEOUT_MS }),
    );
    await this.settle();
  }

  /** The target's centre in viewport coordinates, scrolled into view first. */
  private async centre(target: Target, verb: string, opts: VerbOptions): Promise<Point> {
    return this.on(target, verb, async (l) => {
      const timeout = opts.timeout ?? VERB_TIMEOUT_MS;
      await l.scrollIntoViewIfNeeded({ timeout });
      const box = await l.boundingBox({ timeout });
      if (box === null) throw new Error('it has no box on screen');
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
  }

  /** One touch: down at `path[0]`, through the rest, held `holdMs` at the end, then up. */
  private async touch(path: Point[], holdMs = 0): Promise<void> {
    const cdp = await this.context.newCDPSession(this.current);
    const at = (p: Point): { x: number; y: number; id: number } => ({
      x: Math.round(p.x),
      y: Math.round(p.y),
      id: 0,
    });
    try {
      const [first, ...rest] = path;
      if (first === undefined) return;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(first)] });
      for (const p of rest) {
        await this.current.waitForTimeout(MOVE_GAP_MS);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(p)] });
      }
      if (holdMs > 0) await this.current.waitForTimeout(holdMs);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await cdp.detach();
    }
    await this.settle();
  }

  async swipe(target: Target, direction: Direction, opts: VerbOptions = {}): Promise<void> {
    const from = await this.centre(target, 'swipe', opts);
    const dx = direction === 'left' ? -SWIPE_PX : direction === 'right' ? SWIPE_PX : 0;
    const dy = direction === 'up' ? -SWIPE_PX : direction === 'down' ? SWIPE_PX : 0;
    if (dx === 0 && dy === 0) throw new Error(`swipe: unknown direction ${direction}`);
    await this.touch(line(from, { x: from.x + dx, y: from.y + dy }));
  }

  async longPress(target: Target, opts: VerbOptions = {}): Promise<void> {
    const at = await this.centre(target, 'long-press', opts);
    await this.touch([at], LONG_PRESS_MS);
  }

  async drag(from: Target, to: Target, opts: VerbOptions = {}): Promise<void> {
    const start = await this.centre(from, 'drag', opts);
    const end = await this.centre(to, 'drag', opts);
    await this.touch(line(start, end));
  }

  async pullToRefresh(): Promise<void> {
    const width = await this.current.evaluate(() => window.innerWidth);
    const start = { x: width / 2, y: 16 };
    await this.touch(line(start, { x: start.x, y: start.y + PULL_PX }));
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

/** The points of a straight touch path from `a` to `b`, `a` first, in MOVES steps. */
function line(a: Point, b: Point): Point[] {
  const out: Point[] = [];
  for (let i = 0; i <= MOVES; i++) {
    out.push({ x: a.x + ((b.x - a.x) * i) / MOVES, y: a.y + ((b.y - a.y) * i) / MOVES });
  }
  return out;
}

/** Opens a session: a new context with one page at `path` (resolved against `baseURL`). */
export async function openSession(opts: OpenSessionOptions): Promise<Session> {
  const url = opts.path === undefined ? opts.baseURL : new URL(opts.path, opts.baseURL).href;
  return attachSession(await opts.browser.newContext(), url);
}

/**
 * A session over a context the caller made (e.g. a persistent one, where Background Sync is
 * enabled): a new page at `url`. Closing the session closes the context.
 */
export async function attachSession(context: BrowserContext, url: string): Promise<Session> {
  const page = await context.newPage();
  await page.goto(url);
  return new DriveSession(context, page);
}
