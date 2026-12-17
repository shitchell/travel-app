# Residue: chunk 38-push-sender (plan item C22a, `trip reminders serve`)

The spec gate's calls (L0, doing the supervisor role under build:D19). The spec, with the design
text and the code it builds on, is `.ai/reports/38-push-sender-spec.md` in the main checkout
(untracked); its section 4 lists the 25 open choices these settle. Each is **L0's call** (Claude's
reasoning, given per row); none changes a guiding element or a requirement the owner stated.

## C22a-01 · Routes and payloads: one pure table in `core`

- **Call:** a new pure module `packages/core/src/push-sender.ts` (no `node:` imports, as
  `join-code.ts`) holds every route (method, path relative to `senderUrl`, credential kind) and a
  strict decoder per request and response body. Paths, under `v1/`: `POST v1/subscribe`,
  `PUT`/`DELETE v1/subscriptions/:sub/queue/:occurrenceId`, `PUT v1/subscriptions/:sub/queue`
  (whole-queue replace), `POST v1/notify`, `POST v1/tokens`, `GET v1/version`, and, only with
  `--test-mode`, `POST v1/test/clock`. Shapes as the spec's choices 1-3 and 24: subscribe
  `{subscription: {endpoint, keys: {p256dh, auth}}, digest: string[]}` → `{sub}` (`sub` =
  base64url SHA-256 of the endpoint; a token touches only subscriptions it created); a queue item
  `{deliverAt, ciphertext}` (ISO-8601 UTC; base64url, ≤ 4096 bytes decoded); whole replace
  `{items: [{occurrenceId, deliverAt, ciphertext}]}`; tokens `{token, pairing?}`; notify `{}` →
  `{sent, coalesced}`; version → `{sha}`. Occurrence ids `[A-Za-z0-9_-]{1,128}`; at most 1000
  queue items per subscription.
- **Why:** R7-08 asks for one definition; the `v1/` prefix lets a later shape ship beside the old
  one while the sender's pin moves (R7-08's cost if wrong).

## C22a-02 · Status codes and credentials

- **Call:** `Authorization: Bearer <credential>` for both kinds; the route's kind picks the store
  it is checked against, compared in constant time. 401 with `WWW-Authenticate: Bearer` for a
  missing, unknown, revoked or wrong-kind credential (so C22b's cross-credential cases are 401
  too); 204 for an admitted preflight, 403 without CORS headers for an origin not listed; 400 bad
  body; 404 unknown route or `sub`; 405 wrong method; 413 past the 64 KiB body cap or the queue
  cap.
- **Why:** one status per cause keeps the client contract C22b tests small.

## C22a-03 · Configuration: secrets from the environment, settings as flags

- **Call:** secrets only in the environment: `TRIP_VAPID_PRIVATE_KEY` (base64url raw P-256 `d`;
  the public key is derived from it), `TRIP_VAPID_SUBJECT` (`mailto:` or `https:` URL),
  `TRIP_SENDER_OPERATOR_SHA256` (hex SHA-256 of the operator credential; the sender never holds
  the credential itself). Settings as flags: `--state-dir <dir>` (required), `--port` (required),
  `--host` (default `127.0.0.1`), `--origin <url>` (repeatable: the app origins CORS admits),
  `--coalesce-minutes <n>` (default 15), `--test-mode`. The sender refuses to start, naming the
  missing variable (never a value), when any secret is absent. Two helper subcommands for the
  deployment unit (U1) and C22c: `trip reminders keygen` prints `{privateKey, publicKey}` (VAPID,
  base64url); `trip reminders operator-init` writes `<config dir>/push-operator.json`
  (`{token}`, 0600, refuses to overwrite) and prints the hash for the sender's environment. A
  core/CLI reader for `push-operator.json` (refused unread when group/other-readable, as
  `relay-credentials.json`) is defined here; `trip push`/`trip pair` use it in C22b.
- **Why:** R7P-03 asks tests to use the deployment's own variable and file names, so they have to
  exist and be named here; DEPLOY-v14 puts the VAPID key and the operator credential's check value
  in "the push sender's environment". Deriving the public key avoids a second variable that can
  drift. A hash in the environment means a leaked unit file gives no operator access.

## C22a-04 · State on disk

- **Call:** `--state-dir` (0700) holds `store.json` (subscriptions, token hashes by pairing slot,
  queue, digest instants, coalescing state; written 0600 by temp file and rename) and
  `delivery-log.jsonl` (one line per send attempt: `{at, kind, sub, occurrenceId?, status}`). No
  route lists the store or the log; tests (and later P2/P3 over ssh) read the files.
- **Why:** §14.1 says what it holds, not where; files keep the sender dependency-free and
  inspectable.

## C22a-05 · Token rotation: one slot per pairing

- **Call:** `POST v1/tokens {token, pairing?}` (`pairing` defaults to `"default"`) replaces that
  slot's token hash and deletes the subscriptions and queue created under the old token. Tokens are
  32 random bytes base64url (minted by `trip pair` in C22b); the sender stores only their SHA-256;
  core's decoder enforces a minimum length.
- **Why:** nothing identifies a pairing today (`pairing.json` is strict), and v0 has one operator
  and one `trip pair`, so one slot in practice; the optional key is cheap room for more users later.
  Keeping old subscriptions would let a de-paired device go on receiving pushes.

## C22a-06 · Notify and coalescing

- **Call:** notify reaches every subscription under every live token. The first notify in a window
  sends at once; notifies inside the window set one trailing send at the window's end; never more
  than one send per window. Times come from the injected clock.
- **Why:** §14.1 says "at most one per N minutes"; dropping the later notifies instead would leave
  the last change unannounced.

## C22a-07 · Test mode and the clock seam (extends R7P-03, D2-32)

- **Call:** `--test-mode` swaps the real clock for a manual one starting at the real time, advanced
  by `POST v1/test/clock {advanceMs}` or `{nowMs}` (operator credential; the route isn't mounted
  without the flag). Each advance runs the delivery loop to completion before replying. Test mode
  also admits `http:` subscription endpoints on loopback hosts (the recording fake); without it
  only `https:` endpoints are accepted. Nothing else differs.
- **Why:** C28 drives the clock from the Playwright process, which reaches the sender only over
  HTTP; a synchronous advance makes "delivered" assertable without polling. The loopback rule is a
  narrow extension of R7P-03's "no separate code path": the recording fake can't be `https:`
  without a local CA, and outside test mode a token holder must not aim the sender at plain-http
  hosts.

## C22a-08 · The delivery loop, and the digest's sending

- **Call:** one timer to the earliest due instant, re-armed on every store change and clock
  advance. Due sealed items and digest instants are sent, then removed. A push-service 404/410
  deletes the subscription; 429, 5xx or a network error retries with backoff until 24 h past the
  item's time, then drops it; every attempt is logged. `TTL` 3600 for sealed and digest pushes, 600
  for data-updated; `Urgency: high` on every send. **C22a also sends the digest**: subscribe stores
  `digest` as absolute UTC instants and the loop sends a content-free digest push at each.
- **Why:** no plan item owns the sender side of the digest (C28 owns the device side, and posts
  the instants); the loop already exists here, so it costs a few lines now against a gap found
  later. Absolute instants, not times of day, so a DST change needs no zone on the sender.

## C22a-09 · Push bodies: RFC 8291 in `core`, no Web Push dependency

- **Call:** sealed items are forwarded as stored (`Content-Encoding: aes128gcm`, no sender
  crypto). Data-updated and digest pushes carry an encrypted, fixed-size padded
  `{"kind":"data-updated"}` or `{"kind":"digest"}`, encrypted to the subscription's keys. RFC 8291
  (aes128gcm) and VAPID (ES256 JWT, `aud` = the endpoint's origin, `exp` ≤ 12 h) are written once in
  pure `core` with Web Crypto, ported from spike 3's `.ai/spikes/phone-check/lib/push.mjs`; no
  `web-push` or JOSE dependency.
- **Why:** an empty push can't tell the service worker which kind it is, and the two need different
  handling (C22b, C28); C28's device needs the same RFC 8291 encryption, so `core` is its home. Both
  were proven against FCM in spike 3. Fewer third-party packages on the host that holds the
  credentials.

## C22a-10 · The sha route

- **Call:** `bundle.mjs` defines `__TRIP_APP_SHA__` (`git rev-parse HEAD` at build) in
  `dist/trip.mjs`; unbundled (vitest, tsc output) it falls back to `git rev-parse HEAD` in the
  package's directory, else `null`. `GET v1/version` (operator credential) → `{sha}`, the full 40
  hex characters, as `trip-app.sha`. Which artifact U1 deploys is U1's, recorded in DEPLOY.
- **Why:** D2-03; the CLI knows no sha today. Adding the route to DESIGN-v25 §14.1's table is stage
  3's (D2-11).

## C22a-11 · Serving, readiness, logs

- **Call:** prints `listening <url>` once bound (written directly: `run` buffers its output);
  SIGTERM/SIGINT close and exit 0. An exported `startSender(opts) → {url, close()}` serves
  in-process tests; the CLI e2e spawns the real command, port from `freePort()`, and polls
  `GET v1/version`. No log line or message carries a token, the operator credential, the VAPID key,
  a full endpoint URL (the log uses `sub`) or ciphertext. Sends go through an injectable `fetch`.
- **Why:** the spec's choices 23 and 25; the logging rule follows CR1.

## C22a-12 · Subscription endpoints that resolve inward (review finding R2-SEC-1, minor)

- **Call:** outside test mode the sender refuses `https:` endpoints whose host is a literal
  loopback, private, link-local or unspecified address, or `localhost` (fix round 1, SEC-4); it does
  not resolve host names, so a public name that points at an internal address is still sent to.
  Accepted for v0 and left open here.
- **Why:** only a push sender token holder can subscribe, and join codes (which carry the token)
  are for a user's own devices (DESIGN-v25 §12.4); closing it properly means resolving the name at
  send time and pinning the checked address for the connection, or admitting only known push
  service hosts, either a larger change than this chunk's fix round. **Direction:** revisit at the
  deployment unit (U1) or before a second user's devices pair with a sender.
