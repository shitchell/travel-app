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
`.ai/prepare/s4-flags-w3.md` (F-01 …), cited per item; their consolidated state is
`.ai/prepare/s4-flags.md` (S4-F01 …). The hand-off test's questions and where each was answered
are `.ai/prepare/s4-handoff-r1.md` (run 1) and `.ai/prepare/s4-handoff-r2.md` (run 2, the last,
BUILD §2 row 4); the bootstrap lens review is `.ai/prepare/s4-lens-review.md`. Work no BUILD §8 row
named is assigned in "Deviations from BUILD §8" below (D-01 …), and what the sources are silent on
is residue in `.ai/residue/stage4.md` (R4-01 …).

**Amended at stage 6's second pre-flight** (BUILD-v52 §62, DESIGN-v24 "v24 changes"; travel-data
`docs/preflight/s6-r1/`): the two-repo merge rule, the End condition, the ordering note, C15, C16
and D-22, each marked (v52). What those amendments leave to the implementer is
`.ai/residue/stage6-preflight.md` (R6-01 …).

### Ordering rule

"Ordered by what can be watched working; **the seam comes first**" (BUILD §8, draft v0.1 plan;
ai-infra `R11`). Items appear below in BUILD's order, unchanged; nothing is reordered. Work no
BUILD §8 row named, L0's two tier changes (C9, C15) and M1's running first and alone (D-20) are
listed in "Deviations from BUILD §8" and noted on each item.

**One deviation before C15** (v52; L0's decision on SQ6-09): the firePush flake fix
(`sw-events.spec.ts:114` and `:130`, which flaked together on `main`'s CI and reddened it) runs as a
small driver chunk before C15, since a flaky red on C15's or C16's pre-merge run or push would cost
retries or an ad hoc reorder. The other queued small chunks keep "any order".

### Every item's gates

"**Gates** here means `scripts/gates/ci-checks` (§7.1) plus the chunk's acceptance command, and the
emulator suite when the criterion needs a device, all run in the worktree" (BUILD §4.2). L0 re-runs
`scripts/gates/ci-checks` and the acceptance command on the tree after the rebase, before merging
(BUILD §6 merge procedure step 2), plus the emulator suite only for an item with a device part
(v0.1: C11 only). So every item's command list below is in addition to `scripts/gates/ci-checks`.
A chunk whose device part didn't run (no device up, or `device-busy`) is not ready and doesn't
merge; L0 retries it later (S4-F02, L0's decision; `.ai/testing-strategy.md` §2 "Chunk-level device
bar").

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

**This rule decides** (Q27, Q45; S4-F01 closed by L0): for a chunk after C9 that changes the fold,
the clock-skew constant or the bundle schema, BUILD §8 "Two repos" decides single-repo vs
`repo:both`, since CLAUDE.md says BUILD wins when it and another document disagree. Such a chunk
stays `repo:travel-app` until its own data side needs the newer CLI. Residue R-08
(`.ai/residue/stage3.md`; its Anchor now names BUILD-v51 §8 "Two repos") stays open as the known
risk: the deployed app and the data CI fold differently while the pin lags, detected late (the
release e2e run and the pre-tag phone run, stage 6). R-08's own "Therefore" (treat such a chunk as
two-repo) is not followed.

**The pin also moves at release** (v52; BUILD-v52 §8 "Two repos", stage 6 step 1.1; PR6-01, SC6-02,
SQ6-01): before every tag, the pre-tag driver unit's first step has L0 bump travel-data's
`trip-app.sha` to the release candidate (travel-app `main`'s head after the last v0.1 chunk) through
merge step 7's travel-data form (one commit on a travel-data branch, its `ci-checks` green under the
new pin, merged and pushed, CI green), so the tagged app and its data CI fold the same way. R-08's
detection line is corrected: the release e2e run builds its own CLI and can't see a lagging pin; the
release-time bump closes it at every tag. If chunk work moves `main` before the tag, the bump is
redone on the new head (R6-05).

### Chunk issues (Q44; deviations D-19, D-20)

L0 creates each chunk's GitHub issue, with BUILD §4.1's labels (`tier:N`, `milestone:v0.1`,
`stage:6`, `repo:<…>` as "Repos labels" above), before it dispatches the chunk's L1: `gh issue
create` is open to every agent (BUILD §7.2), and the L1 is handed `chunk/<n>-<slug>` in its prompt
(`.claude/agents/chunk-supervisor.md`). `<n>` is the issue number: BUILD §4.1 uses the same `<n>` in
the branch `chunk/<n>-<slug>`, the `Chunk: chunk/<n>-<slug>` trailer and `Closes #<n>`, so it can't
be the C-number (BUILD names no place for the C-number; the slug is free text).

**`<chunk>` in paths is `<n>-<slug>`** (run 2, Q2): `.claude/agents/chunk-supervisor.md` creates the
worktree at `.claude/worktrees/<n>-<slug>` and writes the report to `.ai/reports/<n>-<slug>.json`, so
every `<chunk>` path (`.claude/worktrees/<chunk>`, `.ai/reports/<chunk>.json` of BUILD §4.3, and the
chunk's residue file `.ai/residue/<chunk>.md` of BUILD §8) takes that form, M1's included.

**No label exists yet** (lens finding SEQ-01; deviation D-20): none of BUILD §4.1's labels is on
GitHub, and `guard-git` denies `gh label create` (`.claude/hooks/lib/guard-git.mjs` has no case for
it, so it hits the default deny, "isn't on the allowlist of mutating gh subcommands"). So L0 creates M1's issue
with no `--label` (`gh issue create` is allowed in any form, guard-git.mjs `issue create`), dispatches
M1 alone, and, after M1's merge and push, creates the labels with M1's new form, labels M1's issue
`repo:travel-app` (residue R4-32 for its other three labels), and only then creates the other
chunks' issues with their labels and dispatches C0 and the rest.

### Stage-5 note

"**C0 (the seam skeleton) and M1 may start before `stage/5-gates` merges,** since neither depends on
a deferred gate; the loop doesn't idle." (BUILD §8 Stage 5.) **Adjusted** (deviation D-20, lens
finding SEQ-01): M1 goes first, alone; C0 waits for M1's merge and push and the labels L0 then
creates ("Chunk issues" above), and may still start before `stage/5-gates` merges. Every other item
starts after `stage/5-gates` merges. **Who writes a gate** (run 2, Q3): stage 5's `stage/5-gates`
carries each deferred gate's threshold "and all of its wiring", every deferred gate a no-op until
flagged, and activating it at its trigger item "only flips its flag in `gates-active.json`" (BUILD
§6, "Pre-authorized wiring"). The trigger item builds the gate's subject (product code and its
tests), not the gate. Flag names beyond `trip-validate`: residue R4-15.

### End condition (stage-6 exit)

BUILD §8 Stage 6: "M1, C0 to C16. The second pre-flight runs after C11 + C12 + C14." **The exit**
(v52; BUILD-v52 §8 Stage 6; SC6-08, SQ6-08): C11's and C14's mock journeys, plus C15's, green on
`main` after C16 merges, which shows DESIGN §21 phase-1 "Done when" through the seam; the
real-GitHub bullets are confirmed by the release e2e run and E7 before the tag. DESIGN §21 phase 1
"Done when":

- in airplane mode, the trips render, and ticks and ratings can be changed;
- back online, the ops reach `travel-data`;
- CI folds them, and the bundle updates;
- a reinstalled device shows the same state;
- rewording a Task keeps its tick.

**Against real GitHub** (Q43, L0's decision: no new item). No item's acceptance runs the app against
the real data repo, and none is added; the existing routes cover the three bullets that need it:

- "the ops reach `travel-data`" and "a reinstalled device shows the same state", by the real app on
  the real data repo: v0.1's pre-tag phone run, E7 ("the deployed app installed from its `https://`
  origin, paired by scanning the real PAT QR (C15), an edit made offline that reaches `travel-data`
  once back online, and a reinstall that shows the same state", BUILD §5.4 "The pre-tag device run";
  §8 Stage 6 step 2.4), on real kits and models (the real import runs first, step 2.2, v52);
- "CI folds them, and the bundle updates", by real GitHub Actions: C10's race test on the sandbox
  branch (fold-ran asserted, BUILD §4.5), then the data CI's committing job on travel-data's `main`
  from C10's push on, since that job is C10's (BUILD §4.5, §8 C10 row; stage3 R-06: first run there, red is the declared stop), and the
  release e2e dispatch on the release sha (BUILD §4.5 "Release"; §8 Stage 6 step 2.3), with
  travel-data's pin at the release sha (step 1.1, v52);
- through the seam, against the C2 mock: C11's, C14's and C15's journeys (R4-08, R4-09). "Ticks can
  be changed in airplane mode" is shown by the offline UI tick step C15 adds to C14's journey file
  (v52; SQ6-08): a tick made in airplane mode, then flushed.

Then (BUILD §8 Stage 6, not plan items):

1. **the pre-tag driver unit**, in order: (1) L0 bumps travel-data's `trip-app.sha` to the release
   candidate through merge step 7's travel-data form ("Merge rule" above; v52); (2) the emulator
   device suite, which for v0.1 is `pnpm test:device` as it stands, C11's items (v52; C12's
   native-layer adapters first run in the v0.2 chunk that first uses them, R4-27); any red result is
   fixed as chunk work before the tag; (3) the mutation run on `core`, **record-only** at v0.1 (v52;
   BUILD-v52 §5.6): the unit picks and installs the tool (Stryker unless it finds a reason not to),
   runs it within a wall-clock budget it states in its report (over budget: the partial score and
   what was covered), writes the score as the floor, and treats "no floor yet" as exit 0, not red
   (residue R-05, R6-02);
2. **the interactive pre-tag unit**, in order: (1) the owner enables Pages and sets the repository
   variables, then the deployed `version.json` check; (2) the deployment's real import (v52; DEPLOY
   "Data import"; `.ai/reports/11-import-pin.json`), run with the owner present since it reads his
   source notes, its `trip validate` and the fold on travel-data `main` green before E7 starts; (3)
   the `travel-data-e2e` `main` push with `e2e.yml` calling `bash scripts/e2e/run` (v52), and the
   release e2e dispatch, waited with `scripts/wait-ci --dispatch`; (4) meanwhile the phone run, E7
   only (its persisted-storage leg is an observation, read from the installed WebAPK; `false` goes
   in the release notes and doesn't block the tag; v52); (5) tag `v0.1.0` once e2e is green; (6)
   re-run `pages.yml` on `main` so the deployed `version.json` names `v0.1.0` (v52).

**Before any owner sitting** (pre-tag round 2, R2-5; BUILD-v54 §5.4 "Before any owner sitting",
§8 Stage 6 step 1.4), a driver unit runs the pre-sitting check, by text, after the deployed app
names the release candidate: (1) `trip-drive walk` on a copy of the deployment's data view
(`travel.json`, `catalog/`, `~<user>/` from the data repo's `main`; the copy stays outside
travel-app), every finding fixed as chunk work or listed for the owner; (2) the E7 rehearsal
against the deployed app with the real-GitHub test token (`~/.config/trip/test-pat`, never copied
into a repo): fresh context → pairing reached by taps → paired → trip page → an edit made offline
→ flushed → the op lands in the data repo → a fresh context shows the same state; (3) a
`reviewer-lens` with the lens `ux` (`.ai/lenses/ux.md`) reads the walk output. The unit's report
holds the walk output, the rehearsal's step log and the lens findings; the owner sees only what
passed (a red leg is fixed first, or goes to the owner as a question).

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
  the `repo:travel-app`, `repo:travel-data`, `repo:both` labels, main session only. **Also M1's**
  (deviation D-20, L0's decision on lens finding SEQ-01): a `guard-git` allow form for `gh label
create` limited to BUILD §4.1's label set (`tier:N`, `milestone:v0.N`, `stage:N`,
  `repo:travel-app|travel-data|both`), main session only like every other label mutation in BUILD
  §7.2's list, so L0 can create the labels after M1's merge.
- **Acceptance:** "its stubbed-`gh` cases pass, the compare case included (§3.1); the label form's
  bite cases pass" (BUILD §8 table). The cases (BUILD §3.1): cancelled then a green superseding run
  (0); cancelled then a red one (1); a superseding run itself superseded (wait-ci follows the chain,
  "repeating if it too is superseded", and "exits on its result" (BUILD §3.1 step 3): 0 with
  `superseded by <run id> (<sha>)` naming the run it ended on when that run is green, 1 when it is
  red; Q1); a manual cancel with no
  newer run (1); a newer run whose commit doesn't contain the sha (stubbed compare answers
  `diverged`), not followed (1); the compare call stubbed in the same `gh` stub as the run queries.
  Label form (BUILD §7.2): a bite test per main-session-only form, including that `gh issue edit`
  with any other label is denied. **The owner-label form is not new work** (Q2): `guard-git` already
  allows `gh issue edit <n> --add-label/--remove-label <owner label>` in the main session, with its
  bite cases in `tests/hooks/guard-git.bats` (main only; any other label denied; denied when
  `trip.ownerLabel` isn't configured). M1 adds only the three `repo:*` labels (BUILD §7.2: "that
  label, and, v51, the `repo:travel-app`, `repo:travel-data` and `repo:both` labels … built in
  M1"): each allowed in the main session, denied in a subagent, and a mixed or other label still
  denied. **"Mixed" means** (run 2, Q5) a command that names an allowed label together with any label
  outside the set (e.g. `--add-label repo:both --add-label tier:2`), denied as BUILD §7.2 denies "`gh
issue edit` with any label but those". **Moving a label in one command** (`gh issue edit <n>
--add-label repo:both --remove-label repo:travel-app`) names only allowed labels, so it is the
  allowed move, with its own bite case. **`gh label create` bite cases** (D-20): each label of the
  set allowed in the main session; denied in a subagent; a label outside the set denied. **Which newer
  run `wait-ci` follows** when several exist: residue R4-16, with a stubbed case of two newer runs.
- **Command:** `scripts/test-bats tests/scripts/wait-ci.bats` and `scripts/test-bats
tests/hooks/guard-git.bats` (the existing stage-0 suites in the worktree, which BUILD §3.1 places
  these cases "beside"; `scripts/test-bats` takes a file argument). Also run by `pnpm test`.
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** nothing named; "**M1 merges before C10**"; may start before `stage/5-gates`
  merges (BUILD §8 Stage 5). Runs first and alone; every other item waits for its merge (D-20).
- **Decisions:** no Decision records the superseded-run rule or the label move; nearest are
  `build:D1` (issues stay; local merge; red `main`) and `build:D4` (the driver). **Left unrecorded
  by M1** (Q3; S4-F04 closed): both rules were decided in stage 3 and are BUILD text (§3.1 step 3,
  §7.2), not choices M1 makes; a chunk's own new decisions go to `.gvp/` plus its residue file (BUILD
  §8, the paragraph overriding cairn-sdd step 6), so only a choice M1's L1 makes beyond §3.1/§7.2 is
  recorded, as a `build:` Decision with an entry in `.ai/residue/<n>-<slug>.md` (M1's issue number
  and slug, "Chunk issues" above). Coverage doesn't depend on
  it: `cairn validate --coverage` defends against "decisions with no refs" (BUILD §6), so an
  unrecorded rule can't fail it (a recorded one needs its refs), and the `Refs:` trailer is required
  only for `feat`/`fix` in `packages/core` (BUILD §7.1), which M1 doesn't touch.
- **Residue:** R4-16 (which newer run), R4-32 (M1's own issue labels).

### C0 · seam skeleton: CLI, `trip demo`, bridge stub, `trip-drive`, world verbs [design:D194, design:D196, design:D200]

- **Deliverable:** "thin CLI skeleton + `trip demo` (synthetic dataset) + bridge stub +
  `trip-drive` skeleton on a blank page, **with the world verbs C11's journeys need** (v50):
  `offline`/`online`, `kill`, `clear-storage` (the origin's data, as a reinstall), and token
  injection through the bridge, each on Playwright (v51: the verbs' emulator half is C11's, built and
  first run as its device part, so C0 has no device part)" (BUILD §8 table, C0). The demo dataset is
  synthetic (`~demo`, `example.org`) and includes an upcoming trip (DESIGN §21 phase 1, "Data
  import"; `design:D194`). Also C0's (Q7; deviation D-04): `trip demo --seed N`, deterministic, with
  a multi-zone trip beside the upcoming one (BUILD-v2 §5.5, carried in `.ai/testing-strategy.md` §5;
  the multi-zone trip is what C5's goldens read). Before C1's schemas exist the dataset is whatever
  JSON C0 prints; fitting it to the schemas is C1's (C1's acceptance: "`trip validate demo` passes").
  What date "upcoming" is relative to, and the clock option tests pass: residue R4-02. Also C0's
  (Q4; deviation D-02): wiring `pnpm test:e2e` to Playwright, replacing `scripts/test-tier e2e`'s "no
  e2e runner is wired yet" failure, since C0's world-verb checks are the first files under
  `tests/e2e/`. **With it** (run 2, Q10; L0's decision on lens finding SEQ-03; D-02): Playwright as a
  devDependency; its browser download is a declared environment change (`.ai/operating-rules.md` "I
  need to install something": say what, why, and the command that proves it is still needed, logged
  in this machine's change log); and a browser install step in `.github/workflows/ci.yml` before
  `scripts/gates/ci-checks`, since `ci-checks` runs `test:e2e` (BUILD §7.1). The bridge is compiled
  only into test builds by a build flag (BUILD-v2 §5.2); the test-build command is C0's, named in its
  acceptance output. **Where the CLI lives and how it is run** (run 2, Q7): `packages/cli`
  (`@trip/cli`), run from the worktree root as `pnpm exec trip …`, the form stage 0's
  `scripts/gates/ci-checks` already uses for its `trip-validate` gate (`pnpm exec trip validate`);
  exposing the `trip` bin so that form resolves is C0's. **Faces of the world verbs** (run 2, Q9):
  `offline`/`online`, `kill` and `clear-storage` are `trip-drive` world verbs (face C: BUILD §5.3
  lists offline and `kill` under its world), and token injection is a world verb carried out
  "through the bridge" (face B; BUILD §8 C0 row). Face B's own world group (`world.setOnline` and the
  rest, BUILD-v2 §5.2) is the completed bridge's, C12's.
- **Acceptance:** "`trip demo --json` prints the dataset; `trip-drive screen` reads a blank page;
  each world verb is watched taking effect on the blank page in Playwright" (BUILD §8 table). No
  device part.
- **Command:** `pnpm exec trip demo --json`; `trip-drive screen`; the world-verb checks run in `pnpm
test:e2e` (BUILD §5.6 browser e2e row: `trip-drive` journeys). The exact test name for each verb is
  the chunk's.
- **Tier:** 2 (tool). **Repos:** `repo:travel-app`.
- **Depends on:** M1 (deviation D-20: C0 waits for M1's merge and the labels); otherwise nothing
  (head of "C0→C1→C3→…"); may start before `stage/5-gates` merges (BUILD §8 Stage 5).
- **Decisions:** `design:D194` (demo dataset with an upcoming trip), `design:D196` (synthetic demo
  dataset as fixtures; offline e2e in a real browser), `design:D200` (the CLI is generic).
- **Residue:** R4-01 (what the blank page shows for `kill` and token injection; Q5), R4-02 (incl.
  the clock option, run 2 Q11), R4-17 (`trip-drive`'s session across calls; what serves the blank
  page; run 2 Q8). The basic `trip-drive` verbs (`tap`, `fill`, `tab`, `back`, `scroll-to`) are **not C0's**: they are
  C12's (Q6; deviation D-03; S4-F10 closed).

### C1 · schemas, standalone validators, Ajv gates, restricted-dialect lint [design:D3, design:D74, design:D75, design:D76, design:D98]

- **Deliverable:** "schemas + bundled standalone validators (+ Ajv gates; the CSP-strict test on a
  fixed page, §6) + **the restricted-dialect lint** (DESIGN §10.1; v50). The interpreting validator
  and CI's both-validators run land with the first data-declared collection (`F-08`; none in the
  demo or the reference data)" (BUILD §8 table, C1). Also C1's (Q11; deviation D-07): DESIGN §21
  phase 1's "schema acceptance of the phase 3 shapes (`provides`, capability targets, sets, `fit`,
  `strength`, environment `when`)", since C1 owns the schemas. The CSP-strict test: "a **fixed test page**
  carrying DESIGN §10's policy with no hosts plus spike 3's `new Ajv().compile()` control (which must
  be blocked, so the test fails if the CSP stops being enforced); C16 re-points it at the generated
  CSP" (BUILD §6 deferred table, Ajv row).
- **Acceptance:** "`trip validate demo` passes; a broken fixture fails; a `$dynamicRef` schema is
  rejected (v51: the lint is a `trip validate` check over `schema/` here; its call in the app's
  loader lands with the interpreting validator)" (BUILD §8 table). Gates activated here (BUILD §6
  deferred table, trigger C1): `trip validate` in `ci-checks` (bite: a broken fixture); the
  restricted-dialect lint (bite: a `$dynamicRef` schema; one with an unknown keyword); Ajv build
  gates (bite: an external import; a `require(expr)`; the control not blocked). **Who writes what**
  (run 2, Q3): the gates' wiring (each `ci-checks` entry, no-op until flagged) is stage 5's, and C1
  only flips the flags (BUILD §6 "Pre-authorized wiring"; plan "Stage-5 note"); `trip-validate` is
  already wired (`scripts/gates/ci-checks`: `pnpm exec trip validate`), and the other flag names are
  residue R4-15. What C1 builds is the gates' subject: the `trip validate` command's checks, the
  validators and the CSP-strict test page. **The `trip validate` command at C1** (Q9; deviation
  D-06; S4-F08 closed): C1 builds and bites only the check its acceptance needs (invalid data: the
  broken fixture), as BUILD §6's row gives C1's bite as "a broken fixture (C1's own acceptance)" and
  no gate is built "before its subject exists" (`F-08`). The row's other checks join the command with
  their subjects: dangling refs with C3 (refs are loaded there), CEL types with C5, the `repeat`
  subset and authored-`UNTIL` checks with C6; each adds its check to `trip validate` and a bite test
  for it, with no change to the gate's wiring. **Phase 3 shapes, observed** (run 2, Q13; D-07): one
  valid fixture per shape (`provides`, a capability target, a set, `fit`, `strength`, an environment
  `when`) that `trip validate` accepts, run in the same CLI tests. **The lint's bar** (Q10): stage 5 fills the lint's "met when", "out of
  scope" and "cap" before C1 starts ("fill the deferred table", BUILD §8 Stage 5; C1 starts only
  after `stage/5-gates` merges, "Stage-5 note" above; G-PI/1 requires a bar per gate); a blank field
  fails stage 5's own gate, so C1 never starts against one. What is fixed already: the dialect
  (DESIGN §10.1: no `$dynamicRef`/`$dynamicAnchor`, no unknown keyword other than the registered
  `x-*` ones, a fixed format list) and its two bites (BUILD §6).
- **Command:** `trip validate demo`; `trip validate <broken fixture>` (exits non-zero);
  `scripts/gates/ci-checks` with C1's gates flipped on in `.ai/gates-active.json`. The CSP-strict
  browser test runs in `pnpm test:e2e` (Q8; deviation D-05): it is a Playwright page test, the
  browser e2e tier (BUILD §5.6), wired by C0.
- **Tier:** 2 (shape everything depends on). **Repos:** `repo:travel-app`.
- **Depends on:** C0 ("C0→C1"). C2 "runs beside C1".
- **Decisions:** `design:D74` (JSON Schema 2020-12, Ajv standalone, bundled; the gates),
  `design:D75` (the validator's passes), `design:D76` (validator as pre-commit hook and in data CI;
  `trip fmt`), `design:D98` (restricted dialect for data-declared schemas), `design:D3` (unknown
  fields preserved, warned, `x-` silences).
- **Residue:** R4-18 (which collections get schemas; run 2 Q12), R4-19 (`demo` as a CLI target and
  where fixtures live; run 2 Q14; `schema/` is the repo-root directory DESIGN §2.5 names, "one per
  collection"), R4-15 (flag names). (The C1 gate row's "dangling refs; CEL types" join with C3/C5:
  above.)

### C2 · GitHub contents mock (mock service worker handlers) [design:D85, design:D103, design:D111, design:D196]

- **Deliverable:** "GitHub contents mock (mock service worker): 409, 422, ETag/304 on raw reads, the
  1 MB JSON limit, `content.sha`, refs; fixtures transcribed from spike 1 (§5.5)" (BUILD §8 table,
  C2; BUILD names the library by its acronym). The fixtures (BUILD §5.5): "statuses, readable headers
  and body shapes: the 409 race and the stale-`sha` 409, the 422 with no `sha`, the raw ETag/304, the
  1.5 MB JSON form with an empty `content`, the PUT's `content.sha` and weak `ETag`,
  `Cache-Control: private`", from `.ai/spikes/1-github-round-trip.md` §2 (ETag and 304) and §3 (two
  tabs putting at once), "so recording needs no token".
- **Acceptance:** "contract tests vs the transcribed responses, including 'keys on status, not
  message text'" (BUILD §8 table). **What "keys on status" exercises** (run 2, Q15; deviation D-25):
  C2 writes the 409/422 retry rule (DESIGN §11.4: on 409 or 422, re-GET the file's content and `sha`,
  re-append the pending lines, retry with jittered backoff, keyed on the status, never the message
  text; any other 422 reported, not retried; `design:D103`) as one function, and the contract test
  drives it against the mock's two 409s (race and stale `sha`, whose message texts differ, spike 1)
  and the 422; C11's `github` source calls that function.
- **Command:** `pnpm test` (Q12; deviation D-08): the contract tests are vitest tests in
  `packages/mocks`, in vitest's `unit` project, which `pnpm test` runs (`package.json`: `vitest run
--project unit`); BUILD §5.6's unit tier. Not the golden or CLI tier (`scripts/test-tier`'s
  patterns are for `*.golden.test.ts` and `*.cli.test.ts`).
- **Tier:** 2 (v50: mocks are tools, §4.2; bounded by its contract test). **Repos:**
  `repo:travel-app`.
- **Depends on:** "**C2 depends on nothing and runs beside C1**".
- **Decisions:** `design:D196` (a fake Source), `design:D103` (409/422 re-GET and retry),
  `design:D111` (no-store and the app's own ETag), `design:D85` (raw media type).
- **Residue:** R4-03 (what "refs" covers; spike 1 recorded no refs response; Q13), R4-20 (Node and
  browser handlers beside the app's service worker; run 2 Q16).

### C3 · loader, mounts, annotations, built-in manifest, newer-schema refusal [design:D1, design:D2, design:D15, design:D16, design:D17, design:D77, design:D99, design:D100]

- **Deliverable:** "loader + mounts + annotations + built-in manifest (build-time `meta.manifest`,
  DESIGN §10.1) + **refusing a newer schema**" (BUILD §8 table, C3).
- **Acceptance:** "`trip resolve demo --json` loads; a newer-schema fixture is refused with a
  message" (BUILD §8 table).
- **Command:** `trip resolve demo --json`; the refusal: `trip resolve <newer-schema fixture> --json`
  (Q14; deviation D-09), which exits non-zero and carries the refusal message in its JSON output,
  since agents assert on what a face returns, never on log text (BUILD-v2 §5.1, in
  `.ai/testing-strategy.md` §1; as `trip validate <broken fixture>` exits non-zero in C1). The JSON
  field's name is C3's, stated in its acceptance output.
- **Acceptance note:** C3 adds the dangling-refs check and its bite test to the `trip validate`
  command; the gate's wiring is stage 5's (deviation D-06; BUILD §6). **C3 owns `trip resolve`**
  (lens finding SEQ-08): its acceptance is the first to run it; C6 adds `--explain`. What it prints
  before the resolver exists: residue R4-21 (run 2, Q17).
- **Tier:** 2 (shape). **Repos:** `repo:travel-app`.
- **Depends on:** C1 ("C1→C3").
- **Decisions:** `design:D1` (manifest registers every collection), `design:D2` (collections keyed
  by ID), `design:D15` (mount roots), `design:D16` (ownership from the mount root), `design:D17`
  (annotations), `design:D99` (built-in collection manifest), `design:D100` (Source and Parser
  interfaces, mounts), `design:D77` (the app refuses newer schemas).
- **Residue:** R4-21 (run 2 Q17), R4-19 (`demo` as a target; fixture paths).

### C4 · merge engine [design:D70, design:D71, design:D72, design:D144]

- **Deliverable:** "merge engine (incl. `@`, identity)" (BUILD §8 table, C4).
- **Acceptance:** "properties: [merging is idempotent], layer order" (BUILD §8 table; the noun form
  is reworded only).
- **Command:** `pnpm test` (BUILD §5.6 unit + property row: merge idempotent + layer order).
- **Acceptance note** (Q15): the chunk-level criterion stays BUILD's two properties. The `@` and
  `key@` operators and list identity are stated behaviours of the Deliverable, so the test author
  writes a test for each (BUILD §4.2 tiers 1–2: one test per stated behavior, edge case and denial;
  `.ai/testing-strategy.md` §3), run by `pnpm test` with the properties.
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
- **Command:** `pnpm test:golden` (Q16; deviation D-10): the goldens are `core` golden files
  (`packages/core/src/**/*.golden.test.ts`, the pattern `scripts/test-tier golden` runs), calling
  `core`'s time and CEL functions directly. BUILD §5.6's golden row lists the outputs it names
  (`resolve --explain`, ICS, CSP, manifest); the tier runs any golden file. Face A's `trip now --at
<iso> --tz <zone>` (BUILD-v2 §5.1) is C8's (deviation D-12), not needed for C5's goldens.
- **Acceptance note:** C5 adds the CEL-types check and its bite test to the `trip validate` command;
  the gate's wiring is stage 5's (deviation D-06; BUILD §6).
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
- **Acceptance note:** C6 adds the `repeat` checks (outside the `CH1` subset; an authored `UNTIL`
  after the trip end) and their bite tests to the `trip validate` command; the gate's wiring is stage
  5's (deviation D-06; BUILD §6). **The `CH1` subset** (run 2, Q18): the RRULE subset `core`
  implements, "DAILY/WEEKLY, BYHOUR/BYDAY, INTERVAL, UNTIL (`CH1`)" (DESIGN §5.2 "Recurrence");
  `CH1` is a bare upstream ID ("write it yourself under ~200 LOC", DESIGN Appendix D), not this
  library's. Whether these goldens read the demo dataset or their own fixtures: residue R4-22.
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** C4 and C5 ("(C4, C5)→C6").
- **Decisions:** `design:D79` (one resolver everywhere), `design:D11` (derived trip fields),
  `design:D20` (kit items, flattening), `design:D21` and `design:D22` (`one_of`, list and relation
  forms), `design:D28` (requirements), `design:D42`/`design:D43` (trip-scoped Tasks, identity),
  `design:D44` (triggered vs listed; `amends`, `off`), `design:D45` (restock from `consumes`),
  `design:D51` (the RRULE subset a `repeat` is validated against), `design:D73` (`--explain`).
- **Residue:** R4-22 (run 2 Q18).

### C7 · ops, HLC, fold, watermark, quarantine [design:D10, design:D106, design:D120, design:D121, design:D122, design:D123, design:D124, design:D126, design:D127, design:D128]

- **Deliverable:** "ops + HLC + fold + line-count watermark + `folded_through` + quarantine (incl.
  the clock-skew bound as one named `core` constant, value R-01, and the authored-field last-set
  value in `state/clock.json`; a machine-made op on an already-set field is skipped and counted in
  diagnostics, not quarantined, DESIGN §13.3, v51) (v0: no upcasters or aliases)" (BUILD §8
  table, C7).
- **Acceptance:** "convergence + retirement properties; the bound, just inside and just past; a
  re-run importer's ops over set fields leave the quarantine empty" (BUILD §8 table). Also C7's
  (Q19; deviation D-11): fold goldens (DESIGN §21 phase 1 Tests: "golden tests for `resolve
--explain` and fold"), covering the folded tables, `state/clock.json` (the winning HLC per field
  and, for each authored field an op has set, the value it set, DESIGN §13.2) and the skip count in
  diagnostics, in `pnpm test:golden`. The importer case uses a synthetic machine-made device, since
  the importer is C9's.
- **Command:** `pnpm test` (BUILD §5.6 unit + property row: LWW/HLC convergence; fold
  order-independence and dedupe; the clock-skew bound, just inside and just past; outbox never
  retires an op git lacks); `pnpm test:golden` (the fold goldens). **The outbox property is C7's**
  (Q18): it is one of C7's "retirement properties" (BUILD §8 C7 row), stated over `core`'s
  retirement rule (delivered, ULID ≤ `folded_through[self]`, not quarantined; DESIGN §13.1); C11
  wires the app's outbox to that rule.
- **Tier:** 2. **Repos:** `repo:travel-app` (no pin exists before C9).
- **Depends on:** C6 ("C6→C7").
- **Decisions:** `design:D120` (op shape; how the fold tells machine-made ops), `design:D121`
  (line-count watermark), `design:D122` (ULIDs for identity, HLCs for ordering), `design:D123`
  (quarantine, retried every fold), `design:D124` (delivered, then retired; `folded_through`),
  `design:D126` (editable-fields registry), `design:D127` (op log vs files), `design:D128` (LWW by
  HLC; machine ops only into unset fields; the clock-skew clamp), `design:D106` (invalid ops
  quarantined), `design:D10` (ULIDs).
- **Residue:** R-01 (the bound's value; implementer's guess 24 hours; C7 records value and reason in
  its report). **The machine-made marker is the importer's device id** (Q17, L0's decision; S4-F05
  closed): the library is the authority on design decisions (BUILD header; CLAUDE.md), and
  `design:D120`/`design:D128` say "an importer writes under its own device id, which the fold treats
  as machine-made" (a seeder's op carries `seeded_from`). Residue R-09's alternative, an explicit
  `actor` kind, is rejected for that reason. What the library leaves open, how the fold learns which
  device ids are importers' (each run mints a new one, DESIGN §13.3), is residue R4-04: C7 defines it
  and records it; C9 uses it.

### C8 · CLI completed [design:D76, design:D200]

- **Deliverable:** "CLI completed (every core op `--json`)" (BUILD §8 table, C8). **The commands at
  C8's merge** (Q20, Q25; deviation D-12; S4-F06 closed), from DESIGN §21 phase 1's CLI list
  (`validate`, `fmt`, `resolve --explain`, `build`, `apply-ops`, `set`, `settings`, `pair
--github`) and the face A forms (BUILD-v2 §5.1), each with `--json`: `trip demo` (C0), `trip
validate` (C1, grown by C3/C5/C6), `trip resolve` with `--explain` (C3, C6), `trip now --at <iso>
--tz <zone>` (C5's `core`), `trip fmt` (reports, never renames; `design:D76`), `trip set` (writes
  one op, C7's shape) and `trip apply-ops` (C7's fold; `--dry-run` by default, the local preview,
  DESIGN §11.4 "CI robustness", §13.2). Not C8's: `trip import` (C9), `trip build` (C10), `trip
settings` (C13, which builds the settings layer stack it reads), `trip pair --github` (C15, which
  owns PAT QR pairing at both ends). **Where `trip set` writes** (run 2, Q19): "every edit made
  through the app or the CLI is an op" (DESIGN §13.1), appended to the user's op file for the CLI's
  own device ULID, `~<user>/ops/<device-ulid>/<yyyy-mm>.jsonl` under the data directory it is given
  (DESIGN §13.2; §11.4 names the CLI's own device directory); it never writes stdout as the op's
  home. **`apply-ops`'s non-dry-run flag**, which C10's committing job uses, is C8's to name (D-12),
  in its CLI e2e file and acceptance output; its only writer in the data repo is CI (DESIGN §11.4
  "Only CI commits folded tables").
- **Acceptance:** "the CLI e2e suite" (BUILD §8 table): one CLI e2e file per command above
  (`packages/cli/src/**/*.cli.test.ts`, the `scripts/test-tier cli` pattern), each asserting the
  command's face A JSON (edge cases and denials per BUILD §4.2's test-first step).
- **Command:** `pnpm test:cli` (BUILD §5.6 CLI e2e row: face A JSON).
- **Tier:** 2 (tool). **Repos:** `repo:travel-app`.
- **Depends on:** "C8 grows with each core chunk" (BUILD §8 Dependencies). **Named here** (deviation
  D-12): C7→C8 and C8→C9, so C8 merges after the last core chunk it wraps (C7) and before the first
  item that runs the completed CLI (C9's import and round-trip use `apply-ops` and `resolve`), the
  same place BUILD's order already gives it. Commands added after C8 (C9, C10, C13, C15) bring their
  own CLI e2e files.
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
  **The deployment's adapter is specified in travel-data's DEPLOY** (Q21): DEPLOY v12, "Data import
  (phase 1, this deployment's importer)", gives its input files, where it lives
  (`travel-data/migrate/`), that it writes ratings as ops under a minted importer device ULID and adds
  a dummy upcoming trip, the Task rows (templates with relative dues in the overlay's `tasks.json`;
  the past trip's own to-dos as ticked one-offs), and a From → To table mapping each source to its
  records (catalog roles and models, overlay annotations, owned units, Requirements, relations,
  `ratings/usage.json` and `importance.json` as ops, owned-status changes, the trip with legs and the
  calendar). DEPLOY names the owner's files and trip, so the L1 reads it there; nothing of it is
  copied into travel-app (DESIGN §10.1). **The pinned CLI's toolchain** (Q23): travel-data has no
  node toolchain of its own (no `package.json`; its gate files are byte-identical copies, BUILD §6
  tail); the pinned build runs travel-app's own toolchain from the `git archive` of the pinned sha,
  i.e. the node and pnpm that sha's `package.json` pins (today `engines.node` ">=22.22.2 <23",
  `packageManager` pnpm 11.11.0, and `.nvmrc`), with the machine's node and pnpm. Where the
  sibling-checkout path comes from: stage3 R-12's guess (an absolute path in local git config) needs
  a `git config` write no agent may make (BUILD §7.2 allowlist), so residue R4-06 gives the guess C9
  takes.
- **Acceptance:** "the import validates; u/i round-trips; travel-data's `ci-checks` runs `trip
validate` with the pinned CLI and fails on a planted invalid record" (BUILD §8 table). Gate
  activated (BUILD §6 deferred table, trigger C9): `trip validate` exits 0 on travel-data (bite: an
  invalid record planted in a travel-data worktree). **No flag file there** (run 2, Q21): travel-data
  has no `.ai/gates-active.json` (its tracked gate files are `scripts/gates/*`, `scripts/approve`,
  `lefthook.yml` and `ci.yml`), and its `ci-checks` is its own check list (BUILD §6 tail), so C9's
  travel-data half adds `trip validate` to that list directly, as BUILD §6 has the bundle budget need
  "no flag in travel-data". Whether that breaks `tests/approval/travel-data-parity.bats`: residue
  R4-24.
- **Command:** `pnpm exec trip import <adapter>` then `pnpm exec trip validate` on the result; in
  the travel-data worktree, `scripts/gates/ci-checks` (green, then red with the planted record). What
  "u/i round-trips" checks and its command: residue R4-05 (Q22); C9 names the command in its report's
  `acceptance.command`. How the generic import loads the data-repo adapter, and what runs a test
  beside it with no node toolchain in travel-data: residue R4-23 (run 2, Q20).
- **Tier:** **2** (deviation D-01; S4-F03 closed by L0). BUILD §8's table says 1; BUILD §4.2's own
  rule raises it: "**Tools go up a tier.** The CLI, the bridge, `trip-drive` and the mocks are tier
  2 at minimum", and C9 adds a CLI command (`trip import <adapter>`) and the pin and pinned-CLI build
  that every later travel-data check runs on. **Repos:** `repo:both`.
- **Depends on:** C7 ("C7→C9"); C8 (named here, deviation D-12: the import and round-trip run the
  completed CLI). "**C10 follows C9** … since C9 creates the pin and the first
  schema-shaped data that C10's data-repo jobs run over".
- **Decisions:** `design:D194` (importer seam; importer device ULID), `design:D14` (two
  repositories), `design:D76` (the validator in the data repo's CI).
- **Residue:** R-03 (cache layout and invalidation; C9 records it), R-06 (the CI-side pinned-CLI
  lines first run on travel-data's `main`; accepted), R-07 (the override doesn't reach pre-commit;
  C9's first travel-data commit settles it), R-11 (who builds the travel-data half; whether merge
  re-runs acceptance), R-12 (the sibling-checkout path from a worktree), R4-04 (uses C7's record of
  importer device ids: the importer writes under its own minted device id, `design:D120`,
  `design:D128`, L0's decision on Q17; R-09's `actor` kind is rejected), R4-05, R4-06, R4-23, R4-24.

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
  inside `trip build` (warn 2 MB / fail 8 MB; bite: an oversized fixture bundle). **The race the
  test sets up** (Q24): BUILD §4.5 has the spike-runner run it "exactly as spike 1 ran its loop", so
  the race is spike 1 §4's (`.ai/spikes/1-github-round-trip.md`): the fold job under the concurrency
  group, three pushes a few seconds apart (spike 1: c1, c2, c3, 4 s apart) each adding op lines, and
  a pause in the job long enough that the pushes race it (spike 1: 45 s). Assertions, besides
  fold-ran (the watermark reaches the op line count, with the run id and its output, BUILD §4.5):
  the surviving bundle holds every unique op id, the line only the cancelled run's push added
  included, and a repeated id once (spike 1 §4 evidence); a rejected push (non-fast-forward or
  "fetch first") resets, folds again and pushes, converging (DESIGN §11.4 "Push races"); the bundle
  is one parentless commit (DESIGN §11.4 step 2); and CI's own `GITHUB_TOKEN` pushes start no run
  (spike 1 §4). The fold also runs inside the same job and through an explicit `workflow_dispatch`
  (BUILD §4.5). **The dispatch leg** (run 2, Q22): BUILD §8 stage 2 says "a `workflow_dispatch` on a
  non-default branch would not be registered" (and §54, v44), which conflicts with §4.5 for the
  sandbox branch; residue R4-25 (flag S4-F40, material, for stage 3's next pass): C10 asserts the
  in-job fold and drops the dispatch leg from its sandbox run. **Also C10's acceptance** (Q26;
  deviation D-13; S4-F11 closed): one sandbox run of `scripts/e2e/run` in the release form, the way
  the release `e2e.yml` will call it ("in the travel-app checkout at the given sha", BUILD §4.5),
  building its own CLI and folding in-job with no bundled CLI or fold workflow copied (stage3 R-10's
  guess and its "Therefore": "C10 runs its entry script in the release form as part of its
  acceptance"). **How it gets a travel-app checkout** (L0's decision on lens finding SEQ-02; D-13):
  chunk commits aren't pushed, so the `spike-runner` copies the chunk's tree (`git archive` of the
  chunk commit) into `spike/10-c10-race`, and the script builds its CLI from that copy. This
  **approximates the release form and isn't it**: the true release form (a checkout of a pushed sha)
  first runs at stage 6's release dispatch, which is R-10's detection. `trip apply-ops` itself is
  C8's (deviation D-12); C10 adds `apply-ops --dry-run` and `trip build` to travel-data's
  `ci-checks` (Q25).
- **Command:** the sandbox push by the `spike-runner`, then `scripts/wait-ci -R
<owner>/travel-data-e2e --branch spike/10-c10-race <sha>` (run 2, Q23: the form BUILD §8 stage 2
  gives, `wait-ci -R <owner>/travel-data-e2e --branch <exact spike branch> <sha>`; BUILD §4.5; run in
  the background); the budget's bite as a `trip build` test in travel-app (BUILD §6 deferred table),
  a CLI e2e file in `pnpm test:cli`, since it runs `trip build` and reads its face A result (BUILD
  §5.6 CLI row). The command that builds "the built `trip` CLI (one bundled file)" (BUILD §4.5) is
  C10's, named in its acceptance output.
- **Tier:** 2. **Repos:** `repo:both`.
- **Depends on:** C9 ("C9→C10"; "**C10 follows C9**"); M1 ("**M1 merges before C10**").
- **Decisions:** `design:D80` (`trip build` produces `bundle.json`), `design:D84` (what the bundle
  carries), `design:D85` (the budget), `design:D105` (one data-repo workflow, atomic two-branch
  push), `design:D106` (authored-file errors fail CI; invalid ops quarantined), `design:D107` (a
  rejected push resets, folds, pushes again), `build:D6` (the sandbox route; no new external
  authority).
- **Residue:** R-06 (C10's two jobs first run on travel-data's `main`), R-10 (the release form,
  approximated in the acceptance above; the true form first runs at stage 6's release dispatch),
  R-11, R4-25 (the dispatch leg).

### C11 · app shell on the C0 seam, and the world verbs' emulator half [design:D78, design:D81, design:D84, design:D86, design:D101, design:D103, design:D104, design:D111, design:D212, build:D2]

- **Deliverable:** "app shell (SW, IndexedDB, github source, outbox + Background Sync), **driven by
  the C0 seam**; (v51) the emulator half of the world verbs its device part uses (the WebAPK and its
  service worker as CDP targets, web content asserted over CDP or by screenshot, airplane mode;
  §5.4's first two device notes)" (BUILD §8 table, C11). **Also C11's** (L0's decisions on lens
  findings SEQ-05, SEQ-06; deviations D-23, D-24): the test harness that folds the mock's op file with
  the `core` fold, runs `trip build` and serves the new bundle from the mock (residue R4-09; C14
  reuses it); and the outbox's **export** (DESIGN §21 phase 1: "outbox with Background Sync flush and
  export"). The `github` source's 409/422 retry calls C2's function (D-25).
- **Acceptance:** "journeys: offline render; flush on reconnect; **reinstall (clear storage) → same
  state from the bundle**" (BUILD §8 table). **"Same state"** (run 2, Q24; D-23): the reinstall
  journey runs after the flush, so the harness folds the flushed edit into a new bundle first; what
  is compared (face B `state.resolvedTrip()` before `clear-storage` and after the reinstall, and
  `state.outbox()` empty) is residue R4-09. The export: an exported outbox holds every unsynced op,
  read back as JSON. **The journeys' form** (run 2, Q25; D-15): Playwright specs under `tests/e2e/`,
  run by `pnpm test:e2e` (C0's runner, D-02); C12 later re-expresses them as `trip-drive journey`
  files. **Device part: yes:** "offline render and the flush on
  the emulator (airplane mode; spike 3 §7–8); the first run of any world verb's emulator half"
  (BUILD §8 table; `.ai/spikes/3-installed-pwa.md` §7 airplane-mode render, §8 Background Sync
  flush). **Chunk-level device bar** (S4-F02, L0's decision): BUILD §3's "One merger" row has L0
  run "the chunk's acceptance command (and its emulator suite, if it has one)" before every merge
  (also BUILD §6 merge step 2; §4.2 "Gates"), so C11 merges only after its device part ran and
  passed. A skipped device part (no device up, or `device-busy`, BUILD §5.4.1 D4) leaves C11 not
  ready; L0 retries it later. A skip is never a pass (`.ai/testing-strategy.md` §2). **How "flush on
  reconnect" runs** (Q31): the edit is made offline through a test-build bridge call on the outbox's
  own code path, since no editing UI exists before C14 (residue R4-10); then C0's `online`, and the
  Background Sync event fired through CDP (`ServiceWorker.dispatchSyncEvent`, BUILD §5.3 "fired
  through CDP"; §5.4's first device note, which BUILD v51 gives C11). C11 builds that CDP sync
  trigger for both Playwright and the emulator (deviation D-14). The app is served to the emulator
  on `localhost` through `adb reverse`, as spike 3 minted its WebAPK (BUILD §5.4 first device note);
  what serves the bundle and takes the flush there and in the journeys: residue R4-08 (Q29).
- **Command:** `pnpm test:e2e` (journeys); device part: `pnpm test:device` (BUILD §5.6 device row,
  emulator through `scripts/avd-run`, L2 device-tester). **C11 creates `pnpm test:device`** (Q30;
  deviation D-14; S4-F09 closed): its device part is the first use; the script's emulator target
  boots only through `scripts/avd-run` (BUILD §5.4.1 D1) and reports `device-busy` as skipped
  (D4).
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** "C11 needs C0+C2+C3+C10".
- **Decisions:** `design:D78` (Vite, TS, Preact), `design:D81` (service worker, offline-first,
  atomic bundle swaps), `design:D84` (the app folds bundle, tail and outbox), `design:D86` (outbox
  durability; Background Sync), `design:D101` (the `github` adapter), `design:D103` (one PUT per
  flush), `design:D104` (device ULID), `design:D111` (no-store, own ETag), `design:D212` (platform
  features behind adapter seams), `build:D2` (emulator as device tier).
- **Residue:** R4-07 (where the shell gets the data repo's coordinates before pairing, C15, and
  `config.json`, C16; Q28), R4-08 (what serves the bundle and takes the flush; Q29), R4-10 (the
  offline edit; Q31), R4-09 (the fold-and-build harness; run 2 Q24), R4-20 (the mock's browser and
  emulator glue; run 2 Q16).

### C12 · bridge and `trip-drive` completed [design:D196, build:D2]

- **Deliverable:** "bridge + `trip-drive` completed (gestures, notifications, fake camera, the
  native layer adapters and the rest of spike 3's device notes, §5.4)" (BUILD §8 table, C12). The
  bridge's clock control also patches `Date` in the service worker (BUILD §5.1–5.2). Also C12's
  (Q6; deviation D-03): the basic verbs `tap` (real hit-testing, no forced clicks), `fill`, `tab`,
  `back`, `scroll-to`, targets by accessible role and name only (BUILD §5.3), since "`trip-drive`
  completed" is the row that finishes the verb set and C13 is the first item whose acceptance needs
  them (browsing a collection); C11 doesn't (R4-10). **"The rest of spike 3's device notes"** (run 2,
  Q27): BUILD §5.4 gives C11 the first two notes and C12 "the rest": notification permission granted
  through the WebAPK's package (the page's `Notification.requestPermission()` with a CDP user gesture
  plus a tap on Android's dialog), "close the app" as `am kill com.android.chrome`, Doze stepped with
  `dumpsys deviceidle step`, and the native layer (`uiautomator dump`, `input tap/swipe/text`,
  `dumpsys notification --noredact`, `screencap`, `scrcpy --no-window --record`). When those
  adapters count as done before the pre-tag suite runs them: residue R4-27. **Which bridge calls
  ship** at C12's merge, and how the service worker's `Date` patch is seen: residue R4-26 (run 2,
  Q26). **Also C12's** (L0's decision on lens finding SEQ-04; deviation D-22): the `.y4m` QR fixture
  generator and the decoder its fake-camera check uses; C15 reuses both.
- **Acceptance:** "journey suite runs against C11" (BUILD §8 table). No device part: "its device
  adapters first run in the pre-tag emulator suite". **What that means** (Q32; deviation D-15): "the
  journey suite" is C11's journeys (offline render, flush on reconnect, reinstall → same state,
  BUILD §8 C11 row), which C11 wrote as Playwright specs (run 2, Q25), re-expressed by C12 as journey
  files and replayed through `trip-drive journey <file.yaml>` (BUILD-v2 §5.3), whose runner is
  C12's, with the completed verbs; and each new Playwright verb is watched taking effect, as C0's world verbs were,
  by the assertion route BUILD §5.3 gives it: the basic verbs and gestures (`swipe`, `long-press`,
  `drag`, `pull-to-refresh`, through Playwright touchscreen or CDP `Input.dispatchTouchEvent`) by the
  `screen` diff after each; notifications through `registration.getNotifications()`; push and
  periodic sync fired through CDP and seen by their handlers; the fake camera
  (`--use-fake-device-for-media-stream --use-file-for-fake-video-capture=<qr>.y4m`) by a decoded
  test QR on a fixture page; `beforeinstallprompt` asserted to fire. The device-side adapters are
  first run by the pre-tag emulator suite (BUILD §8 C12 row). Gate activated (BUILD §6 deferred table,
  trigger C12): a11y, axe serious+ at the journey checkpoints (bite: a button with no accessible
  name); C12 chooses the checkpoints (BUILD §5.3).
- **Command:** `pnpm test:e2e`.
- **Tier:** 2 (tool). **Repos:** `repo:travel-app`.
- **Depends on:** "C12 extends C0 against C11".
- **Decisions:** `design:D196` (offline e2e in a real browser), `build:D2` (device tier).
- **Residue:** R-02 (C12 writes the checkpoint list in `.ai/gates.md`; the file is stage 5's, its
  content C12's and C13's, lens finding SEQ-07), R4-11 (the generator), R4-26, R4-27.

### C13 · widget host, layout as data, settings layers, tokens, safe route, generic list/detail page [design:D140, design:D141, design:D142, design:D143, design:D144, design:D145, design:D155, design:D156, design:D165, design:D166]

- **Deliverable:** "widget host, layout-as-data, settings layers, tokens, safe route, **generic
  list/detail page**" (BUILD §8 table, C13).
- **Acceptance:** "a bad layout falls back; `#/safe` works; any collection is browsable" (BUILD §8
  table). **What each asserts** (Q33), from DESIGN §15.2 "Robustness": a layout that fails
  validation falls back to the built-in default with a banner; "a `#/safe` boot route loads defaults
  only", so with a user layout and setting stored, `#/safe` boots with built-in values (face B
  `layout.instances()` returns the default instances; `state.settings.resolve(key)` names the
  built-in layer as the winner, BUILD-v2 §5.2); and "a generic list and detail page exists for any
  registered collection": for every collection registered in the demo's manifest (the built-in
  manifest, `defaults/manifest.json`, extended by the data's `travel.json`, DESIGN §10.1), its list
  page shows its records and a record's detail page opens (`screen`). **Also C13's** (Q34; deviation
  D-16): `registerDefaults` and the plugin entry point (`register(api)`, built-ins through
  `packages/core-plugins`, DESIGN §10.1, `design:D97`), since default layouts and settings at the
  built-in level are the first records it loads; settings edited as validated raw JSON (DESIGN §21
  phase 1 UI foundations); and `trip settings` (C8 hands it here, deviation D-12). Their acceptance:
  a user-layer setting change made as raw JSON wins over the built-in default, read through face B
  `state.settings.resolve(key)` (which names the winning layer) and `trip settings --json`; invalid
  raw JSON is refused with a message and leaves the setting unchanged. Whether that raw-JSON edit
  writes an op through the outbox or edits the settings file (an unsettled library fork, `design:D210`
  vs `design:D156`): residue R4-28 (run 2, Q28). Gate activated (BUILD §6 deferred table, trigger
  C13): visual snapshots at the journey checkpoints (bite: a token change); C13 sets the `test:e2e`
  timed budget (BUILD §5.3) from that suite's first measured run (`.ai/testing-strategy.md` §2
  "Suite budgets").
- **Command:** `pnpm test:e2e`.
- **Tier:** 2. **Repos:** `repo:travel-app`.
- **Depends on:** "C13 needs C11"; C12 (named here, deviation D-03: browsing needs `tap`).
- **Decisions:** `design:D140` (design system, CSS-variable tokens), `design:D141` (widget
  contract), `design:D142` (host states, error boundaries, fallback layout), `design:D143` (pages as
  layout data; generic list and detail page), `design:D144` (stable instance IDs), `design:D145`
  (row sources, row actions, field renderers, display templates), `design:D155` (contributed
  settings fragments), `design:D156` (one layer stack), `design:D165` (token layers),
  `design:D166` (token use enforced by stylelint and the validator).
- **Residue:** R-02 (C13 reuses C12's list and adds the budget), R4-28.

### C14 · Views, QueryList, the `loadout` View, the trip page [design:D33, design:D34, design:D36, design:D38, design:D125, design:D146, design:D163]

- **Deliverable:** "Views + QueryList + `loadout` View + trip page" (BUILD §8 table, C14). DESIGN §21
  phase 1: View evaluation (`source`, `where`, `group_by`, `order_by` by field) and
  `defaults/views/loadout.json`; one trip page, a `QueryList` over the `loadout` View (group by kit),
  ticks, and u/i steppers (setting).
- **Acceptance:** "journeys: rate 4/5 → op → fold → bundle; **reword a Task's text → its tick
  survives**" (BUILD §8 table). **How "op → fold → bundle" runs in `pnpm test:e2e`** (Q35): the
  `core` fold against the C2 mock, not real CI (chunk branches are never pushed, BUILD §4.1), through
  the harness C11 builds (deviation D-23); the detail is residue R4-09; real CI's fold is shown by C10's sandbox run and the release e2e (plan
  "End condition"). **How the Task is reworded** (Q36): phase 1 has no Task editing UI, and authored
  files "may also be edited directly" (DESIGN §13.1, §13.2; `design:D210`), so the journey changes
  the Task's text in the fixture data, rebuilds the bundle with `trip build` (C10) and serves it as
  in R4-09; the tick survives because tick targets are typed by the Task's id, not its text
  (`key: { trip, item: { type: "task", id, … } }`, DESIGN §13.1; `design:D125`). Shown by the trip
  page's `screen` (the reworded text, ticked) and face B `state.resolvedTrip()` after the new bundle
  loads.
- **Command:** `pnpm test:e2e`.
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** "C14 needs C6+C10+C13"; C12 (named here, deviation D-03: "rate 4/5" taps a
  stepper).
- **Decisions:** `design:D38` (Views as saved CEL queries), `design:D146` (Views own query,
  ordering, sections; QueryList), `design:D125` (typed tick targets), `design:D33`, `design:D34`,
  `design:D36` (rating key, leaf shape, dimensions), `design:D163` (rating steppers hidden by
  default).
- **Residue:** R4-09 (Q35, Q36).

### C15 · diagnostics and PAT QR pairing [design:D86, design:D88, design:D102, design:D109]

- **Deliverable:** "diagnostics + PAT QR pairing (`trippat1:` payload; jsQR fallback; fake-camera
  tested)" (BUILD §8 table, C15). The payload (DESIGN §11.4): `trippat1:` + raw JSON `{v: 1, token,
expires}`, `expires` the token's expiry date (`YYYY-MM-DD`) or `null`; byte mode, ECC L. **The
  prefix and the gate** (Q37): the genericness gate checks every tracked file, code included, and
  splits text into letter runs (`scripts/gates/genericness.mjs`), so the prefix's letters are one
  token in code too; it is a generic product token and is now in
  `scripts/gates/genericness.d/vocabulary.txt`. **Also C15's** (Q38; deviation D-17): `trip pair
--github`, the CLI end of PAT QR pairing (DESIGN §21 phase 1 CLI list; §11.4 "PAT handoff": it
  prints the QR, and captures the expiry from the `github-authentication-token-expiration` header,
  which browsers can't read), its payload encoder feeding C12's `.y4m` fixture generator for the
  journey's QR (deviation D-22). How that fixture passes the secrets gate: residue R4-11. Where the
  command reads the PAT and what its `--json` carries: residue R4-29 (run 2, Q29). **Also C15's**
  (L0's decision on lens finding SEQ-06; deviation D-24): the paste fallback after jsQR ("`BarcodeDetector`
  where present, the jsQR fallback otherwise …, then paste", DESIGN §11.4). DESIGN §21 phase 1
  diagnostics page: persist state, unsynced ops, last sync, token expiry, dropped messages, plus
  (v52; DESIGN-v24 §21; SC6-10) the quarantined-op count and the skipped machine-op count (DESIGN
  §13.3's count). **The pairing screen sets the source and the user** (v52; DESIGN-v24 §10.1, §11.4;
  SC6-01, SQ6-04): it takes the data repo (`owner/repo`) and the bundle branch, prefilled from
  `config.json`'s `source` once C16 lands and empty before; after the first fetch it offers
  `travel.json`'s `users` to pick the current user. The PAT QR payload stays `{v, token, expires}`.
  Ops go to the repo's default branch, never the bundle branch; how the app learns that branch is
  the implementer's choice, recorded (R6-01). **The in-page QR decoder is C15's** (v52; D-22
  amended; SC6-04): C15 reuses C12's `.y4m` _generator_; the fake camera makes the page's jsQR
  fallback run (headless Chromium has no `BarcodeDetector`). The native `BarcodeDetector` path isn't
  run on the emulator in v0.1; E7's real scan on the real phone covers it.
- **Acceptance:** "journey: pair via the fake camera" (BUILD §8 table). **Diagnostics** (Q39;
  deviation D-17): the diagnostics page shows each of its five fields, read through `screen` and
  face B `state.diagnostics()` (BUILD-v2 §5.2): persist state (whether storage is persisted, DESIGN
  §10 "Outbox durability"); unsynced ops (the count rises by one per offline edit and returns to
  zero after the flush; a delivered op CI quarantined shows as quarantined, not unsynced, DESIGN
  §13.1); last sync (changes after a flush); token expiry (the paired payload's `expires`, with the
  warning shown from 14 days before it, DESIGN §11.4, using the bridge's clock); dropped messages
  (residue R4-12: no transport in v0.1). **Framing refused** (run 2, Q30; `design:D88`): DESIGN §10
  "Meta-CSP limits" (Pages can't send `frame-ancestors`): "the pairing and PAT screens refuse to render
  when framed (`top !== self`)". A stated behaviour, so it gets its test (BUILD §4.2 test-first; as
  C4's operators, Q15 of run 1): each screen loaded inside a frame on a fixture page renders nothing
  of its own, read through `screen`. **Paste**: a pasted payload pairs as a scanned one does.
  **Added at stage 6's second pre-flight** (v52):
  - **pairing with no bridge-set source** (SC6-01, SQ6-04): a journey pairs with the token through
    the fake camera and the repo, bundle branch and user entered on screen (no `__trip.source.set`),
    and then renders the trip list;
  - **the two extra diagnostics fields** (SC6-10): the quarantined-op count and the skipped
    machine-op count, read like the five above;
  - **the 401 path** (SC6-10; `design:D109`): a journey calls `world.expirePat`, then the re-pair
    banner shows and the outbox is kept;
  - **a frozen clock at the diagnostics checkpoint** (PR6-06): the diagnostics journey calls
    `world.setClock` before its checkpoint, so last sync and the expiry warning render fixed values
    under the 0-pixel visual gate; masking the two time fields is the implementer's fallback (R6-03);
  - **an offline UI tick** (SQ6-08): one step added to C14's journey file, a tick made in airplane
    mode and then flushed (the stage-6 exit's "ticks can be changed" bullet, "End condition").
- **Command:** `pnpm test:e2e` (Chrome's fake camera, BUILD §5.3); `pnpm test:cli` for `trip pair
--github`'s payload (the GitHub call stubbed).
- **Tier:** **2** (deviation D-21, L0's decision on lens finding P2). BUILD §8's table says 1; by the
  rule D-01 applied to C9, "**Tools go up a tier.** The CLI … tier 2 at minimum" (BUILD §4.2), and
  C15 adds a CLI command, `trip pair --github` (D-17). **Repos:** `repo:travel-app`.
- **Depends on:** "C15 needs C13"; C12 (named here, deviation D-03: the journey uses C12's fake
  camera).
- **Decisions:** `design:D86` (diagnostics: persisted, unsynced count), `design:D88` (pairing and
  PAT screens refuse framing), `design:D102` (fine-grained PAT on the device), `design:D109` (PAT
  by QR; 401 path; expiry warning).
- **Residue:** R4-07 (pairing writes the source the shell reads), R4-11, R4-12, R4-29; R6-01 (the
  ops branch lookup), R6-03 (frozen clock or masking).

### C16 · Pages deploy and the outside-sends list check [design:D87, design:D89, design:D90, design:D91, design:D93, design:D94, design:D187, design:D213]

- **Deliverable:** "Pages deploy: per-config build, `config.json`, CSP, manifest, `version.json`
  (DESIGN §10), empty-config scan, **the outside-sends list file and its check against the CSP
  allowlist** (DESIGN §10.2; v50)" (BUILD §8 table, C16). Re-points C1's CSP-strict test at the
  generated CSP (BUILD §6 deferred table); rewrites stage 0's `pages.yml` (BUILD §6, "Pre-authorized
  wiring"). **The repository variables `config.json` reads** (Q40): one JSON variable
  `TRAVEL_APP_CONFIG`, or per-block variables (DESIGN §10.1 "Built from pipeline variables":
  `RELAY_URL`, `PUSH_SENDER_URL`, `VAPID_PUBLIC_KEY`, …). The full set and their config keys are in
  travel-data DEPLOY v12 "`config.json` values": `SOURCE_REPO` → `source: {kind: "github", repo,
branch: "bundle"}`; `APP_NAME` / `APP_SHORT_NAME` → `app.name` / `app.shortName`;
  `APP_THEME_COLOR` → `app.themeColor`; `EXTRA_HOSTS` → `extraHosts`; `RELAY_URL` → `relay.url`;
  `RELAY_TOPIC_ROOT` → `relay.topicRoot`; `PUSH_SENDER_URL` → `push.senderUrl`; `VAPID_PUBLIC_KEY` →
  `push.vapidPublicKey`; `TRAVEL_APP_CONFIG` overrides them all. Phase 1's are `SOURCE_REPO`,
  `APP_NAME`, `APP_SHORT_NAME`, `APP_THEME_COLOR` (DEPLOY "Who sets them, and when"); the pre-tag
  unit prints the `gh` commands that set them. Only the names are generic; the values stay in
  DEPLOY. The per-config build command's interface: residue R4-13. **`source.branch` is the bundle
  branch** (v52; DESIGN-v24 §10.1; SQ6-03): config `source` `{repo, branch}` fills the pairing
  form's repo and bundle branch; ops go to the repo's default branch (R6-01). **Plugin hosts are in
  the CSP** (v52; DESIGN-v24 §10, §10.1; SC6-05): `meta.hosts` and `config.plugins[].hosts` join the
  allowlist `connect-src` is built from, so R-04's plugin-host bite case bites. **`version.json`
  before the first tag** (v52; DESIGN-v24 §10; SC6-06): `version` is `null` and `describe` comes
  from `git describe --tags --always`.
- **Acceptance:** "`dist/version.json` holds `{version, describe, sha, builtAt}` for the built
  commit; the scan passes; a CSP host the list doesn't name fails the build. (The **deployed**
  `version.json` is checked in the pre-tag interactive unit, right after the owner enables Pages and
  sets the variables, stage 6)" (BUILD §8 table). Gates activated (BUILD §6 deferred table, trigger
  C16): CSP/manifest goldens + empty-config scan (bite: a hardcoded host); outside-sends list vs CSP
  allowlist (bite: a CSP host the list doesn't name). **Also C16's acceptance** (deviation D-18):
  R-04's four bite cases, one per host source (a config key, the `source` adapter's host,
  `extraHosts`, a plugin host), which stage3 R-04 and R-12 ("Therefore") make part of C16's
  acceptance (Q41; S4-F11 closed); and the empty-config boot test, "a test also asserts that the app
  boots and runs the offline loop with no config at all" (DESIGN §10.1 "Enforced"; §21 phase 1
  Hosting), beside the empty-config scan (Q42). **How the rewritten `pages.yml` is verified before
  Pages is enabled** (Q42): C16 runs the build `pages.yml` runs (the per-config build with a config
  assembled from example values, then `dist/version.json`, the CSP and the manifest) in its
  worktree; its first real run on GitHub is in
  the interactive pre-tag unit, where Claude re-runs `pages.yml` on `main` after the owner enables
  Pages and checks the deployed `version.json` names `main`'s sha (BUILD §8 Stage 6 step 2.1).
  **Added at stage 6's second pre-flight** (v52):
  - **the configured source** (SQ6-03): a test builds with DEPLOY's example-values config and checks
    the pairing form is prefilled with that repo and bundle branch, and that the stored source's
    ops branch isn't `bundle`;
  - **the empty-config boot test's build** (SC6-09, SQ6-05): it runs on a **test** build made with
    an empty `config.json` through the same per-config build path (R4-13), pairs through the UI (as
    C15's journey does), renders, edits offline and flushes. The empty-config scan stays on the
    production dist. The chunk records that the two builds differ only by the bridge (R6-04);
  - **the CSP golden normalises the boot-script hash** (PR6-05; `.ai/gates.md` golden row, beside
    R4-30): the golden writes a placeholder for the `sha256-…` value, and a separate assertion
    computes sha256 over the emitted inline boot script and checks the CSP names exactly that hash.
- **Command:** the per-config build (R4-13), then read `dist/version.json`; `pnpm test:golden`
  (BUILD §5.6: CSP and manifest goldens); `pnpm test:e2e` (the empty-config boot test);
  `scripts/gates/ci-checks` with C16's gates flipped on.
- **Tier:** 1. **Repos:** `repo:travel-app`.
- **Depends on:** "C16 needs C11+C13".
- **Decisions:** `design:D87` (CSP from the host allowlist), `design:D89` (one build per deployment
  config), `design:D90` (build-time `config.json`), `design:D91` (from repository variables),
  `design:D93` (empty-config build and host scan), `design:D94` (branding and manifest from config),
  `design:D187` (relative-path build on any static host), `design:D213` (the outside-sends list
  file; the CSP checked against it).
- **Residue:** R-04 (hosts no list key names; its four bite cases are in the acceptance above),
  R-12, R4-07 (`config.json`'s `source` fills the default offered at pairing), R4-13, R4-30 (which
  config the CSP and manifest goldens use; run 2 Q31); R6-01 (the ops branch lookup), R6-04 (the
  empty-config test build).

---

## Dependency graph

```mermaid
graph LR
  M1 --> C10
  M1 --> C0
  C0 --> C1 --> C3
  C3 --> C4 --> C6
  C3 --> C5 --> C6
  C6 --> C7 --> C9 --> C10
  C7 --> C8 --> C9
  C2
  C0 --> C11
  C2 --> C11
  C3 --> C11
  C10 --> C11
  C0 --> C12
  C11 --> C12
  C11 --> C13
  C12 --> C13
  C6 --> C14
  C10 --> C14
  C12 --> C14
  C13 --> C14
  C12 --> C15
  C13 --> C15
  C11 --> C16
  C13 --> C16
```

BUILD names no edge for C8 ("C8 grows with each core chunk"); C7→C8→C9 is named by this plan
(deviation D-12), as are C12→C13, C12→C14 and C12→C15 (deviation D-03), and M1→C0 (deviation D-20:
M1 runs first and alone; every other item follows it through C0 or its own later start). Each
points backward in BUILD's order, so nothing is reordered. Stage-6 checkpoint: the second pre-flight after C11 + C12 +
C14.

---

## Dependency check

Checked edge by edge against BUILD's order (M1, C0, C1, …, C16), not asserted.

**1. No item needs an artifact a later item produces (named edges).** Every named edge points
backward in BUILD's order: C0→C1, C1→C3, C3→C4, C3→C5, C4→C6, C5→C6, C6→C7, C7→C9, C9→C10, M1→C10,
C0/C2/C3/C10→C11, C0/C11→C12, C11→C13, C6/C10/C13→C14, C13→C15, C11/C13→C16, and the plan's own
(deviations D-03, D-12, D-20): C7→C8, C8→C9, C12→C13, C12→C14, C12→C15, M1→C0 (and every other item
after M1, D-20; M1 is first in BUILD's order). All pass. C2 has no
inbound edge and is used first by C11. BUILD's own statement agrees: "No chunk depends on a later
one: C11's world verbs are C0's on Playwright, and their emulator half is C11's own (v51)".

**2. Artifacts each item uses, traced to an owner:**

| Item     | Needs                                                                                       | Owner                                                                                                                        | Result                                     |
| -------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| C1       | `trip` CLI to host `validate`; demo dataset; Playwright                                     | C0                                                                                                                           | pass                                       |
| C1       | the C1 gate row's "dangling refs; CEL types" in `trip validate`                             | added by C3 (refs), C5 (CEL types), C6 (`repeat`) as their subjects land (D-06)                                              | pass (was F-06; S4-F08 closed)             |
| C0–C16   | BUILD §4.1's labels on GitHub, and a guard form that creates them                           | M1 (`gh label create` form, D-20); L0 creates the labels after M1's merge                                                    | pass (lens finding SEQ-01)                 |
| C3       | `trip resolve` command                                                                      | C3 (its acceptance first runs it; C6 adds `--explain`)                                                                       | pass (lens finding SEQ-08)                 |
| C2       | a client that "keys on status" for its contract test                                        | C2's 409/422 retry function (D-25), which C11's `github` source calls                                                        | pass (run 2, Q15)                          |
| C5       | Legs, Events, Tasks loaded                                                                  | C3                                                                                                                           | pass                                       |
| C7       | "a re-run importer's ops"                                                                   | the importer is C9 (later); C7's test uses a synthetic machine-made device; the marker is the importer's device id (L0, Q17) | pass (was F-03; S4-F05 closed; R4-04 open) |
| C8       | every core op to wrap                                                                       | C1–C7 (edge C7→C8, D-12); `import` C9, `build` C10, `settings` C13, `pair --github` C15                                      | pass (was F-04; S4-F06 closed)             |
| C9       | `trip validate`, ops, CLI                                                                   | C1, C7, C8                                                                                                                   | pass                                       |
| C9       | travel-data `ci-checks` to extend                                                           | stage 0 (exists)                                                                                                             | pass                                       |
| C10      | `trip-app.sha`, pinned-CLI build, first schema-shaped data                                  | C9                                                                                                                           | pass                                       |
| C10      | `wait-ci` following a superseded run (the concurrency group)                                | M1                                                                                                                           | pass                                       |
| C10      | sandbox worktree route, `spike-runner`                                                      | stage 0/2 (exists; BUILD §7.2)                                                                                               | pass                                       |
| C11      | seam and world verbs (Playwright half)                                                      | C0                                                                                                                           | pass                                       |
| C11      | GitHub mock                                                                                 | C2                                                                                                                           | pass                                       |
| C11      | bundle to reinstall from                                                                    | C10                                                                                                                          | pass                                       |
| C11, C14 | a new bundle after a flush (fold + `trip build` over the mock's op file)                    | C11's harness (D-23; R4-09), reused by C14                                                                                   | pass (lens finding SEQ-05)                 |
| C0       | Playwright and its browser, locally and in CI                                               | C0 (D-02: devDependency, local install logged, `ci.yml` install step)                                                        | pass (lens finding SEQ-03)                 |
| C11      | an offline edit to flush (journey "flush on reconnect")                                     | a bridge call on the outbox's code path (R4-10); the CDP sync trigger is C11's (D-14)                                        | pass (was F-08; S4-F10 closed; R4-10 open) |
| C11      | `pnpm test:device`                                                                          | C11 (D-14)                                                                                                                   | pass (was F-07; S4-F09 closed)             |
| C12      | C11's app to run journeys against                                                           | C11                                                                                                                          | pass                                       |
| C12, C13 | `.ai/gates.md` (checkpoint list, budget)                                                    | the file: stage 5 (BUILD §2 stage 5 "Produces"); its checkpoint list C12's, its budget C13's (BUILD §5.3)                    | pass (lens finding SEQ-07)                 |
| C13      | merge layers for settings/layout                                                            | C4 (transitively via C11→C10→…→C4)                                                                                           | pass                                       |
| C13      | `tap` to browse a collection                                                                | C12 (edge C12→C13, D-03)                                                                                                     | pass                                       |
| C14      | Views over CEL; resolver's Loadout                                                          | C5, C6                                                                                                                       | pass                                       |
| C14      | `tap` for "rate 4/5"; journey suite                                                         | C12 (edge C12→C14, D-03)                                                                                                     | pass (was F-08)                            |
| C15      | fake camera; the `.y4m` QR fixture generator (in-page decoder: C15, v52)                    | C12 (edge C12→C15, D-03; generator and decoder D-22)                                                                         | pass (was F-08; lens finding SEQ-04)       |
| C15      | outbox count, persist state for diagnostics                                                 | C11 (transitive via C13)                                                                                                     | pass                                       |
| C15      | the CLI side of PAT QR (`trip pair --github`, `design:D109`)                                | C15 (D-17)                                                                                                                   | pass (was F-04)                            |
| C16      | CSP-strict test to re-point                                                                 | C1                                                                                                                           | pass                                       |
| C16      | `pages.yml` to rewrite                                                                      | stage 0 (exists)                                                                                                             | pass                                       |
| C0       | a runner behind `pnpm test:e2e` (`scripts/test-tier e2e` fails once `tests/e2e/` has files) | C0 (D-02)                                                                                                                    | pass                                       |
| Stage 6  | `pnpm test:mutate` (the mutation tool) for the pre-tag mutation run                         | stage 5: the mutation floor is a deferred gate, and `stage/5-gates` carries "all of its wiring" (BUILD §6)                   | pass (was F-07; S4-F09 closed)             |
| Stage 6  | `scripts/e2e/run`, race test on travel-app `main`                                           | C10                                                                                                                          | pass                                       |

**3. DESIGN §21 phase-1 scope with no owning item** (flag F-10, S4-F12): now assigned except one.
`registerDefaults`, the plugin entry point and raw-JSON settings → C13 (D-16); CLI `set`,
`apply-ops`, `fmt` → C8 and `settings` → C13 (D-12); schema acceptance of the phase 3 shapes → C1
(D-07); fold goldens → C7 (D-11); the empty-config boot test → C16 (D-18); the outbox's export →
C11 and the PAT paste fallback → C15 (D-24, lens finding SEQ-06). **Still owned by no item: a fake
`Transport`** (DESIGN §21 phase 1 Tests). No v0.1 item uses a transport (MQTT is phase 2, DESIGN
§21), so nothing in v0.1 needs it; S4-F12 is routed to residue R4-31, triggered by the first item
that needs a transport. (The fake `Source` is C2's mock, `design:D196`.)

Result: no forward dependency among named edges, BUILD's or the plan's; every artifact an item uses
has an owner, except the fake `Transport`, which no v0.1 item uses.

---

## Deviations from BUILD §8

Each assigns work no BUILD §8 row (or §8 Dependencies paragraph) named to the earliest item that
first needs it, names a command BUILD left unnamed, or applies an L0 decision (G-PI/3: nothing an
item needs is owned by no item). None reorders chunks. Run-1 questions: `.ai/prepare/s4-handoff-r1.md`;
run-2 questions: `.ai/prepare/s4-handoff-r2.md`; lens findings: `.ai/prepare/s4-lens-review.md`.
"L0's (Claude's) reasoning" marks a decision L0 made itself, not the owner's.

| #    | Item(s)                     | Deviation                                                                                                                                                                                                                                                                                                                            | Reason                                                                                                                                                                                                                                   |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-01 | C9                          | tier 2, not BUILD §8's 1                                                                                                                                                                                                                                                                                                             | L0 (S4-F03): BUILD §4.2 "Tools go up a tier … the CLI … tier 2 at minimum"; C9 adds a CLI command and the pin                                                                                                                            |
| D-02 | C0                          | wires `pnpm test:e2e` to Playwright; Playwright as a devDependency, its browser installed locally (logged as an environment change) and by a `ci.yml` step before `ci-checks`                                                                                                                                                        | Q4: C0's world-verb checks are the first `tests/e2e/` files; `scripts/test-tier e2e` fails until wired. Run 2 (Q10), L0's decision on SEQ-03: `ci-checks` runs `test:e2e` in CI too (BUILD §7.1)                                         |
| D-03 | C12; C13, C14, C15          | C12 owns `tap`, `fill`, `tab`, `back`, `scroll-to`; edges C12→C13, C12→C14, C12→C15 named                                                                                                                                                                                                                                            | Q6: "`trip-drive` completed" finishes the verb set; C13 first needs `tap`; C14, C15 use C12's verbs and camera                                                                                                                           |
| D-04 | C0                          | `trip demo --seed N` and a multi-zone trip are C0's                                                                                                                                                                                                                                                                                  | Q7: BUILD-v2 §5.5's demo data; C5's multi-zone goldens read it                                                                                                                                                                           |
| D-05 | C1                          | the CSP-strict test's command is `pnpm test:e2e`                                                                                                                                                                                                                                                                                     | Q8: a Playwright page test is the browser e2e tier (BUILD §5.6)                                                                                                                                                                          |
| D-06 | C1, C3, C5, C6              | the `trip validate` command's checks grow: invalid data at C1, refs at C3, CEL types at C5, `repeat` at C6, each with a bite test; the gate's wiring stays stage 5's and C1 only flips its flag                                                                                                                                      | Q9: no gate built "before its subject exists" (BUILD §6, `F-08`). Run 2 (Q3): BUILD §6 "Pre-authorized wiring"                                                                                                                           |
| D-07 | C1                          | owns schema acceptance of the phase 3 shapes; observed as one valid fixture per shape that `trip validate` accepts                                                                                                                                                                                                                   | Q11: DESIGN §21 phase 1 lists it; C1 owns the schemas. Run 2 (Q13): no observable check was named                                                                                                                                        |
| D-08 | C2                          | contract tests run in `pnpm test` (vitest `unit` project)                                                                                                                                                                                                                                                                            | Q12: BUILD §5.6 unit tier; `package.json`                                                                                                                                                                                                |
| D-09 | C3                          | the refusal's command is `trip resolve <newer-schema fixture> --json` (non-zero exit, message in the JSON)                                                                                                                                                                                                                           | Q14: agents assert on face output, never log text (BUILD-v2 §5.1)                                                                                                                                                                        |
| D-10 | C5                          | time/CEL goldens are `core` golden files in `pnpm test:golden`                                                                                                                                                                                                                                                                       | Q16: the golden tier runs any `*.golden.test.ts` (`scripts/test-tier`)                                                                                                                                                                   |
| D-11 | C7                          | fold goldens, incl. `state/clock.json`, in `pnpm test:golden`                                                                                                                                                                                                                                                                        | Q19: DESIGN §21 phase 1 Tests; C7 builds the fold                                                                                                                                                                                        |
| D-12 | C8; C9, C13, C15            | C8's command set named; edges C7→C8→C9; `trip now` and `apply-ops` C8's, `settings` C13's, `pair --github` C15's                                                                                                                                                                                                                     | Q16, Q20, Q25: C8 is "every core op"; each command goes to the item that builds what it wraps                                                                                                                                            |
| D-13 | C10                         | acceptance adds one release-form run of `scripts/e2e/run`, approximated: the `spike-runner` copies the chunk's tree (`git archive` of the chunk commit) into `spike/10-c10-race` and the script builds its CLI from that copy                                                                                                        | Q26: stage3 R-10 "Therefore"; otherwise detected only at the pre-tag `red-e2e` stop. L0's (Claude's) reasoning on SEQ-02: chunk commits aren't pushed; the true release form first runs at stage 6's release dispatch (R-10's detection) |
| D-14 | C11                         | creates `pnpm test:device` (through `scripts/avd-run`) and the CDP sync trigger                                                                                                                                                                                                                                                      | Q30, Q31: C11's device part and flush journey are their first use (BUILD §5.4 first note is C11's)                                                                                                                                       |
| D-15 | C11, C12                    | acceptance: C11's journeys (Playwright specs) re-expressed by C12 as `trip-drive journey` files and replayed, and each new verb watched taking effect                                                                                                                                                                                | Q32: "journey suite runs against C11" had no per-verb observation. Run 2 (Q25): `trip-drive journey`'s runner is C12's, so C11 writes Playwright specs                                                                                   |
| D-16 | C13                         | owns `registerDefaults`, the plugin entry point, raw-JSON settings, `trip settings`; their acceptance                                                                                                                                                                                                                                | Q34: default layouts and settings are the first records loaded through them                                                                                                                                                              |
| D-17 | C15                         | owns `trip pair --github`; diagnostics acceptance named                                                                                                                                                                                                                                                                              | Q38, Q39: C15 owns PAT QR pairing; the diagnostics page had no criterion                                                                                                                                                                 |
| D-18 | C16                         | acceptance adds R-04's four bite cases and the empty-config boot test                                                                                                                                                                                                                                                                | Q41, Q42: stage3 R-04/R-12 "Therefore"; DESIGN §10.1 "Enforced", §21 Hosting                                                                                                                                                             |
| D-19 | every chunk                 | L0 creates each chunk issue with BUILD §4.1's labels; `<n>` is the issue number; `<chunk>` in paths is `<n>-<slug>`                                                                                                                                                                                                                  | Q44: BUILD §4.1 uses one `<n>` in the branch, the `Chunk:` trailer and `Closes #<n>`. Run 2 (Q2): `.claude/agents/chunk-supervisor.md`'s paths                                                                                           |
| D-20 | M1; C0 and every other item | M1 adds a main-session `gh label create` form limited to BUILD §4.1's label set, with bite cases; M1 runs first and alone, its issue created with no label; after its merge and push L0 creates the labels and labels M1's issue `repo:travel-app`, then dispatches C0 and the rest (BUILD §8 stage 5 lets C0 and M1 start together) | L0's (Claude's) reasoning on SEQ-01: no label exists on GitHub and `guard-git` denies `gh label create`; agents get no new external authority outside a tested guard form (BUILD v43), and the owner isn't asked for machinery           |
| D-21 | C15                         | tier 2, not BUILD §8's 1                                                                                                                                                                                                                                                                                                             | L0's (Claude's) reasoning on P2: the rule of D-01 (BUILD §4.2 "the CLI … tier 2 at minimum"); C15 adds `trip pair --github` (D-17)                                                                                                       |
| D-22 | C12; C15                    | C12 owns the `.y4m` QR fixture generator and its Node-side decoder; C15 reuses the generator; the in-page decoder (jsQR fallback) is C15's (v52, SC6-04)                                                                                                                                                                             | L0's (Claude's) reasoning on SEQ-04: C12's fake-camera check is their first use                                                                                                                                                          |
| D-23 | C11; C14                    | C11 builds the harness that folds the mock's op file with `core`, runs `trip build` and serves the new bundle (R4-09); C14 reuses it                                                                                                                                                                                                 | L0's (Claude's) reasoning on SEQ-05: C11's reinstall journey is its first use (run 2, Q24)                                                                                                                                               |
| D-24 | C11; C15                    | the outbox's export is C11's; the PAT paste fallback is C15's                                                                                                                                                                                                                                                                        | L0's (Claude's) reasoning on SEQ-06: DESIGN §21 phase 1 lists both and no BUILD §8 row names them                                                                                                                                        |
| D-25 | C2; C11                     | C2 writes the 409/422 retry function (DESIGN §11.4, `design:D103`) its "keys on status" contract case drives; C11's `github` source calls it                                                                                                                                                                                         | Run 2 (Q15): C2's acceptance is the first to need a client that keys on status                                                                                                                                                           |

Also applied, not a table deviation: the chunk-level device bar (S4-F02; header "Every item's
gates"; C11), and BUILD's pin rule over R-08's (S4-F01; header "Merge rule").

---

## Plan-level checks not run here

- The cairn-writing-plans deterministic check (library IDs vs plan IDs) and its fresh-agent
  alignment review were not run in this transcription pass (no `cairn` CLI access, no scratch
  files). Most library Decisions not cited above are phase 2–4 scope (DESIGN §21), so the
  list of library Decisions this plan doesn't cite is expected to be long and is not a defect by
  itself.
