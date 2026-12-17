/**
 * Platform seams (design:D212; residue C11-01, C22b-10): storage persistence, background work and
 * the Doorbell, each typed here with one implementation, so the shell never reaches a platform
 * API directly.
 */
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
  /** Unsubscribes in the browser and turns kv off; no sender call (C22b-23). */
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

/**
 * POSTs `sub` to the sender with the join code's token (through core's one client) and stores the
 * returned `sub` as kv `pushSub`. Shared by the page's Doorbell and the worker's
 * `pushsubscriptionchange`.
 */
export async function registerSubscription(
  parts: { fetch: PushFetch; kv: DoorbellKv },
  push: JoinPush,
  sub: PushSubscriptionLike,
): Promise<DoorbellStatus> {
  let json: unknown;
  try {
    json = sub.toJSON();
  } catch {
    return { state: 'error', reason: 'subscribe-failed' };
  }
  const res = await postSubscription(parts.fetch, push, json);
  if (!res.ok) return callError(res.kind);
  await parts.kv.set(PUSH_SUB_KEY, res.value.sub);
  return { state: 'on' };
}

/** The Web Push Doorbell over injected parts, so it is unit-testable (C22b-10). */
export function webPushDoorbell(parts: WebPushParts): Doorbell {
  type Ready = {
    push: JoinPush;
    pushManager: PushManagerLike;
    permission: NotificationPermissionLike;
  };
  /** Push configured and a push block stored, then the browser APIs present; else the status. */
  const gate = async (): Promise<Ready | DoorbellStatus> => {
    if (parts.config.push === undefined) return { state: 'unavailable' };
    const push = await parts.joinPush();
    if (push === null) return { state: 'unavailable' };
    const { pushManager, permission } = parts;
    if (pushManager === undefined || permission === undefined) return { state: 'unsupported' };
    return { push, pushManager, permission };
  };
  const isReady = (g: Ready | DoorbellStatus): g is Ready => 'push' in g;
  const switchedOn = async (): Promise<boolean> => (await parts.kv.get(NOTIFICATIONS_KEY)) === true;
  /** The held subscription, or a new one on the join code's key; null when subscribing failed. */
  const hold = async (r: Ready): Promise<PushSubscriptionLike | null> => {
    try {
      return (
        (await r.pushManager.getSubscription()) ??
        (await r.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlBytes(r.push.vapidPublicKey),
        }))
      );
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
      const held = await parts.pushManager?.getSubscription().catch(() => null);
      await held?.unsubscribe().catch(() => false);
      await parts.kv.set(NOTIFICATIONS_KEY, false);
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

/** The Notifications row's and the diagnostics' words for a status (C22b-15, C22b-24). */
export function doorbellStatusText(status: DoorbellStatus): string {
  switch (status.state) {
    case 'on':
      return 'On: this device gets a notification when the trip data changes';
    case 'off':
      return 'Off';
    case 'unavailable':
      return 'Not set up for this deployment';
    case 'unsupported':
      return 'Not supported in this browser';
    case 'denied':
      return 'Blocked in browser settings';
    case 'error':
      if (status.reason === 'unauthorized') {
        return 'Re-pair needed: the push server no longer knows this pairing';
      }
      if (status.reason === 'unreachable') {
        return "Couldn't reach the push server; it will try again on the next start";
      }
      if (status.reason === 'subscribe-failed') {
        return "The browser couldn't subscribe; it will try again on the next start";
      }
      return 'The push server refused the subscription; it will try again on the next start';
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
