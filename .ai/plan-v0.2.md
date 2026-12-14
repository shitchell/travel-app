# v0.2 Implementation Plan

> **For agent workers:** each chunk below is one GitHub issue, one local branch `chunk/<n>-<slug>`,
> one worktree (BUILD-v55 §4.1), run through the tier pipeline of `.ai/routing.md` (BUILD-v55 §4.2,
> build:D19). **L0 supervises each chunk in its own session**, following
> `.claude/agents/chunk-supervisor.md` and dispatching the L2 workers directly; no chunk-supervisor
> subagent is started (build:D19). Where an item below says "the L1", read L0 in that role. This
> plan carries chunk-level fields only; the test-first steps inside a chunk are its supervisor's. Units marked
> `interactive` need the owner present and run only with the driver stopped (BUILD-v55 §3.1 step 2);
> every other unit is `driver`.

**Goal:** take travel-app from `v0.1.0` to DESIGN-v25 §21 phase 2 shown, and tag `v0.2.0`
(BUILD-v55 §2 stage 7 exit: "phase-2 scope shown; the push sender deployed … in an early interactive
unit; the phone run's E4 and E6 legs recorded and reviewed in the tag sitting; the mutation floor met
within its tolerance, or lowered under §5.6 (d)").

**Architecture:** machinery first (C17), then the live layer bottom-up (recurrence, relay crypto and
bundle ordering, the MQTT transport, the broker suite, the push sender), the sender's deployment
sitting as soon as `trip reminders serve` exists (BUILD-v55 §9), then the phase-2 UI in the order
each can be watched (settings, themes, location and first run, Stuff To Do, reminders and `.ics`,
digest and sealed queue, the data-use page), then the pre-tag units.

---

## Header

### Purpose

The v0.2 plan at the hand-off bar (BUILD-v55 §2 rule "Before stages 7 and 8, stages 3 and 4 re-run";
ai-infra phase 4 step 8): every item has a deliverable, an observable acceptance criterion and its
dependencies named; no item needs an artifact a later item produces; nothing an item needs is owned
by no item ("Dependency check" below). Gaps found while transcribing are in
`.ai/prepare/s7-flags-plan.md` (S7P-NN) and `.ai/prepare/s7-flags-slots.md` (S7S-NN), each with its
status; those routed to implementers are in `.ai/residue/stage7-prepare.md` (R7P-NN), cited per item.

### Source

- **Scope:** DESIGN-v25 §21 phase 2 and the sections it cites (§10, §10.2, §12.3–12.5, §14.1, §14.2,
  §15.4, §15.5, §15.7–15.9, §16, §5.2, §5.4). BUILD-v55 §9 says the scope is "read there, not restated
  here".
- **Build-side additions:** BUILD-v55 §9 v0.2.0 bullet; §65 (v55 changes); §3.1 step 2 (v0.2's
  interactive units); §4.2 (targeted checks); §4.5 (broker suite route); §5.3 (visual matrix);
  §5.4 (E4, E6, the pre-tag device run, "Before any owner sitting"); §5.6 (mutation row); §6
  (deferred-gates row, merge procedure step 2); §8 stage 6 (pre-tag driver unit, release steps).
- **Deployment side:** DEPLOY-v14 "Push sender", "`config.json` values", "Secrets", "Data import".
- **Residue:** `.ai/residue/stage7-preflight.md` (R7-01 … R7-14); pre-flight records travel-data
  `docs/preflight/s7-r1/apply-brief.md` (decisions 1–24) and `s7-r2/apply-brief.md` (decisions 1–9).
- **Model:** `.ai/plan-v0.1.md` (shape; its rules carried over below where unchanged).

### Ordering rule

Ordered by what can be watched working (ai-infra `R11`; BUILD-v55 §9): each chunk ends in something
asserted through the seam (`trip … --json`, face B, a `trip-drive` journey, a device run). C17 runs
first because the gate script it fixes is what the tag needs and the procedure it aligns is what every
later chunk follows. Up to three chunks are in flight at once (BUILD-v55 §3 "One worktree per
concurrent agent, ≤ 3 concurrent (disk)": a cap on worktrees); the edges below are the only ordering
constraints. Under build:D19 the driver runs one headless L0 at a time (BUILD-v55 §3.1), so a unit
moves one chunk forward and the other chunks' worktrees wait as they are; STATE.md's Next action
names that one step, and the chunks in flight, each with its worktree and last step, sit in
STATE.md's progress note (Claude's reading, hand-off r2 Q1).

### Every item's gates (BUILD-v55 §4.2, §6 merge step 2; decision 24)

- **The pipeline** is the tier's row in `.ai/routing.md`. At tier 2 each item says whether it is
  **routine** (one lens, one fix round) or **high-risk** (two lenses, fix loop cap 2): high-risk when
  it changes how data is merged, folded or ordered, touches credentials or tokens, the CSP or the
  outside-sends list, or deploy (build:D19; `chunk-supervisor.md` "Pipeline"). A single lens that
  returns a `blocker` makes any tier-2 chunk high-risk. The supervisor still asks the routing
  question and records `tierRationale`; a different answer is a re-route, noted in
  `deviationsFromPlan`.
- **The L2 worker** runs only the targeted checks for its change: the affected package's tests,
  typecheck and lint; and, for a change that touches a page, that page's e2e and visual specs,
  creating or updating their baselines and committing them with the change (s7-r2 decision 7). L2
  workers never run the full `scripts/gates/ci-checks` or Stryker (BUILD-v55 §4.2;
  `.claude/agents/implementer.md` step 3).
- **The chunk's acceptance command** (each item's **Command**) runs in the worktree as part of the
  gates, by the supervisor (`.ai/routing.md` "Gates"); it never includes the full `ci-checks`.
- **A chunk that changes what a user sees** (C20, C22b–C29) ends with `trip-drive walk` (and `inspect`
  on each route it touches) and a `reviewer-lens` with the `ux` lens, which counts as its lens when
  its dominant risk is UX, otherwise as an extra one (`chunk-supervisor.md`).
- **A chunk's device part** (C22c, C25b, C28) is a new item in `tests/device-suite/run.mjs`, written
  by the chunk's L2 workers with the rest of its tests, and run by a `device-tester` L2
  (`.claude/agents/device-tester.md`) with `scripts/test-device` (that is,
  `scripts/avd-run trip-main --task 'test:device' … -- node tests/device-suite/run.mjs`) from the
  chunk's worktree; the suite runs only on `trip-main`, from whichever checkout it is in. C25b's
  throwaway-AVD leg is the exception, below (D2-20). The suite serves the test build at
  `http://localhost:8731` over `adb reverse`, and its setup uninstalls every WebAPK on the device
  (`tests/device-suite/run.mjs`, the setup near line 479), so a deployed-app install on `trip-main`
  never survives a suite run: the deployed app is installed and paired for the legs once, at P1c
  step 8, after the suite's last run, with C22c's install-and-pair command (D2-30, D2-31).
- **L0, in its session, before merge** (merge step 2, on the rebased committed tree): the full
  `scripts/gates/ci-checks` (with it the full `test:e2e` run and its budget's measurement), the
  acceptance command again on that tree (for C21, the rule in C21's Command), the emulator suite
  (the `device-tester` run above) when the chunk has a device part, and, **once per
  chunk touching `packages/core`**, the record-only Stryker `--mutate` run on its diff, its score
  written in the chunk's report, not repeated after a rebase or redo (BUILD-v55 §5.6 (a), s7-r2
  decision 1). The command is Stryker's own CLI on the repo's config, not `pnpm test:mutate` (which
  runs the full pass and takes no file list): `npx stryker run --mutate <the chunk's changed
packages/core/src files, comma-separated>`. The score goes in a `gates[]` entry named
  `mutation-diff score <s>` (`result: pass`, since it is record-only) with Stryker's JSON report
  beside the report as an evidence file (D2-37).
- A chunk whose device part didn't run (no device up, `device-busy`) is not ready and doesn't merge;
  L0 retries it later (plan-v0.1 header, S4-F02; a skip is never a pass, BUILD-v55 §5.4).

### Repos labels and the pin (BUILD-v55 §8 "Two repos", carried from plan-v0.1)

Chunks are `repo:travel-app` unless named `repo:both` below; an L1 that finds its chunk needs the data
side says so in `deviationsFromPlan` and L0 moves the label (BUILD-v55 §7.2). **The pin moves only
when the data needs a newer CLI**, through merge step 7's travel-data form (L0 commits `trip-app.sha`
on the travel-data chunk branch once the travel-app half is green). **It also moves at release**, in
the pre-tag driver unit P1a (BUILD-v55 §8 stage 6 step 1.1), and **the push sender's pin moves with it**
(BUILD-v55 §9, s7-r2 decision 3; route: R7-13; this plan's default, the host following the pin
itself, is L0's call D2-09, set up in U1).

### Chunk issues

L0 creates each chunk's issue with BUILD-v55 §4.1's labels (`tier:N`, `milestone:v0.2`, `stage:7`,
`repo:<…>`) before dispatching its L1; `<n>` is the issue number and `<chunk>` in paths is
`<n>-<slug>` (plan-v0.1 D-19). C17…C29 are this plan's labels only; each `<slug>` is L0's choice
when it creates the issue, a few words from the item's title (as in v0.1). The `tier:N`, `stage:7` and `repo:<…>` labels exist since M1;
`milestone:v0.2` does not yet, so L0 creates it with `gh label create milestone:v0.2` (a form
`guard-git` allows the main session) before the first issue.

**Non-chunk units** (U1, P1a–P1c, P2–P7, P1a step 0's flip, the P2 preparation, P7's ratchet) follow v0.1's
form (`chunk/s6-pin-rc`, `chunk/s7-preflight`): no issue; any branch, in either repo, is
`chunk/s7-<slug>` (`-2`, `-3` on a redo), merged through L0's merge procedure; the unit's report
or record is `.ai/reports/s7-<slug>.json`, valid against `chunk-report.schema.json` (as
`s2-phone-prep.json` is), with the evidence files it names beside it; since such a unit is "not
routed by tier: an L0 unit" (`.ai/routing.md` "Units that are not chunks"), its report holds
`tier: 0` and that phrase, with the row's name, as `tierRationale` (D2-37); the tag's record is
`.ai/reports/tag-v0.2.0.txt` (as `tag-v0.1.0.txt`). Each unit below names its slug.

### End condition (stage-7 exit)

Every chunk C17–C29 merged and `U1` done, then the pre-tag units P1–P7 in order (below), ending in
the `v0.2.0` tag (P1 is the three driver units P1a, P1b, P1c; D2-43). "Phase-2 scope shown" means each phase-2 bullet's chunk acceptance is green on
`main` after C29 merges; the mapping is in "Scope coverage" below. Nobody re-runs the acceptance
commands as a separate step: every chunk's tests join `pnpm test`, `test:cli`, `test:golden`,
`test:e2e` or the device suite, which L0's full `ci-checks` runs before every later merge, and P1a
runs on the RC (its `ci.yml` push run, step 5; the device suite, step 3; C21's suite in the release
e2e run, step 5).

### GVP refs for core chunks (travel-app CLAUDE.md "Git"; BUILD-v55 §7.1)

A `feat`/`fix` in `packages/core` carries a `Refs:` trailer. Each chunk's starting ids, from
`.gvp/library/design.yaml` by Decision name (Claude's reading; the chunk's spec gate adds any
others it finds, and a new Decision it records):

| Chunk  | Refs                                                                                   |
| ------ | -------------------------------------------------------------------------------------- |
| C18    | design:D46, design:D47, design:D48, design:D51, design:D61                             |
| C19    | design:D112, design:D116, design:D117, design:D121                                     |
| C20    | design:D108, design:D112, design:D114, design:D118                                     |
| C22a–c | design:D112, design:D207 (each split chunk that touches `packages/core`)               |
| C25a–b | design:D53, design:D119, design:D164 (each split chunk that touches `packages/core`)   |
| C27    | design:D56, design:D60, design:D63, design:D129, design:D134, design:D135, design:D137 |
| C28    | design:D129, design:D207                                                               |

---

## Items

Field key: **Deliverable** · **Acceptance** (observable; the thing asserted on) · **Command** · **Device
part** · **Tier** · **Repos** · **Unit** (driver/interactive) · **Depends on** · **Residue/flags**.
Every chunk also passes "Every item's gates" above.

### C17 · machinery: the mutation-floor gate's tolerance and ratchet; the interactive ceiling and oversight launch; the headless host guard

The token-accounting items are checked against the report itself: `.ai/reports/v0.1-token-accounting.md`
§6 "Recommendations for v0.2 (measured)", which is gitignored and lives only in the main checkout
(S7P-06). Its recommendation 1 (keep build:D19 and the 150k ceiling) and 5 (no work on subagent
startup) need nothing; recommendation 2 (ci-checks out of subagents) is already in
`chunk-supervisor.md`, `implementer.md` and `.ai/routing.md` at e976822 (dde58ed), so v0.1's item
"align the agent files with decision 24" is dropped (D2-08).

- **Deliverable:**
  1. `scripts/gates/mutation-floor` reads `.ai/mutation-floor.json`'s `tolerance` and implements
     BUILD-v55 §5.6 (b)–(c): with `blocking: true`, exit non-zero only when the score is below
     `floor − tolerance`; a `--ratchet <score>` mode (or equivalent; the name is the L1's) that writes
     `floor = max(floor, score)` and never lowers it; a `--lower <score> --reason <text>` path for
     §5.6 (d) that is the only way the floor falls, recording the reason in the file under a
     `lowered` key (`{from, to, reason}`), and refusing a score at or above `floor − tolerance`
     (§5.6 (d) lowers only a score that blocks; D2-21) (R7-14). `--lower` sets `floor` to
     `<score>` itself, so the same score then sits `tolerance` above the new `floor − tolerance` and
     P1a's restarted step 4 passes on it unless the score falls further (Claude's reading).
     `blocking` stays `false` here; P1a flips it (D2-01).
  2. **The interactive context ceiling** (report §6 recommendation 3). `.claude/hooks/context-ceiling.sh`
     already fires for the main session of any session started in the checkout, interactive or not,
     but its main-session text is the driver's ("the driver starts a fresh L0"). It gains a second
     main-session text when `TRIP_DRIVER` is unset: at the next step boundary, write the hand-off
     (STATE.md's Next action for an L0; a hand-off note in the reply for any other session) and tell
     the owner to start a fresh session from it. The ceiling stays 150k (recommendation 1;
     recommendation 3's range is ~150–200k).
  3. **Oversight and usage reviews start in the checkout** (report §6 recommendation 4: `7cceecea` ran
     from `~`, so the project's ceiling hook never loaded). A project hook can't fire in a session
     started elsewhere, so the fix is the entry point: a launcher script under `scripts/` (name the
     L1's) that starts the interactive session from the main checkout whatever the caller's cwd
     (the main checkout: the working tree of `git rev-parse --git-common-dir` for the checkout
     holding the script, so a chunk worktree resolves to the main checkout and CI's plain checkout
     to itself; D2-21), and
     the brief it passes tells the session to delegate log crunching (JSONL accounting) to a subagent
     (recommendation 4's second half). One launcher serves both oversight and usage reviews: the
     caller passes the review's own brief as an argument and the script prepends a fixed delegation
     paragraph to it (Claude's reading). `.ai/operating-rules.md` names the launcher. Sessions in other
     repos (the design agent in travel-data, recommendation 3's `ada2a727`) are not travel-app's
     machinery: L0 raises them outside this plan. The launcher is for oversight and usage-review
     sessions only, never L0: L0 is started by the driver or by the owner, and BUILD-v55 §3.1's "no
     launcher script" is about L0 (L0's call D2-45; the BUILD wording is residue R7P-11).
  4. **The headless host guard** (S7S-01; L0's call D2-12): a PreToolUse Bash guard in the style of
     `.claude/hooks/guard-git.sh` (a `.sh` wrapper over a `lib/*.mjs`, `onFailure: block`, wired in
     `.claude/settings.json`), or a rule in `guard-git.mjs` (the L1's choice), that with
     `TRIP_DRIVER=1` denies `ssh`, `scp` and `rsync` to a remote host (a `host:` or `user@host`
     operand, or `ssh` with any destination), with a `[guard:<name>]` message naming the allowed
     form: report the need to L0; the interactive unit does it. Local `rsync` (no remote operand) and
     everything without `TRIP_DRIVER` pass. `.ai/operating-rules.md` "My work needs the push
     sender's host" names it under _Caught by_; `.ai/gates.md` "Hooks are not gates" lists it.
  5. **A ratchet-only merge doesn't redeploy** (L0's call D2-35): `.github/workflows/pages.yml`'s
     `push` trigger gains `paths-ignore: ['.ai/**']` (or the equivalent), so a merge touching only
     `.ai/` (P7's ratchet, a `--lower` commit) starts no Pages run and the deployed `describe` keeps
     naming the tagged sha P7's `main` dispatch deployed (P7 dispatches `pages.yml` on `main` while
     `main`'s head is the tagged sha, not at the tag ref; D2-40).
- **Acceptance:** bats cases in `tests/` asserting, against fixture JSON: score = floor − 0.5 with
  `blocking: true` exits 0; score = floor − 1.5 exits non-zero; ratchet with a lower score leaves
  `floor` unchanged; ratchet with a higher score raises it; `--lower` without a reason is refused;
  `--lower` with a score at or above `floor − tolerance` is refused; `--lower` with a reason and a
  blocking score sets `floor` and writes `lowered.reason`; `deferred-gates.bats` still asserts
  `blocking: false`; a check (bats over the workflow file, reading it with node or `grep`, not `yq`,
  which neither the dev machine nor `ci.yml` has) that `pages.yml`'s
  `push` trigger still ignores `.ai/**` and keeps `workflow_dispatch`. In `tests/hooks/context-ceiling.bats`: main
  session over the ceiling with `TRIP_DRIVER=1` → the driver text (the existing case), without it →
  the interactive text. A bats case for the launcher (a stub `claude` on `PATH` records its cwd: the
  main checkout, from a cwd outside it; with the script run from a worktree of a fixture repo, the
  recorded cwd is the fixture's main working tree). Bite tests in `tests/hooks/` for the guard: with
  `TRIP_DRIVER=1`, `ssh host`, `scp f host:/x`, `rsync -a d user@host:/x` and the same inside a
  compound command are denied with the allowed form in the message; local `rsync -a a/ b/` passes;
  without `TRIP_DRIVER` all pass.
- **Command:** `pnpm test` (bats included).
- **Device part:** no. **Tier:** 1 ("Additions to existing machinery, with named stubbed cases",
  `.ai/routing.md`). **Repos:** `repo:travel-app`. **Unit:** driver. **Depends on:** none.
- **Residue/flags:** R7-14; S7P-06, S7S-01.

### C18 · core: recurring Task occurrences, overrides, the trip bound, stale recurring ticks [DESIGN-v25 §5.2, §5.5]

- **Deliverable:** `occurrences(task)` in `core` expanding the `CH1` subset (DAILY/WEEKLY,
  BYHOUR/BYDAY, INTERVAL, UNTIL) with `DTSTART` = first rule occurrence on or after
  max(trip.start, `window.from`) and `UNTIL` bounded by min(trip end, `window.to`) under the floating
  and `TZID` rules; overrides keyed by occurrence key (skip, changed `at`/`text`/zone), skipped
  occurrences dropped; validator rejection of an override whose `at` falls outside
  `[trip.start, trip.end]` ∩ `window`, and a warning for an orphan override key (DESIGN-v25 §5.2).
  Occurrence ticks by occurrence key; **a tick without `occurrence` on a Task with a `repeat` ticks no
  occurrence and is listed as stale in diagnostics** (DESIGN-v25 §5.2, SQ7-08), with a fixture.
  `trip resolve --json` shows a recurring Task's occurrences. A `trip occurrences <trip> <task>
--json` CLI command lists one Task's expanded occurrences (key, `at`, zone, override applied,
  ticked), the v0.2 face A seam `.ai/testing-strategy.md` names.
- **Acceptance:** the fast-check property "no Task occurrence after `trip.end`" over every fixture
  task and generated tasks (BUILD-v55 §5.6 unit row, §9 "carried from v50"); goldens of
  `trip resolve --explain` for a daily `BYHOUR=21` Task across a two-zone trip (last evening kept);
  an override-outside-trip fixture `trip validate` rejects (non-zero exit, message in JSON); the
  stale-tick fixture: face B `state.diagnostics()` lists the tick as stale and
  `state.resolvedTrip(id)`'s `ticks` show no ticked occurrence (both exist, `packages/test-bridge`);
  `test:cli` cases for `trip occurrences <trip> <task> --json` on the two-zone daily Task (every
  occurrence key listed, none after `trip.end`, a skipped override absent, a changed one showing its
  new `at`) and a non-zero exit with a JSON error for an unknown task.
- **Command:** `pnpm test && pnpm test:golden && pnpm test:cli && pnpm test:e2e -- <the chunk's
specs>` (the stale-tick case reads face B, so it is an e2e spec).
- **Device part:** no. **Tier:** 2, routine ("Core logic", `.ai/routing.md`). **Repos:**
  `repo:travel-app`. **Unit:** driver. **Depends on:** C17 (the procedure).
- **Residue/flags:** none.

### C19 · core: join code, room crypto, padding steps, bundle ordering by generation and watermark [DESIGN-v25 §10, §12.3, §12.4, §13.2]

- **Deliverable:** the versioned join code `trip1:` + raw JSON `{v, relay?, room, key, source?,
push: {senderUrl, vapidPublicKey, token}?}` parse/serialize in `core`, with the runtime allowlist
  check rejecting a relay or push sender host outside the allowlist with §10's message (DESIGN-v25
  §12.4; R7-10, its core half); topics derived from the room; AES-GCM with associated data binding the
  topic (Web Crypto and `node:crypto` from one module); padding to stated size steps before
  encryption, the op step one constant, recorded as a Decision (R7-02); `trip build` checks the
  bundle budget on the padded size too (R7-02 (b)); the bundle carries its fold `watermark` and a
  rebase generation (field name and source of truth recorded as a Decision, R7-11), the op-log
  rebase increments the generation, and a `core` ordering function: higher generation wins, then
  higher watermark, git wins a full tie (DESIGN-v25 §12.3 "Which bundle wins"). `trip pair` prints
  the join code QR (byte mode, ECC L; terminal-width fallback to a PNG/SVG or local HTML page,
  DESIGN-v25 §12.4).
- **Acceptance:** unit tests: a join code with a non-allowlisted relay URL is rejected with §10's
  message; encrypt/decrypt round-trips across Web Crypto and `node:crypto`; a ciphertext replayed on
  another topic fails to decrypt; N encryptions under one key (N stated in the test) carry N
  distinct IVs; a ciphertext decrypted with a wrong key fails; a ciphertext with a tampered
  authentication tag fails; padded sizes fall on the steps; a fold/bundle test across a
  simulated rebase where a post-rebase bundle with a lower watermark wins (R7-11's detection); a
  `trip build` test where a bundle under the budget unpadded but over it padded fails, on the git
  side (R7-02's detection, its git half; the MQTT half, that `trip push` gives the same verdict for
  the same bundle, is C20's case, which has the publisher; D2-22); `trip pair --json` output parses
  back to the same join code.
- **Command:** `pnpm test && pnpm test:cli`.
- **Device part:** no. **Tier:** 2, high-risk (core logic and a data-repo chunk; it orders bundles
  by generation and watermark and holds the room key). **Repos:** `repo:both`: the bundle gains fields the app's ordering
  needs, so the data side needs the newer CLI ("an app change that needs a bundle the pinned CLI
  can't build", BUILD-v55 §8 "Two repos"); the travel-data half is L0's pin bump only, at C19's
  merge (merge step 7's travel-data form, branch `chunk/<n>-<slug>` in travel-data), its
  acceptance travel-data's CI run green on that branch with the bumped pin. If C19's R7-11 Decision
  puts the generation's stored starting value in travel-data (rather than defaulting an absent
  generation to 0 until the first rebase), the L1 says so in `deviationsFromPlan` and L0 commits
  that file on the same travel-data branch with the pin bump (Claude's reading, hand-off r2 Q7).
  **Unit:** driver. **Depends on:** C17.
- **Residue/flags:** R7-02, R7-10, R7-11.

### C20 · app and CLI: `MqttTransport`, the live layer, `trip push` and `trip pull`, join-code pairing in the app [DESIGN-v25 §12.3, §12.5, §11.4]

- **Deliverable:** `MqttTransport` behind the `Transport` interface (DESIGN-v25 §12.5), lazy-loaded
  after first render, attaching its handler before `connect()` and buffering until the first `on()`;
  fixed `clientId`, `clean: false`, QoS 1 both ways, non-zero session expiry; receivers dedupe by op
  id; the bundle handler idempotent by `version`; one browsing context holds the connection (Web
  Locks, `steal: true` on visible, `AbortError` closes); the app applies C19's ordering and never
  swaps in an older bundle (DESIGN-v25 §12.3). `trip push` publishes the latest `bundle`-branch
  commit as the retained bundle (the "data updated" notify is added by C22b); `trip pull` drains the
  persistent session into `relayed-*`, commits, pushes, and retries a rejected push after a rebase
  on the remote (DESIGN-v25 §12.3, §11.4; s7-r2). The app's pairing screen accepts a join code (scan,
  then paste, as for the PAT) and shows §10's message for a non-allowlisted host (R7-10, its UI half).
- **Acceptance:** against a local broker (Mosquitto) in the test run, which C20 adds to
  `.github/workflows/ci.yml`'s apt line, since CI installs no broker today and runs the same
  `ci-checks` (D2-23); R7-02's MQTT half: `trip push` refuses the bundle C19's `trip build` test
  refuses (padded size over the budget), the same verdict as git; an op published while the CLI is
  disconnected is in `relayed-*` after `trip pull` (file content asserted) exactly once after a
  forced re-send; a queued op reaches a handler registered right after `connect()` (DESIGN-v25
  §12.5's named test); face B: two contexts, only one holds the lock, read through a face B
  accessor **C20 adds** (none reports the transport today; `state.transport()` or the L1's name,
  added to `AppHooks.state` in `packages/test-bridge`); a git bundle and an MQTT bundle with a higher watermark → the app's resolved
  bundle is the MQTT one, a tie → the git one, read through a second face B accessor **C20 adds**
  that reports the held bundle's source (`git`/`mqtt`), `version`, generation and watermark (the
  name is the L1's; D2-16); a `trip-drive` journey `fill`s a join code with a
  non-allowlisted relay and `screen` shows §10's message; `trip pull` against a remote that moved
  (stubbed) rebases and pushes (the local log asserted); `trip pull`'s commit message passes
  travel-data's `commit-msg` check, run on the message from a copy C20 vendors into travel-app at
  `tests/fixtures/travel-data/commit-msg` (CI runs the vendored copy); a parity check in L0's
  pre-merge `ci-checks` compares it with the sibling travel-data checkout's
  `scripts/gates/commit-msg`, and a missing sibling fails the check, never skips it (L0's call
  D2-46). Whether its
  push meets travel-data's `pre-push` hook, and whether a hook's refusal counts as a "rejected
  push", is residue R7P-07.
- **Command:** `pnpm test && pnpm test:cli && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no (the relay on a carrier was E1, stage-2 phone check, BUILD-v55 §5.4).
  **Tier:** 2, high-risk (adds CLI commands; applies bundle ordering; `trip pull` writes ops to the
  data repo). **Repos:** `repo:travel-app`. **Unit:** driver. **Depends on:** C19.
- **Residue/flags:** R7-10, R7P-07; D2-46; S7P-05 (`trip pull`'s own push; routed to stage 3, the plan
  assumes a relayed-ops commit is an "other writer").

### C21 · the broker integration suite on its sandbox branch [BUILD-v55 §4.5, §5.6 integration row]

- **Deliverable:** the broker suite behind `scripts/e2e/run`, under toxiproxy faults: a broker
  restart with autosave, overflow past `max_queued_messages`, a connection cut mid-publish, added
  latency; invariant: after each fault alone, every pair of faults, and N seeded random sequences of
  them (N and the seed recorded in the test), the fold of git plus the relay equals the fold of
  the ops published, no op lost from git, none applied twice (BUILD-v55 §4.5). L0, supervising the chunk, runs it **the
  way C10 ran the race test**: a sandbox worktree in travel-data-e2e on `spike/<n>-<slug>`
  (`git worktree add -B`), an L2 `spike-runner`, copies of what it tests taken from the chunk's tree,
  `wait-ci --branch spike/<n>-<slug>` (BUILD-v55 §4.5, §7.2). `scripts/e2e/run` installs and starts
  Mosquitto and toxiproxy itself, since `e2e.yml` only calls `bash scripts/e2e/run` and can't change
  without an interactive push (BUILD-v55 §4.5); the same script serves the sandbox run and P1a step
  5's release run. **Workers** (D2-24): the `test-author` writes the suite (the fault cases and
  the invariant), which is the tier's test-first step; the `implementer` builds the harness
  (`scripts/e2e/run`, the broker and toxiproxy set-up, the fold comparison) until the suite runs;
  the `spike-runner` runs it in the sandbox.
- **Acceptance:** **a green sandbox run on the chunk's final tree** (BUILD-v55 §4.5), its run URL and
  the invariant's per-fault assertion counts (non-zero) in the report.
- **Command:** the spike-runner's `wait-ci --branch spike/<n>-<slug>` result. **On the rebased
  tree** (L0 before merge): the sandbox run is repeated only if the rebase changes what the sandbox
  copies (`scripts/e2e/**`, the fold scripts, the CLI); otherwise the green run stands for the
  final tree. This is the rule decided at C10's merge (`.ai/reports/12-build-race.json`; residue
  R-11 in `.ai/residue/stage3.md`).
- **Device part:** no. **Tier:** 2, routine (an integration suite is a tool, and C10, the same route,
  was tier 2; S7S-04, `.ai/routing.md` row updated). **Repos:** `repo:travel-app` (the sandbox branch is a test
  route, not a third repo's merge; plan-v0.1 "Merge rule"). **Unit:** driver. **Depends on:** C20.
- **Residue/flags:** none.

### C22a · `trip reminders serve`: the push sender [DESIGN-v25 §14.1, §10.2]

C22 is split three ways, each its own chunk, issue, report and merge, with edges C22a → C22b → C22c
(L0's call D2-41): one session can't hold the sender, the client and the device install under the
150k ceiling.

- **Deliverable:** `trip reminders serve`: the four endpoints of DESIGN-v25 §14.1's table (subscribe;
  queue put / replace / delete by occurrence id; notify; sender-token registration), routes and
  payload shapes defined once in `core` and used by the app and the CLI (R7-08); every call
  authenticated (push sender token for the device, operator credential for `trip push`/`trip pair`),
  unauthenticated calls rejected apart from the CORS preflight; CORS for the allowlisted app origin;
  VAPID private key from its environment; `Urgency: high` on every send; "data updated" coalesced to
  at most one per N minutes (a sender setting); it reads no data and holds no data credential
  (DESIGN-v25 §14.1). Storage of subscriptions, sealed items and the delivery log; delivery of
  stored sealed items at their delivery time (the device side is C28). **An authenticated route that
  reports the sender's travel-app sha**, called with the operator credential (D2-03; S7P-02). Token
  registration rotates: a second registration for the same pairing revokes the first token. **A
  test-mode clock seam** (L0's call D2-32): an injected clock, present only in R7P-03's test mode
  (the deployed sender runs on the real clock), so a test can advance the sender's delivery loop
  with the page's clock; C28's no-dummy-push test uses it.
- **Acceptance:** contract tests in `core` for the route and payload definitions (R7-08's detection,
  its sender half; C22b exercises them from both clients); CLI e2e against a local `trip reminders
serve`, called directly: an unauthenticated call → 401 (or the L1's stated status), the preflight
  → 2xx with CORS headers; two notifies within N minutes → one send in the delivery log; a token
  registered then re-registered → the old token is refused; the sha route returns the build's sha;
  the sender in test mode with its clock advanced past a stored item's delivery time delivers it (the
  delivery log asserted) without real time passing.
- **Command:** `pnpm test && pnpm test:cli`.
- **Device part:** no. **Tier:** 2, high-risk (a CLI command that holds credentials: the operator
  credential, the push sender token, the VAPID key). **Repos:** `repo:travel-app`. **Unit:**
  driver. **Issue and report:** its own issue; `.ai/reports/<n>-<slug>.json`. **Depends on:** C19
  (join code `push` block).
- **Residue/flags:** R7-08, R7P-03; S7P-02 (the sha route also goes to stage 3 as a DESIGN-v25
  §14.1 table row; D2-11); D2-41.

### C22b · the sender's clients: the Doorbell, data-updated pushes, `trip push`'s notify, `trip pair`'s token [DESIGN-v25 §12.3 (3), §14.1]

- **Deliverable:** `trip push` sends the notify after publishing; `trip pair` registers (and on
  re-pairing rotates) the push sender token, both through C22a's shared route definitions. App: the
  `Doorbell` seam (DESIGN-v25 §12.3 (3) and §14.1); with `config.push` set and notifications on, the
  app holds a push subscription for data-updated pings and re-POSTs on `pushsubscriptionchange`; the
  service worker calls `showNotification` on every push, and a data-updated push fetches the bundle
  then shows "trip updated" (DESIGN-v25 §14.1).
- **Acceptance:** the `core` contract tests exercised from both the app's client and the CLI (R7-08's
  detection, its client half); CLI e2e against a local `trip reminders serve`: `trip push` → one
  notify in the delivery log; `trip pair` then a re-pair → the old token is refused; **a
  cross-credential refusal per route**: the push sender token on each operator-credential route and
  the operator credential on each device route are refused, one case per route. Face C: a
  subscribed page receives a data-updated push fired through CDP (`trip-drive`'s
  `firePush(payload)`) and its `notifications()` (which reads `registration.getNotifications()`)
  shows "trip updated" after the bundle fetch.
- **Command:** `pnpm test && pnpm test:cli && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no (C22c's). **Tier:** 2, high-risk (it sends and rotates the push sender token
  and the operator credential). **Repos:** `repo:travel-app`. **Unit:** driver. **Issue and
  report:** its own issue; `.ai/reports/<n>-<slug>.json`. **Depends on:** C22a; C20 (`trip push`).
- **Residue/flags:** R7-08, R7P-03; D2-41.

### C22c · the install-and-pair command and the push device part [BUILD-v55 §5.4; DESIGN-v25 §14.1]

- **Deliverable** (L0's call D2-30): **the install-and-pair command** (a `trip-drive` verb or a
  `scripts/` entry, the L1's choice and name): installs the app at a given URL (default the
  deployment's) as a WebAPK on `trip-main` through `scripts/avd-run`, pairs it with
  `~/.config/trip/test-pat` and the stored join code (where it is stored: residue R7P-08), and turns
  notifications on (C25b adds its location step). It fails visibly (non-zero exit, a message naming
  the URL) when the app isn't reachable. U1, P1c step 8 and the legs use it; a `device-tester` runs
  it and never writes it. The device part below, a new item in `tests/device-suite/run.mjs`.
- **Acceptance:** the install-and-pair command pointed at an unreachable URL exits non-zero naming
  the URL (its bite); the device part green.
- **Command:** `pnpm test && pnpm test:cli`.
- **Device part: yes:** a data-updated push to the installed WebAPK on the emulator, its notification
  read through C12's **notification-parsing** adapter (`dumpsys notification --noredact`)
  (BUILD-v55 §5.4 "The pre-tag device run": "notification parsing with the push / sealed-queue
  item"; D2-07). **The device-part sender:** a local `trip reminders serve` run by the suite, with a
  VAPID key pair generated for the run, reached from the emulator over `adb reverse`; the WebAPK is
  the device suite's test build at `http://localhost:8731`, and its subscription is a real FCM
  endpoint, so the push travels through FCM (spike 3 §10–11). R7P-03's recording fake applies to
  face C and the CLI e2e only, never to a device part. The deployed sender is not used before U1.
  The device part installs and pairs its WebAPK once through the install-and-pair command, pointed
  at the test build and the local sender's join code, so the command is proven on `trip-main` before
  U1 needs it.
- **Tier:** 2, high-risk (it handles the test PAT and the join code's room key and token).
  **Repos:** `repo:travel-app`. **Unit:** driver. **Issue and report:** its own issue;
  `.ai/reports/<n>-<slug>.json`. **Depends on:** C22b.
- **Residue/flags:** R7P-08; D2-30, D2-41.

### U1 · interactive: the push sender's deployment and the test places [BUILD-v55 §9; DEPLOY-v14 "Push sender", "Data import"]

- **When:** the first unit after C22c merges ("early in v0.2, once `trip reminders serve` exists",
  BUILD-v55 §9; U1 needs C22a's sender, C22b's `trip push` notify and C22c's install-and-pair
  command). The unit that merges C22c sets STATE.md's Next action to U1; the driver exits on
  its own before any interactive Next action (BUILD-v55 §3.1), so it stops there. A chunk already
  dispatched keeps its worktree and resumes after U1; none is dispatched in between, and none runs
  during the sitting. Slug `s7-sender-deploy`.
- **Steps** (BUILD-v55 §9, DEPLOY-v14), with the `server-management` and `changelog` skills: 0. **bump the pin first** (L0's call D2-29): U1's L0 bumps travel-data's `trip-app.sha` to
  travel-app `main`'s head through merge step 7's travel-data form (BUILD-v55 §6), on its own
  branch `chunk/s7-sender-pin` (D2-36), merged with its CI green before step 1, so the sha step 1
  deploys and the pin step 5's timer reads are one sha;
  1. deploy `trip reminders serve` at that pinned sha (travel-app `main`'s head) to the push sender's host: the service
     unit, the nginx vhost with TLS and `limit_req` on every endpoint, CORS preflight passed through,
     DNS through the deployment's DNS provider (DEPLOY-v14 names it; the unit checks whether the
     wildcard already covers the name);
  2. generate the VAPID key pair (private half in the sender's environment);
  3. create the operator credential (CLI half in the operator's CLI config, the sender's half in its
     environment) and record the exact file and variable names in DEPLOY;
  4. check the relay broker on the same host and set up only what is missing;
  5. **set up R7-13's route** (how the sender's pin move reaches the host). This plan's default (L0's
     call D2-09) is **the host-side follow**: a timer on the host reads travel-data `main`'s
     `trip-app.sha` and, when it differs from the running sha, redeploys the pinned sha; set up and
     recorded here, with where the pin is read from and the timer's name. travel-data is private,
     so the timer reads it with **a read-only deploy key on travel-data**, created in this step with
     the owner present and used only by the timer to read `trip-app.sha` on `main`; L0 can't create it
     (`guard-git` denies a mutating `gh api`), so U1 prints the owner's `gh repo deploy-key add`
     command (read-only, the timer's public key, a title naming the timer), as step 6 does for the
     variables, and the owner runs it; U1 records in DEPLOY where the key lives (L0's call D2-17). The key reads all of travel-data, which DESIGN-v25
     §14.1 ("holds no data credential") and DEPLOY-v14 "Secrets" ("Removed in v12") rule out, so
     before creating it U1's L0 puts the trade-off to the owner in plain words: the host can read all
     trip data, against an interactive step at every pin bump. If he declines, U1 takes the
     interactive-step route below; if he accepts, DEPLOY-v15 records the key as provisioned for the
     pin read only, and the DESIGN-v25 §14.1 wording goes to stage 3's next pass (D2-17). The timer
     is enabled only after step 0's merge, so its first run is a no-op on the same sha. BUILD-v55 §9 leaves the
     route to this unit: if it chooses an interactive step at each bump instead, it records why, and
     P1a gains that step. **R7-06**: the host name, install/config/state paths and the service unit's
     name; whether `trip pull` runs by hand or on a timer (DEPLOY-v14 "`trip pull`"). All recorded in
     DEPLOY before step 6 (R7P-01 for how DEPLOY is revised);
  6. print the owner's four `gh variable set` commands (`RELAY_URL`, `RELAY_TOPIC_ROOT`,
     `PUSH_SENDER_URL`, `VAPID_PUBLIC_KEY`); the owner runs them; Claude re-runs `pages.yml`;
     then Claude runs `trip pair` for the deployment (with its `push` block) and C22c's
     install-and-pair command (D2-30), which installs the deployed app on `trip-main` as a WebAPK,
     pairs it with `~/.config/trip/test-pat` and that join code, and turns notifications on. This
     pairing is only U1's own check and is expected to be lost: the next device-suite run uninstalls
     it, and P1c step 8's `trip pair` rotates the room, key and token (DESIGN-v25 §12.4; D2-31);
  7. hand-edit the agent-authored **test Activity and test Location placed by coordinates** into the
     deployment's data, the owner giving a spot near home (BUILD-v55 §9; DEPLOY-v14 data-import
     table), merged into travel-data through L0's merge procedure with `trip validate` green. The test
     places and DEPLOY-v15 go on one travel-data branch, `chunk/s7-sender-deploy`, merged once at the
     end (D2-36).
- **Acceptance (observable):** from this machine: TLS reachable on the sender's URL; an
  unauthenticated call refused; a burst over `limit_req` gets 429 (or nginx's configured status); the
  sha route (operator credential) returns the deployed sha, equal to travel-data `main`'s
  `trip-app.sha` after step 0; the follow timer, run once by hand, reads that same pin, leaves the sha
  unchanged and logs the read; **the follow redeploys once**: the pin moved to a scratch sha (or the
  host pointed at a scratch branch holding a no-op commit), the sha route reports the scratch sha
  within the poll bound (twice the timer period plus the deploy time), then the pin moved back and
  the sha route reports the pinned sha again within the same bound; **the deploy key's scope**:
  `gh api repos/<owner>/<repo>/keys` on travel-data shows exactly one key, with `read_only: true`,
  and the key file's mode (`600` or stricter) and owner (the timer's user) on the host are checked,
  the result recorded in DEPLOY-v15 (if DEPLOY can't change in this unit, in U1's report and the
  stage-7 residue file, for travel-data's next design pass); a test notify via `trip push` lands as a
  notification on the emulator's installed WebAPK paired with the deployed app; the deployed
  `config.json` names the four values; travel-data `main` holds the test Activity and Location and
  its CI is green; DEPLOY records items 3 and 5; the host's change log has the entries.
- **Unit:** interactive (owner present). **Depends on:** C22a (the sender) and C22c (the
  install-and-pair command; with it C22b's notify) merged; C20 (`trip push`).
- **Residue/flags:** R7-06, R7-13, R7P-01; S7P-01 (D2-09, D2-17, D2-29, D2-30, D2-36).

### C23b · settings core: profiles, qualifiers, params → settings, CEL `settings`/`location`, `trip validate` on the registry [DESIGN-v25 §15.5, §15.9]

C23 is split in two, each its own chunk, issue, report and merge, C23b first because C23a's
generated pages render the schema and params C23b defines (L0's call D2-42).

- **Deliverable:** the `profiles` collection with `ui.profiles` concatenation, `extends` with a cycle
  check, same-ID replacement, the "profile may only set keys its selecting level allows" warning;
  qualifiers (`qualifiers: ["scheme","mode"]`); scorer and View `params` → generated settings
  entries in the registry (`scorer.<name>.<param>`); CEL `settings` (typed) and `location` populated
  (DESIGN-v25 §15.5). **`trip validate` reads the settings registry**, so a user settings file
  setting `ui.rating_steppers` no longer warns "unknown field", and a truly unknown key still warns
  (the queued v0.1 defect). The read-time migration runner is not built (DESIGN-v25 §21 phase 2).
- **Acceptance:** `trip validate` on a fixture user settings file with `ui.rating_steppers` → no
  warning; with `ui.no_such_key` → one "unknown" warning (JSON asserted). Unit: profile stacking and
  cycle check; a qualifier-selected profile applies only under its scheme and mode; a View param set
  in the settings layer changes the View's CEL result; CEL `settings` reads a typed value.
- **Command:** `pnpm test && pnpm test:cli`.
- **Device part:** no. **Tier:** 2, routine ("App features that add a CLI command": it changes
  `trip validate`). **Repos:** `repo:travel-app`. **Unit:** driver. **Issue and report:** its own
  issue; `.ai/reports/<n>-<slug>.json`. **Depends on:** C17.
- **Residue/flags:** none (the `ui.rating_steppers` warning closed here); D2-42.

### C23a · the generated settings pages [DESIGN-v25 §15.5, §15.9]

- **Deliverable:** settings pages generated from the `registerSettings` registry and
  `settings.schema.json` (with C23b's params entries), placed by `section` per DESIGN-v25 §15.9's
  table; search, modified-only filter, reset per setting / section / everything; export and import
  of settings and layouts. The raw-JSON view stays, under Data & sync › Advanced (closes UX-8: raw
  JSON is no longer the settings UI). **C23a registers the theme selector keys** of DESIGN-v25
  §15.5's UI row, `ui.theme.scheme`, `ui.theme.mode` (default auto) and `ui.theme.density` (default
  comfortable), in `defaults/settings/ui.json` (which holds only `ui.profiles`, `ui.rating_steppers`
  and `ui.tab_cap` today), so the search below has a target; the density profiles are C24's. The
  table's other unregistered keys are registered by the chunk that first reads them (D2-38).
- **Acceptance:** face C journey: open Settings → search "density" → one result
  (`ui.theme.density`); change it → modified-only lists it → reset → gone; export then import into a
  fresh context → `state.settings.resolve(key)` returns the same value and layer for the changed key
  in both contexts; a View param edited on its generated settings page changes the View's result on
  screen. Visual and axe at the new checkpoints: one per screen the chunk's journeys reach that
  `.ai/gates.md` "Journey checkpoints" doesn't list yet (each generated settings section page, the
  search results and the raw-JSON view; residue R-02's rule, one checkpoint per screen), added to
  that list by the chunk with its baselines (as C13, C15 and chunk 26 did).
- **Command:** `pnpm test && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no. **Tier:** 2, routine (kept from C23). **Repos:** `repo:travel-app`. **Unit:**
  driver. **Issue and report:** its own issue; `.ai/reports/<n>-<slug>.json`. **Depends on:** C23b.
- **Residue/flags:** none (UX-8 closed here); D2-42.

### C24 · themes: Theme › Advanced, contrast warnings, Aqua, three densities, no-flash boot, the visual matrix [DESIGN-v25 §15.8; BUILD-v55 §5.3]

- **Deliverable:** the token editor generated from the token registry, by label, grouped by
  `section`, a picker per `token_kind`; per-(scheme, mode) device overrides with "reset to scheme
  default" and "reset all"; theme export/import; the live WCAG contrast warning on the pairs the L1
  lists in the registry (R7-04); the Aqua scheme (`defaults/profiles/aqua.json`, light and dark);
  densities `compact`, `comfortable`, `big` (big ≥ 48 px hit target); the picker shows the winning
  level and "make this my default"; the inline boot script allowed by CSP hash applying the cached
  resolved tokens before first paint (DESIGN-v25 §15.8). The visual/axe matrix becomes BUILD-v55
  §5.3's: every checkpoint in the default scheme and density, light and dark; **one representative
  journey** across Aqua and the other two densities (the L1 names it, R7P-02). The matrix covers
  every checkpoint present when C24 merges; a page chunk merging after C24 adds its own checkpoints
  to the matrix (its acceptance says so). `test:e2e`'s budget is re-measured and re-set by L0 at
  this chunk's merge, still a warning (BUILD-v55 §5.3; D2-25).
- **Acceptance:** face C: pick Aqua, dark, big → computed style of a row (`trip-drive inspect`) shows the Aqua dark surface
  token and a hit target ≥ 48 px; override one Aqua-dark token → Aqua-light unchanged; reload with
  the network throttled (no `trip-drive` throttling verb exists yet: C24 adds it, or throttles
  through CDP in its spec) → the first paint's computed background equals the cached token (no flash;
  asserted from a `performance` mark or the L1's equivalent); a token pair below 4.5:1 shows the
  warning text. The CSP golden updated with the boot script's hash. Visual baselines for the matrix
  committed. **The new `test:e2e` budget is L0's merge step, not C24's acceptance** (D2-25;
  `.ai/gates.md` "Journey checkpoints" gives the re-set to the chunk that lands the densities):
  L0 times `test:e2e` on the chunk's tree once the matrix's baselines are in (the e2e tier alone,
  not a full `ci-checks`) and the budget commit, the new number at v0.1's 1.25 × measured in both
  `.ai/gates.md`'s `test:e2e` row and the `TEST_E2E_BUDGET` default in `scripts/test-tier`, goes in
  with the chunk's last fix commit, before L0's measuring `ci-checks` run on the rebased tree, so it
  doesn't cost a second full run; that run's measurement confirms the new budget holds, and only a
  measurement over it sends the number back for another commit and run (Claude's reading).
- **Command:** `pnpm test && pnpm test:golden && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no. **Tier:** 2, high-risk (the boot script changes the CSP, which build:D19
  makes high-risk; D2-14). **Repos:** `repo:travel-app`. **Unit:** driver. **Depends on:** C23a.
- **Residue/flags:** R7-04, R7P-02.

### C25a · Location Service, detection, Visits, check-ins, revisit filters [DESIGN-v25 §16, §5.4]

C25 is split in two, each its own chunk, issue, report and merge, with the edge C25a → C25b (L0's
call D2-42).

- **Deliverable:** one `LocationService` behind the `LocationProvider` seam (`watch`, `stop`,
  `permissionState`), the app-level setting authoritative, per DESIGN-v25 §16.1's permission table;
  foreground detection per §16.2 (candidates by `checkin.candidates`, place match, time match with
  §16.2's `duration`, suppression by trip-day, snooze, "Don't ask" stored as an op); the check-in
  sheet (Check in / Not now / Don't ask, optional enjoyment rating); manual "Check in" and "Add
  visit…" (§16.3); visits as ops with `source`; CEL `visit_count` and `last_visit`.
- **Acceptance:** face C with a geo world control **C25a adds** (face B `world.setLocation(...)`,
  named in `.ai/testing-strategy.md` face B but not built; `WorldCalls` has only `setClock`,
  `advance`, `expirePat`): a route played into a fixture Activity's radius for
  `checkin.dwell_min` and `min_fixes` → the sheet shows (`screen`); Check in → a visit op in the
  outbox with `source: geo-prompt`; the same place again that trip-day → no sheet; app setting off
  with permission granted → no `watchPosition` call (a face B read **C25a adds**, e.g. the
  `LocationService`'s `permissionState` and watch count; the name is the L1's). The visit op is read
  through `state.outbox()`. Unit tests per kind for duration and trip-day (R7-03). **Data:** face C
  uses a fixture Activity with coordinates in the test fixtures (deployment data, U1's test Activity
  included, stays out of travel-app). If C25a merges after C24, its new checkpoints (the check-in
  sheet) join C24's matrix with their baselines.
- **Command:** `pnpm test && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no (C25b's). **Tier:** 2, routine (it adds face B world and read calls, a tool;
  and the detection heuristic is fixed by DESIGN-v25 §16.2 and R7-03). **Repos:**
  `repo:travel-app`. **Unit:** driver. **Issue and report:** its own issue;
  `.ai/reports/<n>-<slug>.json`. **Depends on:** C23a (settings), C18 (trip-day and Task model
  unchanged; listed for the trip-context rule).
- **Residue/flags:** R7-03; R7P-05 (where fix accuracy and drift are read, for P5: C25a takes the
  guess); D2-42.

### C25b · the first-run page, the install-prompt and location permission adapters, install-and-pair's location step, the `avd-throwaway` leg [DESIGN-v25 §15.7, §16.1; BUILD-v55 §5.4]

- **Deliverable:** the first-run page (pairing or sources, location, notifications, rating
  steppers, `calendar.home_tz` prefilled only when unset; everything repeated in Settings, §15.7),
  its pairing step on C20's pairing screen and its notifications step on C22b's subscription. **Also
  C25b's:** the axe region check covering the not-paired shell and the pairing screen (closes
  UX27-1). **Two new device adapters** in `tests/device-suite/adapters.mjs`, with stubbed bats in
  `device-adapters.bats` (C12 didn't build them: `grantNotifications` grants only
  `POST_NOTIFICATIONS` and `installWebApk` goes through Chrome's menu): the native **install-prompt**
  adapter (`beforeinstallprompt`, the native install dialog via `uiautomator`) and the location
  **permission-dialog** adapter (granting location from a user tap). **Install-and-pair's location
  step:** C22c's install-and-pair command gains a step that turns the deployed app's location
  setting on and grants the location permission through the permission-dialog adapter, so the legs'
  install has location on.
- **Acceptance:** first-run journey from a fresh context reaches the trip page and
  `calendar.home_tz` equals the device zone; a second run leaves it. Axe passes on the not-paired
  shell and the pairing screen checkpoints, with baselines for the pairing screen as C20 left it.
  The two adapters' bats green against stubbed `adb`/`uiautomator` output (each adapter's bite: a
  missing dialog fails visibly). The install-and-pair command's location step, run in the device
  part, leaves the app's location setting on and `permissionState` granted. If C25b merges after
  C24, its new checkpoints join C24's matrix with their baselines.
- **Command:** `pnpm test && pnpm test:e2e -- <the chunk's specs>` (the adapters' bats are in
  `pnpm test`).
- **Device part: yes** (D2-07): on a throwaway AVD, the first-run journey with the new
  **install-prompt** adapter and C12's **`typeText`**; on `trip-main`, the new location
  **permission-dialog** adapter granting location from a user tap, then an `adb emu geo fix` route
  raising C25a's sheet in the WebAPK (BUILD-v55 §5.4 "The pre-tag device run"). The throwaway-AVD
  leg can't run under `pnpm test:device` (which runs only on `trip-main`), so **C25b extends
  `scripts/test-device` with an `avd-throwaway` leg**: after the `trip-main` suite, it runs the
  first-run item on a fresh AVD through `scripts/avd-throwaway`, and its result joins the suite's
  `device: <item> pass|fail` lines and exit code; P1a step 3 then runs it with everything else
  (D2-20). **Data:** the device leg's WebAPK carries the device suite's fixture
  (`tests/device-suite/fixture.mjs`), to which C25b adds an Activity at the `geo fix` route's end,
  on a trip whose dates cover the emulator's clock, so the candidate is on an active trip.
- **Tier:** 2, routine (kept from C25: device adapters and a test leg are tools). **Repos:**
  `repo:travel-app`. **Unit:** driver. **Issue and report:** its own issue;
  `.ai/reports/<n>-<slug>.json`. **Depends on:** C25a; C20 (the pairing screen the first run uses
  and C25b baselines); C22c (the first run's notifications step and the install-and-pair command it
  extends).
- **Residue/flags:** D2-20, D2-42.

### C26 · Stuff To Do: the `now` View, scorers, sections, `geo`, the Active tabs, MiniSearch [DESIGN-v25 §15.4, §10 Search]

- **Deliverable:** `defaults/views/now.json` with its CEL `where`, the `things-to-do` row schema and
  section placement recorded as Decisions before the journey baseline (R7-05); scorers
  `relevance` (default), `time`, `distance`, `priority` in `defaults/scorers/`; sections Now/next,
  Due, Nearby, Optional; undated-last (`undated_last`); dated-only time filter; the manual location
  override; one-tap capture into `trip.optional_activities`; the Active trips / Active todos tabs;
  MiniSearch over collections only (DESIGN-v25 §15.4, §10 Search; §21). Tasks from every
  task-relevant trip, with C18's occurrences (DESIGN-v25 §5.2).
- **Acceptance:** a face B read of the `now` View's sections **C26 adds** (no View query accessor
  exists; the name is the L1's), on a fixture with `world.setClock` and C25a's `world.setLocation`: a Task due in 47 h is in Due, 49 h is not (`due_hours` 48); an undated Activity 1.5 km away
  is in Nearby, 2.5 km is not; dated rows precede undated; changing `todo.prep_horizon_days` moves a
  prep Task in or out. Face C journey: search "lodging" → the Task row; capture an Activity → an op
  adding it to `optional_activities`. Visual/axe at the page's checkpoints. If this chunk merges after C24, its new checkpoints join C24's matrix with their baselines.
- **Command:** `pnpm test && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no. **Tier:** 2, routine, not tier 3 (`.ai/routing.md` makes scoring work tier 3 by
  default; DESIGN-v25 §15.4 fixes the sections' thresholds, so the spec gate decides: if §15.4 leaves
  an ordering open that changes what a user sees, the chunk stops and re-routes; D2-15).
  **Repos:** `repo:travel-app`. **Unit:** driver.
  **Depends on:** C18, C23b (params as settings), C25a (`location`).
- **Residue/flags:** R7-05.

### C27 · reminders: time, location and both; the in-app layer; `.ics` export [DESIGN-v25 §14.1, §14.2, §5.2]

- **Deliverable:** the Task's optional location half (field name recorded as a Decision and in
  `hypotheses` before any data uses it, R7-01); the one reminder-time rule (timed: `at −
calendar.task_alarm_minutes`; date-only: `calendar.allday_alarm_time`; time-and-location: the
  location check runs at that time) (DESIGN-v25 §14.1, s7-r2); the in-app layer (due items rise, a
  banner on open; occurrence id as the notification tag); location-only reminders firing on the
  foreground check; a passed time-and-location reminder shown as **missed** at the next open;
  `core`'s `toICS()` per DESIGN-v25 §14.2's mapping (VEVENT/VTODO/both, UIDs, bounded `DTSTART`/
  `UNTIL`, expanded series with skips or overrides, routines without `VALARM`, time encoding);
  "Add to calendar" for an item or a whole trip through the share sheet or a download; "trip dates
  changed: re-export"; `calendar.mode` offering only `export` (s7-r2).
- **Acceptance:** ICS goldens (LF-stored) for each mapping case, accepted by two parsers that agree
  (BUILD-v55 §5.5); unit: reminder times for timed, date-only and time-and-location Tasks; a skip
  silences the in-app reminder; face C with `world.setClock`/`world.advance` and C25a's
  `world.setLocation`: a location-only Task fires when the route reaches its Location
  (`trip-drive`'s `notifications()` or the banner in `screen`); a
  time-and-location Task whose time passed while closed shows "missed" on open; Settings shows
  `calendar.mode` with one option; "Add to calendar" on a whole trip (the download path; Chromium
  under Playwright has no share sheet) → a downloaded `.ics` whose body equals `toICS()` for that
  trip; after the trip's dates change, the "trip dates changed: re-export" prompt shows in
  `screen`, and taking it downloads the `.ics` with the new dates. If this chunk merges after C24, its new checkpoints join C24's matrix with their baselines.
- **Command:** `pnpm test && pnpm test:golden && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no (`download-and-open <file.ics>` into Google Calendar on `trip-main` is offered
  by BUILD-v55 §5.3; the L1 may add it; E2 stands on the stage-2 phone check).
  **Tier:** 2, routine ("Core logic": `toICS()` and the reminder-time rule in `core`).
  **Repos:** `repo:travel-app`. **Unit:** driver. **Depends on:** C18, C25a, C23a (Settings shows
  `calendar.mode`).
- **Residue/flags:** R7-01.

### C28 · the content-free digest and the sealed queue [DESIGN-v25 §14.1]

- **Deliverable:** `reminders.layers` and `reminders.digest_times` (default recorded as a Decision,
  defined once in `core`, R7-07); the device posts the digest schedule as UTC instants and re-posts on
  a zone change; the digest push shows the day's items from local data or says nothing is due; the
  sealed queue: the device computes every Task occurrence from a task-relevant trip with a time half
  and no location half, encrypts each to its subscription's keys (RFC 8291), puts/replaces/deletes by
  occurrence id, replaces the whole queue on a zone change (the zone inside the ciphertext; the
  old-zone notice), optional slot rounding (default 0); **dummy items get a delivery time past the
  horizon and are replaced before it**; with the sealed queue on, exported events for covered
  reminders carry no alarm (DESIGN-v25 §14.1).
- **Acceptance:** **a test shows no dummy ever produces a push** (decision 4): the sender's delivery
  log after a simulated horizon-length run (DESIGN-v25 never sets the horizon's length: residue
  R7P-04, C28 takes the guess and runs at least that length with `world.advance`, advancing the
  sender's test-mode clock (C22a's seam, D2-32) in step with the page's clock, so the sender's
  delivery loop runs over the same span) contains only real occurrence ids; a zone change (face B
  `world.setZone(...)`, named in `.ai/testing-strategy.md` but not built: **C28 adds** it) replaces
  the queue (the sender's stored items asserted); a sealed item delivered at its time shows its
  notification decrypted only on the device (face C, push sent by a local `trip reminders serve`, read
  with `notifications()`); the digest
  schedule posted as UTC instants (request body asserted); `toICS()` with the sealed queue on → no
  `VALARM` on covered events. If this chunk merges after C24, its new checkpoints join C24's matrix with their baselines.
- **Command:** `pnpm test && pnpm test:cli && pnpm test:e2e -- <the chunk's specs>`.
- **Device part: yes** (D2-07): a sealed-queue item delivered to the installed WebAPK while the
  emulator is in forced Doze, stepped to a maintenance window with C12's **Doze-stepping** adapter
  (`dumpsys deviceidle step`), the notification read with the notification-parsing adapter
  (BUILD-v55 §5.4). The sender is C22c's device-part sender (local, real FCM endpoint, a VAPID key
  generated for the run, the test build at `http://localhost:8731`).
- **Tier:** 2, high-risk (encryption to subscription keys, RFC 8291; the sender's stored items).
  **Repos:** `repo:travel-app`. **Unit:** driver. **Depends on:** C22a (the sender's stored items
  and clock seam), C22b (the client routes), C22c (the device-part sender and install), C27.
- **Residue/flags:** R7-07; R7P-04 (the horizon's length); D2-32 (the sender clock).

### C29 · the "how we use your data" page [DESIGN-v25 §10.2, §15.9, §21]

- **Deliverable:** the page generated from the outside-sends list (C16's file), linked from Settings ›
  Privacy; the outside-lookup parties and the opt-in calendar feed listed as "not used by this
  version"; it never claims a lookup is on that the build can't make (DESIGN-v25 §21, decision 23).
  The phase-3 parties are DESIGN-v25 §10.2's `calendar-feed`, `place-search`, `geocoding`,
  `map-tiles` and `seeders` (their `id`s in `defaults/outside-sends.json`). The file has no phase
  field, and C29 adds none: the page holds those five ids as its "not used by this version" group,
  and every other entry renders from the file (D2-26). Adding a field would touch the
  outside-sends list, making the chunk tier 2 high-risk: if the L1 finds it needs one, it
  re-routes.
- **Acceptance:** face C: the page lists every entry of the outside-sends list for the example
  config, the relay and push sender rows present when configured, each phase-3 party under "not used
  by this version"; a fixture list with an extra entry → the page shows it (generated, not
  hand-written). Axe/visual at its checkpoint. If this chunk merges after C24, its new checkpoints join C24's matrix with their baselines.
- **Command:** `pnpm test && pnpm test:e2e -- <the chunk's specs>`.
- **Device part:** no. **Tier:** 1 ("App features on the foundations"; it reads the outside-sends
  list, never changes it). **Repos:** `repo:travel-app`. **Unit:** driver. **Depends on:** C23a
  (Settings › Privacy).
- **Residue/flags:** none.

---

## The pre-tag sequence for v0.2.0 (BUILD-v55 §8 stage 6 as amended by v55; §5.4; §9)

Runs after C29 merges. P1 is three driver units, each with its own report, run in order: **P1a**
(`s7-pretag-gates`, steps 0–5), **P1b** (`s7-explorer`, step 6) and **P1c** (`s7-presitting`,
steps 7–8); the step numbers stay P1's, across the three (L0's call D2-43). **The restart rule**
(L0's call D2-33, scoped by D2-44; the one rule for the whole sequence), for merges to
**travel-app `main`** after P1a step 1:

- **A merge that changes anything outside `tests/` and `.ai/`, or a `--lower` commit**, restarts
  P1a at step 1 on the new head: the pin bump, the sender's follow and every later step re-run on
  the new sha, then P1b and P1c again; step 0's flip is not redone.
- **A merge that changes only `tests/` or `.ai/`** (any `.ai/`-only commit other than `--lower`)
  re-runs P1a's steps 1 and 2 and P1c's step 7 on the new head (pinned, followed, confirmed
  deployed) and carries steps 3, 5 and 6's results forward; step 4's score carries too, since such a
  merge changes no `core` source (Claude's reading). P1b is not re-run.
- **An owner leg restarts only when the fix touches its code paths or forces a re-pair.** The E4
  night (P2/P3): the push sender (`trip reminders serve`), the outbox and service worker, and
  reminders (the sealed queue and digest, C27, C28). The E6 walk (P5): the Location Service
  (detection and the check-in sheet, C25a), the outbox and service worker, and location reminders
  (C27). **A re-pair is its own trigger:** a fix that forces one (it changes the join code, the room
  crypto, pairing or the push sender token) restarts every owner leg from P2 (DESIGN-v25 §12.4;
  D2-31). The pairing P1c step 8 redoes on a restart doesn't by itself restart a leg already read,
  whose recorded result it can't change; a leg not yet run, or re-run, uses the new pairing
  (Claude's reading). A leg that restarts waits for P1's restarted pass.

P7 tags the sha of the last complete pass (a partial re-run's head counts as one, its carried
results standing for it). Every merge to `main` that touches more than `.ai/` also redeploys
(`pages.yml` runs on every such push to `main`, C17's `paths-ignore` excepted, and `version.json`
takes `describe` from `git describe --tags --always`), so step 0's merge and each RC merge redeploy;
P7's ratchet merge doesn't (D2-35).

### P1a · driver: the pre-tag gates (slug `s7-pretag-gates`), steps 0–5

0. **Flip the mutation gate** (L0's call D2-18): L0 sets `blocking: true` in
   `.ai/mutation-floor.json` and updates `deferred-gates.bats` to assert it (D2-01), merged as
   machinery on `chunk/s7-mutation-blocking` with its CI wait, before step 1, so the RC contains
   it and every later step talks about one sha.
1. **Pin to the release candidate** (BUILD-v55 §8 stage 6 step 1.1): L0 bumps travel-data's
   `trip-app.sha` to travel-app `main`'s head through merge step 7's travel-data form.
2. **The sender's pin follows** (BUILD-v55 §9; R7-13; D2-09): the host's follow timer (U1) redeploys
   the pinned sha by itself; P1a only verifies it, calling the sender's sha route (C22a) with the
   operator credential until it reports the RC sha, within a poll bound of twice the timer period
   plus the deploy time (both as U1 recorded them), stated in the report; past the bound it stops
   with the last reported sha (the host is out of headless reach). If U1 recorded an interactive
   step instead, P1a ends after step 1, an owner-free interactive unit moves the sender's pin, and a
   driver unit resumes P1a at this step.
3. **The emulator device suite:** `pnpm test:device`, every item, including each chunk's device part
   (C22c, C25b, C28) and C25b's `avd-throwaway` leg (D2-20), run by a `device-tester` through
   `scripts/test-device`; every native-layer adapter in `tests/device-suite/adapters.mjs`, C12's and
   the install-prompt and permission-dialog adapters C25b adds, has a v0.2 consumer above, so none
   runs alone here (BUILD-v55 §5.4); any red is fixed as chunk work. The suite uninstalls U1's
   deployed-app WebAPK; P1c step 8 installs it again, and no later unit runs the suite before P7.
4. **The mutation floor gate** (BUILD-v55 §5.6 (b), (d); R7-14), with step 0's `blocking: true`
   already on the RC: L0 runs the full Stryker pass (`ignoreStatic`) on `core` with
   `pnpm test:mutate`; below
   `floor − 1.0` blocks the tag: one test-writing chunk (the remedy cap), then, if still below, the
   score is recorded and the floor lowered with C17's `--lower` and the reason kept for the release
   notes. **The remedy chunk** (S7S-05) is an ordinary chunk with its own issue and worktree, L0
   supervising: tier 1 (test-author writes the killing tests against the surviving mutants listed in
   the Stryker report, the implementer only fixes a test that a real defect makes fail, which
   re-routes it to tier 2 as a fix; one lens), its acceptance the full Stryker pass at or above
   `floor − 1.0`. Its merge, and a `--lower` commit's machinery merge, move `main`, so the restart
   rule above applies (D2-33, D2-44). The score this step records in the last complete pass is "the
   tag's score" P7 ratchets with.
5. **The release e2e run** (BUILD-v55 §4.5 "Release"; D2-02): once the RC's `ci.yml` push run is
   green, `gh workflow run e2e.yml -R <owner>/travel-data-e2e -f sha=<RC sha>` and
   `scripts/wait-ci --dispatch e2e.yml -R <owner>/travel-data-e2e <RC sha>`, run in the background
   (BUILD-v55 §4.5's full form); it runs the race test and the broker suite. Red →
   `stop: red-e2e travel-data-e2e <sha>`, no tag.

- **Acceptance:** the unit's report (`.ai/reports/s7-pretag-gates.json`) holds: the flip's merge;
  the travel-data pin commit and its green run; the sender's reported sha = RC, with the poll bound
  used; `test:device` results; the Stryker score vs `floor − 1.0`; the e2e run URL green.
- **Unit:** driver. **Issue:** none (a non-chunk unit, "Chunk issues"). **Report:**
  `.ai/reports/s7-pretag-gates.json`. **Depends on:** C29 and U1 done (every chunk merged).

### P1b · driver: the milestone explorer (slug `s7-explorer`), step 6

6. **The milestone explorer** (BUILD-v55 §5.3 "at each milestone"; D2-04, D2-19): a
   `general-purpose` subagent (no explorer type exists in `.claude/agents/`) with a brief L0
   writes in this step, against the RC's local test build (`trip-drive` on the build the RC's
   tests use, so it runs whether or not Pages has finished; the RC is normally already deployed by
   its merge's own `pages.yml` run, which P1c step 7 confirms): unscripted goals over the phase-2
   surfaces (a theme change to Aqua at big density, a check-in tomorrow, a reminder set); the brief
   names the build, the stop condition and what counts as done. What the agent is beyond that is
   residue R7P-06. Friction is filed as issues, fixed as chunk work or listed for the owner; zero
   issues is a valid result, recorded as such. A fix merged from it follows the restart rule above.

- **Acceptance:** the unit's report (`.ai/reports/s7-explorer.json`) holds: the RC sha explored, the
  brief (as an evidence file), and the issues filed (or none).
- **Unit:** driver. **Issue:** none. **Report:** `.ai/reports/s7-explorer.json`. **Depends on:**
  P1a's pass on the same RC sha.

### P1c · driver: the pre-sitting check (slug `s7-presitting`), steps 7–8

7. **Confirm the RC is deployed:** the RC's merge already started `pages.yml` (it runs on every push
   to `main` outside `.ai/**`); L0 reads the deployed `version.json` and, only if it doesn't name
   the RC sha (the RC's last merge touched only `.ai/`, e.g. a `--lower` commit, or the run failed),
   runs `gh workflow run pages.yml` and reads it again.
8. **The pre-sitting check** (BUILD-v55 §5.4 "Before any owner sitting"; §8 stage 6 step 1.4), by
   text: (1) `trip-drive walk <dir> --user '~<user>'` on a copy of the deployment's data view
   taken from travel-data `main` (`travel.json`, `catalog/`, `~<user>/`) into a directory under
   `/tmp/claude-1000/` (v0.1's form: `pretag3/data`, `.ai/reports/31-post-v01-polish.json`), the
   copy outside travel-app, test places included (the test trip isn't there yet: the P2 preparation
   re-runs this walk once it lands); (2) the E7 rehearsal against the deployed app
   with the real-GitHub test token, extended with a join-code pairing and a data-updated push
   received: L0 writes the extension into the rehearsal step log; the push leg runs on the
   emulator: L0 runs `trip pair` once for the deployment (the one pairing the legs use; its join
   code kept as residue R7P-08 says), then a `device-tester` runs C22c's install-and-pair command
   (D2-30), which installs the deployed app on `trip-main` again (P1a step 3 removed it), pairs it
   with `~/.config/trip/test-pat` and that join code, turns notifications on and, through C25b's
   location step, turns the app's location setting on and grants the location permission; L0 sends
   a notify with `trip push` (the sender on the RC sha, s7-r2),
   and the notification is read with the notification-parsing adapter (desktop Playwright has no
   real push subscription; `firePush` is a CDP simulation); (3) the `ux` lens on the walk output;
   (4) the sender's sha route equals `trip-app.sha` (R7-13's detection). Red legs fixed first.

- **Acceptance:** the unit's report (`.ai/reports/s7-presitting.json`) holds: the deployed
  `version.json`'s sha = RC; the walk output, rehearsal step log (with the location step's result),
  lens findings and the sha comparison.
- **Unit:** driver. **Issue:** none. **Report:** `.ai/reports/s7-presitting.json`. **Depends on:**
  P1b on the same RC sha.

### P2 · interactive (owner, evening): the E4 overnight set-up (BUILD-v55 §5.4 (a))

**Preparation, before the owner arrives** (S7P-03; L0's calls D2-10, D2-39): its own driver unit
(`s7-test-trip`), run after P1c and before the interactive P2 session, since it needs no owner
(D2-27; D2-05's reasoning). L0 adds the short **test trip**
(marked test data) to travel-data through its merge procedure, with dates covering the E4 night
through the planned E6 walk day, holding U1's test Activity; `trip validate` green, CI green. Once
the test trip is on travel-data `main`, the unit re-runs P1c step 8's walk (1) on a fresh copy of the
deployment's data view taken the same way, so the pre-sitting walk has seen the test trip, and keeps
the output in its record. The **test Task** (a time half
only, a one-off, no location half, so the sealed queue covers it) is added in the P2 session itself,
once the owner names the night, due at a time inside that night (L0's call D2-39). One test trip serves both legs and is removed once, at P6. **Its dates** (L0's call D2-34)
are a rolling window, from the day this prep unit runs to 14 days later, wide enough for any E4
night and walk day the owner picks.
Then, in the interactive P2
session (`s7-e4-setup`): the owner pairs Wi-Fi adb to the phone (BUILD-v55 §3.1: the phone kit's
Wi-Fi adb is the owner's to pair), and the owner's phone is paired with
the deployed RC using P1c step 8's join code (with `push`; no new `trip pair`, which would rotate
the room, key and token and break the emulator's pairing, D2-31), notifications on, the digest on with a time overnight and
the sealed queue on; L0 adds the test Task (its night and time from the owner) to the test trip on
a travel-data branch `chunk/s7-e4-task`, merged through L0's merge procedure with its CI green, so
the test Task's occurrence is queued; the delivery times expected are recorded; L0 asks the owner
for the E6 walk day and records it in the unit's record, for P4 to read; the owner leaves the phone
idle.
**Acceptance:** the travel-data commit adding the test trip and its green run (the preparation
unit's), with the re-run walk's output; the P2 session's test Task commit on `chunk/s7-e4-task`
and its green run; the walk day the owner named; the sender's stored
items and subscription for the phone (operator view: read on the host over ssh in this
interactive session, with the `server-management` skill; C17's guard denies remote ssh only with
`TRIP_DRIVER=1`, and no sender route lists them; D2-28) and the expected delivery times in the
unit's record.

### P3 · interactive (morning): the E4 read (BUILD-v55 §5.4 (a))

Interactive but not owner-present (BUILD-v55 §3.1 lists the morning E4 read so); slug
`s7-e4-read`. Over the Wi-Fi adb the owner paired in P2: `dumpsys notification` (each
notification's post time, the arrival time) and `dumpsys deviceidle`; the delivery times are the
sender's delivery log, read on the host over ssh as in P2 (D2-28), set against the expected times
P2 recorded. Late is recorded, not blocking; never arriving after Doze ends blocks (a bug, fixed
as chunk work: a fix in the E4 night's code paths, so it restarts P1 under the restart rule and
the E4 leg from P2, D2-33, D2-44). If deep Doze wasn't reached, the forced `dumpsys deviceidle force-idle` run is
done in the tag sitting (P7).
**Acceptance:** the record of each item's arrival time (or absence) and whether deep Doze was reached.

### P4 · driver: the E6 preparation (R7-12; D2-05, D2-10)

Check that P2's test trip is still on travel-data `main` with the test Activity and that the walk
day the owner named in the P2 session (P2's record) falls inside its dates; if not, extend the end date (a hand-edit through L0's
merge procedure, logged in the unit's record; D2-34); record its name and dates in DEPLOY (R7P-01);
check on the emulator with a `geo fix` route past the test place that the check-in sheet shows
(R7-12's detection), a `device-tester` driving the deployed app P1c step 8 installed and paired: P4
only checks that existing pairing and never reinstalls, re-pairs or runs the device suite (D2-31).
If the pairing is gone, the legs restart from P2 after P1c step 8 re-pairs (a re-pair, D2-44). Slug `s7-e6-prep`. **Acceptance:** the test trip's
presence and dates read from `main` (or the extending commit and its green run), and the emulator
observation.

### P5 · interactive (owner, outdoors): the E6 walk (BUILD-v55 §5.4 (b))

One walk, app in the foreground, to the test place. Observed: the sheet after the dwell
(`checkin.dwell_min`, `min_fixes`), fix accuracy and drift. No diagnostics field shows fix
accuracy or drift today (DESIGN-v25 §16, §21): where they are read is residue R7P-05, whose guess
C25a takes and names in its report; P5 reads them there. Slug `s7-e6-walk`. **Acceptance:** the
owner's observation and the diagnostics values in the record.

### P6 · driver: `trip pull`, evidence capture and clean-up (BUILD-v55 §5.4 (b), s7-r2; R7-12)

L0 runs `trip pull` by hand whatever U1 chose (BUILD-v55 §5.4's leg (4) assigns it to L0; if a
timer already drained the session, it is a no-op and the op file is still asserted), confirms
**the visit op landed in travel-data** (the op file asserted) and records which path carried it: a
`relayed-*` file `trip pull` committed, or the phone's own op commit if it flushed to GitHub first
(BUILD-v55 §5.4 (b) asks only that the op land; the legs are observations, not bars), captures E4/E6 evidence for the
release notes, then removes P2's test trip (with its test Task) and confirms its removal, and
writes the next DEPLOY revision noting the removal (R7P-01's form). `trip pull`'s own push to
travel-data `main` is S7P-05's open question (routed to stage 3): until it answers, this plan
treats the relayed-ops commit as an "other writer", as C20 does. Slug `s7-pull-cleanup`.
**Acceptance:** the visit op's id in travel-data `main`; the clean-up commit; the DEPLOY revision;
the evidence file.

### P7 · interactive (owner): the tag sitting (BUILD-v55 §5.4 (c); §8 stage 6 steps 2.4–2.6)

Review E4's and E6's records with E7's walk-through on the real phone (installed app, its Chrome
build); the force-idle fallback if P3 needed it. Then, in this order (L0's call D2-35): tag
`v0.2.0` on the sha P1's last complete pass ran on (e2e green on it, P1a step 5) and push the tag;
check `origin/main`'s head is the tagged sha (the restart rule D2-33, D2-44 keeps it so) and dispatch
`pages.yml` on `main` (`gh workflow run pages.yml --ref main`, as v0.1.0's tag did; L0's call D2-40,
so the `github-pages` environment's `main`-only deployment policy holds); confirm the deployed
`version.json`'s `describe` reads `v0.2.0`; then write the ratchet (`floor = max(floor, score)`,
C17's `--ratchet`; D2-06) with "the tag's score" being P1a step 4's from that pass, merged as
machinery on `chunk/s7-ratchet` with its CI wait. The ratchet merge touches only `.ai/`, so C17's
`paths-ignore` keeps it from redeploying over the tag's build (R7P-10, closed by D2-40).
Slug `s7-tag`. The release notes link the device-run
records (BUILD-v55 §5.4) and the e2e run URL.
**Acceptance:** the tag on `origin`; deployed `version.json`'s `describe` reads `v0.2.0`; `.ai/mutation-floor.json`
floor = max(old floor, the tag's score).

(P-numbers here are this plan's; BUILD's legs (1)–(5) map to P2, P3, P5, P6, P7, with P4 the E6
walk's preparation that BUILD-v55 §5.4 (b) names inside the leg.)

---

## Dependency graph

```mermaid
graph LR
  C17 --> C18 & C19 & C23b
  C19 --> C20 --> C21
  C19 --> C22a --> C22b --> C22c
  C20 --> C22b
  C22a & C22c --> U1
  C20 --> U1
  C23b --> C23a
  C23a --> C24
  C23a --> C25a
  C18 --> C25a
  C25a --> C25b
  C20 --> C25b
  C22c --> C25b
  C18 --> C26
  C23b --> C26
  C25a --> C26
  C18 --> C27
  C23a --> C27
  C25a --> C27
  C22a & C22b & C22c --> C28
  C27 --> C28
  C23a --> C29
  C21 & C24 & C25b & C26 & C28 & C29 & U1 --> P1a
  P1a --> P1b --> P1c --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
```

## Dependency check

1. **No item needs an artifact a later item produces:** each edge points backward in the order
   C17, C18, C19, C20, C21, C22a, C22b, C22c, U1, C23b, C23a, C24, C25a, C25b, C26, C27, C28, C29,
   P1a, P1b, P1c, P2–P7. U1 needs C22a's `trip reminders serve`, C22b's notify, C22c's
   install-and-pair command and C20's `trip push`; P1a needs U1's follow timer (or its recorded
   alternative); P1a step 3 needs every device part (C22c, C25b, C28; C25b's `avd-throwaway` leg
   included); P1a step 2 and P1c step 8 need C22a's sha route and U1's follow timer and its
   read-only deploy key; U1 step 1 needs U1 step 0's pin bump; U1, P1c step 8 and P2 need C22c's
   install-and-pair command, and P1c step 8 its C25b location step; C25b needs C20's pairing screen
   and C22c's install-and-pair command and notifications; C23a needs C23b's schema and params; C28
   needs C22a's sender clock seam and C22c's device-part sender; P7 needs C17's `paths-ignore`;
   P1a step 4 needs step 0's flip; P1b and P1c need P1a's pass on the same RC sha; P2's preparation
   needs U1's test Activity; P4 needs P2's test trip and the walk day P2 recorded; P6 needs P2's
   test trip; P7's ratchet needs P1a step 4's score. C24 has no later dependants: a page chunk
   merging after it adds its own checkpoints to its matrix.
2. **Nothing needed is owned by no item:** the R7 items (table below); the C12 adapters (C22c,
   C25b, C28); the install-prompt and location permission-dialog adapters (C25b); install-and-pair's
   location step (C25b); `trip occurrences --json` (C18); the broker suite (C21), its tools
   (`scripts/e2e/run`) and its release run (P1a); the broker in CI (C20, D2-23); the vendored
   `commit-msg` and its parity check (C20, D2-46); the mutation script (C17), its flip (P1a step 0,
   D2-18), its ratchet (P7); the sender's sha route (C22a, D2-03); the sender's variables and pin
   credential (U1, D2-17); the device-suite `avd-throwaway` leg (C25b, D2-20); the `test:e2e` budget
   (L0 at C24's merge, D2-25); the explorer (P1b, D2-04, D2-19); the `milestone:v0.2` label (L0,
   "Chunk issues"); the install-and-pair command (C22c, D2-30); the sender's test clock (C22a,
   D2-32); the held-bundle read (C20, D2-16); the theme selector keys (C23a, D2-38); `pages.yml`'s
   `paths-ignore` (C17, D2-35); the E6 walk day (asked and recorded in the P2 session).

## Residue and queue placement

| Item                                                                | Where                                                                                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R7-01 location-half field                                           | C27                                                                                                                                                       |
| R7-02 padding steps                                                 | C19                                                                                                                                                       |
| R7-03 check-in duration                                             | C25a                                                                                                                                                      |
| R7-04 contrast pairs                                                | C24                                                                                                                                                       |
| R7-05 Stuff To Do Decisions                                         | C26                                                                                                                                                       |
| R7-06 sender DNS, paths                                             | U1 step 5                                                                                                                                                 |
| R7-07 digest default                                                | C28                                                                                                                                                       |
| R7-08 sender routes                                                 | C22a (sender), C22b (clients)                                                                                                                             |
| R7-09 feed publisher question                                       | **out of v0.2**: asked when phase 3 is planned (BUILD-v55 §9 v0.3.0; R7-09)                                                                               |
| R7-10 allowlisted overrides                                         | C19 (core), C20 (UI)                                                                                                                                      |
| R7-11 rebase generation                                             | C19                                                                                                                                                       |
| R7-12 E6 test trip                                                  | P2 preparation (add; D2-10), P2 session (E4's test Task; D2-39), P4 (check, record), P6 (remove)                                                          |
| R7-13 sender pin route                                              | default host-side follow (D2-09), set up and recorded in DEPLOY by U1; P1a step 2 verifies                                                                |
| R7-14 mutation-floor script                                         | C17 (tolerance, ratchet, lower); P1a step 0 (`blocking: true` and its bats, D2-18)                                                                        |
| Interactive context ceiling (report §6 rec. 3)                      | C17 item 2; sessions in other repos: L0, outside this plan                                                                                                |
| Oversight sessions from the project dir (report §6 rec. 4)          | C17 item 3 (oversight and usage reviews only, never L0; D2-45, R7P-11)                                                                                    |
| Headless reach to the sender's host (S7S-01)                        | C17 item 4 (guard)                                                                                                                                        |
| Mutation remedy chunk (S7S-05)                                      | P1a step 4, tier 1                                                                                                                                        |
| Sender test mode and the operator credential in tests (S7S-10)      | C22a, C22b (R7P-03)                                                                                                                                       |
| `trip validate` unknown `ui.rating_steppers`                        | C23b                                                                                                                                                      |
| UX-8 raw JSON settings                                              | C23a                                                                                                                                                      |
| UX27-1 axe on not-paired shell, pairing screen                      | C25b                                                                                                                                                      |
| Sender pin read credential (hand-off Q17)                           | U1 step 5: read-only deploy key on travel-data (D2-17)                                                                                                    |
| Sealed-queue horizon length                                         | C28 (R7P-04)                                                                                                                                              |
| Fix accuracy and drift: where read                                  | C25a (R7P-05), read in P5                                                                                                                                 |
| The milestone explorer agent                                        | P1b step 6 (D2-19, R7P-06)                                                                                                                                |
| Broker in CI for C20                                                | C20, `.github/workflows/ci.yml` (D2-23)                                                                                                                   |
| `test:e2e` budget re-set                                            | L0 at C24's merge (D2-25)                                                                                                                                 |
| Dev/test branch with a test deploy (`travel-app:G14`, `build:D8`)   | **deferred**: build:D8 defers it until a test deployment target exists, and no v0.2 item creates one (S7P-10)                                             |
| Deployed-app install and pairing (hand-off r2 Q11)                  | C22c command (D2-30), C25b's location step; run in U1, P1c step 8                                                                                         |
| Join code kept for P2 and P6 (hand-off r2 Q12)                      | C22c (R7P-08); one `trip pair` at P1c step 8 (D2-31)                                                                                                      |
| Sender clock in tests (hand-off r2 Q17)                             | C22a seam, used by C28 (D2-32)                                                                                                                            |
| `trip pull` and travel-data's hooks (hand-off r2 Q9)                | C20 (R7P-07)                                                                                                                                              |
| Test Task's time in the rolling window (hand-off r2 Q20)            | P2 session (D2-39; R7P-09 closed)                                                                                                                         |
| Pages deploy at a tag ref (hand-off r2 Q23)                         | P7 (D2-40; R7P-10 closed)                                                                                                                                 |
| Native install-prompt and location permission adapters (SQ-01)      | C25b, in `tests/device-suite/adapters.mjs` with stubbed bats                                                                                              |
| Deployed app's location setting and permission for the legs (SQ-03) | C25b's install-and-pair location step; run at P1c step 8                                                                                                  |
| `trip occurrences <trip> <task> --json` (testing-strategy face A)   | C18                                                                                                                                                       |
| travel-data `commit-msg` for C20's test (SQ-08)                     | C20, vendored copy with a parity check (D2-46)                                                                                                            |
| E6 walk day                                                         | asked and recorded in the P2 session; read by P4                                                                                                          |
| BUILD §3.1 "no launcher script" wording                             | **not this plan's**: stage 3's next pass (R7P-11)                                                                                                         |
| R4-25, R4-33                                                        | **not this plan's**: still open (BUILD-v55 §4.5 keeps the dispatch leg); stage 3's next pass (S7P-07). C21 has no dispatch leg, so R4-25 doesn't touch it |

## Scope coverage (DESIGN-v25 §21 phase 2 → chunk)

| Phase-2 bullet                                                                                        | Chunks                              |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Pairing (MQTT), E2E encryption, `MqttTransport`, `trip push`/`pull`, bundle ordering                  | C19, C20, C21                       |
| `trip reminders serve`; a reference deployment                                                        | C22a, C22b, C22c, U1                |
| Profiles, qualifiers, params → generated settings, CEL `settings`/`location`                          | C23b (`location` populated by C25a) |
| Generated settings pages; Theme › Advanced; Aqua; densities; no-flash boot                            | C23a, C24                           |
| Stuff To Do; Active tabs; MiniSearch (collections)                                                    | C26                                 |
| Location Service, first-run page, Visits, revisit filters                                             | C25a, C25b                          |
| Recurring Tasks; reminders (time, location, both); device layers; digest; sealed queue; `.ics` export | C18, C27, C28                       |
| The data-use page                                                                                     | C29                                 |

## Deviations from the sources (D2-NN; Claude's reasoning, L2 planner, except rows marked "L0's call")

| #     | Item(s)                | Deviation                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Reasoning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D2-01 | C17; P1a               | The script's tolerance, ratchet and lower paths land in C17 with `blocking: false`; the flip to `true` and its bats in P1a                                                                                                                                                                                                                                                                                                                                 | R7-14 lets either the chunk or the pre-tag unit own it; landing the logic early lets every chunk's bats cover it, and flipping at P1a keeps `deferred-gates.bats` true until the gate turns on                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D2-02 | P1a                    | The release e2e dispatch moves from the interactive unit to the pre-tag driver unit (P1a since D2-43)                                                                                                                                                                                                                                                                                                                                                      | v0.1 ran it in the sitting only because the sandbox `main` push is interactive-only; BUILD-v55 §4.5 says later suites never need that push again, and `gh workflow run` is a main-session form (§7.2); a red e2e then stops before any owner sitting                                                                                                                                                                                                                                                                                                                                                            |
| D2-03 | C22a                   | The sender gets an authenticated route reporting its travel-app sha                                                                                                                                                                                                                                                                                                                                                                                        | R7-13's detection ("the pre-sitting check compares the sender's reported sha with `trip-app.sha`") needs it, and no source owns it; authenticated, since the sender rejects unauthenticated calls (DESIGN-v25 §14.1)                                                                                                                                                                                                                                                                                                                                                                                            |
| D2-04 | P1b                    | The milestone explorer runs in a pre-tag driver unit (P1b since D2-43)                                                                                                                                                                                                                                                                                                                                                                                     | BUILD-v55 §5.3 says "at each milestone" and names no unit; before the pre-sitting check is the last point its findings can still be fixed as chunk work                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| D2-05 | P4                     | The E6 preparation is its own driver unit                                                                                                                                                                                                                                                                                                                                                                                                                  | BUILD-v55 §5.4 (b) puts the preparation inside the leg, but it is a travel-data merge plus an emulator check, which need no owner; keeping it out of the owner's sitting follows "the owner sees only what an agent has already walked" (§5.4)                                                                                                                                                                                                                                                                                                                                                                  |
| D2-06 | P7                     | The floor's ratchet is written in the tag sitting, after the tag                                                                                                                                                                                                                                                                                                                                                                                           | §5.6 (c) says "after a passing tag"; the tag is in P7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| D2-07 | C22c, C25b, C28        | C12's adapters assigned: notification parsing → C22c; `typeText` → C25b; the install-prompt and permission-dialog adapters, which C12 didn't build, are written by C25b (SQ-01); Doze stepping → C28                                                                                                                                                                                                                                                       | BUILD-v55 §5.4 names the item kinds ("the push / sealed-queue item", "the Location Service or first-run item", "the first-run journey"); these are the first chunks of each kind                                                                                                                                                                                                                                                                                                                                                                                                                                |
| D2-08 | C17                    | The token-accounting machinery items join C17; v0.1's "align the agent files with decision 24" is dropped                                                                                                                                                                                                                                                                                                                                                  | queued with no owner, and C17 is the only machinery chunk; `.ai/reports/v0.1-token-accounting.md` §6 (main checkout) recommendation 2 is already in `chunk-supervisor.md`, `implementer.md` and `routing.md` at e976822, so that item had nothing left to change (Claude's reasoning, prepare check)                                                                                                                                                                                                                                                                                                            |
| D2-09 | U1; P1a                | R7-13's route defaults to the host-side follow: a timer on the sender host reads travel-data's `trip-app.sha` and redeploys the pinned sha; P1a only verifies it through the sha route. U1 may still choose an interactive step (BUILD-v55 §9 makes it U1's choice), recorded in DEPLOY, and P1a then gains that step                                                                                                                                      | **L0's call** (S7P-01): headless units can't reach the host, and an interactive step at every RC bump would need a sitting each time the bump is redone because `main` moved; a follow makes P1a a driver unit that only verifies the sha through the sender's sha route                                                                                                                                                                                                                                                                                                                                        |
| D2-10 | P2 prep; P2; P4; P6    | The test trip is added at P2's preparation (before the E4 evening set-up), its dates covering the E4 night through the walk day, holding the test Activity; E4's timed test Task is added in the P2 session, not the prep unit (D2-39); removed at P6. BUILD-v55 §9 adds it at the E6 preparation                                                                                                                                                          | **L0's call** (S7P-03): E4's sealed-queue reminder needs a Task on a task-relevant trip and nothing else carries one; one test trip serves both legs, with one clean-up. P4 shrinks to checking it is still in place                                                                                                                                                                                                                                                                                                                                                                                            |
| D2-11 | C22a                   | C22a's authenticated sha route stays (D2-03); the flag goes to stage 3's next pass as a DESIGN-v25 §14.1 endpoint-table addition                                                                                                                                                                                                                                                                                                                           | **L0's call** (S7P-02): R7-13's detection needs it now; the design table is stage 3's to change, never a chunk's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| D2-12 | C17                    | A guard denies `ssh`/`scp`/`rsync` to remote hosts with `TRIP_DRIVER=1`, with bite tests in `tests/hooks/`                                                                                                                                                                                                                                                                                                                                                 | **L0's call** (S7S-01): BUILD-v55 §9 and R7-13 already treat the host as out of headless reach; a rule nothing enforces gets broken (ai-infra F-10), and the guard is cheap                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| D2-13 | C21; P1a               | The broker suite's chunk is tier 2 routine; the mutation remedy chunk is tier 1                                                                                                                                                                                                                                                                                                                                                                            | **L0's call** to name them here (S7S-04, S7S-05; `.ai/routing.md` rows updated). The tiers are Claude's reading of `routing.md`: the suite is a tool on C10's route, which was tier 2, and changes no merge code; the remedy adds tests against listed survivors, a bounded change with few readings                                                                                                                                                                                                                                                                                                            |
| D2-14 | C24                    | Tier 2 high-risk, not "App features on the foundations" (1)                                                                                                                                                                                                                                                                                                                                                                                                | `routing.md`'s escalation rule: the boot script changes the CSP, which build:D19 makes high-risk (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| D2-15 | C26                    | Tier 2, not the tier 3 `routing.md` gives scoring work by default                                                                                                                                                                                                                                                                                                                                                                                          | DESIGN-v25 §15.4 fixes the sections' thresholds (`due_hours`, the distance, undated-last), so right is known; the spec gate re-routes the chunk if an ordering that changes what a user sees is left open (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                  |
| D2-16 | C20, C24–C28           | Face B and `trip-drive` calls the acceptance criteria need but that don't exist are added by the chunk that first needs them: transport lock read and a held-bundle read (source, `version`, generation, watermark; hand-off r2 Q8) (C20), throttling (C24), `world.setLocation` and a location read (C25a), a View-sections read (C26), `world.setZone` (C28)                                                                                             | checked against `packages/test-bridge/src/index.ts` (`AppHooks`, `WorldCalls`) and `packages/trip-drive/src/index.ts`; the bridge is a tool, so each addition sits in a tier-2 chunk (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                       |
| D2-17 | U1; P1a                | The sender host gets a read-only deploy key on travel-data, created in U1 step 5 with the owner present, used only by the follow timer to read `trip-app.sha` on `main`; U1 records in DEPLOY where it lives                                                                                                                                                                                                                                               | **L0's call** (hand-off Q17): DESIGN-v25 §14.1 and DEPLOY-v14 "Secrets" leave the sender host no data credential, but travel-data is private and D2-09's timer must read the pin; a read-only key adds no write path and no new headless authority. The alternative, a public ref in travel-app that L0 moves at each bump, needs a new guard form for headless ref pushes. Added on hand-off r2 Q13 (Claude's reasoning): the key contradicts DESIGN-v25 §14.1 and DEPLOY-v14's "Removed in v12", so U1 puts the trade-off to the owner before creating it, and the design wording goes to stage 3's next pass |
| D2-18 | P1a                    | Flipping `blocking: true` (with its bats) is its own step 0, merged before P1a step 1 pins the RC; a remedy chunk's or a `--lower` merge still restarts P1a at step 1 (D2-44)                                                                                                                                                                                                                                                                              | **L0's call** (hand-off Q27): the RC then contains the flip and step 4's run checks the RC itself, so every later step talks about one sha                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D2-19 | P1b                    | The milestone explorer runs as a `general-purpose` subagent with a brief L0 writes in P1b step 6 (the build, the stop condition, what counts as done)                                                                                                                                                                                                                                                                                                      | **L0's call** (hand-off Q28): BUILD-v55 §5.3 gives the goals but defines no agent and `.claude/agents/` has no explorer type; the rest is residue R7P-06                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| D2-20 | C25b; P1a              | A device part is a new `tests/device-suite/run.mjs` item run by a `device-tester` through `scripts/test-device` on `trip-main`; C25b extends `scripts/test-device` with an `avd-throwaway` leg for its first-run item, so P1a step 3 runs it with the rest                                                                                                                                                                                                 | `pnpm test:device` runs only on `trip-main` and BUILD-v55 §5.4 puts the first-run journey on a throwaway AVD; one entry point keeps P1a step 3 a single command and one skip rule (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                          |
| D2-21 | C17                    | `--lower` records `lowered: {from, to, reason}` and refuses a score at or above `floor − tolerance`; "the main checkout" is the working tree of the script's git common dir                                                                                                                                                                                                                                                                                | R7-14 and BUILD-v55 §5.6 (d) name no key and lower only a blocking score; the common dir is the one definition that gives the main checkout from a chunk worktree and the checkout itself in CI (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                            |
| D2-22 | C19; C20               | R7-02's detection ("git and MQTT agree on the verdict") is split: the git half in C19's `trip build` test, the MQTT half (`trip push` refusing the same bundle) in C20                                                                                                                                                                                                                                                                                     | the MQTT publisher arrives only in C20, so C19 can't assert its half (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| D2-23 | C20                    | C20 adds `mosquitto` to `.github/workflows/ci.yml`'s apt line                                                                                                                                                                                                                                                                                                                                                                                              | `ci.yml` installs no broker and CI runs the same `ci-checks` as L0; no source owns the change, and C20 is the first chunk whose tests need the broker (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D2-24 | C21                    | The `test-author` writes the broker suite (the tier's test-first step); the `implementer` builds the harness until it runs; the `spike-runner` runs it in the sandbox                                                                                                                                                                                                                                                                                      | the deliverable is itself a test suite, so the tier-2 pipeline's test-first step is the suite and the implementation is the harness around it (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D2-25 | C24                    | The new `test:e2e` budget is written by L0 on C24's branch after its measuring `ci-checks` run, at 1.25 × measured, in `.ai/gates.md` and `scripts/test-tier`'s `TEST_E2E_BUDGET` default; not part of C24's acceptance                                                                                                                                                                                                                                    | `.ai/gates.md` gives the re-set to the chunk that lands the densities, but only L0's full `ci-checks` measures it, after the chunk's gates; 1.25 × is v0.1's rule (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D2-26 | C29                    | The page holds DESIGN-v25 §10.2's five phase-3 ids as its "not used by this version" group; no phase field is added to `defaults/outside-sends.json`                                                                                                                                                                                                                                                                                                       | a field would touch the outside-sends list, which makes the chunk tier 2 high-risk; five ids from the design are cheaper, and every other entry still renders from the file (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                |
| D2-27 | P2                     | P2's preparation (the test-trip merge and its CI wait) is its own driver unit before the interactive P2 session                                                                                                                                                                                                                                                                                                                                            | it needs no owner; D2-05's reasoning, "the owner sees only what an agent has already walked" (BUILD-v55 §5.4) (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D2-28 | P2; P3                 | The sender's stored items, subscriptions and delivery log are read on the host over ssh in the interactive units; C22a adds no listing route                                                                                                                                                                                                                                                                                                               | the units are interactive, so C17's guard allows ssh; a new route would be a design-table change (DESIGN-v25 §14.1), stage 3's, and would widen what the operator credential reaches (Claude's reasoning)                                                                                                                                                                                                                                                                                                                                                                                                       |
| D2-29 | U1                     | U1's first step bumps travel-data's `trip-app.sha` to travel-app `main`'s head (merge step 7's travel-data form, BUILD-v55 §6) before the sender is deployed and before the follow timer is enabled                                                                                                                                                                                                                                                        | **L0's call** (hand-off r2 Q10): the timer must never roll the sender back; one pin is the single source of the sender's sha, so the timer's first run is a no-op on the same sha                                                                                                                                                                                                                                                                                                                                                                                                                               |
| D2-30 | C22c; U1; P1c          | C22c owns an install-and-pair command (a `trip-drive` verb or `scripts/` entry) that installs the deployed app's WebAPK on `trip-main` and pairs it with `~/.config/trip/test-pat` and the stored join code, with a bite (it fails visibly when the app isn't reachable); a `device-tester` runs it and never writes it                                                                                                                                    | **L0's call** (hand-off r2 Q11): an ownerless artifact three units depend on; C22a-c build the sender and the join code's `push` block, and its device part is the first on `trip-main` that pairs                                                                                                                                                                                                                                                                                                                                                                                                              |
| D2-31 | P1c; P2; P4; P6        | One `trip pair` for the legs, at P1c step 8 after the device suite's last run; the emulator is paired there and the owner's phone in P2 with that same join code; nothing between P1c step 8 and P6 reinstalls or re-pairs, and P4 only checks the existing pairing; U1's pairing is U1's own check and is expected to be lost; a leg that must re-pair restarts the legs from P2                                                                          | **L0's call** (hand-off r2 Q12): re-pairing rotates the room, key and token (DESIGN-v25 §12.4, §11.4), so pairing once avoids the rotation question rather than inventing a non-rotating pair; where the join code is kept is residue R7P-08                                                                                                                                                                                                                                                                                                                                                                    |
| D2-32 | C22a; C28              | C22a adds a test-mode clock seam to the sender (an injected clock, test mode only, extending R7P-03's test mode); C28's no-dummy-push test advances it with the page's clock                                                                                                                                                                                                                                                                               | **L0's call** (hand-off r2 Q17): an ownership gap, and C22a builds the sender                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D2-33 | P1a–P7                 | One restart rule: any merge to `main` after P1a step 1 restarts P1a at step 1 (pin bump, sender follow and every later step re-run on the new sha); step 0's flip is not redone; P7 tags the sha P1's last complete pass ran on. Scoped by D2-44: travel-app `main` only, a `tests/`- or `.ai/`-only merge re-runs part of it, and an owner leg restarts only for its own code paths or a re-pair                                                          | **L0's call** (hand-off r2 Q18): one sha per pass, no partial re-runs to reason about; it replaces the preamble's "steps 1–2 and the pre-sitting check" and step 4's own restart text                                                                                                                                                                                                                                                                                                                                                                                                                           |
| D2-34 | P2; P4                 | The test trip's dates are a rolling window from the day P2's prep unit runs to 14 days later; P4 checks the walk day falls inside and, if not, extends the end date (a hand-edit, logged)                                                                                                                                                                                                                                                                  | **L0's call** (hand-off r2 Q20): no owner question needed; it is the guess for R7-12's name-and-dates residue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D2-35 | C17; P7                | C17 adds `paths-ignore: ['.ai/**']` to `pages.yml`'s push trigger, with a check that it holds; P7 tags, pushes the tag, dispatches `pages.yml` on `main` while `main`'s head is the tagged sha (D2-40), confirms `version.json` reads `v0.2.0`, then merges the ratchet                                                                                                                                                                                    | **L0's call** (hand-off r2 Q23): the deployed `describe` should name the tag. The `github-pages` environment allows only `main`, so D2-40 deploys from `main` at the tagged sha and R7P-10 is closed                                                                                                                                                                                                                                                                                                                                                                                                            |
| D2-39 | P2 prep; P2            | L0's call: the test Task is a one-off added in the P2 session (owner present) once the owner names the E4 night, not a daily repeat from the prep unit. Reasoning: a repeat guessed without the owner would ring on the owner's phone every night until P6                                                                                                                                                                                                 |
| D2-40 | P7                     | L0's call: P7 dispatches `pages.yml` on `main` while `main`'s head is the tagged sha (as v0.1.0 did), not at the tag ref, which the `github-pages` environment's `main`-only policy refuses. Reasoning: no environment change, and D2-33 keeps `main` on the tagged sha until the ratchet merge, which D2-35's `paths-ignore` keeps from redeploying                                                                                                       |
| D2-36 | U1                     | U1's travel-data changes go on two branches: the pin bump alone on `chunk/s7-sender-pin`, merged before step 1; the test places and DEPLOY-v15 on `chunk/s7-sender-deploy`, merged at the end                                                                                                                                                                                                                                                              | the pin must land before the deploy and the timer (D2-29), while DEPLOY-v15 records values only known at the end of the sitting; one merge each keeps both in L0's merge procedure (Claude's reasoning, hand-off r2 Q14)                                                                                                                                                                                                                                                                                                                                                                                        |
| D2-37 | header                 | A core chunk's record-only Stryker run is `npx stryker run --mutate <files>`, its score in a `gates[]` entry named `mutation-diff score <s>` with Stryker's JSON report beside the report; a non-chunk unit's report holds `tier: 0` and routing.md's "not routed by tier" as `tierRationale`                                                                                                                                                              | `pnpm test:mutate` runs the full pass and takes no file list, and the schema has no score field or unrouted tier; both fit the schema as it is without a schema change (Claude's reasoning, hand-off r2 Q2, Q3)                                                                                                                                                                                                                                                                                                                                                                                                 |
| D2-38 | C23a                   | C23a registers DESIGN-v25 §15.5's theme selector keys (`ui.theme.scheme`, `ui.theme.mode`, `ui.theme.density`) in `defaults/settings/ui.json`; the table's other unregistered keys go to the chunk that first reads them                                                                                                                                                                                                                                   | C23a's journey searches "density" and no density setting is registered; the selector keys are §15.5's UI row and C24 needs them for its profiles (Claude's reasoning, hand-off r2 Q15)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D2-41 | C22a; C22b; C22c; U1   | C22 is split into C22a (`trip reminders serve`), C22b (the CLI and app clients: the Doorbell, data-updated pushes, `trip push`'s notify, `trip pair`'s token) and C22c (the install-and-pair command and the device part), each its own issue, report and merge, edges C22a → C22b → C22c; U1 depends on C22a and C22c                                                                                                                                     | **L0's call** (lens review PR-02): one session can't hold all three surfaces under the 150k ceiling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D2-42 | C23a; C23b; C25a; C25b | C23 is split into C23b (profiles, qualifiers, params → settings, CEL `settings`/`location`, `trip validate` on the registry) and C23a (the generated settings pages), C23b first; C25 into C25a (Location Service, detection, Visits, check-ins, revisit filters) and C25b (the first-run page, the install-prompt and permission-dialog adapters, install-and-pair's location step, the `avd-throwaway` leg), C25a first, with C20 → C25b and C22c → C25b | **L0's call** (lens review PR-08, SQ-01..03): both were too big for one session, and C25 also took the two adapters and the location step                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| D2-43 | P1a; P1b; P1c          | P1 (`s7-pretag`) is split into three driver units, each with its own report: P1a `s7-pretag-gates` (steps 0–5), P1b `s7-explorer` (step 6), P1c `s7-presitting` (steps 7–8); the step numbers stay P1's                                                                                                                                                                                                                                                    | **L0's call** (lens review PR-03): one unit with nine steps doesn't fit one session, and a restart can name which unit it re-runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| D2-44 | P1a–P7                 | The restart rule is scoped: it counts merges to travel-app `main` only; a merge outside `tests/` and `.ai/`, or a `--lower` commit, restarts P1a at step 1; a `tests/`- or `.ai/`-only merge (other than `--lower`) re-runs P1a's steps 1–2 and P1c's step 7 and carries steps 3, 5 and 6 forward; an owner leg (the E4 night, the walk) restarts only when the fix touches its code paths (named per leg) or forces a re-pair, which is its own trigger   | **L0's call** (lens review PR-01, PR-09, PR-10, SC-05, SQ-05): the owner's legs are the costly, calendar-bound ones, and a fix in unrelated code can't change what they observed                                                                                                                                                                                                                                                                                                                                                                                                                                |
| D2-45 | C17                    | C17 item 3's launcher starts oversight and usage-review sessions only, never L0; BUILD-v55 §3.1's "no launcher script" is read as being about L0                                                                                                                                                                                                                                                                                                           | **L0's call** (lens review SC-06): the launcher fixes sessions started outside the checkout, which L0 never is; the BUILD wording goes to stage 3's next pass as residue R7P-11                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| D2-46 | C20                    | C20 vendors travel-data's `scripts/gates/commit-msg` to `tests/fixtures/travel-data/commit-msg`, which CI runs; a parity check in L0's pre-merge `ci-checks` compares it with the sibling travel-data checkout, and a missing sibling fails it                                                                                                                                                                                                             | **L0's call** (lens review SQ-08): travel-app's CI has no travel-data checkout, and a skip is never a pass (BUILD-v55 §5.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Plan-level checks not run here

- The hand-off test ran twice: `.ai/prepare/s7-handoff-r1.md` (38 questions) and the capped run 2,
  `.ai/prepare/s7-handoff-r2.md` (23 questions), each answered there; run 2's leftovers are residue
  R7P-07 … R7P-10. The cairn-writing-plans ID check was not run; the core chunks' starting `Refs:` ids are
  in the header (Claude's reading by Decision name). The
  machinery check the drafting pass skipped (S7P-08) was done in a second pass: tiers and per-chunk
  procedure against `.ai/routing.md`, `chunk-supervisor.md` and `implementer.md`; C17 against the
  token-accounting report §6; face B and `trip-drive` names against `packages/`.
