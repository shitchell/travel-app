# C20 · MqttTransport, the live layer, `trip push` / `trip pull`: decisions and residue (part A)

Chunk `chunk/36-mqtt-live-layer-2`, issue #36. Plan item: `.ai/plan-v0.2.md` C20. Spec:
`.ai/reports/36-mqtt-live-layer-spec.md` (L0's readings H1-H19 bind). Part A covers core and CLI
(H1-H13, H17, H9, H19), the `ci.yml` apt line, the vendored commit-msg and the parity gate. Residue
taken: R7P-07 (guess), S7P-05 (assumption), R7-02 (MQTT half, D2-22). `cairn add` is refused
headless (H18), so the Decisions below are recorded here for L0 to add to `.gvp/`.

## Decisions for `.gvp/` (L0's readings)

- **H2 · The room key is the join code's base64url string, not a `CryptoKey`.** A deviation from
  DESIGN-v25 §12.5's literal `connect(room, {key: CryptoKey, …})`: C19's `sealPayload` /
  `openPayload` import the key per call as non-extractable, and the join code stores it as a
  string. Code: `packages/core/src/transport.ts` (`Transport.connect`).
- **H1, H3, H5, H6, H7 · Where, wire, clientId, protocol, order** as the spec states them; code in
  `packages/core/src/transport.ts` and `packages/core/src/mqtt-transport.ts` (mqtt.js `connect`
  injected; `mqtt` pinned 5.16.1 in `packages/app` and `packages/cli` only).
- **H8, H9, H10 · `trip pull` and `trip push`** as the spec states them: `packages/cli/src/pull.ts`,
  `push.ts`, `relay-cli.ts`.
- **H12 · Parity gate** `scripts/gates/travel-data-parity`, a `CHECKS` member after `roster-fields`.

- **C20-COR-1 · `trip push` uses an ephemeral session, not `trip pull`'s clientId (L0's ruling;
  a deviation from H5).** H5 named one clientId for push and pull; that id exists for queueing,
  which matters only to the subscriber. With it, ops queued for the session reached `trip push`,
  found no handler, and held their PUBACKs, and mqtt.js reads incoming packets one at a time, so the
  bundle's PUBACK was never read and `trip push` hung. `trip push` now connects with core's
  ephemeral session (clientId + `-e<8 random hex>`, fresh per run (C20R2-COR-2, below),
  `clean: true`, `sessionExpiryInterval: 0`, no subscriptions) and `reconnectPeriod: 0`. Code: `packages/cli/src/relay-cli.ts`
  (`connectRelay(…, 'ephemeral')`), `push.ts`.
- **C20-COR-2 · `trip pull` closes its subscriber before it acks, and acks on the ephemeral
  session (implementer's design, Claude's reasoning).** A message the transport holds (no PUBACK)
  stops mqtt.js's incoming packet queue, so no PUBACK can be read on that connection after it. So
  the drain's connection is used for nothing after the drain: the handler is removed, then the
  connection force-closed (`end(true)`); a late op reaches no handler, is never PUBACKed, and the
  broker re-sends it to the next run (H8 holds: nothing is PUBACKed before it is on disk). The ack
  goes out after the commit on a second, ephemeral connection that subscribes nothing, so nothing
  incoming can block its PUBACK; with `reconnectPeriod: 0` a dropped connection fails the publish
  rather than waiting. No timeout was needed. (Corrected by C20R2-COR-1: mqtt.js does not flush a
  QoS 1 publish on a close the broker causes; core now rejects it.)
- **C20R2-COR-2 · The ephemeral clientId is per run (L0's ruling; a further deviation from H5).**
  It was the fixed `<persistent id>-push`, shared by `trip push`, `trip pull`'s ack and overlapping
  pulls, so two at once made the broker's session takeover kick one. A clean session with expiry 0
  keeps no state, so a fixed id bought nothing: it is now `<persistent id>-e<8 random hex>`, fresh
  per connect (`EPHEMERAL_CLIENT_ID_MARK`). The broker ACL the spec and DEPLOY describe is per user
  topic root (`trip/#`), not per clientId, and the test Mosquitto has no clientId pattern, so any
  id is allowed. Code: `packages/core/src/mqtt-transport.ts`.
- **C20R2-COR-1 · A close with reconnecting off fails in-flight publishes (L0's ruling).** mqtt.js
  5.16.1 stores a QoS 1 publish as non-volatile and on a stream close flushes only volatile ones,
  so a broker that drops the connection between PUBLISH and PUBACK left the publish callback
  pending forever; the CLI then exited 13 with no output, and `trip pull` skipped its `git push`.
  With `reconnectPeriod: 0`, a close after `connect()` resolved now rejects every in-flight
  publish and every later one, and force-ends the client. `trip pull` reports a failed ack as
  `ackError` (JSON) or a line (text) and still pushes. Code: `mqtt-transport.ts`,
  `packages/cli/src/pull.ts`.
- **C20R2-COR-3 · A withheld PUBACK calls back with an error (L0's ruling).** A 'hold' outcome
  never called mqtt.js's `handleMessage` callback, which stalls that connection's whole incoming
  queue. It now calls it with an error: mqtt.js's QoS 1 path then sends no PUBACK, passes the error
  to its packet-loop `done`, which ignores it (no client `error` event), and reads on. The broker
  re-sends the message only to the session's next connection.
- **C20-COR-5 · `trip pull` commits relayed files an earlier run left uncommitted (L0's ruling).**
  Every `relayed-*` file of the CLI's device dirs that differs from HEAD (staged, unstaged or
  untracked) is added and committed with this run's lines; the commit counts the op ids new to HEAD.
  Only ids present in HEAD's committed relayed files are acked. The JSON output gains `recovered`
  (ids committed this run that this run didn't drain).
- **C20-SEC-2 · `trip pull` accepts only ULID op ids (L0's ruling).** Any other id (control or
  ANSI bytes, free text) is counted in `malformed` and never written, acked or printed. Core's
  `isUlid`.

## Implementer's choices (Claude's reasoning)

- **C20-I1 · `on()` subscribes its channel's topic.** `connect()` subscribes nothing; the first
  `on()` for a channel subscribes its topic (QoS 1), and `subscribed()` resolves once the broker has
  acknowledged every subscription asked for so far. A transport only receives what a caller listens
  to, and `trip push` (which listens to nothing) never takes queued ops off the session. Open for
  part B: an `on()` made before `connect()` subscribes nothing (no client yet), so the app should
  register its handlers after `connect()` resolves (H7's order still holds: messages buffer until
  then), or part B makes `connect()` subscribe the channels already registered.
- **C20-I2 · A promise-returning handler holds the PUBACK until it settles.** `TransportHandler`
  returns `unknown` (§12.5 says `void`; `unknown` admits any handler, and the tests' handlers return
  values); when the return is a promise, `MqttTransport` holds the message's PUBACK in mqtt.js's
  `handleMessage` hook until it settles. This is how H8's "on disk before the PUBACK" holds:
  `trip pull`'s handler appends the line, then resolves. A buffered message holds its PUBACK until
  its channel's first `on()`.
- **C20-I3 · `trip pull` acks duplicates too.** An op already in a `relayed-*` file is skipped and
  its id goes out on `ack` with the newly written ones: it is durable in the local repo, so the app
  can stop re-publishing it (H4).
- **C20-I5 · H19's keep-list.** The CLI's git runner (`packages/cli/src/git.ts`) removes every
  `GIT_*` variable except `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM`: those two only choose which
  config files git reads (the operator's own setup), never which repository it acts on.
- **C20-I6 · H19(d) compares common git dirs, not `--show-toplevel`.** The runner refuses when
  `cwd`'s `--git-common-dir` equals that of the repository the CLI was loaded from, so a chunk
  worktree of travel-app is refused too (its toplevel differs from the main checkout's). An
  installed CLI (not in a repo) refuses nothing.
- **C20-I7 · `isolateGit()` sets `process.env` (accepted by L0).** `tests/support/relay.ts`'s
  `isolateGit()` sets `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM` in the test process (restored on
  teardown) so the CLI's own runner, which keeps exactly those two, reads the test's git config.
  Config-file choice only; every other `GIT_*` is still stripped per call.
- **C20-I8 · The pre-push bats count.** Adding a `CHECKS` member makes the pre-push case run 13
  checks plus the `approval-check` stub: `tests/scripts/gates.bats` line 285's count moved 13 → 14,
  following the test author's 12 → 13 changes elsewhere in that file.

## Residue taken

- **R7P-07 (guess).** A `git push` failure other than a remote non-fast-forward (a hook refusal,
  auth) is not retried: `trip pull` exits 1 with git's output. Only `[rejected]` / `fetch first` /
  `non-fast-forward` triggers `git pull --rebase origin main` and a retry, at most 5 pushes.
- **S7P-05 (assumption).** The relayed-ops commit is treated as an "other writer" commit on
  travel-data's `main`: CI's fold picks it up like any other commit; `trip pull` doesn't fold.
- **R7-02 (MQTT half; D2-22).** `trip push` refuses `bundle-too-large` on the padded size before
  connecting, with `trip build`'s error object.

## Part B: planned choices (Claude's reasoning; agent 1 hit the context ceiling before coding)

- **B-1 · C20-I1 resolved: a fresh `MqttTransport` per lock grant, handlers registered right after
  `connect()` resolves** (`on('bundle')`, `on('ack')`; the app never subscribes to `ops`, so it
  doesn't get its own ops back). Messages buffer until then (H7).
- **B-2 · Lock** (`packages/app/src/live.ts`, `TRANSPORT_LOCK='trip-mqtt'` beside `FLUSH_LOCK`):
  start = `locks.request(name, {signal}, holder)` (state `waiting`); `visibilitychange`→visible and
  not already holding = abort own pending request, then `request(name, {steal:true}, holder)`. A
  rejection with AbortError for the request we HOLD = lost: `disconnect()`, then queue a new
  non-steal request (state `waiting`); an abort of our own pending request is ignored. The holder
  returns a promise resolved only on stop. No `navigator.locks` → connect, lock `none`.
- **B-3 · Bundle decision inside the swap transaction** (`swapBundle(..., source)`; `StoredBundle`
  gains `source?: 'git'|'mqtt'`, absent = git): validate (`checkBundle` + `checkBundleOrdering`);
  same `version` as held = no-op; else `compareBundles(candidate, current)` and swap only if the
  candidate wins (cross-source tie → git; same-source tie → the candidate, so an authored-only git
  rebuild, which keeps the watermark, still swaps in). Git keeps its ETag CAS; an MQTT swap keeps
  the stored etag. A `fresh` refresh (held bundle won't paint) skips ordering.
- **B-4 · Ops**: `pump()` publishes every outbox op not in kv `relayAcked` and not yet published
  this session; run on connect and after each enqueue/settings save. `ack {ids}` adds to
  `relayAcked` (pruned to ids still in the outbox).
- **B-5 · Storage/config**: kv `joinCode` = the decoded code object. `runtime-config.ts` gains a
  raw-config loader plus `runtimeAllowlist(raw)` (hand check, `buildAllowlist` with
  `@trip/core-plugins` meta; any problem → the empty config's list); `parseRuntimeConfig`'s
  output stays as is (existing tests pin it). Topic root: `code.relay.topicRoot ??
config.relay.topicRoot`.
- **B-6 · Diagnostics**: transport present iff a stored join code has a relay; count = the live
  transport's `dropped` (0 before it starts), so the row never flashes "no live transport".

## Part B: as built (slice 2)

- **B-1, B-2 as planned** (`packages/app/src/live.ts`, class `Live`). A connect that fails while
  holding the lock is tried again after 5 s with a fresh transport. mqtt.js's own reconnect (its
  default `reconnectPeriod`) stays on while the lock is held; losing the lock calls
  `disconnect()` (mqtt.js `end()`), so nothing reconnects until the next grant.
- **B-3 as planned**, as the pure `candidateWins(candidate, source, held, fresh)` in `outbox.ts`,
  called inside `swapBundle`'s transaction (`swapBundle(..., {source, fresh})`); `compareBundles`
  gets the candidate first, so a cross-source tie goes to git and a same-source tie to the
  candidate. `checkBundle` (async) runs before the transaction; `checkBundleOrdering` inside.
- **B-4 as planned** (`unackedOps`, `recordAcked` in `outbox.ts`; kv `relayAcked`). The
  published-this-session set belongs to one transport, so every new grant and every reload
  publishes the un-acked ops again. Not covered: a reconnect by mqtt.js itself inside one grant
  relies on its own QoS 1 resend of in-flight publishes, not a re-publish of every un-acked op.
- **B-6**: the dropped count is cumulative over this page's transports (`Live.dropped()`).
- **mqtt.js import**: its browser ESM build has a default export only, so the app takes
  `(await import('mqtt')).default.connect`. Vite 8's minifier writes the chunk's dynamic import
  with a backtick specifier; `tests/e2e/mqtt-chunk.spec.ts`'s importer regex now accepts any quote.
