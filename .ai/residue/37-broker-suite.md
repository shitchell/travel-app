# Residue: chunk/37-broker-suite (C21)

Calls made in C21 where the spec (plan v0.2 C21; BUILD-v55 §4.5, §5.6 integration row; DESIGN-v25 §11.4, §12.3, §12.5) does not decide. All are Claude's calls, made at the spec gate (the full spec, with the design text quoted, is `.ai/reports/37-broker-suite-spec.md` in the main checkout). Each is a proposed Decision for an interactive unit to add to `.gvp/`.

## C21-01 · The phone is the app's `Live`, run in node over core's `MqttTransport` — high
- **Decision:** the publisher is a node harness that runs `packages/app/src/live.ts`'s `Live`
  (with `locks` and `visibility` undefined, so it connects with lock `none`) over core's
  `MqttTransport` in its **persistent** session (as the app runs it; mqtt.js's default reconnect),
  with an in-memory outbox (`unacked()` = outbox ids not yet acked, `acked(ids)` records them;
  `onBundle` a no-op; `allowlist()` admits the phone proxy's origin) and a **git flush** that models
  §11.4's one PUT per flush: append the not-yet-flushed ops to
  `~demo/ops/<PHONE_DEVICE>/2026-10.jsonl` in the phone's own clone, commit, `git push origin
  HEAD:main`, on rejection `git pull --rebase` and retry (5 attempts). `makeTransport` wraps the
  transport to time each `publish` (for the latency bite). Not the bundled CLI (it has no publisher
  of ops) and not a headless browser (Playwright isn't in the sandbox's bundled form, and the
  browser adds nothing the invariant reads; Web Locks are C20's e2e tests' job).
- **Shipping:** the suite (phone, faults, invariant, driver) is one TS entry,
  `packages/cli/e2e/broker/main.ts`, bundled by the existing `bundle.mjs`, which gains `--entry
  <path relative to packages/cli>` (default `src/main.ts`). It lives under `packages/cli/` so `mqtt`
  resolves from `packages/cli/node_modules` for esbuild, vitest and tsc alike; it imports
  `../../../app/src/live.ts` by relative path and `@trip/core` through the plugin. `@trip/cli`'s
  `build` script adds `node scripts/bundle.mjs --entry e2e/broker/main.ts --outfile
  dist/broker-suite.mjs`, so `pnpm build` leaves `packages/cli/dist/broker-suite.mjs` beside
  `trip.mjs` (C10-13's route around the headless refusal of `pnpm --filter … run bundle`).
  **Bundled form:** the sandbox carries `broker-suite.mjs`. **Release form:** `scripts/e2e/broker-suite`
  builds it from the tree after `run`'s `pnpm install` (C21-06).
- **Rationale:** the re-publish of un-acked ops on reconnect is what recovers overflow and crash
  losses on the relay path; running the app's own `Live` tests that code, not a copy of it.

## C21-02 · The git remote is a local bare repo per sequence — high
- **Decision:** each sequence gets a fresh bare repo seeded with `scripts/e2e/race-fixture/` on
  `main`, a CLI clone (`trip pull`'s data dir) and a phone clone, all under the git env of
  `testGitEnv()` (the driver sets `GIT_CONFIG_GLOBAL` to its own temp config, `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_PASSTHROUGH=true`). The e2e checkout argument is not used by the broker suite.
- **Rationale:** the invariant is about MQTT faults and the fold, not GitHub; the race test already
  covers GitHub's push races and Actions. A local remote keeps every push and rebase real (the
  phone's flush and `trip pull`'s push race on the same `main`, exercising pull's rebase retry),
  costs nothing per sequence, leaves no scratch branches, and runs identically on a laptop.

## C21-03 · "The fold of git plus the relay", and how an overflow drop meets "none lost from git" — high
- **Decision:** git = the bare repo's `main`; the relay = the ops held for the CLI's persistent
  session, which only a drain can read, so the relay's share is brought into git by `trip pull` and
  measured there (in `relayed-*`). The retained bundle is not an op source and is out of the
  invariant. At the end of each sequence the driver **settles**: clears toxics, then repeats {`trip
  pull`; phone `restart()` (re-publishes every un-acked op)} until the phone has no un-acked op, at
  most `SETTLE_ROUNDS = 5`, then one more `trip pull`; the phone's last step ops are **not** flushed
  to git before checkpoint A.
  - **Checkpoint A (relay):** fold(git `main`) equals fold(published), with the phone's own file
    holding only what earlier steps flushed: the relay must have delivered the rest.
  - Then the phone flushes everything; **checkpoint B (final):** the same equality, plus every
    published id in the phone's own file.
  An op the broker drops on overflow is never acked, so it stays in the phone's re-publish set and
  in its git flush: it reaches git by the phone's PUT ("git still has them", §12.3) and by the relay
  after the settle's re-publish. Ops the broker lost in a crash are covered the same way.
- **Rationale:** the design says the phone commits ops back and git is the durable path, so an
  invariant on git alone would pass with the relay switched off; checkpoint A makes the relay leg
  carry ops, and checkpoint B is the design's durable-path claim.

## C21-04 · How each fault is produced — high
Two toxiproxy proxies on 127.0.0.1, `phone` and `cli`, both upstream to mosquitto's **websockets**
listener; the phone's relay URL and the CLI's `config.json` relay URL are the proxies' `ws://`
addresses. Toxics through the HTTP API (`POST /proxies/<name>/toxics`, `DELETE …/toxics/<t>`) with
node `fetch`, so only `toxiproxy-server` is needed. The suite's conf is `tests/support`'s plus:
`max_queued_messages QUEUE_LIMIT` (20), `autosave_interval AUTOSAVE_S` (1). Each step ends with: clear
toxics, phone flush to git (except the step before the settle, C21-03), `trip pull --json`.
Constants: `STEP_OPS = 5`, `OVERFLOW_EXTRA = 5`, `LATENCY_MS = 200`, `JITTER_MS = 50`.
- **restart:** CLI not pulling; phone publishes `STEP_OPS` and waits for their PUBACKs; phone
  `stop()`; wait `AUTOSAVE_S * 3` s; `SIGKILL` the broker; restart it on the same conf, dir and
  ports; `trip pull`. Bite `restart-queue-survived`: the broker pid changed and all `STEP_OPS` of
  this step are in that pull's `written` ∪ `duplicates` (only the persisted queue can hold them:
  the phone is stopped). Then phone `start()`.
- **overflow:** CLI not pulling; phone publishes `QUEUE_LIMIT + OVERFLOW_EXTRA`; `trip pull`. Bite
  `overflow-dropped`: that pull wrote fewer of this step's ids than were published (> 0 dropped,
  the dropped ones the newest ids).
- **cut** (mid-publish, on the phone's link): CLI not pulling; add `limit_data` `{bytes: 0}` on the
  phone proxy's **downstream** stream (broker → phone), so the broker receives the PUBLISH and the
  connection closes on its PUBACK; phone enqueues one op; wait until the phone's transport reports
  disconnected (≤ 3 s); remove the toxic; wait for the publish to resolve after mqtt.js reconnects
  (its re-send plus `Live`'s re-publish); phone publishes `STEP_OPS - 1` more; `trip pull`. Bite
  `cut-duplicate-seen`: the cut op's id is in that pull's `duplicates`.
- **latency:** add `latency` `{latency: LATENCY_MS, jitter: JITTER_MS}` upstream and downstream on
  both proxies; phone publishes `STEP_OPS`; `trip pull --idle-ms 3000`; remove the toxics. Bite
  `latency-observed`: the slowest timed publish took ≥ `LATENCY_MS`.
- **Sequences:** singles: the 4 faults. Pairs: all **16 ordered pairs, repeats included** (a
  pair is two steps with no settle between, so the second fault meets the first's leftovers).
  Random: `RANDOM_SEQUENCES = 8` sequences from `SEED = 37`, PRNG mulberry32 seeded with `SEED + i`,
  length 3 to 5, faults uniform with replacement. Total 28 sequences. Each sequence starts on a fresh
  broker dir, proxies, bare repo, pairing (fresh room) and phone device state; nothing carries over.
  `SEED`, `RANDOM_SEQUENCES` and the constants above are exported constants of the test file and are
  written into the result.
- **Ops:** built by the suite: ids from core `nextUlid` at a fixed ms with a seeded `random` (so
  ids are deterministic per sequence), `dev` `PHONE_DEVICE` (a fixed synthetic ULID), `actor`
  `~demo`, `hlc` in 2026-10 (before the fold's `--at`, now), target `state/ticks` on trip
  `2026-11-harbor-visit`, item `{type: "task", id: "task-<seq>-<n>"}`, `field: "done"`, `op: "set"`,
  `value: true`. Every op sets its own field, so every published op must be `applied`.
- **Rationale:** `limit_data` downstream at 0 bytes is the deterministic way to lose exactly the
  PUBACK, which is what makes a QoS 1 re-send certain; SIGKILL after an autosave is what "restart
  with autosave" adds over SIGTERM (spike 4 case 3); a small queue limit makes overflow cheap.

## C21-05 · The invariant's checks, per-fault counts and the `--result` JSON — high
- **Per sequence, at checkpoint A and B** (`<check>-a`, `<check>-b`), each counting one assertion
  per element compared:
  - `fold-equals-published`: `trip apply-ops --json --at <now>` on a fresh clone of `main` versus on
    the oracle (the seed plus one phone file holding each published op once): `users["~demo"].files`
    deep-equal with `state/watermark.json` removed (its keys are file paths); one assertion per file
    compared plus one per published op's tick present;
  - `applied-once`: `diagnostics.applied` equals the number of unique published ids on both sides,
    `quarantined.count` is 0 (the fold's repeated copies are `duplicate`, not applied);
  - `published-in-git`: every published id in some op file of `main` (one per id);
  - `relayed-subset`: every id in the `relayed-*` files was published (one per relayed line);
  - `relayed-no-repeat`: no id twice across `relayed-*` files (one per relayed line);
  - B only, `phone-file-complete`: every published id in the phone's own file.
  - A only, `relay-complete`: the settle ended with no un-acked op and every published id in
    `relayed-*`.
- **Per step:** the fault's bite check (C21-04), one assertion each, and every `trip pull` exits 0
  with `ok: true` (`pull-ok`).
- **Per fault:** `assertions` = the bite checks of its steps plus every invariant assertion of each
  sequence containing it; `bites` = its passing bite checks. **Fail** if any fault has 0
  assertions or 0 bites, or if fewer than 28 sequences ran (`counts-nonzero`, `sequence-count`).
- **Result** (`--result <file>`, extending the race test's shape):
  `{suite: "broker", run, seed, randomSequences, constants: {…}, versions: {mosquitto, toxiproxy},
  elapsedMs, budgetMs, faults: {restart|overflow|cut|latency: {steps, sequences, assertions, bites,
  failed}}, sequences: [{name: "single:cut" | "pair:restart,cut" | "random:3", steps, published,
  relayed, duplicatesSkipped, pulls, checks: {<check>: {result, assertions}}, result}], checks:
  {<check>: "pass"|"fail"}, result: "pass"|"fail"}`. It also prints `broker-suite: run <id>:
  <fault> assertions <n> bites <n>` per fault and each failing check with its sequence.
- On a fail the sequence's temp dirs (broker log, repos) are kept and their paths printed.
- **Rationale:** the plan asks for non-zero per-fault counts in the report; making zero a failure in
  the suite itself means a green run can't be vacuous.

## C21-06 · `run` composes both suites; `scripts/e2e/broker-suite` wraps the broker suite — high
- **Decision:** `run [--suite all|race|broker] [--cli <trip cli>] [--broker-suite <file>]
  [--schema-dir <dir>] [--result <file>] [<e2e checkout>]`; `--suite` defaults to `all`, so
  `e2e.yml`'s unchanged call runs both. The checkout is required unless `--suite broker`. Order:
  race test, then broker suite, both always run (a red race doesn't skip the broker suite). The race
  test's call is unchanged (it still gets `--result <file>` itself). The broker suite gets `--cli
  <cli>`, `--result <file>.broker.json`, and `--suite-bundle <file>` (bundled form) or `--tree
  <root>` (release form, `run` without `--cli`: the tree's `pnpm install` has run). `run` then
  merges: the race's object plus `{suites: {race, broker}, broker: <broker result>, result: <pass
  iff both pass>}` into `<file>` (with `--suite broker`, the broker result alone). Exit: 0 when every
  suite run passed, else 1; 2 on usage.
- `scripts/e2e/broker-suite [--cli <trip>] [--suite-bundle <file> | --tree <root>] [--result
  <file>]`: finds or installs the tools (C21-07), builds `broker-suite.mjs` with `node
  <root>/packages/cli/scripts/bundle.mjs --entry e2e/broker/main.ts --outfile <scratch>/…` when given
  `--tree`, then `node <bundle> --cli … --mosquitto <bin> --toxiproxy <bin> --result …`; exits with
  its status.
- **`e2e-run.bats`:** its setup gains a recording `broker-suite` stub beside the race-test stub; no
  existing assertion changes (the release form still makes exactly two pnpm calls, since the suite
  bundle is built by `broker-suite`, not `run`).
- **Rationale:** a default of both keeps the release dispatch running everything with no sandbox-
  `main` push; `--suite` lets L0 and devs run the broker suite alone without GitHub.

## C21-07 · Installing Mosquitto and toxiproxy inside `broker-suite` — medium
- **Mosquitto:** `$MOSQUITTO_BIN`, else `command -v mosquitto`, else `/usr/sbin/mosquitto` if
  executable; else `sudo -n apt-get update -q && sudo -n apt-get install -y --no-install-recommends
  mosquitto` (ubuntu-24.04 runners have passwordless sudo), then look again; none: exit 1 naming it.
  The driver copies the binary into each broker's temp dir (AppArmor, H11a), as `tests/support` does.
  The apt-installed system service on 1883 is left alone (the suite uses free ports).
- **toxiproxy 2.13.0:** `$TOXIPROXY_SERVER`, else `command -v toxiproxy-server` whose `--version`
  prints `toxiproxy-server version 2.13.0`, else a cached copy at
  `${XDG_CACHE_HOME:-$HOME/.cache}/trip-e2e/toxiproxy-2.13.0/toxiproxy-server`, else download
  `https://github.com/Shopify/toxiproxy/releases/download/v2.13.0/toxiproxy-server-linux-amd64` with
  `curl -fsSL` to that path, check `sha256sum` against
  `bf529e8bb9a05cd293f45a3f1d0aa66ff9469680dcdca7e0ebeae21f1b83de89` (a mismatch deletes it and
  exits 1), `chmod +x`. Only linux-amd64 is supported; other platforms exit 1 with a message unless
  `TOXIPROXY_SERVER` is set. The server runs on a free port on 127.0.0.1 (`-host 127.0.0.1 -port
  <p>`), started and killed by the driver.
- **Rationale:** the version is the one spike 4 measured and this machine has, and the hash is
  GitHub's own asset digest; a found binary is used as is, so this machine never downloads.

## C21-08 · The sandbox branch `spike/37-broker-suite` and `spike-37.yml` — medium
- **Decision:** as C10-11/C10-13, two commits, each pushed by the spike-runner and waited on with
  `wait-ci --branch spike/37-broker-suite`, from a sandbox worktree made with `git worktree add -B
  spike/37-broker-suite … origin/main`.
  - **(a) bundled form:** `trip.mjs` and `broker-suite.mjs` (from `pnpm build`'s
    `packages/cli/dist/`), `schema/`, every file under `scripts/e2e/` and `scripts/data-ci/`, copied
    file by file with `cp` and checked with `cmp`; `.github/workflows/spike-37.yml`: `on: push:
    branches: ['spike/**']`, job `if: github.ref == 'refs/heads/spike/37-broker-suite'`,
    `runs-on: ubuntu-24.04`, `timeout-minutes: 45`, `permissions: contents: write, actions: read`,
    concurrency group `spike-37`, steps: checkout (`fetch-depth: 0`), setup-node `22.23.5`, `bash
    scripts/e2e/run --cli trip.mjs --broker-suite broker-suite.mjs --schema-dir schema --result
    "$RUNNER_TEMP/e2e-result.json" "$GITHUB_WORKSPACE"` with `GH_TOKEN` and `RACE_BRANCH_PREFIX:
    spike/37-broker-suite-s`, then `actions/upload-artifact@v4` of the result `if: always()`.
  - **(b) release form:** the copies removed; `travel-app.patch` (`git diff --binary --full-index`
    from git's empty tree to the chunk commit); `spike-37.yml` applies it into
    `$RUNNER_TEMP/travel-app`, sets up pnpm 11.11.0 and node 22.23.5, runs `bash
    "$RUNNER_TEMP/travel-app/scripts/e2e/run" --result "$RUNNER_TEMP/e2e-result.json"
    "$GITHUB_WORKSPACE"` (exactly `e2e.yml`'s call shape), same env and upload.
  - Both green on the chunk's final tree is the acceptance; the report carries both run URLs and,
    from the release-form run's log or artifact, each fault's `assertions` and `bites`.
- **Rationale:** (b) is what `e2e.yml` will run at P1a step 5 (ubuntu-24.04, apt, the tree's own
  build); (a) is BUILD §4.5's "copies … the built `trip` CLI (one bundled file)". Running the race
  test too checks the composition.

## C21-09 · Where the tests live and what joins `pnpm test` / `ci-checks` — high
- `packages/cli/e2e/broker/`: the suite (test-author) and the harness (implementer). The vitest
  `unit` project's include gains `packages/cli/e2e/**/*.test.ts` and the `cli` project's
  `packages/cli/e2e/**/*.cli.test.ts` (with `scripts/test-tier`'s cli pattern to match); root
  `tsconfig.json`'s include gains `packages/cli/e2e`.
- **Join `pnpm test`:** unit tests of the pure parts (sequence generation, fold comparison, the
  tally and result shape) and bats tests of `run` and `broker-suite` with stubs (no network: `curl`,
  `sudo`, `apt-get`, `node` and the tool binaries are PATH stubs).
- **Join `pnpm test:cli` (so `ci-checks` and CI):** one baseline test that runs a no-fault
  sequence through the real harness against `startMosquitto` with the proxies bypassed (the harness
  takes `proxy: false`), so harness rot shows in every `ci-checks` without toxiproxy.
- **The faulted suite runs only under `scripts/e2e/run`.** Local and L0: `pnpm build && bash
  scripts/e2e/run --suite broker --cli packages/cli/dist/trip.mjs --broker-suite
  packages/cli/dist/broker-suite.mjs --result /tmp/broker.json`.
- **Rationale:** `ci-checks` must not download; mosquitto is already a CI apt package, toxiproxy is
  not.

## C21-10 · Wall-clock budget — medium
- **Decision:** `BUDGET_MS = 30 * 60 * 1000` for the broker suite, a constant in the driver;
  `elapsedMs` recorded; over budget is a `within-budget` fail. `spike-37.yml`'s `timeout-minutes:
  45` covers the race test as well. The spike-runner reports the measured `elapsedMs`.
- **Rationale:** 28 sequences of 1 to 5 steps, each step a few seconds of waits (autosave, idle
  drains), plus settles; a budget catches a hang or a slow regression without making a slow runner
  red by a small margin.

## C21-11 · Test git identity and the owner's wrapper — low
- The driver runs every git command (its own and the CLI's, through the env it spawns them with)
  under a temp `GIT_CONFIG_GLOBAL` with a test identity, `commit.gpgsign false`, `init.defaultBranch
  main`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PASSTHROUGH=true`. **Rationale:** on this machine the owner's
  git wrapper would otherwise set authorship and signing; `tests/support/relay.ts` does the same.


## C21-12 · The suite broker's `max_inflight_messages` — medium
- **Decision:** the harness's `mosquitto.conf` sets `max_inflight_messages` to half of
  `QUEUE_LIMIT` (10; `inflightLimit` in `harness.ts`), below `max_queued_messages`. The overflow
  bite stays exact (`published − QUEUE_LIMIT` dropped on an empty queue); `trip pull` is unchanged.
- **Finding:** the bite failed with 6 dropped of 25: one `trip pull` drained 19 and the 20th came
  on the next pull. A trace of the CLI's transport showed the broker sent only 19 PUBLISHes after
  the reconnect (message ids 1-19; id 20 arrived as the first packet of the next connection), so
  the drain's idle window was not the cause. A bare mqtt.js client against Mosquitto 2.0.22
  reproduces it with no toxiproxy and no `trip`: over the websockets listener, when the offline
  queue holds `max_queued_messages` messages and that equals `max_inflight_messages` (default 20,
  the suite's `QUEUE_LIMIT`), the reconnect delivers one fewer (q20/i20: 19 of 20; q40/i40: 39 of
  40); over the TCP listener, or with the two unequal (q20/i10, q40/i20, q40/i30), every queued
  message arrives. A PINGREQ from the client didn't release it.
- **Rationale (Claude's):** a broker quirk the product can't reasonably control, and one the
  deployment never meets (`max_queued_messages 10000`, `max_inflight_messages` at its default 20).
  It came from the suite's own conf coinciding with the default, so the harness fixes it, rather
  than loosening the bite or teaching `trip pull` a workaround for a case only the test broker has.
  Keeping in flight below queued also matches the deployment's ratio.
