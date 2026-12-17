/**
 * The app's call to the push sender (plan v0.2 C22b; DESIGN-v25 §14.1; residue C22b-01, C22b-10,
 * C22b-14): `POST v1/subscribe {subscription, digest}` with the join code's push sender token,
 * through core's one client, `callPushSender`, whose result it returns unchanged. Pure: `fetch` is
 * injected, no DOM and no `node:`, so the page, the service worker and the CLI-tier contract test
 * (`packages/cli/src/push-contract.cli.test.ts`) all run it.
 */
import { callPushSender } from '@trip/core';
import type { PushCallResult, PushFetch, PushSubscribeResponse } from '@trip/core';

/**
 * Stores or replaces this device's subscription (`PushSubscription.toJSON()`, its
 * `expirationTime` admitted and dropped by the decoder) and its digest instants; resolves the
 * sender's `{sub}`.
 */
export function postSubscription(
  fetch: PushFetch,
  opts: { senderUrl: string; token: string },
  subscription: unknown,
  digest: readonly string[] = [],
): Promise<PushCallResult<PushSubscribeResponse>> {
  return callPushSender(fetch, {
    senderUrl: opts.senderUrl,
    credential: opts.token,
    route: 'subscribe',
    body: { subscription, digest: [...digest] },
  });
}
