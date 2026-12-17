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
- **C20-I4 · `trip push` uses `trip pull`'s clientId** (H5: one per pairing). Ops queued for that
  session that arrive while `trip push` is connected are buffered (no `on('ops')`), never
  acknowledged, so the broker re-sends them to the next `trip pull`.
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
