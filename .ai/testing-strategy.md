# Testing strategy

A transcription of BUILD §5 (BUILD-v55; `testing-strategy.md` = §5, BUILD §8 "Stage 3 · Specify ·
Stage 4 · Prepare"), with the pieces §5 points at elsewhere. Where BUILD §5.1, §5.2, §5.5 and §5.6
say "as in v2", the v2 text is carried from travel-data `docs/design/BUILD-v2.md` §5 and cited as
`BUILD-v2 §…`; everything else is `BUILD §…` (BUILD-v55, with v0.2's changes from its §65 marked "BUILD-v55"). BUILD wins over this file; when they disagree,
fix this file. Between the sources: BUILD, then the `.gvp/` library on decisions, then GLOSSARY on
wording, then DESIGN (`CLAUDE.md`; DESIGN header; GLOSSARY header). Gaps found while transcribing are in `.ai/prepare/s4-flags-w2.md` (`F-nn` below).

Design docs: `../travel-data/docs/design/v0/` (BUILD.md, DESIGN.md). Gates that run these tests:
`.ai/gates.md`.

---

## 1. The agent-facing seam (decided first)

Four faces share one state model (BUILD-v2 §5; "the four faces from v2 stand", BUILD §5). Agents
assert on what a face returns, never on log text (BUILD-v2 §5.1). They're built first, in chunk
C0 (a thin CLI skeleton, `trip demo`, the bridge stub, a `trip-drive` skeleton), and grow chunk by
chunk, so every chunk's acceptance check runs through them from day one (BUILD §5.1–5.2, §8 C0).

### Face A · the `trip` CLI, `--json` everywhere (headless truth)

- Every `core` operation the app can do is a CLI command with `--json` output; the cheapest tier,
  covering most logic (BUILD-v2 §5.1). It runs the same core as the app, CI and any server piece
  (`travel-app:P24`).
- Named forms: `trip resolve <trip> --json --explain`, `trip ics <trip> --json-lint`,
  `trip now --at <iso> --tz <zone>` (evaluates anything as of a time and place), and, from v0.2,
  `trip occurrences <trip> <task> --json` (BUILD-v2 §5.1; occurrence expansion is phase 2,
  DESIGN §21).
- v0.1 forms named by the plan: `trip demo --json` (C0), `trip validate demo` (C1),
  `trip resolve demo --json` (C3), every core op `--json` (C8) (BUILD §8 table). C8's set at its
  merge, `trip now --at --tz` included, and which later items add `import`, `build`, `settings` and
  `pair --github`: `.ai/plan-v0.1.md` C8 (deviation D-12).
- How it is run: `pnpm exec trip …` from the worktree root, the form `scripts/gates/ci-checks`
  already uses (`pnpm exec trip validate`); the CLI is `packages/cli` (`.ai/plan-v0.1.md` C0).

### Face B · the in-app test bridge (`window.__trip`, test builds only)

- A small, versioned API compiled only into `test` builds; excluded from production by a build
  flag, and the genericness gate fails if the production bundle carries the bridge's marker
  (BUILD-v2 §5.2; BUILD §6 genericness row).
- Groups (BUILD-v2 §5.2): **read state** (`state.resolvedTrip()`, `state.outbox()`,
  `state.diagnostics()`, `state.settings.resolve(key)` with the winning layer,
  `layout.instances()`, `widgets.list()`); **control the world** (`world.setClock(iso)`,
  `world.advance(ms)`, `world.setLocation(...)`, `world.setZone(...)` (C28), `world.setOnline(bool)`,
  `world.dropRelay()`, `world.expirePat()`); **trigger** (`sync.flush()`,
  `sw.firePeriodicSync()`, `sw.firePush(payload)`).
- The clock control also patches `Date` in the service worker, since Playwright's fake clock
  doesn't reach service workers (BUILD §5.1–5.2).
- It returns plain JSON and drives the same code paths as the UI; never a parallel implementation
  (BUILD-v2 §5.2).
- Token injection through the bridge is a C0 world verb (BUILD §8 C0), and is how the integration
  suite hands the app its token (BUILD §4.5). C0's `offline`/`online`, `kill` and `clear-storage`
  are `trip-drive` verbs (face C, below); face B's world group above is the completed bridge's
  (C12; which calls ship then: residue R4-26) (`.ai/plan-v0.1.md` C0, C12).

### Face C · `trip-drive` (human-like)

- Verbs: `tap`, `fill`, `tab`, `back`, `scroll-to`; gestures `swipe`, `long-press`, `drag`,
  `pull-to-refresh` (BUILD §5.3). Targets resolve by accessible role and name only (BUILD §5.3);
  a control that can't be found that way is an accessibility bug and the test fails for it
  (BUILD-v2 §5.3). `tap` uses real hit-testing, no forced clicks (BUILD §5.3).
- `screen` prints the accessibility tree as text, as a diff against the previous step;
  `screenshot` shows themes and densities (BUILD §5.3).
- Journeys: `trip-drive journey <file.yaml>` replays a scripted session, asserting through faces A
  and B at each step (BUILD-v2 §5.3).
- World: time zone, geo, offline, the clock (page and service worker), permissions, network
  throttling, the Android system font scale; `background`/`resume`, `rotate`, `kill`,
  `system-back`, `download-and-open <file.ics>` (BUILD §5.3). C0 ships `offline`/`online`, `kill`,
  `clear-storage` and token injection on Playwright; their emulator half is C11's (BUILD §8 C0,
  C11).
- Notifications asserted headlessly through `registration.getNotifications()`; push, sync and
  periodic-sync fired through CDP; QR pairing through Chrome's fake camera (exercises the jsQR
  fallback path); the install prompt's event asserted to fire (BUILD §5.3).
- Visual snapshots and axe run at named journey checkpoints, not every step: one per screen a
  journey reaches, over the schemes, densities and viewports that exist in the build (v0.1: light
  and dark, one density). C12 chooses the checkpoints (axe), C13 reuses them and sets the
  `test:e2e` budget; both land in `.ai/gates.md` (BUILD §5.3; residue R-02). From v0.2 the
  matrix is not the full cross product (BUILD v55 §5.3): every checkpoint runs in the default
  scheme and density, light and dark, and one representative journey (its checkpoints) also runs
  across Aqua and the other two densities. The chunk that lands the densities re-measures and
  re-sets the `test:e2e` budget, still a warning.
- New or changed visual baselines get an L2 vision lens that blocks only on objective defects
  (clipped or overlapping text, a contrast failure, an element off-screen or obscured, a raw value
  where a token is required), judging one representative image per changed screen (BUILD §5.3).
- Exploratory testing: at each milestone an L2 explorer gets goals with no script, drives
  `trip-drive`, takes one screenshot per screen (judged by the vision lens) and files friction as
  issues (BUILD §5.3).

### Face D · the device

- **The emulator is the device tier agents use**; the real phone is occasional and interactive
  (BUILD §5.4; `build:D2`).
- Every emulator boot goes through **`scripts/avd-run`** (BUILD §5.4.1 D1). `trip-main` is the
  persistent AVD signed into a dedicated test account, never wiped; throwaway AVDs serve clean or
  wiped-device cases (BUILD §5.4; `build:D3`; `travel-app:R17`).
- Driving: Chrome through `adb forward`, so `trip-drive` works on real Android Chrome. The
  installed WebAPK and its service worker are CDP targets; assert WebAPK content over CDP or by
  screenshot, not `uiautomator`; grant notification permission through
  `Notification.requestPermission()` with a CDP user gesture plus a tap on the dialog; "close the
  app" is `am kill com.android.chrome`; Doze is stepped with `dumpsys deviceidle step`
  (BUILD §5.4, spike 3's notes). C12 built three native-layer adapters (Doze stepping, notification parsing, `typeText`); its `grantNotifications` grants only `POST_NOTIFICATIONS` and its `installWebApk` goes through Chrome's menu, so the native install-prompt adapter and the location permission-dialog adapter are written in v0.2 by C25b (`tests/device-suite/adapters.mjs`, stubbed bats in `device-adapters.bats`; plan-v0.2 C25b). Each adapter first runs on a device in the v0.2 chunk that first uses it, as that chunk's device part: Doze stepping and notification parsing with the push / sealed-queue item, the permission dialog with the Location Service or first-run item, the install prompt and `typeText` with the first-run journey; one with no product consumer by the tag runs once in v0.2's pre-tag emulator suite (BUILD-v55 §5.4 "The pre-tag device run", §8 C12).
- The native layer, for what CDP can't reach: `uiautomator dump`, `input tap/swipe/text`,
  `dumpsys notification --noredact`, `screencap`, `scrcpy --no-window --record` (BUILD §5.4).
- World control: airplane mode, forced Doze and standby, font scale; on the emulator only, network
  speed and location (BUILD §5.4).
- Calendar checks: Google Calendar on `trip-main` (import and, if the desktop-site route works, a
  subscribed feed) (BUILD §5.4). Spike 2 found the calendar provider readable over adb
  (`.ai/spikes/2-time-cel-ics.md` §8; BUILD §5.4 still calls it unverified, F-08).
- **The real phone**, over Wi-Fi adb, in interactive L0 sessions only. v0.2's phone run is two observation legs plus the tag sitting, none a numeric bar, each owner-present leg its own interactive unit, after the pre-sitting check: (a) **E4 overnight**: the paired phone idle overnight with a sealed-queue reminder and a digest scheduled; next morning the agent reads `dumpsys notification`, `dumpsys deviceidle` and the delivery times; a forced `force-idle` run in the tag sitting is the fallback if deep Doze wasn't reached; late arrival is recorded and doesn't block, never arriving after Doze ends blocks; (b) **E6 walk**: the app in the foreground to the agent-authored test place, on a test trip active that day; observed: the check-in sheet after the dwell, fix accuracy and drift; the evidence is the visit op landing in the data repo, through `trip pull` and evidence capture by L0; nothing in the background is observed until a native `LocationProvider`; (c) the tag sitting reviews both with E7's walk-through. The push sender runs the release candidate's sha by then (BUILD-v55 §5.4, §9).
- **Before any owner sitting**, a driver unit runs the pre-sitting check by text: `trip-drive walk` on a copy of the deployment's data (kept out of `travel-app`), the agent's E7 rehearsal against the deployed app with the owner-made real-GitHub test token, and the UX lens (`.ai/lenses/ux.md`) on the walk output; from v0.2, with the push sender on the release candidate's sha (BUILD-v55 §5.4 "Before any owner sitting").
- **CI touches no device**; device tests run on this machine (BUILD §5.4).
- **The device tier is skipped, never passed, when no device is up**; `device-busy` is reported
  as skipped (BUILD §5.4, §5.4.1 D4).
- Dumps are diffed like `screen`; screenshots go to files, summarized by an L3 helper
  (BUILD §5.4).

### Machinery seam (scripts and hooks)

Not a face of BUILD §5 (F-01), but every machinery chunk tests through it: stubbed commands on
`PATH` (`gh` for `scripts/wait-ci`, BUILD §8 stage 0 step 4 and §3.1 M1; `adb` and `emulator`
plus scripted stdin for the device owner, BUILD §5.4.1; a stubbed `claude` for the driver,
BUILD §8 stage 0 steps 5–6), throwaway local repos with a bare repo as `origin` for the approval
gate (BUILD §6.1 "Test seam"), and a bite test per denied guard form (BUILD §7.2). These run as
bats suites under `tests/` through `scripts/test-bats`, inside `pnpm test` (BUILD §7.1).

---

## 2. Tiers, commands, proof and bar

From BUILD §5.6 (proof wording from BUILD-v2 §5.6 where v51 shortens it); bars from BUILD §6
("tests per tier": pass with non-zero assertion counts; skipped tiers reported as skipped; blocks
for unit, golden, CLI and e2e).

| Tier             | Runs when                                                                                                                                                                                                                                                                  | Proof (observable, never a log line)                                                                                                                                                                                                                                                                                                                                                                                 | Command                                                                                                                                                                                            | Bar                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| unit + property  | commit (pre-commit runs `vitest related`, BUILD §7.1); every `ci-checks`                                                                                                                                                                                                   | vitest assertions; fast-check properties: merging twice changes nothing, and layer order; LWW/HLC convergence; fold order-independence and dedupe; the clock-skew bound just inside and just past it (value: residue R-01); no Task occurrence after `trip.end` (from v0.2); outbox never retires an op git lacks (BUILD §5.6)                                                                                       | `pnpm test`                                                                                                                                                                                        | block                                                                                                                                                                                                                                                                                                                                                                                           |
| machinery (bats) | inside `pnpm test`                                                                                                                                                                                                                                                         | the stubbed or throwaway-repo case's exit code and resulting state (§1, machinery seam)                                                                                                                                                                                                                                                                                                                              | `pnpm test` (runs `scripts/test-bats`; 405 s budget, warning by default, BUILD §7.1)                                                                                                               | block (part of `pnpm test`)                                                                                                                                                                                                                                                                                                                                                                     |
| golden           | commit; every `ci-checks`                                                                                                                                                                                                                                                  | `resolve --explain`, ICS (stored with LF line endings, compared as CRLF), CSP and manifest outputs, byte-compared to reviewed goldens (BUILD §5.6; BUILD-v2 §5.6)                                                                                                                                                                                                                                                    | `pnpm test:golden`                                                                                                                                                                                 | block                                                                                                                                                                                                                                                                                                                                                                                           |
| CLI e2e          | commit; every `ci-checks`                                                                                                                                                                                                                                                  | face A JSON (BUILD §5.6)                                                                                                                                                                                                                                                                                                                                                                                             | `pnpm test:cli`                                                                                                                                                                                    | block                                                                                                                                                                                                                                                                                                                                                                                           |
| browser e2e      | L0's pre-merge run, pre-push on `main`, CI on push to `main`, all through `ci-checks`; an L2 whose change touches a page runs only that page's e2e and visual specs, creating or updating their baselines in the change (BUILD §5.6, §4.2)                                 | `trip-drive` journeys + face B assertions + axe + visual (axe from C12, visual from C13, BUILD §6 deferred table)                                                                                                                                                                                                                                                                                                    | `pnpm test:e2e`                                                                                                                                                                                    | block; timed budget in `.ai/gates.md` (256 s), a warning, re-set by the chunk that lands the densities (BUILD §5.3)                                                                                                                                                                                                                                                                             |
| integration      | pre-release (no nightly in v0); C10's race test on its sandbox branch before C10 merges; v0.2's broker suite likewise on its chunk's sandbox branch before that chunk merges, and in each release dispatch (BUILD-v55 §5.6, §4.5)                                          | the e2e-repo workflow calling travel-app's `scripts/e2e/run`; the race test asserts the fold actually ran (a run ID and its output); v0.2's broker suite under toxiproxy faults (broker restart with autosave, overflow past `max_queued_messages`, a cut mid-publish, latency) asserts the fold of git plus the relay equals the fold of the ops published, none lost from git, none applied twice (BUILD-v55 §4.5) | `gh workflow run e2e.yml -R <owner>/travel-data-e2e -f sha=<release sha>`, then `scripts/wait-ci --dispatch e2e.yml -R <owner>/travel-data-e2e <release sha>` as a background command (BUILD §4.5) | red means no tag (`stop: red-e2e`, BUILD §4.5); C10's (and the broker suite chunk's) acceptance is a green sandbox run on its final tree                                                                                                                                                                                                                                                        |
| device           | emulator: spikes, chunks with a device part in BUILD §8's table (v0.1: C11 only; v0.2: each chunk the plan names for a C12 adapter's device part, BUILD-v55 §5.4), before each tag; phone: the stage-2 phone check and the pre-tag run (interactive) (BUILD §5.6)          | face D observations; pass, fail or skipped per item (`.claude/agents/device-tester.md`)                                                                                                                                                                                                                                                                                                                              | `pnpm test:device` (emulator boots through `scripts/avd-run`)                                                                                                                                      | chunk: its device part must run and pass to merge; a skip leaves it not ready (below; BUILD §3, §6 step 2); tag: every `v0.x` tag needs a device-run record from the emulator suite and the interactive phone run (BUILD §5.4); v0.2's E4 and E6 legs are observations, recorded in the release notes, except E4's never-arriving-after-Doze, which blocks (BUILD-v55 §5.4)                     |
| mutation         | each milestone's pre-tag driver unit, full pass on `core`; from v0.2 also each chunk touching `packages/core`: `--mutate` on its diff, record-only, once, by L0 in its session before the merge, not in the L2's acceptance command, not again after a rebase (BUILD §5.6) | v0.1: score recorded as the floor; from v0.2 the tag blocks only below `floor − 1.0` (the tolerance) (BUILD §5.6)                                                                                                                                                                                                                                                                                                    | `pnpm test:mutate`                                                                                                                                                                                 | from v0.2, below `floor − 1.0` blocks the tag; remedy cap one test-writing chunk, then the score is recorded and the floor lowered with the reason in the release notes; at each tag the floor becomes max(floor, the tag's score); only BUILD §5.6 (d) lowers it, with a recorded reason; a chunk's diff score is record-only (BUILD §5.6); v0.1 set the floor without blocking (residue R-05) |

**Chunk-level device bar** (S4-F02, closed by L0's decision): BUILD §3's "One merger" row has L0
run, before every merge, "the chunk's acceptance command (and its emulator suite, if it has one)"
(also BUILD §6 merge step 2, and §4.2: a chunk's gates include "the emulator suite when the
criterion needs a device"). So a chunk whose device part didn't run can't merge: a skipped device
part (no device up, or `device-busy`, BUILD §5.4, §5.4.1 D4) leaves the chunk **not ready**, and L0
retries it later. A skip is reported as skipped, never as a pass, here as at the tag (BUILD §5.4).
In v0.1 this binds C11, the only chunk with a device part (`.ai/plan-v0.1.md` C11); in v0.2, each chunk carrying a C12 adapter's device part (BUILD-v55 §5.4).

**The whole check set** is `scripts/gates/ci-checks` (BUILD §7.1): CI, pre-push and L0's
pre-merge run all call it (`travel-app:R26`). L2 workers in a chunk's tier pipeline never run it:
they run the targeted checks for their change (the affected package's tests, typecheck, lint,
and, when the change touches a page, that page's e2e and visual specs, with their baselines
created or updated and committed with the change), since a subagent's cache lasts 5 minutes and
L0's an hour (BUILD v55 §4.2, §10). The full `test:e2e` run and its budget measurement happen in
L0's full `ci-checks` before the merge. It never runs
the full mutation pass (BUILD §5.6). `scripts/gates/ci-checks --list`
prints what it runs and skips (the script's header).

Not yet wired today: `pnpm test:device`, `pnpm test:mutate` and the e2e runner
(`scripts/test-tier e2e` fails if `tests/e2e/` has files) (`package.json`, `scripts/test-tier`;
F-02). Owners (S4-F09 closed; `.ai/plan-v0.1.md` "Deviations from BUILD §8"): C0 wires `pnpm
test:e2e` to Playwright (D-02); C11 creates `pnpm test:device`, booting only through
`scripts/avd-run` (D-14); `pnpm test:mutate` is stage 5's, since the mutation floor is a deferred
gate and `stage/5-gates` carries "all of its wiring" (BUILD §6): stage 5 wired it to
`scripts/gates/mutation-floor`, which fails closed until the first pre-tag unit after C7 installs
the tool and sets the floor (`.ai/residue/stage5.md` R5-01, residue R-05). Which tier each chunk's checks go
in: the plan item's Command line (e.g. C2's contract tests in `pnpm test`, C5's time/CEL goldens
and C7's fold goldens in `pnpm test:golden`, C1's CSP-strict page test in `pnpm test:e2e`). C0 also
installs Playwright's browser locally (a declared environment change) and in `ci.yml` before
`ci-checks` (D-02). **One test file** (S4-F16): `scripts/test-bats <file>` for a bats suite (the
script takes a file argument, plan M1 Command); `pnpm exec vitest run --project <unit|golden|cli>
<file>` for a vitest tier, the command `package.json` and `scripts/test-tier` already run, narrowed
by vitest's file filter.

**Suite budgets** (L0's decision on lens findings SC-06 and P4; BUILD §10: "The suite runs
themselves are machine time, budgeted at stage 4 from measured suite times"). Measured by
`scripts/gates/ci-checks` on this branch, at 4693594 and at cf6d5cd: the bats suites 204–243 s
against `scripts/test-bats`'s 405 s budget (BUILD §7.1); `build` 5–6 s; the golden, CLI and e2e tiers
have no files yet, so nothing to measure. Each later suite's budget is set from its first measured
run by the item that introduces it (e2e: C13, per residue R-02 and BUILD §5.3). C13 measured the full `test:e2e`
at 266 s (97 tests, 2026-12-10; C12's was 235 s) and set its budget to 333 s; chunk 24 re-measured
205 s (177 tests, 4 workers, 2026-12-12) and set 256 s (× 1.25) in `scripts/test-tier` (`.ai/gates.md`
"`test:e2e` time"): `test:e2e: <N>s wall, exit <rc>; budget 256s`, or `OVER BUDGET`, a warning
unless `TEST_E2E_BUDGET_STRICT=1`; `TEST_E2E_BUDGET` overrides it.

---

## 3. Unit of test

- **The chunk.** Each chunk carries an observable acceptance criterion and the command that shows
  it, from the plan (BUILD §4.1; the outcome column of BUILD §8's table). Its gates are the
  targeted checks for the change (the affected package's tests, typecheck, lint; a touched
  page's e2e and visual specs) + the acceptance command + the emulator suite when the chunk has a device part, all run in the
  worktree (BUILD §4.2); L0 runs the full `scripts/gates/ci-checks` and the acceptance command
  on the rebased tree before merging (BUILD §6 merge step 2).
- **The report** records `acceptance: {criterion, command, pastedOutput}` and
  `gates: [{name, assertions, result}]` (BUILD §4.3; `.ai/schemas/chunk-report.schema.json`).
- **Inside a tier**, the file is the unit, by pattern (`scripts/test-tier`): golden
  `packages/*/src/**/*.golden.test.ts`, CLI `packages/*/src/**/*.cli.test.ts`, e2e
  `tests/e2e/**`; unit tests are vitest's `unit` project (`package.json`).
- **Test-first** (tiers 1 and 2): the test author writes one test per stated behavior, edge case
  and denial, each asserting something, and shows it failing for the right reason
  (BUILD §4.2; `.claude/agents/test-author.md`).

## 4. What counts as proof

- An assertion on a face's output: face A JSON, face B state, the accessibility tree, a device
  observation; never a log line (BUILD-v2 §5.1, §5.6).
- Non-zero assertion counts; a tier with nothing to run is reported as skipped, never as passed
  (BUILD §6 "tests per tier"; `scripts/test-tier`).
- The device tier with no device up, or `device-busy`, is skipped, never passed (BUILD §5.4,
  §5.4.1 D4); account-dependent cases on a signed-out `trip-main` are skipped, never passed
  (BUILD §5.4).
- Calendar proof is two parsers agreeing plus our own RFC rules; no offline validator exists
  (BUILD §5.5; BUILD-v2 §5.5).
- The race test asserts the fold actually ran, so it can't pass vacuously (BUILD §4.5).
- Acceptance is pasted output of the acceptance command (BUILD §4.3).
- A guarantee that depends on a real environment (CSP, offline, empty config, a calendar import, a
  phone) is proven in that environment (`travel-app:H18`).

## 5. Fakes and fixtures

| Need                     | Fake                                                                                                                                                                                                                                                                                                                                                                            | Source                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| GitHub contents API      | custom Mock Service Worker handlers (`packages/mocks`, chunk C2), contract fixtures transcribed from spike 1's evidence (the 409 race and stale-`sha` 409, the 422 with no `sha`, raw ETag/304, the 1.5 MB JSON form with empty `content`, the PUT's `content.sha` and weak `ETag`, `Cache-Control: private`); one contract case: the client keys on status, never message text | BUILD §5.5, §8 C2                                                    |
| GitHub, for real         | the private `travel-data-e2e` repo with its own `GITHUB_TOKEN` (integration tier)                                                                                                                                                                                                                                                                                               | BUILD §4.5; BUILD §11 item 3                                         |
| MQTT relay (v0.2)        | local mosquitto with the same access-control shape, plus toxiproxy for drops, latency, restarts, overflow                                                                                                                                                                                                                                                                       | BUILD-v2 §5.5                                                        |
| Push sender (v0.2)       | the real sender in test mode + simulated push delivery over CDP + a recording fake subscription endpoint                                                                                                                                                                                                                                                                        | BUILD-v2 §5.5                                                        |
| Calendar                 | two independent iCalendar parsers that must agree; ICS goldens stored with LF line endings, compared as CRLF                                                                                                                                                                                                                                                                    | BUILD §5.5; BUILD-v2 §5.5                                            |
| Demo data                | `trip demo --seed N`: deterministic synthetic dataset (`~demo`, `example.org`), with an upcoming and a multi-zone trip (all C0's, plan D-04; what date "upcoming" is relative to: residue `.ai/residue/stage4.md` R4-02)                                                                                                                                                        | BUILD-v2 §5.5; DESIGN §21 phase 1; `travel-app:R16`, `travel-app:R2` |
| `Source` and `Transport` | a fake of each                                                                                                                                                                                                                                                                                                                                                                  | DESIGN §21 phase 1 "Tests" (not in BUILD §5.5, F-04)                 |
| Camera                   | Chrome's fake camera fed a QR video file                                                                                                                                                                                                                                                                                                                                        | BUILD §5.3                                                           |
| Machinery                | stubbed `gh`, `adb`, `emulator`, `claude` on `PATH` (`tests/stubs/`); throwaway repos with a bare `origin`                                                                                                                                                                                                                                                                      | §1 machinery seam                                                    |

Fixtures that would trip the genericness gate live under `tests/fixtures/genericness/**`, which it
exempts (BUILD §6, §7.2).

## 6. Deliberately not tested, and what covers it instead

| Not tested here                                                                                                                                                                                                                   | What covers it                                                                                                                                    | Source                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| What the emulator can't stand in for (E1–E7: a carrier's network, the owner's own calendar app and account, real `persist()` and eviction, the phone's Doze timing, a real-camera scan, real GPS, the installed app on the phone) | the stage-2 phone check and the pre-tag phone runs; an E-item already shown stands on that evidence                                               | BUILD §5.4 table and "pre-tag device run" |
| Calendar refresh timing; whether a calendar honors `VALARM`                                                                                                                                                                       | out of scope by design; the emulator proves the first fetch lands, refresh timing is observed, not waited on; the design doesn't depend on alarms | BUILD-v2 §5.6; BUILD §5.4                 |
| Visual taste                                                                                                                                                                                                                      | the vision lens blocks only objective defects, the rest are notes; the owner, in real use                                                         | BUILD §5.3; BUILD-v2 §5.6                 |
| Background location (E6 in the background)                                                                                                                                                                                        | not possible on the web; not observed until a native `LocationProvider`                                                                           | BUILD-v55 §5.4 E6; DESIGN-v25 §16.4       |
| Whether public lookup services stay available                                                                                                                                                                                     | recorded fixtures plus one live smoke test at release (no outside lookups in v0.1; F-05)                                                          | BUILD-v2 §5.6                             |
| CI on a pull request or before merge                                                                                                                                                                                              | no PRs: the same check set runs locally before every merge; host-only differences are found by CI on `main` and handled by the red-`main` revert  | BUILD §11 item 8; BUILD §3.1              |
| The data CI's pinned-CLI checkout and install lines                                                                                                                                                                               | first run on travel-data's `main` (C9's, then C10's push); red is the declared stop                                                               | BUILD §4.5; residue R-06                  |
| The acceptance command and emulator suite after a `behind` redo                                                                                                                                                                   | `ci-checks` re-runs through pre-push; the tree differs only by other writers' data commits                                                        | BUILD §6 merge step 7 (accepted residue)  |
| Device paths other than C11's, before the tag                                                                                                                                                                                     | v0.1: the pre-tag emulator suite; v0.2: each C12 adapter's device part in its first consuming chunk, else once in the pre-tag emulator suite      | BUILD §6 merge step 2; BUILD-v55 §5.4     |
| The approval gate on real GitHub; A19 on `main`                                                                                                                                                                                   | the stage-0/1 sitting's own approval and merge; the local bite tests of the same script                                                           | BUILD §6.1 "Test seam"                    |
| A hostile agent                                                                                                                                                                                                                   | out of scope; limits are sized to accidents                                                                                                       | BUILD §1; `ai-common:C5`                  |
| Nightly integration and mutation runs                                                                                                                                                                                             | the milestone's release dispatch and pre-tag unit                                                                                                 | BUILD §4.5, §5.6                          |

## 7. Device ownership

The emulator's owner (`scripts/avd-run`) is specified by properties D1–D7 and mandatory test
cases, with its legal moves and test seam, in **BUILD §5.4.1**; it was proven in stage 0. Fail-safe
failures are residue in `.ai/residue/device-owner.md`. A failure that could let two emulators run,
run one unlocked, or lose `trip-main`'s state is never residue (BUILD §5.4.1 "Legal moves").

## 8. Open items that touch testing

Residue in `.ai/residue/stage3.md`: R-01 (clock-skew value), R-02 (checkpoints and budget), R-05
(first mutation floor), R-06 (pinned-CLI steps first run on `main`), R-10 (release e2e builds its
own CLI; C10 now runs the release form as acceptance, plan D-13). Residue in
`.ai/residue/stage4.md`: R4-01 (C0's blank-page proof of the world verbs), R4-02 (the demo's date
anchor), R4-03 (the mock's "refs"), R4-05 (what "u/i round-trips" checks), R4-08 (what serves the
bundle and takes the flush in journeys and on the emulator), R4-09 (how `test:e2e` runs "op → fold
→ bundle", built by C11), R4-10 (C11's offline edit), R4-11 (the PAT QR fixture and the secrets
gate), R4-14 (the tier-2 lens pair), R4-17 (`trip-drive`'s session), R4-19 (fixture paths), R4-20
(the mock in Node and the browser), R4-22 (C6's golden fixtures), R4-24 (the travel-data parity
test), R4-25 (the race test's dispatch leg), R4-26 (C12's bridge calls), R4-27 (C12's device
adapters), R4-30 (the CSP and manifest goldens' configs). Residue in `.ai/residue/stage6-preflight.md`: R6-02 (the mutation tool and budget), R6-03 (the diagnostics checkpoint's clock). Residue in `.ai/residue/stage7-preflight.md`: R7-12 (the E6 test trip), R7-13 (how the sender's pin move reaches its host), R7-14 (the mutation-floor script lags BUILD-v55 §5.6). Cite the id in the report's
`residueCited` when a test depends on one.
