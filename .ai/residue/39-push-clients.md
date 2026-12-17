# Residue: chunk 39-push-clients (plan item C22b, the sender's clients)

The spec gate's calls (L0, doing the supervisor role under build:D19). The spec, with the design
text and the code it builds on, is `.ai/reports/39-push-clients-spec.md` in the main checkout
(untracked); its section 4 lists the 22 open choices these settle, numbered the same. Each is
**L0's call** (Claude's reasoning, given per row); none changes a guiding element or a requirement
the owner stated.

## C22b-01 · One client in `core`

- **Call:** `packages/core/src/push-sender.ts` (pure) gains `pushRouteUrl(senderUrl, name, params)`
  and `callPushSender(fetch, {senderUrl, credential, route, params?, body?})`, returning
  `{ok: true, value}` or `{ok: false, kind: 'unauthorized' | 'refused' | 'unreachable' |
'bad-reply', status?}`. It checks the body with the route's request decoder, sets
  `Authorization: Bearer` and `content-type: application/json`, and decodes the reply with the
  route's response decoder. The CLI and the app call the sender only through it.
- **Why:** R7-08 asks for one definition; one request builder is what makes the contract tests
  mean the same thing for both clients.

## C22b-02 · Joining `senderUrl` and a route path

- **Call:** `new URL(path, base)` with `base` = `senderUrl` plus a trailing `/` when it has none.
  The sender strips no base path, so a `senderUrl` carrying a path works only behind a proxy that
  strips it; the report notes this for U1.
- **Why:** matches C22a's server without changing it.

## C22b-03 · Push message kinds in `core`

- **Call:** `push-sender.ts` exports `PushMessage` (`{kind: 'data-updated'} | {kind: 'digest'}`),
  `encodePushMessage` and a strict `decodePushMessage(text) → PushMessage | null`; the sender's
  server uses the encoder, the service worker the decoder. C28 adds the sealed kind there.
- **Why:** the worker and the sender then share one shape, the same reason as C22b-01.

## C22b-04 · When `trip push` notifies

- **Call:** after every successful publish, with no "changed?" check (the sender coalesces,
  C22a-06). `senderUrl` from `config.json`'s `push.senderUrl`, the credential from
  `push-operator.json`. Output gains `notify: {sent, coalesced}`; the text form one line.
- **Why:** the deployment's config, not a pairing, names the sender.

## C22b-05 · `trip push` without `push` configured

- **Call:** no notify; `notify: null`; exit 0; no extra text.
- **Why:** push is opt-in (DESIGN §10.2); a relay-only deployment is valid.

## C22b-06 · `trip push` when the notify fails

- **Call:** with `push.senderUrl` set, a missing or unreadable `push-operator.json`
  (`push-operator`), an unreachable sender or a refusal (`notify-error`) exits 1, the message
  naming the cause (never a credential) and saying the bundle **was** published; `--json` prints
  `{error, published: {version, …}}`.
- **Why (L0, confirming the spec's flag):** a configured but broken notify is a fault the operator
  must see now, not at U1; a silent skip would leave devices unpinged with no sign. Re-running
  `trip push` is safe: the bundle handler is idempotent by version, and the sender coalesces.

## C22b-07 · `trip pair`: register first, write after

- **Call:** when `config.json` has `push.senderUrl` and `push.vapidPublicKey`: mint 32 random bytes
  (base64url), `POST v1/tokens {token}` (slot `default`) with the operator credential, and only on
  success add `push: {senderUrl, vapidPublicKey, token}`, check hosts, write `pairing.json` and
  print. Any failure exits 1 (`push-operator` / `push-register`) and writes nothing.
  `senderUrl` without `vapidPublicKey` is refused (`push-config`). No `push`: as today.
- **Why:** a code whose token the sender doesn't know gives a device that can't subscribe; failing
  before the write keeps the previous pairing working.

## C22b-08 · Where the CLI keeps the push sender token

- **Call:** only inside `pairing.json`'s join code (0600); no new file. `trip pair --json` stays
  `{v, joinCode}`.
- **Why:** the CLI never needs the token after registering it; no new secret file.

## C22b-09 · Re-pair rotates

- **Call:** every bare `trip pair` mints and registers a new token in slot `default`. CLI e2e: pair,
  token A subscribes, pair again: A on `v1/subscribe` is 401 and A's subscription is gone from the
  store; B subscribes.
- **Why:** the plan's acceptance, on C22a-05's slot rotation.

## C22b-10 · The `Doorbell` seam

- **Call:** in `platform.ts`, `interface Doorbell { state(); enable(); disable(); resync() }`, each
  resolving a `DoorbellState` (`'unavailable' | 'unsupported' | 'denied' | 'off' | 'on' |
'error'`; `disable` resolves void), with one Web Push implementation built from injected parts
  (push manager, permission, the join code's push block, `fetch`, kv) so it is unit-testable.
  `enable` (from a user gesture) asks permission, subscribes with `userVisibleOnly: true` and the
  join code's `vapidPublicKey`, POSTs `subscription.toJSON()` with `digest: []` through C22b-01,
  stores the returned `sub` and kv `notifications: true`.
- **Why:** D212 and DESIGN §12.6: platform features only through a seam; C22c, C25b and C28 call it.

## C22b-11 · When the app holds a subscription

- **Call:** `resync()` on every start (after first render, beside `live.start()`) and after a join
  code is stored. It subscribes (or reuses `getSubscription()`) and POSTs only when the runtime
  config has `push.senderUrl`, the stored join code has a push block, kv `notifications` is true
  and permission is `granted`; otherwise it holds none. `RuntimeConfig` gains `push?: {senderUrl,
vapidPublicKey?}`.
- **Why:** subscribe is "stores or replaces", so the re-POST is idempotent, and it heals a token a
  re-pair rotated.

## C22b-12 · The service worker's push handler

- **Call:** `push` → `event.waitUntil(...)`, decoding with C22b-03. `data-updated`: run the shared
  bundle refresh (C22b-13), tell open pages (`trip:bundle-updated`), then
  `showNotification('trip updated', {tag: 'data-updated'})`, shown even if the fetch failed.
  Anything else (no data, undecodable, `digest`, unknown): `showNotification('trip', {body: 'Open
the app', tag: 'trip-push'})` until C28 handles digest and sealed. The handler never rejects.
- **Why:** DESIGN §14.1, "every push" shows a notification; a fixed tag keeps repeated pings to one.

## C22b-13 · The worker's bundle fetch

- **Call:** move `refreshBundle` out of `app.ts` into a module both import, behaviour unchanged.
  The implementer checks that nothing DOM-only reaches `sw.ts` through its imports (the worker
  build and a worker-scope test show it).
- **Why:** one code path, as the outbox flush already is.

## C22b-14 · `pushsubscriptionchange` and `notificationclick`

- **Call:** the worker takes `event.newSubscription`, or subscribes again with the old options' key
  (else the join code's), POSTs it through C22b-01 with the join code's token read from IndexedDB,
  and stores the `sub`. `notificationclick` focuses an open window or opens the scope root.
- **Why:** DESIGN §14.1, "the app re-POSTs"; the worker has no page to hand it to.

## C22b-15 · The notifications switch and where it shows

- **Call:** a device-local kv `notifications` (boolean), not a synced setting. On the pairing
  screen, when the stored join code has a push block, a "Notifications" row with "Turn on" /
  "Turn off" and a status line (on / blocked in browser settings / not supported / couldn't reach
  the push server / re-pair needed); the diagnostics page gains a "Push" row (state and a shortened
  `sub`, never the token or the endpoint). C23a later points its settings toggle at the same
  Doorbell.
- **Why (L0, confirming the spec's flag):** C22c and C25b need a control before C23a's settings
  pages exist; the pairing screen is where the push block arrives. A synced setting would turn on
  a device that never granted permission.

## C22b-16 · Subscribe failures

- **Call:** permission denied → `denied`; `subscribe()` rejecting or the POST failing → `error`,
  shown on the row and in diagnostics, 401 worded as "re-pair". The app keeps working; the next
  start retries; no retry loop.
- **Why:** the same posture as a refused PAT.

## C22b-17 · Face C's sender and subscription

- **Call:** a real local sender (`startSender`, test mode, origin = the app server's), a per-config
  build whose `config.json` has `push: {senderUrl, vapidPublicKey}` (a `buildPushApp` beside
  `buildRelayApp`), a join code with a push block whose token the test registers. The page's
  `PushManager.prototype.subscribe` / `getSubscription` are replaced by an init script with one
  returning a subscription on the recording fake's endpoint and a real generated P-256 `p256dh`
  and 16-byte `auth`, so nothing reaches a push service. Assert the sender's store holds it, then
  `firePush('{"kind":"data-updated"}')`, a bundle request in `requests()`, and `notifications()`
  showing `trip updated` with tag `data-updated`.
- **Why:** R7P-03's recording fake, hermetic and offline; `firePush` delivers plaintext.

## C22b-18 · Face C for `pushsubscriptionchange`

- **Call:** unit-test the handler with fakes; in face C, dispatch a synthetic event in the worker
  through Playwright (`context.serviceWorkers()[0].evaluate`) with the worker's `subscribe` stubbed
  there, and assert a second subscription in the sender's store.
- **Why:** CDP has no verb for it; this runs the real handler.

## C22b-19 · The cross-credential matrix

- **Call:** one case per entry of `PUSH_SENDER_ROUTES` (test mode on, so the test clock route is
  included), each presenting the **other** kind's valid credential, real params and a valid body,
  expecting 401 with `WWW-Authenticate: Bearer`; requests built with `pushRouteUrl`. A guard
  asserts the case count equals the table's length.
- **Why:** the plan's "one case per route"; a route added later gets its case with no edit.

## C22b-20 · Contract tests from both clients

- **Call:** one cli-tier file runs one table of `{route, credential, body, expected}` against
  `startSender` through the CLI's call sites and through the app's push client module (pure,
  `fetch` injected, imported by relative path).
- **Why:** R7-08's detection, its client half.

## C22b-21 · CLI e2e shape

- **Call:** in-process `startSender` as C22a's tests; `trip push` / `trip pair` through `cli.run`
  with the real `fetch`; a temp config dir with `config.json` (relay and push),
  `relay-credentials.json` and `push-operator.json`; a fresh VAPID pair. `trip push` → exactly one
  `data-updated` line in the delivery log. `pair.cli.test.ts`'s "never carries a push block" test
  is replaced by its opposite.
- **Why:** the same code as the spawned binary; C22a proved the spawned path.

## C22b-22 · Output hygiene

- **Call:** no CLI output, error, or app text and diagnostics carries the push sender token, the
  operator credential or a full endpoint URL (the token rides only inside `joinCode`, as the key
  does). Tests search the outputs for both secrets.
- **Why:** DESIGN §11.4; C22a-11.

## C22b-23 · Turning notifications off (the spec's "no unsubscribe route" finding)

- **Call:** `disable()` calls `subscription.unsubscribe()` in the browser and sets kv
  `notifications: false`; no sender route is added. The push service then answers the sender's next
  send to that endpoint with 404/410, and C22a-08 drops the subscription; a re-pair also drops it
  (C22a-05).
- **Why:** removal happens without a new route, and the sender holds no data; adding an
  unsubscribe route is a C22a change better made with C28's queue work if it is wanted.

## C22b-24 · The Doorbell's status carries a reason

- **Call:** the `Doorbell` methods resolve a `DoorbellStatus` =
  `{state: DoorbellState, reason?: 'unauthorized' | 'unreachable' | 'refused' | 'subscribe-failed'}`
  (`reason` only with `state: 'error'`), and a pure `doorbellStatusText(status)` gives the row's
  and diagnostics' wording ("re-pair needed" for `unauthorized`). Two test-first details are also taken as calls:
  `callPushSender` returns `value: null` for a 204 route, and returns `ok: false` without calling
  `fetch` when the request decoder refuses the body.
- **Why:** C22b-16's "401 worded as re-pair" needs a cause a unit test can read; the test-author
  found the state alone untestable.

## C22b-25 · Where the permission prompt is spent

- **Call:** the page's enable hook spends the permission prompt (`askInGesture`) before any await;
  the Doorbell's own `enable()` still reads the join code before asking.
- **Why:** the prompt must run while the tap still counts as a user gesture; an existing test pins
  "no permission asked without a push block", so `enable()` keeps its order.

## C22b-26 · A held subscription with no key in its options

- **Call:** a held subscription whose `options.applicationServerKey` is null or missing is reused,
  not replaced.
- **Why:** without a key there is nothing to compare against the VAPID key, so COR-02's replace has
  no evidence of a key change.

## C22b-27 · "Turn on" when permission is denied

- **Call:** when permission is denied, "Turn on" stays enabled and the text says to allow
  notifications for this site in the browser settings, then tap Turn on.
- **Why:** closes UX-02 by wording, not by disabling: the user may change the setting and come back.

## C22b-28 · Where the Notifications section goes

- **Call:** the Notifications section goes after the user list as well as after Advanced.

## C22b-29 · What the sender check compares

- **Call:** the sender check (SEC-01) compares origins only; the join code's `senderUrl` path is
  not compared.

## C22b-30 · pushsubscriptionchange after a VAPID key change

- **Call:** the worker's `pushsubscriptionchange` still subscribes with the old subscription's key
  (C22b-14). After a VAPID key change with no page open it re-registers on the old key until the
  page's `hold()` replaces it (COR-02's heal runs on the next page open). To revisit at U1.

## C22b-31 · The page's wait for a resync in flight is time-limited

- **Call:** `doorbellCalls.status()` and `settled()` (which the join-code store awaits) wait for a
  resync in flight at most `DOORBELL_WAIT_LIMIT_MS` = 10 s, the same length as the worker's
  `PUSH_REFRESH_LIMIT_MS`, through one shared `withinLimit` in `platform.ts`. Past the limit,
  `status()` answers the Doorbell's `state()` (unless a newer call has kept a status). The sender
  `fetch` in `packages/core` gets no `AbortSignal`; the resync itself runs on and its late result
  is kept if it is still the latest call. The worker still tells open pages "bundle updated" when
  its refresh timed out, as the spec's row 12 and an existing test pin.
- **Why:** C22b-R2-COR-01: a stalled push server hid the Notifications group and held back the
  "joined" confirmation. Limiting the page's wait fixes both without a core change.
