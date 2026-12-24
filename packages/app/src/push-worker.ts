/**
 * The service worker's push, pushsubscriptionchange and notificationclick handlers (plan v0.2
 * C22b; DESIGN-v25 §14.1; residue C22b-03, C22b-12, C22b-14), as functions over injected parts:
 * `sw.ts` wires them to the events, the unit tests run them with fakes. Nothing here touches the
 * DOM, and every handler resolves (a rejected push event fails it, and Chrome then shows its own
 * generic notification).
 */
import { decodePushMessage } from '@trip/core';
import type { PushFetch } from '@trip/core';
import {
  NOTIFICATIONS_KEY,
  base64UrlBytes,
  registerSubscription,
  sameSender,
  withinLimit,
} from './platform.js';
import type {
  DigestSchedule,
  DoorbellKv,
  JoinPush,
  PushManagerLike,
  PushSubscriptionLike,
} from './platform.js';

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
  /** The device's IANA zone now (the app's `deviceZone()` seam). */
  deviceZone(): string;
  /** One sealed-queue sync run (`sealed-sync.ts`); `replace: true` replaces the whole queue. */
  syncSealed(opts?: { replace?: boolean }): Promise<unknown>;
  /** Today's due reminders in the device zone, from local data: their count and titles. */
  digestToday(): Promise<{ count: number; titles: string[] }>;
}

/** How many titles a digest notification lists before "and N more". */
export const DIGEST_TITLES_SHOWN = 3;

/** The digest notification's text (C28 call 11): the count and the first titles, or nothing due. */
export function digestText(today: { count: number; titles: readonly string[] }): {
  title: string;
  body: string;
} {
  if (today.count <= 0) return { title: 'Today', body: 'Nothing due today' };
  const shown = today.titles.slice(0, DIGEST_TITLES_SHOWN);
  const more = today.count - shown.length;
  const lines = more > 0 ? [...shown, `and ${String(more)} more`] : shown;
  return {
    title: today.count === 1 ? '1 reminder today' : `${String(today.count)} reminders today`,
    body: lines.join('\n'),
  };
}

/**
 * How long a data-updated push waits for the bundle refresh before it shows "trip updated" anyway
 * (C22b round 1, COR-03: a refresh that never settles, say IndexedDB blocked, must not stop it).
 */
export const PUSH_REFRESH_LIMIT_MS = 10_000;

/**
 * Every push shows exactly one notification (DESIGN-v25 §14.1). A data-updated push refreshes the
 * bundle, tells the pages, then shows "trip updated" under a fixed tag (shown even when the refresh
 * failed). A sealed reminder shows its title under its `DueReminder.id` tag (C28 call 10); set for
 * another zone, it says so and the queue is replaced (call 9). A dummy shows a neutral
 * "Reminders refreshed" and resyncs (call 3). A digest shows today's items from local data (call
 * 11). Anything else shows the generic "trip" notification.
 */
export async function handlePush(data: string | null, deps: PushDeps): Promise<void> {
  const message = data === null || data === '' ? null : decodePushMessage(data);
  try {
    switch (message?.kind) {
      case 'data-updated':
        await withinLimit(deps.refreshBundle(), PUSH_REFRESH_LIMIT_MS);
        await deps.tellPages({ type: BUNDLE_UPDATED_MESSAGE }).catch(() => undefined);
        await deps.showNotification('trip updated', { tag: 'data-updated' });
        return;
      case 'sealed': {
        const zone = safeZone(deps);
        const moved = zone !== null && message.zone !== zone;
        const lines = [
          ...(message.body === undefined ? [] : [message.body]),
          ...(moved ? [movedLine(message.zone)] : []),
        ];
        await deps.showNotification(message.title, {
          tag: message.id,
          ...(lines.length > 0 ? { body: lines.join('\n') } : {}),
        });
        if (moved) await deps.syncSealed({ replace: true }).catch(() => undefined);
        return;
      }
      case 'dummy':
        await deps.showNotification('Reminders refreshed', { tag: 'reminders-refreshed' });
        await deps.syncSealed().catch(() => undefined);
        return;
      case 'digest': {
        const today = await readToday(deps);
        const text =
          today === null
            ? { title: 'Today', body: 'Open the app to see today’s reminders' }
            : digestText(today);
        await deps.showNotification(text.title, { tag: 'digest', body: text.body });
        return;
      }
      default:
        await deps.showNotification('trip', { body: 'Open the app', tag: 'trip-push' });
    }
  } catch {
    // Nothing left to do: the push event still completes.
  }
}

/** Today's items, or null when local data can't be read within the refresh limit. */
async function readToday(deps: PushDeps): Promise<{ count: number; titles: string[] } | null> {
  let today: { count: number; titles: string[] } | null = null;
  await withinLimit(
    deps.digestToday().then((t) => {
      today = t;
    }),
    PUSH_REFRESH_LIMIT_MS,
  );
  return today;
}

/**
 * The line on a sealed reminder set for another zone (C28 UX-05): the zone's city, not its IANA
 * id ("America/New_York" reads "New York time").
 */
export function movedLine(zone: string): string {
  const city = (zone.split('/').pop() ?? zone).replace(/_/g, ' ');
  return `Set for ${city} time, so it may be off. Open the app to update it.`;
}

/** The device zone, or null when it can't be read (then a sealed item is taken as in-zone). */
function safeZone(deps: PushDeps): string | null {
  try {
    return deps.deviceZone();
  } catch {
    return null;
  }
}

export interface SubscriptionChangeEvent {
  newSubscription?: PushSubscriptionLike | null;
  oldSubscription?: PushSubscriptionLike | null;
}

export interface SubscriptionChangeDeps {
  pushManager: Pick<PushManagerLike, 'subscribe'>;
  /** The deployment's config.json as read now (its `push.senderUrl` is the one sender to call). */
  config: () => Promise<{ push?: { senderUrl: string } }>;
  joinPush: () => Promise<JoinPush | null>;
  fetch: PushFetch;
  kv: DoorbellKv;
  /** What the POST's digest schedule is computed from (C28 call 11); none posts `[]`. */
  schedule?: DigestSchedule;
}

/**
 * The push service replaced (or dropped) the subscription: take the new one, or subscribe again
 * with the old one's key (else the join code's), and POST it to the sender with the join code's
 * token, storing the returned `sub` (DESIGN-v25 §14.1 "the app re-POSTs"). Nothing without a push
 * block, with notifications switched off, or unless config.json's sender is the join code's.
 */
export async function handleSubscriptionChange(
  event: SubscriptionChangeEvent,
  deps: SubscriptionChangeDeps,
): Promise<void> {
  try {
    const push = await deps.joinPush();
    if (push === null) return;
    if ((await deps.kv.get(NOTIFICATIONS_KEY)) !== true) return;
    // Only to the sender config.json names now: none once it drops push, and never another
    // allowlisted host a join code names (C22b-11; C22b round 1, SEC-01).
    if (!sameSender(await deps.config(), push)) return;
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
