# Stage 7 Prepare: transcription flags for `.ai/plan-v0.2.md`

Gaps and contradictions found while writing the v0.2 plan. Ids `S7P-NN`. Severity: high blocks a
fresh agent or risks an owner sitting; medium makes an agent ask or guess; low is cosmetic or
already bounded. Routing: **plan** (fixed in the plan), **residue** (left to the implementer, with
the anchor), **stage 3** (the design source must change).

### S7P-01 · The pre-tag sequence depends on R7-13's unchosen route — high

- **What:** the push sender's pin move to the RC is either an interactive step or the host following
  `trip-app.sha`; the choice is U1's (BUILD-v55 §9; R7-13). P1's shape differs (an extra owner-free
  interactive unit P1b, or none).
- **Anchors:** BUILD-v55 §9 sender unit; R7-13; DEPLOY-v14 "Which build it runs".
- **Routing:** plan: P1 step 2 is written for both branches. L0 may decide it before U1 (R7-13
  allows), which removes the branch.

### S7P-02 · Nothing reports the sender's running sha — high

- **What:** R7-13's detection compares "the sender's reported sha" with `trip-app.sha`, but DESIGN-v25
  §14.1's endpoint table has no such route, and the sender rejects unauthenticated calls.
- **Anchors:** R7-13 "How it is detected"; DESIGN-v25 §14.1 "The sender's endpoints".
- **Routing:** plan (D2-03: an authenticated sha route in C22, operator credential); stage 3 should add
  it to §14.1's table on its next pass.

### S7P-03 · E4's overnight reminder has no Task to carry it — medium

- **What:** E4 needs a sealed-queue reminder (a Task with a time half on a task-relevant trip) and a
  digest. The sources author test data only for E6 (test Activity, Location, test trip added in E6's
  preparation, after E4). The dummy upcoming trip is gone (R2-4).
- **Anchors:** BUILD-v55 §5.4 (a), §9 test places; DEPLOY-v14 data-import table; R7-12.
- **Routing:** stage 3 (or L0): proposed fix: P2's preparation adds the test trip early, covering the
  E4 night through the E6 walk day, with one timed test Task; P4 then only checks it. Until decided,
  P2 names the gap.

### S7P-04 · "Recorded in DEPLOY" during a unit, but DEPLOY is a versioned design doc — medium

- **What:** U1 and P4 must record choices in DEPLOY ("recorded here"). DEPLOY revisions live in
  travel-data `docs/design/DEPLOY-v*.md` behind `v0/` symlinks and are never edited in place; the
  sources don't say whether a unit writes DEPLOY-v15 or edits v14 or a deploy note under
  `travel-data/deploy/`.
- **Anchors:** DEPLOY-v14 Push sender, Data import; the s7-r1 apply brief ("new revisions … never
  editing an old revision in place").
- **Routing:** residue for U1: write DEPLOY-v15 with a change table row and relink, unless L0 decides
  otherwise.

### S7P-05 · `trip pull` pushes travel-data `main` by itself — medium

- **What:** `trip pull` "commits and pushes, retrying a rejected push after a rebase". Run by L0 (P6)
  or a timer, that push bypasses L0's merge procedure (one merge per push, `wait-ci`, `lastPushed`),
  and `guard-git` sees only `trip pull`, not the inner git push.
- **Anchors:** DESIGN-v25 §12.3, §11.4; BUILD-v55 §3.1 step 3, §6 merge step 7, §7.2.
- **Routing:** stage 3: say whether a relayed-ops commit counts as an "other writer" (like the fold
  commits and phone PUTs, so `lastPushed` is untouched and `wait-ci` follows supersession), which
  the plan assumes.

### S7P-06 · The token-accounting report is not in the worktree — medium

- **What:** `.ai/reports/v0.1-token-accounting.md` (cited by BUILD-v55 §4.2 and §65) is absent at
  e976822's worktree, so C17's two machinery items (interactive context ceiling; oversight from the
  project dir) are transcribed from the brief alone, without the report's own wording or numbers.
- **Anchors:** BUILD-v55 §4.2, §65 row "L2 workers run the targeted checks".
- **Routing:** L0: point C17's L1 at the report's location.

### S7P-07 · R4-25 and R4-33 not checked — low

- **What:** the brief says stage 3's next pass takes R4-25 and R4-33 (`.ai/residue/stage4.md`). This
  pass did not read them or check whether the s7 pre-flight took them.
- **Routing:** L0: confirm; if open, they go to stage 3, not this plan.

### S7P-08 · Machinery slots not read in this pass — medium

- **What:** the pass hit the 150k context ceiling before reading `.ai/routing.md`,
  `.ai/testing-strategy.md`, `.ai/gates.md`, `.claude/agents/chunk-supervisor.md` and
  `implementer.md`. Tiers come from BUILD-v55 §4.2 ("tools go up a tier"; core/CLI/tools tier 2);
  C17 item 2 aligns the agent files with decision 24 "only where they don't already say so".
- **Routing:** plan: the hand-off test (or a fresh pass) checks tiers against `routing.md` and C17
  item 2 against the agent files.

### S7P-09 · The representative journey for the Aqua/density matrix is unnamed — low

- **Anchors:** BUILD-v55 §5.3.
- **Routing:** residue for C24 (named in its report and `.ai/gates.md`).

### S7P-10 · The dev/test branch's trigger — low

- **What:** `build:D8` defers `travel-app:G14` "until the core loop runs end to end and a test
  deployment target exists". v0.1 met the first half; nothing in v0.2 creates the second.
- **Routing:** plan: deferred; L0 may raise it as owner-free machinery after v0.2.

### S7P-11 · The milestone explorer has no unit — medium

- **What:** BUILD-v55 §5.3 runs an explorer "at each milestone" but no stage text places it; v0.1's
  plan didn't either.
- **Routing:** plan (D2-04: P1 step 6).

### S7P-12 · U1 can be blocked by C23–C29 in flight — low

- **What:** the driver stops before an interactive unit only once no L0 run is in progress; chunks in
  worktrees wait. BUILD-v55 says "early", not "next".
- **Routing:** plan: U1 is the first unit after C22 merges; L0 marks it next in STATE.md.

## Count

high 2 (S7P-01, S7P-02) · medium 6 (S7P-03, -04, -05, -06, -08, -11) · low 4 (S7P-07, -09, -10, -12).
