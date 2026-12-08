# v0.1 Implementation Plan

> **For agent workers:** each item below is one chunk (BUILD §4.1: one GitHub issue, one local
> branch `chunk/<n>-<slug>`, one worktree). L1 runs it with cairn's subagent-driven development
> skill (BUILD §3 "Skills used"), through the tier pipeline of BUILD §4.2. This plan carries the
> chunk-level fields only; the test-first steps inside a chunk are its L1's (BUILD §4.2 tiers 1 and
> 2), not this plan's.

**Goal:** take travel-app from its stage-0/1 skeleton to DESIGN §21 phase 1 "Done when", shown
through the seam (BUILD §2 stage 6; §8 Stage 6).

**Architecture:** the agent seam first (C0: CLI, bridge, `trip-drive`), then `core` in dependency
order (schemas, loader, merge, time/CEL, resolver, ops/fold), the CLI, the data-repo side
(import, pin, data CI), then the app shell on the seam, the UI foundations, and the deploy
(BUILD §8 draft v0.1 plan; §5.1–5.2 "Built first").

**Tech stack:** Vite, TypeScript, Preact with a small signal store; everything below the UI is plain
TS in `core` (`design:D78`); library pins in `design:D197`; Playwright for faces B/C (BUILD §5).

---

## Header

### Purpose

The v0.1 plan at the hand-off bar (BUILD §2 stage 4 "Produces"; ai-infra `phases/04-prepare.md`
step 8; `reference/pre-implementation-gate.md` G-PI/3): every item has a deliverable, an
observable acceptance criterion and its dependencies named; no item needs an artifact a later item
produces; nothing an item needs is owned by no item (checked in "Dependency check" below).

### Source

Transcribed from BUILD v51 §8 "Stage 3 · Specify · Stage 4 · Prepare": the **draft v0.1 plan
table** (M1, C0–C16), its **"Dependencies (v50, v51)" paragraph** and its **"Two repos" paragraph**.
Context from BUILD §3.1, §4.1–4.5, §5, §6, §7.2, §8 Stage 5 and Stage 6; DESIGN v23 sections as each
row cites them; residue from `.ai/residue/stage3.md`; Decision IDs from `.gvp/library/design.yaml`
and `build.yaml`, written `<document>:<id>` as the library itself qualifies them (e.g.
`design:D74`, `build:D2`; guiding elements `travel-app:U15`). Gaps found while transcribing are in
`.ai/prepare/s4-flags-w3.md` (F-01 …), cited per item.

### Ordering rule

"Ordered by what can be watched working; **the seam comes first**" (BUILD §8, draft v0.1 plan;
ai-infra `R11`). Items appear below in BUILD's order, unchanged; nothing is reordered or re-scoped.

### Every item's gates

"**Gates** here means `scripts/gates/ci-checks` (§7.1) plus the chunk's acceptance command, and the
emulator suite when the criterion needs a device, all run in the worktree" (BUILD §4.2). L0 re-runs
`scripts/gates/ci-checks` and the acceptance command on the tree after the rebase, before merging
(BUILD §6 merge procedure step 2), plus the emulator suite only for an item with a device part
(v0.1: C11 only). So every item's command list below is in addition to `scripts/gates/ci-checks`.

### Repos labels

From BUILD §8 "Two repos": "C9 and C10 touch `travel-data` (label `repo:both`)". "**No up-front
prediction:** beyond C9 and C10, chunks are labelled `repo:travel-app`, and an L1 that finds its
chunk needs the data side says so in its report's `deviationsFromPlan`; L0 then moves the issue's
label to `repo:both` (§7.2), and the chunk gains a travel-data half in its own travel-data worktree,
merged by step 7."

### Merge rule for two-repo chunks (transcribed)

BUILD §8 "Two repos": "L1 worktrees exist per repo (`travel-data/.claude/worktrees/`), and L0's
serial merge queue covers both repos, **merging the `travel-app` half first, then the `travel-data`
half, with L0's pin bump inside it** (v50, v51; §6 merge step 7). **The pin moves only when the data
needs a newer CLI** (v51, the cheaper rule): a travel-app chunk that changes schemas, the fold,
`trip build` or `trip validate` stays single-repo, and travel-data keeps validating and building with
its pinned CLI, until a chunk's data side needs the newer one (data in a new shape, a new data-repo
check, or an app change that needs a bundle the pinned CLI can't build). … C10's sandbox branch
(§4.5) is a test route, not a third repo's merge. Chunk issues live in `travel-app`; a
`travel-data` merge carries the same `Chunk:` trailer and `Refs <owner>/travel-app#<n>`, and the
issue closes with the `travel-app` merge (for a `travel-data`-only chunk, L0 runs `gh issue close`
after the push)."

BUILD §6 merge step 7 (the order inside the unit): "A two-repo chunk … pushes its **`travel-app` half
first**, waits for it green **inside the unit** …, then pushes its **`travel-data` half** … **The pin
bump is L0's** (v51): when the data half needs the newer CLI (always for C9, which creates
`trip-app.sha`, and C10), L0, once the travel-app push is green, commits `trip-app.sha` = that pushed
travel-app merge sha on the travel-data chunk branch (in its worktree, `git commit -o trip-app.sha -F
<file>`), then runs the travel-data half from step 0."

Open against this rule: residue R-08 (a fold change with the pin left behind) guesses the opposite
of "a chunk that changes … the fold … stays single-repo" (flag F-01).

### Stage-5 note

"**C0 (the seam skeleton) and M1 may start before `stage/5-gates` merges,** since neither depends on
a deferred gate; the loop doesn't idle." (BUILD §8 Stage 5.) Every other item starts after
`stage/5-gates` merges; activating a deferred gate at its trigger item "only flips its flag in
`gates-active.json`" (BUILD §6, "Pre-authorized wiring").

### End condition (stage-6 exit)

BUILD §8 Stage 6: "M1, C0 to C16. The second pre-flight runs after C11 + C12 + C14. Exit: DESIGN §21
phase-1 'Done when' shown through the seam." DESIGN §21 phase 1 "Done when":

- in airplane mode, the trips render, and ticks and ratings can be changed;
- back online, the ops reach `travel-data`;
- CI folds them, and the bundle updates;
- a reinstalled device shows the same state;
- rewording a Task keeps its tick.

Then (BUILD §8 Stage 6, not plan items): the pre-tag driver unit (the emulator device suite and the
mutation run on `core`, §5.6; residue R-05 on the first mutation floor), and the interactive
pre-tag unit (the owner enables Pages and sets the repository variables; the deployed `version.json`
check; the `travel-data-e2e` `main` push and the release e2e dispatch, waited with `scripts/wait-ci
--dispatch`; the phone run, E7 only; tag `v0.1.0` once e2e is green).

---

## Items

Field key: **Deliverable** (BUILD §8 table, Chunk column) · **Acceptance** (the table's outcome
column, plus the Device part where present) · **Command** · **Tier** · **Repos** · **Depends on**
(BUILD §8 Dependencies paragraph) · **Decisions** · **Residue**.

### M1 · machinery: `wait-ci` follows a superseded run; `guard-git` moves `repo:*` labels [build:D1, build:D4]

- **Deliverable:** "**machinery: `scripts/wait-ci` reads a superseded `cancelled` run**, deciding
  ancestry through GitHub's compare API (§3.1; v50, v51); and `guard-git` lets the main session move
  a chunk issue's `repo:*` label (§7.2; v51)" (BUILD §8 table, M1). Detail: BUILD §3.1 step 3 (follow
  the superseding run when the conclusion is `cancelled` and a newer `ci.yml` push run's commit
  contains the waited sha, asked as `gh api repos/<owner>/<repo>/compare/<waited sha>...<newer
sha> --jq .status`; `ahead`/`identical` contain it, `behind`/`diverged` don't; print `superseded
by <run id> (<sha>)`; a manual cancel stays 1). BUILD §7.2: `gh issue edit <n>
--add-label/--remove-label` for the owner label (machine-local, `git config trip.ownerLabel`) and
  the `repo:travel-app`, `repo:travel-data`, `repo:both` labels, main session only.
- **Acceptance:** "its stubbed-`gh` cases pass, the compare case included (§3.1); the label form's
  bite cases pass" (BUILD §8 table). The cases (BUILD §3.1): cancelled then a green superseding run
  (0); cancelled then a red one (1); a superseding run itself superseded; a manual cancel with no
  newer run (1); a newer run whose commit doesn't contain the sha (stubbed compare answers
  `diverged`), not followed (1); the compare call stubbed in the same `gh` stub as the run queries.
  Label form (BUILD §7.2): a bite test per main-session-only form, including that `gh issue edit`
  with any other label is denied.
- **Command:** `scripts/test-bats tests/scripts/wait-ci.bats` and `scripts/test-bats
tests/hooks/guard-git.bats` (the existing stage-0 suites in the worktree, which BUILD §3.1 places
  these cases "beside"; `scripts/test-bats` takes a file argument). Also run by `pnpm test`.
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** nothing named; "**M1 merges before C10**"; may start before `stage/5-gates`
  merges (BUILD §8 Stage 5).
- **Decisions:** no Decision records the superseded-run rule or the label move; nearest are
  `build:D1` (issues stay; local merge; red `main`) and `build:D4` (the driver). Flag F-02.
- **Residue:** none.

### C0 · seam skeleton: CLI, `trip demo`, bridge stub, `trip-drive`, world verbs [design:D194, design:D196, design:D200]

- **Deliverable:** "thin CLI skeleton + `trip demo` (synthetic dataset) + bridge stub +
  `trip-drive` skeleton on a blank page, **with the world verbs C11's journeys need** (v50):
  `offline`/`online`, `kill`, `clear-storage` (the origin's data, as a reinstall), and token
  injection through the bridge, each on Playwright (v51: the verbs' emulator half is C11's, built and
  first run as its device part, so C0 has no device part)" (BUILD §8 table, C0). The demo dataset is
  synthetic (`~demo`, `example.org`) and includes an upcoming trip (DESIGN §21 phase 1, "Data
  import"; `design:D194`).
- **Acceptance:** "`trip demo --json` prints the dataset; `trip-drive screen` reads a blank page;
  each world verb is watched taking effect on the blank page in Playwright" (BUILD §8 table). No
  device part.
- **Command:** `trip demo --json`; `trip-drive screen`; the world-verb checks run in `pnpm test:e2e`
  (BUILD §5.6 browser e2e row: `trip-drive` journeys). The exact test name for each verb is the
  chunk's.
- **Tier:** 2 (tool). **Repos:** `repo:travel-app`.
- **Depends on:** nothing (head of "C0→C1→C3→…"); may start before `stage/5-gates` merges (BUILD §8
  Stage 5).
- **Decisions:** `design:D194` (demo dataset with an upcoming trip), `design:D196` (synthetic demo
  dataset as fixtures; offline e2e in a real browser), `design:D200` (the CLI is generic).
- **Residue:** none. (Basic `trip-drive` verbs `tap`/`fill`/… have no named owner: flag F-08.)

### C1 · schemas, standalone validators, Ajv gates, restricted-dialect lint [design:D3, design:D74, design:D75, design:D76, design:D98]

- **Deliverable:** "schemas + bundled standalone validators (+ Ajv gates; the CSP-strict test on a
  fixed page, §6) + **the restricted-dialect lint** (DESIGN §10.1; v50). The interpreting validator
  and CI's both-validators run land with the first data-declared collection (`F-08`; none in the
  demo or the reference data)" (BUILD §8 table, C1). The CSP-strict test: "a **fixed test page**
  carrying DESIGN §10's policy with no hosts plus spike 3's `new Ajv().compile()` control (which must
  be blocked, so the test fails if the CSP stops being enforced); C16 re-points it at the generated
  CSP" (BUILD §6 deferred table, Ajv row).
- **Acceptance:** "`trip validate demo` passes; a broken fixture fails; a `$dynamicRef` schema is
  rejected (v51: the lint is a `trip validate` check over `schema/` here; its call in the app's
  loader lands with the interpreting validator)" (BUILD §8 table). Gates activated here (BUILD §6
  deferred table, trigger C1): `trip validate` in `ci-checks` (bite: a broken fixture); the
  restricted-dialect lint (bite: a `$dynamicRef` schema; one with an unknown keyword); Ajv build
  gates (bite: an external import; a `require(expr)`; the control not blocked).
- **Command:** `trip validate demo`; `trip validate <broken fixture>` (exits non-zero);
  `scripts/gates/ci-checks` with C1's gates flipped on in `.ai/gates-active.json`. The command that
  runs the CSP-strict browser test is not named in source (flag F-05).
- **Tier:** 2 (shape everything depends on). **Repos:** `repo:travel-app`.
- **Depends on:** C0 ("C0→C1"). C2 "runs beside C1".
- **Decisions:** `design:D74` (JSON Schema 2020-12, Ajv standalone, bundled; the gates),
  `design:D75` (the validator's passes), `design:D76` (validator as pre-commit hook and in data CI;
  `trip fmt`), `design:D98` (restricted dialect for data-declared schemas), `design:D3` (unknown
  fields preserved, warned, `x-` silences).
- **Residue:** none. (The C1 gate row's "dangling refs; CEL types" need C3/C5: flag F-06.)

### C2 · GitHub contents mock (mock service worker handlers) [design:D85, design:D103, design:D111, design:D196]

- **Deliverable:** "GitHub contents mock (mock service worker): 409, 422, ETag/304 on raw reads, the
  1 MB JSON limit, `content.sha`, refs; fixtures transcribed from spike 1 (§5.5)" (BUILD §8 table,
  C2; BUILD names the library by its acronym). The fixtures (BUILD §5.5): "statuses, readable headers
  and body shapes: the 409 race and the stale-`sha` 409, the 422 with no `sha`, the raw ETag/304, the
  1.5 MB JSON form with an empty `content`, the PUT's `content.sha` and weak `ETag`,
  `Cache-Control: private`", from `.ai/spikes/1-github-round-trip.md` §2 (ETag and 304) and §3 (two
  tabs putting at once), "so recording needs no token".
- **Acceptance:** "contract tests vs the transcribed responses, including 'keys on status, not
  message text'" (BUILD §8 table).
- **Command:** not named in source (flag F-05). BUILD §5.6's unit tier runs under `pnpm test`.
- **Tier:** 2 (v50: mocks are tools, §4.2; bounded by its contract test). **Repos:**
  `repo:travel-app`.
- **Depends on:** "**C2 depends on nothing and runs beside C1**".
- **Decisions:** `design:D196` (a fake Source), `design:D103` (409/422 re-GET and retry),
  `design:D111` (no-store and the app's own ETag), `design:D85` (raw media type).
- **Residue:** none.

### C3 · loader, mounts, annotations, built-in manifest, newer-schema refusal [design:D1, design:D2, design:D15, design:D16, design:D17, design:D77, design:D99, design:D100]

- **Deliverable:** "loader + mounts + annotations + built-in manifest (build-time `meta.manifest`,
  DESIGN §10.1) + **refusing a newer schema**" (BUILD §8 table, C3).
- **Acceptance:** "`trip resolve demo --json` loads; a newer-schema fixture is refused with a
  message" (BUILD §8 table).
- **Command:** `trip resolve demo --json`. The command for the newer-schema refusal is not named in
  source (flag F-05).
- **Tier:** 2 (shape). **Repos:** `repo:travel-app`.
- **Depends on:** C1 ("C1→C3").
- **Decisions:** `design:D1` (manifest registers every collection), `design:D2` (collections keyed
  by ID), `design:D15` (mount roots), `design:D16` (ownership from the mount root), `design:D17`
  (annotations), `design:D99` (built-in collection manifest), `design:D100` (Source and Parser
  interfaces, mounts), `design:D77` (the app refuses newer schemas).
- **Residue:** none.

### C4 · merge engine [design:D70, design:D71, design:D72, design:D144]

- **Deliverable:** "merge engine (incl. `@`, identity)" (BUILD §8 table, C4).
- **Acceptance:** "properties: [merging is idempotent], layer order" (BUILD §8 table; the noun form
  is reworded only).
- **Command:** `pnpm test` (BUILD §5.6 unit + property row: merge idempotent + layer order).
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** C3 ("C3→(C4, C5)").
- **Decisions:** `design:D70` (presets merge left to right), `design:D71` (merge operators),
  `design:D72` (list identity per list; merge-op registry), `design:D144` (the `key@` reorder
  operator).
- **Residue:** none.

### C5 · CEL env and time model [design:D54, design:D55, design:D56, design:D57, design:D58, design:D67, design:D68, design:D160]

- **Deliverable:** "CEL env + time model (LocalDate types, operators, `days_before`; DESIGN §5.5's
  zone rule; the timestamp type spelled `google.protobuf.Timestamp`)" (BUILD §8 table, C5).
- **Acceptance:** "goldens incl. DST, multi-zone, and **a boundary day between two Legs of different
  UTC offsets**, with and without a transfer Event (v50); **a relative due on a Task with no
  `where`, the device's zone at a different offset from the trip's** (read in the device's zone,
  DESIGN §5.5; v51)" (BUILD §8 table).
- **Command:** not named in source; BUILD §5.6's golden row (`pnpm test:golden`) lists
  `resolve --explain`, ICS, CSP and manifest goldens, not time/CEL goldens (flag F-05).
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** C3 ("C3→(C4, C5)").
- **Decisions:** `design:D54` (three time types), `design:D55` (one zone chain; the boundary-day
  rule), `design:D56` (no-place values follow the device's zone, relative dues included),
  `design:D57` (`days_before`/`days_after`), `design:D58` (CEL time types and functions),
  `design:D67` (cel-js behind an Evaluator seam), `design:D68` (one table of CEL variables and
  functions), `design:D160` (`settings`, `location`, `now` reserved; `now` populated in phase 1).
- **Residue:** none.

### C6 · resolver [design:D11, design:D20, design:D21, design:D22, design:D28, design:D42, design:D43, design:D44, design:D45, design:D51, design:D73, design:D79]

- **Deliverable:** "resolver: Loadout, requires, one_of, triggers (incl. restock from `consumes`),
  trip-scoped one-off Tasks; a Task with `repeat` validated, not expanded (v50: DESIGN §21 puts
  occurrence expansion, overrides and the trip-bound property in phase 2)" (BUILD §8 table, C6).
- **Acceptance:** "`resolve --explain` goldens, incl. a triggered restock Task and an amended/`off`
  triggered Task" (BUILD §8 table).
- **Command:** `pnpm test:golden` (BUILD §5.6 golden row: `resolve --explain`); by hand,
  `trip resolve demo --explain`.
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** C4 and C5 ("(C4, C5)→C6").
- **Decisions:** `design:D79` (one resolver everywhere), `design:D11` (derived trip fields),
  `design:D20` (kit items, flattening), `design:D21` and `design:D22` (`one_of`, list and relation
  forms), `design:D28` (requirements), `design:D42`/`design:D43` (trip-scoped Tasks, identity),
  `design:D44` (triggered vs listed; `amends`, `off`), `design:D45` (restock from `consumes`),
  `design:D51` (the RRULE subset a `repeat` is validated against), `design:D73` (`--explain`).
- **Residue:** none.

### C7 · ops, HLC, fold, watermark, quarantine [design:D10, design:D106, design:D120, design:D121, design:D122, design:D123, design:D124, design:D126, design:D127, design:D128]

- **Deliverable:** "ops + HLC + fold + line-count watermark + `folded_through` + quarantine (incl.
  the clock-skew bound as one named `core` constant, value R-01, and the authored-field last-set
  value in `state/clock.json`; a machine-made op on an already-set field is skipped and counted in
  diagnostics, not quarantined, DESIGN §13.3, v51) (v0: no upcasters or aliases)" (BUILD §8
  table, C7).
- **Acceptance:** "convergence + retirement properties; the bound, just inside and just past; a
  re-run importer's ops over set fields leave the quarantine empty" (BUILD §8 table).
- **Command:** `pnpm test` (BUILD §5.6 unit + property row: LWW/HLC convergence; fold
  order-independence and dedupe; the clock-skew bound, just inside and just past; outbox never
  retires an op git lacks).
- **Tier:** 2. **Repos:** `repo:travel-app` (no pin exists before C9).
- **Depends on:** C6 ("C6→C7").
- **Decisions:** `design:D120` (op shape; how the fold tells machine-made ops), `design:D121`
  (line-count watermark), `design:D122` (ULIDs for identity, HLCs for ordering), `design:D123`
  (quarantine, retried every fold), `design:D124` (delivered, then retired; `folded_through`),
  `design:D126` (editable-fields registry), `design:D127` (op log vs files), `design:D128` (LWW by
  HLC; machine ops only into unset fields; the clock-skew clamp), `design:D106` (invalid ops
  quarantined), `design:D10` (ULIDs).
- **Residue:** R-01 (the bound's value; implementer's guess 24 hours; C7 records value and reason in
  its report), R-09 (C7 defines how machine-made ops are marked; C9 uses it; flag F-03).

### C8 · CLI completed [design:D76, design:D200]

- **Deliverable:** "CLI completed (every core op `--json`)" (BUILD §8 table, C8).
- **Acceptance:** "the CLI e2e suite" (BUILD §8 table).
- **Command:** `pnpm test:cli` (BUILD §5.6 CLI e2e row: face A JSON).
- **Tier:** 2 (tool). **Repos:** `repo:travel-app`.
- **Depends on:** "C8 grows with each core chunk" (BUILD §8 Dependencies); no single predecessor is
  named. Which commands are C8's at its merge is not stated (flag F-04).
- **Decisions:** `design:D200` (the CLI is generic), `design:D76` (`trip fmt`).
- **Residue:** none.

### C9 · `trip import` seam, the deployment's adapter, `trip-app.sha` and the pinned-CLI build [design:D14, design:D76, design:D194]

- **Deliverable:** "the `trip import <adapter>` seam (generic, in `travel-app`) + the deployment's
  adapter (in `travel-data/migrate/`) + (v51) **`trip-app.sha` and the pinned-CLI build** (CI
  checkout and local cache, §6) with `trip validate` in travel-data's `ci-checks`" (BUILD §8 table,
  C9; the adapter's name is generalized here). Detail (BUILD §6 tail): CI checks travel-app out at
  the pinned sha, installs and builds the CLI; travel-data's `ci-checks` and pre-commit build the same
  pinned sha from the sibling checkout into a cache keyed by the sha; a local-only `TRIP_APP_SHA`
  override checks the travel-data half against the chunk's own travel-app branch before the pin bump.
- **Acceptance:** "the import validates; u/i round-trips; travel-data's `ci-checks` runs `trip
validate` with the pinned CLI and fails on a planted invalid record" (BUILD §8 table). Gate
  activated (BUILD §6 deferred table, trigger C9): `trip validate` exits 0 on travel-data (bite: an
  invalid record planted in a travel-data worktree).
- **Command:** `trip import <adapter>` then `trip validate` on the result; in the travel-data
  worktree, `scripts/gates/ci-checks` (green, then red with the planted record). The command showing
  "u/i round-trips" is not named in source (flag F-05).
- **Tier:** 1. **Repos:** `repo:both`.
- **Depends on:** C7 ("C7→C9"). "**C10 follows C9** … since C9 creates the pin and the first
  schema-shaped data that C10's data-repo jobs run over".
- **Decisions:** `design:D194` (importer seam; importer device ULID), `design:D14` (two
  repositories), `design:D76` (the validator in the data repo's CI).
- **Residue:** R-03 (cache layout and invalidation; C9 records it), R-06 (the CI-side pinned-CLI
  lines first run on travel-data's `main`; accepted), R-07 (the override doesn't reach pre-commit;
  C9's first travel-data commit settles it), R-09 (uses C7's machine-made marker), R-11 (who builds
  the travel-data half; whether merge re-runs acceptance), R-12 (the sibling-checkout path from a
  worktree).

### C10 · `trip build`, data-repo CI, the race test and `scripts/e2e/run` [design:D80, design:D84, design:D85, design:D105, design:D106, design:D107, build:D6]

- **Deliverable:** "`trip build` (with the bundle budget inside it) + data-repo CI: the checks job
  and the committing fold → orphan bundle, atomic push job + (v51) the race test and the integration
  entry script `scripts/e2e/run`, committed in travel-app (§4.5)" (BUILD §8 table, C10). How it runs
  before merge (BUILD §4.5): a sandbox worktree in `travel-data-e2e` on branch
  `spike/10-c10-race`, an L2 `spike-runner` pushing copies of the bundled CLI, the fold workflow and
  `scripts/e2e/run` with the race test; `spike-10.yml` only calls the script. travel-data's
  `ci-checks` gains `apply-ops --dry-run` and `trip build` to a scratch dir; the committing
  fold-and-push is a separate CI-only job under the concurrency group (BUILD §6 tail).
- **Acceptance:** "the race test (fold-ran asserted) **green on the sandbox branch
  `spike/10-c10-race`** (§4.5)" (BUILD §8 table); "A green run on the chunk's final tree is C10's
  acceptance" (BUILD §4.5). Gate activated (BUILD §6 deferred table, trigger C10): the bundle budget
  inside `trip build` (warn 2 MB / fail 8 MB; bite: an oversized fixture bundle).
- **Command:** the sandbox push by the `spike-runner`, then `scripts/wait-ci --branch
spike/10-c10-race` (BUILD §4.5; run in the background); the budget's bite as a `trip build` test
  in travel-app (BUILD §6 deferred table).
- **Tier:** 2. **Repos:** `repo:both`.
- **Depends on:** C9 ("C9→C10"; "**C10 follows C9**"); M1 ("**M1 merges before C10**").
- **Decisions:** `design:D80` (`trip build` produces `bundle.json`), `design:D84` (what the bundle
  carries), `design:D85` (the budget), `design:D105` (one data-repo workflow, atomic two-branch
  push), `design:D106` (authored-file errors fail CI; invalid ops quarantined), `design:D107` (a
  rejected push resets, folds, pushes again), `build:D6` (the sandbox route; no new external
  authority).
- **Residue:** R-06 (C10's two jobs first run on travel-data's `main`), R-10 (C10 runs its entry
  script in the release form as part of its acceptance; not in BUILD's row, flag F-09), R-11.

### C11 · app shell on the C0 seam, and the world verbs' emulator half [design:D78, design:D81, design:D84, design:D86, design:D101, design:D103, design:D104, design:D111, design:D212, build:D2]

- **Deliverable:** "app shell (SW, IndexedDB, github source, outbox + Background Sync), **driven by
  the C0 seam**; (v51) the emulator half of the world verbs its device part uses (the WebAPK and its
  service worker as CDP targets, web content asserted over CDP or by screenshot, airplane mode;
  §5.4's first two device notes)" (BUILD §8 table, C11).
- **Acceptance:** "journeys: offline render; flush on reconnect; **reinstall (clear storage) → same
  state from the bundle**" (BUILD §8 table). **Device part: yes:** "offline render and the flush on
  the emulator (airplane mode; spike 3 §7–8); the first run of any world verb's emulator half"
  (BUILD §8 table; `.ai/spikes/3-installed-pwa.md` §7 airplane-mode render, §8 Background Sync
  flush).
- **Command:** `pnpm test:e2e` (journeys); device part: `pnpm test:device` (BUILD §5.6 device row,
  emulator through `scripts/avd-run`, L2 device-tester). `pnpm test:device` doesn't exist yet and
  no item is named as creating it (flag F-07).
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** "C11 needs C0+C2+C3+C10".
- **Decisions:** `design:D78` (Vite, TS, Preact), `design:D81` (service worker, offline-first,
  atomic bundle swaps), `design:D84` (the app folds bundle, tail and outbox), `design:D86` (outbox
  durability; Background Sync), `design:D101` (the `github` adapter), `design:D103` (one PUT per
  flush), `design:D104` (device ULID), `design:D111` (no-store, own ETag), `design:D212` (platform
  features behind adapter seams), `build:D2` (emulator as device tier).
- **Residue:** none.

### C12 · bridge and `trip-drive` completed [design:D196, build:D2]

- **Deliverable:** "bridge + `trip-drive` completed (gestures, notifications, fake camera, the
  native layer adapters and the rest of spike 3's device notes, §5.4)" (BUILD §8 table, C12). The
  bridge's clock control also patches `Date` in the service worker (BUILD §5.1–5.2).
- **Acceptance:** "journey suite runs against C11" (BUILD §8 table). No device part: "its device
  adapters first run in the pre-tag emulator suite". Gate activated (BUILD §6 deferred table,
  trigger C12): a11y, axe serious+ at the journey checkpoints (bite: a button with no accessible
  name); C12 chooses the checkpoints (BUILD §5.3).
- **Command:** `pnpm test:e2e`.
- **Tier:** 2 (tool). **Repos:** `repo:travel-app`.
- **Depends on:** "C12 extends C0 against C11".
- **Decisions:** `design:D196` (offline e2e in a real browser), `build:D2` (device tier).
- **Residue:** R-02 (C12 writes the checkpoint list in `.ai/gates.md`).

### C13 · widget host, layout as data, settings layers, tokens, safe route, generic list/detail page [design:D140, design:D141, design:D142, design:D143, design:D144, design:D145, design:D155, design:D156, design:D165, design:D166]

- **Deliverable:** "widget host, layout-as-data, settings layers, tokens, safe route, **generic
  list/detail page**" (BUILD §8 table, C13).
- **Acceptance:** "a bad layout falls back; `#/safe` works; any collection is browsable" (BUILD §8
  table). Gate activated (BUILD §6 deferred table, trigger C13): visual snapshots at the journey
  checkpoints (bite: a token change); C13 sets the `test:e2e` timed budget (BUILD §5.3).
- **Command:** `pnpm test:e2e`.
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** "C13 needs C11".
- **Decisions:** `design:D140` (design system, CSS-variable tokens), `design:D141` (widget
  contract), `design:D142` (host states, error boundaries, fallback layout), `design:D143` (pages as
  layout data; generic list and detail page), `design:D144` (stable instance IDs), `design:D145`
  (row sources, row actions, field renderers, display templates), `design:D155` (contributed
  settings fragments), `design:D156` (one layer stack), `design:D165` (token layers),
  `design:D166` (token use enforced by stylelint and the validator).
- **Residue:** R-02 (C13 reuses C12's list and adds the budget).

### C14 · Views, QueryList, the `loadout` View, the trip page [design:D33, design:D34, design:D36, design:D38, design:D125, design:D146, design:D163]

- **Deliverable:** "Views + QueryList + `loadout` View + trip page" (BUILD §8 table, C14). DESIGN §21
  phase 1: View evaluation (`source`, `where`, `group_by`, `order_by` by field) and
  `defaults/views/loadout.json`; one trip page, a `QueryList` over the `loadout` View (group by kit),
  ticks, and u/i steppers (setting).
- **Acceptance:** "journeys: rate 4/5 → op → fold → bundle; **reword a Task's text → its tick
  survives**" (BUILD §8 table).
- **Command:** `pnpm test:e2e`.
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** "C14 needs C6+C10+C13".
- **Decisions:** `design:D38` (Views as saved CEL queries), `design:D146` (Views own query,
  ordering, sections; QueryList), `design:D125` (typed tick targets), `design:D33`, `design:D34`,
  `design:D36` (rating key, leaf shape, dimensions), `design:D163` (rating steppers hidden by
  default).
- **Residue:** none.

### C15 · diagnostics and PAT QR pairing [design:D86, design:D88, design:D102, design:D109]

- **Deliverable:** "diagnostics + PAT QR pairing ([BUILD's PAT payload prefix]; jsQR fallback;
  fake-camera tested)" (BUILD §8 table, C15; the payload prefix is BUILD §8's C15 row verbatim, left
  out here because the vocabulary gate refuses it). DESIGN §21 phase 1 diagnostics page: persist
  state, unsynced ops, last sync, token expiry, dropped messages.
- **Acceptance:** "journey: pair via the fake camera" (BUILD §8 table).
- **Command:** `pnpm test:e2e` (Chrome's fake camera, BUILD §5.3).
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** "C15 needs C13". (Its journey also uses C12's fake camera: flag F-08.)
- **Decisions:** `design:D86` (diagnostics: persisted, unsynced count), `design:D88` (pairing and
  PAT screens refuse framing), `design:D102` (fine-grained PAT on the device), `design:D109` (PAT
  by QR; 401 path; expiry warning).
- **Residue:** none.

### C16 · Pages deploy and the outside-sends list check [design:D87, design:D89, design:D90, design:D91, design:D93, design:D94, design:D187, design:D213]

- **Deliverable:** "Pages deploy: per-config build, `config.json`, CSP, manifest, `version.json`
  (DESIGN §10), empty-config scan, **the outside-sends list file and its check against the CSP
  allowlist** (DESIGN §10.2; v50)" (BUILD §8 table, C16). Re-points C1's CSP-strict test at the
  generated CSP (BUILD §6 deferred table); rewrites stage 0's `pages.yml` (BUILD §6, "Pre-authorized
  wiring").
- **Acceptance:** "`dist/version.json` holds `{version, describe, sha, builtAt}` for the built
  commit; the scan passes; a CSP host the list doesn't name fails the build. (The **deployed**
  `version.json` is checked in the pre-tag interactive unit, right after the owner enables Pages and
  sets the variables, stage 6)" (BUILD §8 table). Gates activated (BUILD §6 deferred table, trigger
  C16): CSP/manifest goldens + empty-config scan (bite: a hardcoded host); outside-sends list vs CSP
  allowlist (bite: a CSP host the list doesn't name).
- **Command:** `pnpm build`, then read `dist/version.json`; `pnpm test:golden` (BUILD §5.6: CSP
  and manifest goldens); `scripts/gates/ci-checks` with C16's gates flipped on. The per-config build
  command is not named in source (flag F-05).
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** "C16 needs C11+C13".
- **Decisions:** `design:D87` (CSP from the host allowlist), `design:D89` (one build per deployment
  config), `design:D90` (build-time `config.json`), `design:D91` (from repository variables),
  `design:D93` (empty-config build and host scan), `design:D94` (branding and manifest from config),
  `design:D187` (relative-path build on any static host), `design:D213` (the outside-sends list
  file; the CSP checked against it).
- **Residue:** R-04 (hosts no list key names; residue asks for four bite cases, BUILD's row lists
  one: flag F-09), R-12.

---

## Dependency graph

```mermaid
graph LR
  M1 --> C10
  C0 --> C1 --> C3
  C3 --> C4 --> C6
  C3 --> C5 --> C6
  C6 --> C7 --> C9 --> C10
  C2
  C0 --> C11
  C2 --> C11
  C3 --> C11
  C10 --> C11
  C0 --> C12
  C11 --> C12
  C11 --> C13
  C6 --> C14
  C10 --> C14
  C13 --> C14
  C13 --> C15
  C11 --> C16
  C13 --> C16
  C8 -. grows with each core chunk .- C7
```

C8 has no named edge; "C8 grows with each core chunk" (drawn dotted). Stage-6 checkpoint: the
second pre-flight after C11 + C12 + C14.

---

## Dependency check

Checked edge by edge against BUILD's order (M1, C0, C1, …, C16), not asserted.

**1. No item needs an artifact a later item produces (named edges).** Every named edge points
backward in BUILD's order: C0→C1, C1→C3, C3→C4, C3→C5, C4→C6, C5→C6, C6→C7, C7→C9, C9→C10, M1→C10,
C0/C2/C3/C10→C11, C0/C11→C12, C11→C13, C6/C10/C13→C14, C13→C15, C11/C13→C16. All pass. C2 has no
inbound edge and is used first by C11. BUILD's own statement agrees: "No chunk depends on a later
one: C11's world verbs are C0's on Playwright, and their emulator half is C11's own (v51)".

**2. Artifacts each item uses, traced to an owner:**

| Item     | Needs                                                               | Owner                                                                                                                       | Result                                                              |
| -------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| C1       | `trip` CLI to host `validate`; demo dataset; Playwright             | C0                                                                                                                          | pass                                                                |
| C1       | the C1 gate row's "dangling refs; CEL types" in `trip validate`     | refs need C3's loader, CEL types C5 (later)                                                                                 | **flag F-06** (forward, in the gate's text, not in C1's acceptance) |
| C3       | `trip resolve` command                                              | C0 skeleton (the command name precedes the resolver, C6)                                                                    | pass                                                                |
| C5       | Legs, Events, Tasks loaded                                          | C3                                                                                                                          | pass                                                                |
| C7       | "a re-run importer's ops"                                           | the importer is C9 (later); C7's test can use synthetic machine-made ops, and R-09 makes C7 the one that defines the marker | pass, with **flag F-03** on the marker                              |
| C8       | every core op to wrap                                               | C1–C7; `trip import` is C9, `trip build` C10, `pair --github` in no item (later, or owned by no item)                       | **flag F-04**                                                       |
| C9       | `trip validate`, ops, CLI                                           | C1, C7, C8                                                                                                                  | pass                                                                |
| C9       | travel-data `ci-checks` to extend                                   | stage 0 (exists)                                                                                                            | pass                                                                |
| C10      | `trip-app.sha`, pinned-CLI build, first schema-shaped data          | C9                                                                                                                          | pass                                                                |
| C10      | `wait-ci` following a superseded run (the concurrency group)        | M1                                                                                                                          | pass                                                                |
| C10      | sandbox worktree route, `spike-runner`                              | stage 0/2 (exists; BUILD §7.2)                                                                                              | pass                                                                |
| C11      | seam and world verbs (Playwright half)                              | C0                                                                                                                          | pass                                                                |
| C11      | GitHub mock                                                         | C2                                                                                                                          | pass                                                                |
| C11      | bundle to reinstall from                                            | C10                                                                                                                         | pass                                                                |
| C11      | an offline edit to flush (journey "flush on reconnect")             | `trip-drive` `tap`/`fill` owned by no item before C12, or bridge injection (C0 stub)                                        | **flag F-08**                                                       |
| C11      | `pnpm test:device`                                                  | no item named                                                                                                               | **flag F-07**                                                       |
| C12      | C11's app to run journeys against                                   | C11                                                                                                                         | pass                                                                |
| C12, C13 | `.ai/gates.md` (checkpoint list, budget)                            | stage 5 (BUILD §2 stage 5 "Produces")                                                                                       | pass                                                                |
| C13      | merge layers for settings/layout                                    | C4 (transitively via C11→C10→…→C4)                                                                                          | pass                                                                |
| C14      | Views over CEL; resolver's Loadout                                  | C5, C6                                                                                                                      | pass                                                                |
| C14      | `tap` for "rate 4/5"; journey suite                                 | C12 (earlier; not a named edge)                                                                                             | **flag F-08** (unnamed edge, not forward)                           |
| C15      | fake camera                                                         | C12 (earlier; not a named edge)                                                                                             | **flag F-08**                                                       |
| C15      | outbox count, persist state for diagnostics                         | C11 (transitive via C13)                                                                                                    | pass                                                                |
| C15      | the CLI side of PAT QR (`trip pair --github`, `design:D109`)        | not named in C8 or C15                                                                                                      | **flag F-04**                                                       |
| C16      | CSP-strict test to re-point                                         | C1                                                                                                                          | pass                                                                |
| C16      | `pages.yml` to rewrite                                              | stage 0 (exists)                                                                                                            | pass                                                                |
| Stage 6  | `pnpm test:mutate` (the mutation tool) for the pre-tag mutation run | no item named                                                                                                               | **flag F-07**                                                       |
| Stage 6  | `scripts/e2e/run`, race test on travel-app `main`                   | C10                                                                                                                         | pass                                                                |

**3. DESIGN §21 phase-1 scope with no owning item:** `registerDefaults` and the plugin entry point;
settings edited as validated raw JSON; a fake `Transport`; CLI `set`, `settings`, `apply-ops`,
`fmt` as named commands (C8 is "every core op"). Flag F-10.

Result: no forward dependency among named edges; the failures are unnamed edges and artifacts owned
by no item, all listed in `.ai/prepare/s4-flags-w3.md`.

---

## Plan-level checks not run here

- The cairn-writing-plans deterministic check (library IDs vs plan IDs) and its fresh-agent
  alignment review were not run in this transcription pass (no `cairn` CLI access, no scratch
  files). Most library Decisions not cited above are phase 2–4 scope (DESIGN §21), so the
  list of library Decisions this plan doesn't cite is expected to be long and is not a defect by
  itself.
