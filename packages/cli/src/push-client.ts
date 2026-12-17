/**
 * The CLI's calls to the push sender's operator routes (plan v0.2 C22b; DESIGN-v25 §14.1;
 * residue C22b-01, C22b-04, C22b-07): `trip push`'s "data updated" notify and `trip pair`'s
 * push sender token registration, both through core's one client, `callPushSender`, whose
 * result each returns unchanged. `fetch` is injected (`io.fetch`).
 */
import { callPushSender } from '@trip/core';
import type {
  PushCallFailureKind,
  PushCallResult,
  PushFetch,
  PushNotifyResponse,
} from '@trip/core';

/** `POST v1/notify {}` with the operator credential: `{sent, coalesced}`. */
export function notifySender(
  fetch: PushFetch,
  opts: { senderUrl: string; credential: string },
): Promise<PushCallResult<PushNotifyResponse>> {
  return callPushSender(fetch, {
    senderUrl: opts.senderUrl,
    credential: opts.credential,
    route: 'notify',
    body: {},
  });
}

/**
 * `POST v1/tokens {token}` with the operator credential, in slot `default` (C22b-07, C22b-09):
 * registers `token`, rotating out the slot's old one and its subscriptions (C22a-05).
 */
export function registerPushToken(
  fetch: PushFetch,
  opts: { senderUrl: string; credential: string; token: string },
): Promise<PushCallResult<null>> {
  return callPushSender(fetch, {
    senderUrl: opts.senderUrl,
    credential: opts.credential,
    route: 'tokens',
    body: { token: opts.token },
  });
}

/** Why a push sender call failed, in words that carry no credential, token or URL. */
export function pushFailureText(res: { kind: PushCallFailureKind; status?: number }): string {
  switch (res.kind) {
    case 'unauthorized':
      return 'the push sender refused the operator credential (401); check push-operator.json against the sender';
    case 'unreachable':
      return "the push sender can't be reached";
    case 'bad-reply':
      return `the push sender's reply (${String(res.status)}) was not understood`;
    default:
      return res.status === undefined
        ? 'the request to the push sender was refused before it was sent'
        : `the push sender refused the request (${String(res.status)})`;
  }
}
