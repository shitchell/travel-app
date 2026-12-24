/**
 * Platform seams (design:D212; residue C11-01, C22b-10): storage persistence, background work and
 * the Doorbell, each typed here with one implementation, so the shell never reaches a platform
 * API directly.
 */
import { digestInstants } from '@trip/core';
import type { PushCallFailureKind, PushFetch } from '@trip/core';
import { postSubscription } from './push-client.js';

export interface StoragePlatform {
  /** `navigator.storage.persist()`; false where the API is absent. */
  persist(): Promise<boolean>;
}

export interface BackgroundWork {
  /**
   * Registers a one-off Background Sync for `tag`: `'registered'`, or `'unsupported'` where
   * `SyncManager` or an active service worker is absent, or `register` throws (the caller then
   * flushes at once when online, else on the next `online`).
   */
  requestSync(tag: string): Promise<'registered' | 'unsupported'>;
}

/** How long `requestSync` waits for an active service worker registration. */
const READY_TIMEOUT_MS = 3000;

interface SyncRegistration {
  sync?: { register(tag: string): Promise<void> };
}

export const storage: StoragePlatform = {
  async persist(): Promise<boolean> {
    const s = (navigator as Partial<Navigator>).storage;
    if (s === undefined || typeof s.persist !== 'function') return false;
    return s.persist();
  },
};

export const background: BackgroundWork = {
  async requestSync(tag: string): Promise<'registered' | 'unsupported'> {
    const container = (navigator as Partial<Navigator>).serviceWorker;
    if (container === undefined || !('SyncManager' in globalThis)) return 'unsupported';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
      }, READY_TIMEOUT_MS);
    });
    try {
      const reg = (await Promise.race([container.ready, timeout])) as SyncRegistration | undefined;
      if (reg?.sync === undefined) return 'unsupported';
      await reg.sync.register(tag);
      return 'registered';
    } catch {
      return 'unsupported';
    } finally {
      clearTimeout(timer);
    }
  },
};

// ---------- the Doorbell (DESIGN-v25 §12.3 (3), §14.1; residue C22b-10, C22b-11, C22b-16, C22b-23, C22b-24) ----------

/** What the Doorbell says about this device's notifications. */
export type DoorbellState = 'unavailable' | 'unsupported' | 'denied' | 'off' | 'on' | 'error';
/** Why a Doorbell call ended in `error` (C22b-24). */
export type DoorbellReason = 'unauthorized' | 'unreachable' | 'refused' | 'subscribe-failed';
/** A Doorbell state, with its reason only when the state is `error`. */
export interface DoorbellStatus {
  state: DoorbellState;
  reason?: DoorbellReason;
}

/**
 * The notification seam (design:D212): feature code reaches push only through it. Web Push is the
 * one implementation (`webPushDoorbell`); ntfy is the drop-in alternative DESIGN names.
 */
export interface Doorbell {
  /** Reads the state: never asks permission, subscribes or calls the sender. */
  state(): Promise<DoorbellStatus>;
  /** From a user gesture: asks permission, subscribes, registers with the sender, turns kv on. */
  enable(): Promise<DoorbellStatus>;
  /**
   * Unsubscribes in the browser and turns kv off; no sender call of its own (C22b-23), only the
   * part's best-effort `beforeDisable` (the sealed queue cleared, review PS3).
   */
  disable(): Promise<void>;
  /** On start and after a join code is stored: holds a subscription only when all is set (C22b-11). */
  resync(): Promise<DoorbellStatus>;
}

/** The browser's `PushSubscription`, as far as the Doorbell uses it. */
export interface PushSubscriptionLike {
  endpoint: string;
  options?: { applicationServerKey: ArrayBuffer | null };
  toJSON(): unknown;
  unsubscribe(): Promise<boolean>;
}
export interface PushSubscribeOptions {
  userVisibleOnly: boolean;
  applicationServerKey: string | ArrayBuffer | ArrayBufferView;
}
/** The browser's `PushManager`, as far as the Doorbell uses it. */
export interface PushManagerLike {
  getSubscription(): Promise<PushSubscriptionLike | null>;
  subscribe(opts: PushSubscribeOptions): Promise<PushSubscriptionLike>;
}
export type NotificationPermissionState = 'default' | 'granted' | 'denied';
/** The Notification API's permission, as far as the Doorbell uses it. */
export interface NotificationPermissionLike {
  state(): NotificationPermissionState;
  request(): Promise<NotificationPermissionState>;
}
/** The stored join code's push block (DESIGN §12.4). */
export interface JoinPush {
  senderUrl: string;
  vapidPublicKey: string;
  token: string;
}
/** The kv store the Doorbell keeps `notifications` and `pushSub` in (IndexedDB `kv`). */
export interface DoorbellKv {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}
export interface WebPushParts {
  /** Absent where the browser has no Push API (or no service worker registration). */
  pushManager?: PushManagerLike | undefined;
  /** Absent where the browser has no Notification API. */
  permission?: NotificationPermissionLike | undefined;
  config: { push?: { senderUrl: string; vapidPublicKey?: string } };
  joinPush: () => Promise<JoinPush | null>;
  fetch: PushFetch;
  kv: DoorbellKv;
  /** What each POST's digest schedule is computed from (C28 call 11); none posts `[]`. */
  schedule?: DigestSchedule | undefined;
  /**
   * Run by `disable()` while the subscription is still held, before it is unsubscribed (review
   * PS3: the sealed queue and digest emptied at the sender). Best effort: a failure, or no answer
   * within `DOORBELL_WAIT_LIMIT_MS`, doesn't stop the disable.
   */
  beforeDisable?: (() => Promise<unknown>) | undefined;
}

/** The kv keys: the device-local switch (C22b-15) and the sender's id for the subscription. */
export const NOTIFICATIONS_KEY = 'notifications';
export const PUSH_SUB_KEY = 'pushSub';

/** A base64url string's bytes (the `applicationServerKey` form `subscribe` takes). */
export function base64UrlBytes(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** `{state: 'error', reason}` for a failed sender call. */
function callError(kind: PushCallFailureKind): DoorbellStatus {
  const reason: DoorbellReason =
    kind === 'unauthorized' ? 'unauthorized' : kind === 'unreachable' ? 'unreachable' : 'refused';
  return { state: 'error', reason };
}

/** What the digest schedule is computed from (chunk 49 call 11). */
export interface DigestSchedule {
  nowMs(): number;
  deviceZone(): string;
  settings(): Promise<Readonly<Record<string, unknown>>>;
}

/**
 * POSTs `sub` to the sender with the join code's token (through core's one client) and stores the
 * returned `sub` as kv `pushSub`. Shared by the page's Doorbell and the worker's
 * `pushsubscriptionchange`. With `schedule`, the POST carries the digest instants
 * (`digestInstants`, `[]` with the digest layer off; chunk 49 call 11); without it `[]`.
 */
export async function registerSubscription(
  parts: { fetch: PushFetch; kv: DoorbellKv; schedule?: DigestSchedule | undefined },
  push: JoinPush,
  sub: PushSubscriptionLike,
): Promise<DoorbellStatus> {
  let json: unknown;
  try {
    json = sub.toJSON();
  } catch {
    return { state: 'error', reason: 'subscribe-failed' };
  }
  let digest: string[] = [];
  if (parts.schedule !== undefined) {
    const { schedule } = parts;
    digest = digestInstants({
      nowMs: schedule.nowMs(),
      deviceZone: schedule.deviceZone(),
      settings: await schedule.settings(),
    });
  }
  const res = await postSubscription(parts.fetch, push, json, digest);
  if (!res.ok) return callError(res.kind);
  await parts.kv.set(PUSH_SUB_KEY, res.value.sub);
  return { state: 'on' };
}

/** A URL's origin, or null when it doesn't parse. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Whether the join code's push block names the sender the deployment's config.json does (by
 * origin): a join code can only send the device's subscription to that one sender, not to any
 * other allowlisted host (C22b round 1, SEC-01). False when config.json has no push.
 */
export function sameSender(
  config: { push?: { senderUrl: string } },
  push: Pick<JoinPush, 'senderUrl'>,
): boolean {
  if (config.push === undefined) return false;
  const configured = originOf(config.push.senderUrl);
  return configured !== null && configured === originOf(push.senderUrl);
}

/** Whether `sub` is bound to a key other than `key` (false when the browser doesn't say). */
function onOtherKey(sub: PushSubscriptionLike, key: Uint8Array): boolean {
  const held = sub.options?.applicationServerKey;
  if (held === undefined || held === null) return false;
  const bytes = new Uint8Array(held);
  return bytes.length !== key.length || bytes.some((b, i) => b !== key[i]);
}

/**
 * From the "Turn on" tap, before any await (IndexedDB, the worker registration, config.json): asks
 * for notification permission while the user gesture still counts (Safari and Firefox drop it
 * across awaits). Asks only while the answer is still 'default'; never rejects.
 */
export function askInGesture(
  permission: NotificationPermissionLike | undefined,
): Promise<NotificationPermissionState | undefined> {
  if (permission?.state() !== 'default') return Promise.resolve(permission?.state());
  try {
    return permission.request().catch(() => undefined);
  } catch {
    return Promise.resolve(undefined);
  }
}

/** The Web Push Doorbell over injected parts, so it is unit-testable (C22b-10). */
export function webPushDoorbell(parts: WebPushParts): Doorbell {
  type Ready = {
    push: JoinPush;
    pushManager: PushManagerLike;
    permission: NotificationPermissionLike;
  };
  /**
   * Push configured and a push block stored naming the configured sender, then the browser APIs
   * present; else the status.
   */
  const gate = async (): Promise<Ready | DoorbellStatus> => {
    if (parts.config.push === undefined) return { state: 'unavailable' };
    const push = await parts.joinPush();
    if (push === null || !sameSender(parts.config, push)) return { state: 'unavailable' };
    const { pushManager, permission } = parts;
    if (pushManager === undefined || permission === undefined) return { state: 'unsupported' };
    return { push, pushManager, permission };
  };
  const isReady = (g: Ready | DoorbellStatus): g is Ready => 'push' in g;
  const switchedOn = async (): Promise<boolean> => (await parts.kv.get(NOTIFICATIONS_KEY)) === true;
  /**
   * The held subscription when it is on the join code's key, else a new one on that key (one held
   * on another key, say after a VAPID key change and a re-pair, is unsubscribed first: the push
   * service would refuse the sender's sends to it); null when subscribing failed.
   */
  const hold = async (r: Ready): Promise<PushSubscriptionLike | null> => {
    try {
      const key = base64UrlBytes(r.push.vapidPublicKey);
      const held = await r.pushManager.getSubscription();
      if (held !== null) {
        if (!onOtherKey(held, key)) return held;
        await held.unsubscribe();
      }
      return await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch {
      return null;
    }
  };
  const holdAndRegister = async (r: Ready): Promise<DoorbellStatus> => {
    const sub = await hold(r);
    if (sub === null) return { state: 'error', reason: 'subscribe-failed' };
    return registerSubscription(parts, r.push, sub);
  };
  return {
    async state() {
      const g = await gate();
      if (!isReady(g)) return g;
      if (g.permission.state() === 'denied') return { state: 'denied' };
      if (!(await switchedOn()) || g.permission.state() !== 'granted') return { state: 'off' };
      const held = await g.pushManager.getSubscription().catch(() => null);
      return { state: held === null ? 'off' : 'on' };
    },
    async enable() {
      const g = await gate();
      if (!isReady(g)) return g;
      let answer = g.permission.state();
      if (answer !== 'granted') answer = await g.permission.request();
      if (answer === 'denied') return { state: 'denied' };
      if (answer !== 'granted') return { state: 'off' };
      // On before the subscribe: a failure below is retried by the next start (C22b-16).
      await parts.kv.set(NOTIFICATIONS_KEY, true);
      return holdAndRegister(g);
    },
    async disable() {
      // Off first: a sealed sync queued behind the clear reads it inside the lock and sends
      // nothing, though the subscription is still held (review R2-PS3a).
      await parts.kv.set(NOTIFICATIONS_KEY, false);
      const held = await parts.pushManager?.getSubscription().catch(() => null);
      if (held !== null && held !== undefined && parts.beforeDisable !== undefined) {
        const clear = parts.beforeDisable;
        await withinLimit(
          Promise.resolve().then(() => clear()),
          DOORBELL_WAIT_LIMIT_MS,
        );
      }
      await held?.unsubscribe().catch(() => false);
    },
    async resync() {
      const g = await gate();
      if (!isReady(g)) return g;
      const permission = g.permission.state();
      if (permission === 'denied') return { state: 'denied' };
      if (!(await switchedOn()) || permission !== 'granted') return { state: 'off' };
      return holdAndRegister(g);
    },
  };
}

/**
 * The page's Doorbell calls, in order (C22b round 1, COR-01): each call takes the next sequence
 * number and only the latest call's result is kept, so a slow start-up resync can't overwrite a
 * later "Turn on"; `status()` waits for a resync in flight (one after a re-pair re-POSTs under the
 * new token) before it answers.
 */
export interface DoorbellCalls {
  /**
   * The latest call's status once any resync in flight settles (waiting at most
   * `DOORBELL_WAIT_LIMIT_MS`), else the Doorbell's `state()`.
   */
  status(): Promise<DoorbellStatus>;
  /** Settles when the resync in flight does, or after `DOORBELL_WAIT_LIMIT_MS`; never rejects. */
  settled(): Promise<void>;
  /** `resync()`; never rejects (undefined when building or calling the Doorbell threw). */
  resync(): Promise<DoorbellStatus | undefined>;
  enable(): Promise<DoorbellStatus>;
  /** `disable()`, then the Doorbell's `state()`. */
  disable(): Promise<DoorbellStatus>;
  /** Drops the kept status and any older call's result (a new join code was stored). */
  forget(): void;
}

/**
 * How long the page waits for a resync in flight before it answers without it (C22b round 2,
 * COR-01): the resync's POST to the push server has no time limit of its own, and a stalled server
 * must not hide the Notifications group or hold back the "joined" confirmation.
 */
export const DOORBELL_WAIT_LIMIT_MS = 10_000;

/** Settles when `work` does (true) or after `ms` (false), whichever comes first; never rejects. */
export async function withinLimit(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, ms);
  });
  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      limit,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** `DoorbellCalls` over `make`, which builds the Doorbell for each call. */
export function doorbellCalls(make: () => Promise<Doorbell>): DoorbellCalls {
  let seq = 0;
  let kept: DoorbellStatus | undefined;
  let resyncing: Promise<unknown> = Promise.resolve();
  /** Keeps `status` when call `mine` is still the latest; answers it either way. */
  const settle = (mine: number, status: DoorbellStatus): DoorbellStatus => {
    if (mine === seq) kept = status;
    return status;
  };
  return {
    async status() {
      const mine = seq;
      const done = await withinLimit(resyncing, DOORBELL_WAIT_LIMIT_MS);
      // Past the limit the stalled resync's status is not the latest: answer `state()` now.
      if (!done && mine === seq) return (await make()).state();
      return kept ?? (await (await make()).state());
    },
    async settled() {
      await withinLimit(resyncing, DOORBELL_WAIT_LIMIT_MS);
    },
    resync() {
      const mine = ++seq;
      const run = (async (): Promise<DoorbellStatus | undefined> => {
        try {
          return settle(mine, await (await make()).resync());
        } catch {
          if (mine === seq) kept = undefined;
          return undefined;
        }
      })();
      resyncing = run;
      return run;
    },
    async enable() {
      const mine = ++seq;
      return settle(mine, await (await make()).enable());
    },
    async disable() {
      const mine = ++seq;
      const bell = await make();
      await bell.disable();
      return settle(mine, await bell.state());
    },
    forget() {
      seq += 1;
      kept = undefined;
    },
  };
}

/** The Notifications row's and the diagnostics' words for a status (C22b-15, C22b-24). */
export function doorbellStatusText(status: DoorbellStatus): string {
  switch (status.state) {
    case 'on':
      return 'On: this device gets a notification when the trip data changes';
    case 'off':
      return 'Off: turn on to get a notification on this device when the trip data changes';
    case 'unavailable':
      return "Notifications aren't set up for this trip";
    case 'unsupported':
      return 'Not supported in this browser';
    case 'denied':
      return 'Blocked in browser settings: allow notifications for this site there, then tap Turn on';
    case 'error':
      if (status.reason === 'unauthorized') {
        return 'Re-pair needed: the push server no longer knows this pairing. Paste a new join code from whoever set up the trip.';
      }
      if (status.reason === 'unreachable') {
        return "Couldn't reach the push server; it will try again next time the app opens";
      }
      if (status.reason === 'subscribe-failed') {
        return "The browser couldn't subscribe; it will try again next time the app opens";
      }
      return 'The push server refused the subscription; it will try again next time the app opens';
  }
}

/**
 * The page's push manager: the active service worker registration's, within the same wait as
 * `requestSync`; undefined where there is no Push API or no registration.
 */
export async function pagePushManager(): Promise<PushManagerLike | undefined> {
  const container = (navigator as Partial<Navigator>).serviceWorker;
  if (container === undefined || !('PushManager' in globalThis)) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, READY_TIMEOUT_MS);
  });
  try {
    const reg = (await Promise.race([container.ready, timeout])) as
      { pushManager?: PushManagerLike } | undefined;
    return reg?.pushManager;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The page's Notification permission, or undefined where the Notification API is absent. */
export function pagePermission(): NotificationPermissionLike | undefined {
  if (!('Notification' in globalThis)) return undefined;
  return {
    state: () => Notification.permission,
    request: () => Notification.requestPermission(),
  };
}

// ---------- location (chunk 45 S4; DESIGN §16.1, §16.4; design:D212) ----------

/** What the browser says about reading this device's location. */
export type LocationPermission = 'granted' | 'prompt' | 'denied' | 'unsupported';

/** One position reading, as the provider reports it (the service stamps it with the app's clock). */
export interface LocationReading {
  lat: number;
  lon: number;
  /** The reported accuracy radius, in meters. */
  acc_m: number;
}

/**
 * The location seam (design:D212): the Location Service reaches the device's position only
 * through it. The browser's Geolocation API is the one implementation (`browserLocation` in
 * `location.ts`); a native one would add background reads (§16.4).
 */
export interface LocationProvider {
  /** Starts a watch; each reading goes to `onFix`, each failure to `onError`. */
  watch(
    onFix: (reading: LocationReading) => void,
    onError: (error: unknown) => void,
    opts: { highAccuracy: boolean },
  ): number;
  stop(handle: number): void;
  /** Reads the permission; never asks. */
  permissionState(): Promise<LocationPermission>;
  /**
   * From a user tap: one position read, which makes the browser ask where it hasn't yet; the
   * permission after it. Its first call happens before any await, inside the tap's gesture.
   */
  request(): Promise<LocationPermission>;
  /** Calls `listener` when the browser reports a permission change (where it reports them). */
  onPermissionChange(listener: () => void): void;
}

// ---------- the install prompt (chunk 46 S2 step 5; BUILD §5.4; design:D212) ----------

/** The browser's offer to install the app, held so the app can make it later from a tap. */
export interface InstallPrompt {
  /** True with a captured `beforeinstallprompt` and the page not already standalone. */
  available(): boolean;
  /** Shows the browser's install dialog; the user's answer. */
  prompt(): Promise<'accepted' | 'dismissed'>;
  /** Calls `cb` when `available()` may have changed. */
  onChange(cb: () => void): void;
}

interface BeforeInstallPromptLike {
  preventDefault?(): void;
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** The one browser implementation: captures `beforeinstallprompt` on `win`. */
export function browserInstallPrompt(win: Window): InstallPrompt {
  let saved: BeforeInstallPromptLike | undefined;
  const listeners: (() => void)[] = [];
  const changed = (): void => {
    for (const cb of listeners) cb();
  };
  const standalone = (): boolean => {
    try {
      return win.matchMedia('(display-mode: standalone)').matches;
    } catch {
      return false;
    }
  };
  win.addEventListener('beforeinstallprompt', (event: Event) => {
    const e = event as unknown as BeforeInstallPromptLike;
    e.preventDefault?.();
    saved = e;
    changed();
  });
  win.addEventListener('appinstalled', () => {
    saved = undefined;
    changed();
  });
  return {
    available: () => saved !== undefined && !standalone(),
    async prompt() {
      const e = saved;
      if (e === undefined) return 'dismissed';
      // The event can be prompted once; a new one arrives if the browser offers again.
      saved = undefined;
      await e.prompt();
      const { outcome } = await e.userChoice;
      changed();
      return outcome;
    },
    onChange(cb) {
      listeners.push(cb);
    },
  };
}
