/**
 * The service worker's push, pushsubscriptionchange and notificationclick handlers (plan v0.2
 * C22b; DESIGN-v25 §14.1; residue C22b-03, C22b-12, C22b-14), as functions over injected parts:
 * `sw.ts` wires them to the events, the unit tests run them with fakes. Nothing here touches the
 * DOM, and every handler resolves (a rejected push event fails it, and Chrome then shows its own
 * generic notification).
 */
import { decodePushMessage } from '@trip/core';
import type { PushFetch } from '@trip/core';
import { NOTIFICATIONS_KEY, base64UrlBytes, registerSubscription } from './platform.js';
import type { DoorbellKv, JoinPush, PushManagerLike, PushSubscriptionLike } from './platform.js';

/** What the worker posts to open pages after a data-updated push refreshed the bundle. */
export const BUNDLE_UPDATED_MESSAGE = 'trip:bundle-updated';

export interface NotificationOptionsLike {
  body?: string;
  tag?: string;
}

export interface PushDeps {
  /** The shared bundle refresh (`refresh.ts`). */
  refreshBundle(): Promise<unknown>;
  /** Posts `message` to every open page. */
  tellPages(message: { type: string }): Promise<void>;
  showNotification(title: string, options: NotificationOptionsLike): Promise<void>;
}

/**
 * Every push shows a notification (DESIGN-v25 §14.1). A data-updated push refreshes the bundle,
 * tells the pages, then shows "trip updated" under a fixed tag (shown even when the refresh
 * failed); any other payload shows the generic "trip" notification until C28 handles its kind.
 */
export async function handlePush(data: string | null, deps: PushDeps): Promise<void> {
  const message = data === null || data === '' ? null : decodePushMessage(data);
  try {
    if (message?.kind === 'data-updated') {
      await deps.refreshBundle().catch(() => undefined);
      await deps.tellPages({ type: BUNDLE_UPDATED_MESSAGE }).catch(() => undefined);
      await deps.showNotification('trip updated', { tag: 'data-updated' });
      return;
    }
    await deps.showNotification('trip', { body: 'Open the app', tag: 'trip-push' });
  } catch {
    // Nothing left to do: the push event still completes.
  }
}

export interface SubscriptionChangeEvent {
  newSubscription?: PushSubscriptionLike | null;
  oldSubscription?: PushSubscriptionLike | null;
}

export interface SubscriptionChangeDeps {
  pushManager: Pick<PushManagerLike, 'subscribe'>;
  joinPush: () => Promise<JoinPush | null>;
  fetch: PushFetch;
  kv: DoorbellKv;
}

/**
 * The push service replaced (or dropped) the subscription: take the new one, or subscribe again
 * with the old one's key (else the join code's), and POST it to the sender with the join code's
 * token, storing the returned `sub` (DESIGN-v25 §14.1 "the app re-POSTs"). Nothing without a push
 * block or with notifications switched off.
 */
export async function handleSubscriptionChange(
  event: SubscriptionChangeEvent,
  deps: SubscriptionChangeDeps,
): Promise<void> {
  try {
    const push = await deps.joinPush();
    if (push === null) return;
    if ((await deps.kv.get(NOTIFICATIONS_KEY)) !== true) return;
    const sub =
      event.newSubscription ??
      (await deps.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey:
          event.oldSubscription?.options?.applicationServerKey ??
          base64UrlBytes(push.vapidPublicKey),
      }));
    await registerSubscription(deps, push, sub);
  } catch {
    // The next start's resync tries again (C22b-16).
  }
}

interface WindowClientLike {
  focus(): Promise<unknown>;
}

export interface NotificationClickDeps {
  clients: {
    matchAll(opts: { type: 'window'; includeUncontrolled: boolean }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
  /** The worker's scope, the app's root. */
  scopeUrl: string;
}

/** A tapped notification focuses an open window of the app, else opens its root. */
export async function handleNotificationClick(deps: NotificationClickDeps): Promise<void> {
  try {
    const windows = await deps.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows[0];
    if (open !== undefined) await open.focus();
    else await deps.clients.openWindow(deps.scopeUrl);
  } catch {
    // Nothing to fall back to.
  }
}
