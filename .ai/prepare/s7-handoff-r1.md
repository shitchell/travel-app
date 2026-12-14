# Stage 7 (v0.2) hand-off test, run 1

Stage 7 hand-off test, run 1. A fresh agent, playing the L0 session about to execute it cold, got
only `.ai/plan-v0.2.md` and the `.ai/` slots it points to (base 66b5881), consulting the code and
the design docs it cites (DESIGN-v25, BUILD-v55, DEPLOY-v14) as an executor would, and listed every
question it would ask before starting, running or closing each item (ai-infra phase 4 step 9).
Each question is a defect, fixed before run 2.

## The questions (verbatim)

Columns: id | item | question | where it looked | severity.

```text
Q1 | header | The plan says the issue labels "exist since M1", but `gh label list` shows `milestone:v0.1` and no `milestone:v0.2`. Who creates it, and is `gh label create` an allowed L0 form? | plan "Chunk issues"; gh label list | minor
Q2 | header (C22, C25, C28) | What command runs a chunk's device part in its worktree: a new item in `tests/device-suite/run.mjs` run through `pnpm test:device`, or something else? And who runs it, a `device-tester` L2 or L0? | plan "Every item's gates", C22/C25/C28 Device part; scripts/test-device; .claude/agents/device-tester.md | blocking
Q3 | header | Where do the reports of the non-chunk units (U1, P1–P7: "the unit's report", "the unit's record", "the evidence file") go, at what path and against which schema? `chunk-report.schema.json` is per chunk. | plan U1, P1–P7 Acceptance; chunk-supervisor.md Report | minor
Q4 | header | The end condition says each chunk's acceptance is "green on `main` after C29 merges". Who re-runs the acceptance commands on `main`, and when? No P1 step does it. | plan "End condition"; P1 | minor
Q5 | header | U1 step 7, P1 step 1, P2, P4 and P6 all merge into travel-data "through L0's merge procedure", which works per issue and chunk branch. What branch name, issue and labels do these non-chunk travel-data changes use? | plan U1 step 7, P1 step 1, P2, P4, P6; "Chunk issues" | minor
Q6 | C17 | When the launcher's bats case runs in a chunk worktree or CI's checkout, which path counts as "the main checkout" the stub `claude` must record: the git common dir's working tree, or the checkout holding the script? | plan C17 Deliverable 3, Acceptance | minor
Q7 | C17 | `--lower` records "the reason in the file". Under which key? And should it refuse a score that is within the tolerance, or above the floor? The acceptance covers only a missing reason. | plan C17 Deliverable 1, Acceptance; .ai/mutation-floor.json | minor
Q8 | C18 (and every core chunk) | `feat`/`fix` in `packages/core` need a GVP `Refs:` trailer, but no core item names the Decision or element ids it serves. Which ids does each cite? (The plan notes the cairn-writing-plans ID check wasn't run.) | plan C18, C19, C27, C28; travel-app CLAUDE.md "Git"; plan "Plan-level checks not run here" | minor
Q9 | C18 | The stale-tick criterion is asserted through face B (`state.diagnostics()`, `state.resolvedTrip(id)`), which needs the app in a browser. C18's Command (`pnpm test && test:golden && test:cli`) runs no e2e. Which command runs that criterion? | plan C18 Acceptance, Command | blocking
Q10 | C19 | "git and MQTT agree on the verdict": MQTT publishing (`trip push`, `MqttTransport`) arrives only in C20. What is MQTT's verdict in C19? A padded-size function in `core`? Or does this case wait for C20? | plan C19 Acceptance; residue R7-02 "How it is detected" | blocking
Q11 | C19 | `repo:both` with "the travel-data half is L0's pin bump only". Is the pin bumped when C19 merges, or only once data needs the new bundle fields? And what travel-data check counts as that half's acceptance? | plan C19 Repos; "Repos labels and the pin" | minor
Q12 | C20 | The tests need "a local broker in the test run". Mosquitto is installed on this machine, but `.github/workflows/ci.yml` installs no broker, and CI runs the same `ci-checks`. Does C20 add the broker to `ci.yml`, or must the tests bring their own? | plan C20 Acceptance; ci.yml; operating-rules "My work needs the push sender's host" | minor
Q13 | C21 | Tier 2's pipeline is spec gate → test-first → implement, but the deliverable is itself a test suite. Which L2 writes the suite (`test-author` or `implementer`), and what does "test-first" mean here? | plan C21; routing.md tier 2 and "Integration suites" row | minor
Q14 | C21 | L0's pre-merge step re-runs "the acceptance command again on the rebased tree". For C21 that command is a sandbox run. Must a second spike-runner sandbox run go green on the rebased tree before merge? If the base moved, which tree is "the chunk's final tree"? | plan "Every item's gates" (L0 before merge); C21 Acceptance, Command; BUILD-v55 §4.5 | blocking
Q15 | C21 | The suite needs Mosquitto and toxiproxy on a GitHub runner, in both the sandbox run and the release `e2e.yml` run. `e2e.yml` on travel-data-e2e `main` can't change without an interactive push (BUILD-v55 §4.5). Must `scripts/e2e/run` install both itself? | plan C21, P1 step 5; BUILD-v55 §4.5 | minor
Q16 | C22, C28 | The device parts need a real web push to reach the emulator's installed WebAPK. R7P-03's test mode, though, points every subscription at a recording fake "so no real push service is reached". Which sender sends the device-part push: a local `trip reminders serve` reached over `adb reverse`, or the deployed one, which exists only after U1? With which VAPID key, and which app build and origin is the WebAPK installed from (C11's test build)? | plan C22, C28 Device part; residue R7P-03; testing-strategy Face D | blocking
Q17 | U1 | The default follow timer on the sender host reads travel-data `main`'s `trip-app.sha`. travel-data is private, and DESIGN-v25 §14.1 and DEPLOY-v14 (the deploy key removed in v12) say the sender host holds no data credential. What credential does the timer read the pin with, or where else could it read the pin? | plan U1 step 5, D2-09; DEPLOY-v14 "Secrets" ("Removed in v12"); gh repo view (travel-data: PRIVATE) | blocking
Q18 | U1 | "Chunks C23 onward may be in flight only as far as the driver allows" isn't a rule I can follow. Does the unit that merges C22 set STATE.md's Next action to U1 and stop the driver at once, or wait until the in-flight chunks merge? | plan U1 When; BUILD-v55 §3.1 | minor
Q19 | U1 | The acceptance needs the emulator's WebAPK "paired with the deployed app". Who installs and pairs the deployed app on `trip-main`, within this unit, and with which join code? Does `trip-main` stay paired to the real deployment afterwards (P4 relies on it)? | plan U1 Acceptance; P4 | minor
Q20 | C23 | "Visual and axe at the new checkpoints": which checkpoints are new (one per settings section page?), and who adds them to `.ai/gates.md` "Journey checkpoints"? | plan C23 Acceptance; gates.md "Journey checkpoints" | minor
Q21 | C24 | The new `test:e2e` budget is measured by L0's full `ci-checks`, which runs after the chunk's gates. Yet "the new budget in `.ai/gates.md`" is part of C24's acceptance. Who writes it, on which branch, and when? Must the `TEST_E2E_BUDGET` default in `scripts/test-tier` (256) change too, since the number lives there? | plan C24 Deliverable, Acceptance; gates.md test:e2e row; scripts/test-tier | blocking
Q22 | C25 | The device part's first-run leg runs on a throwaway AVD (`scripts/avd-throwaway`), but `pnpm test:device` runs only on `trip-main`. How does P1 step 3 ("`pnpm test:device`, every item, including each chunk's device part") include it? | plan C25 Device part, P1 step 3; scripts/test-device; scripts/avd-throwaway | blocking
Q23 | C25 | "A route played into the test Activity's radius": U1's test Activity (deployment data, which must stay out of travel-app), or a fixture Activity? And on the device leg, what data does the `trip-main` WebAPK carry so that a check-in candidate is on an active trip? | plan C25 Acceptance, Device part; operating-rules (host names and places out of travel-app) | minor
Q24 | C27 | "Add to calendar" (share sheet or download) and "trip dates changed: re-export" are deliverables with no acceptance case. Are they outside the bar, or did a case get dropped? | plan C27 Deliverable, Acceptance | minor
Q25 | C28 | "A simulated horizon-length run": which horizon, and how long (a setting, a DESIGN constant)? | plan C28 Acceptance; DESIGN-v25 §14.1 | minor
Q26 | C29 | Which outside-sends entries count as "phase-3 parties" shown under "not used by this version"? Does `defaults/outside-sends.json` mark phase, or does C29 add that field? | plan C29 Deliverable, Acceptance; defaults/outside-sends.json | minor
Q27 | P1 | Step 4's own merge (`blocking: true` and its bats, and possibly a `--lower` commit) moves `main` after step 1 pinned the RC. Does that machinery merge count as "main moved", so steps 1–2 redo on the new head? If not, which sha is the RC that steps 5–8 and P7 tag? | plan P1 steps 1, 4, 5; "The pre-tag sequence" preamble | blocking
Q28 | P1 | Step 6's "L2 explorer": `.claude/agents/` has no explorer type. Which agent type runs it, with what brief and stop condition, and against which build? The deployed RC exists only at step 7. What counts as done ("explorer issues" can be zero)? | plan P1 step 6, Acceptance; .claude/agents/; testing-strategy "Exploratory testing" | blocking
Q29 | P1 | Step 8 (2) extends the E7 rehearsal with "a data-updated push received". Against the deployed app, a desktop Playwright Chromium has no real push subscription: `firePush` is a CDP simulation, not the deployed sender. Where is the push received and observed (the emulator WebAPK?), and who extends the rehearsal? No rehearsal script exists. | plan P1 step 8; packages/trip-drive firePush; BUILD-v55 §5.4 "Before any owner sitting" | blocking
Q30 | P1 | Step 8 (1): what command makes "a copy of the deployment's data view" from travel-data `main`, and at which path outside travel-app? | plan P1 step 8; BUILD-v55 §5.4 | minor
Q31 | P1 | Step 5 abbreviates the wait to `scripts/wait-ci --dispatch`. Is BUILD-v55 §4.5's full form (`--dispatch e2e.yml -R <owner>/travel-data-e2e <sha>`, run in the background) the one to use? | plan P1 step 5; BUILD-v55 §4.5 "Release" | minor
Q32 | P2 | The acceptance needs "the sender's stored items and subscription for the phone (operator view)", but C22 builds no operator route listing stored items or subscriptions. Is it read on the host over ssh in this interactive unit, or should C22 add a route? | plan P2 Acceptance; C22 Deliverable | blocking
Q33 | P2 | The preparation (the test-trip merge and its CI wait) happens "before the owner arrives". Is it a separate driver unit ahead of P2, or the start of the interactive P2 session? | plan P2 Preparation | minor
Q34 | P3 | "The delivery times": read from the sender's delivery log on the host, or from the phone? And who connects Wi-Fi adb, since P3 isn't marked owner-present? | plan P3; BUILD-v55 §5.4 (a) | minor
Q35 | P4 | P4 records the test trip's name and dates in a new DEPLOY revision, but P6 removes the trip. Does P6 write a further revision noting the removal? | plan P4, P6; residue R7P-01 | minor
Q36 | P5 | "Fix accuracy and drift" and "the diagnostics values" are to be recorded, but no chunk adds location fix accuracy or drift to diagnostics: C25 adds only a face B `permissionState` and a watch count. Where does the owner or L0 read them? | plan P5 Acceptance; C25 Deliverable, Acceptance | blocking
Q37 | P6 | `trip pull` commits and pushes straight to travel-data `main`, outside L0's merge procedure (S7P-05 assumed an "other writer"). If U1 chose a timer, does P6 still run it by hand? And is a direct push from a headless L0 acceptable here? | plan P6, U1 step 5; DEPLOY-v14 "`trip pull`" | minor
Q38 | P7 | The ratchet write to `.ai/mutation-floor.json` after the tag: committed and pushed to `main` how in the sitting (a machinery merge with its own CI wait before `pages.yml`)? And is "the tag's score" P1 step 4's score? | plan P7, D2-06 | minor
```

## Counts

38 questions: 13 blocking (Q2, Q9, Q10, Q14, Q16, Q17, Q21, Q22, Q27, Q28, Q29, Q32, Q36), 25
minor. No blocking question on C17, C20, C23, C26, C27 or C29.

## Answers

Applied to `.ai/plan-v0.2.md` (and `.ai/residue/stage7-prepare.md`) before run 2. Columns: id |
where | what.

```text
Q1 | answered in "Chunk issues" | L0 creates `milestone:v0.2` with `gh label create` (a guard-git main-session form)
Q2 | answered in "Every item's gates" (device part), D2-20 | new `run.mjs` item; `device-tester` runs `scripts/test-device` from the worktree
Q3 | answered in "Chunk issues" (non-chunk units) | `.ai/reports/s7-<slug>.json` against chunk-report.schema.json; slug per unit
Q4 | answered in "End condition" | no separate re-run: L0's ci-checks before every merge, and P1 on the RC
Q5 | answered in "Chunk issues" (non-chunk units) | branch `chunk/s7-<slug>` (v0.1's form), no issue
Q6 | answered in C17 Deliverable 3, Acceptance; D2-21 | the working tree of the git common dir
Q7 | answered in C17 Deliverable 1, Acceptance; D2-21 | `lowered: {from, to, reason}`; refuses a score at or above floor − tolerance
Q8 | answered in "GVP refs for core chunks" | starting design:D ids per core chunk; the spec gate adds more
Q9 | answered in C18 Command | adds `pnpm test:e2e -- <the chunk's specs>`
Q10 | answered in C19, C20 Acceptance; D2-22 | git half in C19, MQTT half (`trip push`) in C20
Q11 | answered in C19 Repos | pin bumped at C19's merge; travel-data CI green on that branch
Q12 | answered in C20 Acceptance; D2-23 | C20 adds mosquitto to ci.yml's apt line
Q13 | answered in C21 Deliverable; D2-24 | test-author writes the suite, implementer the harness
Q14 | answered in C21 Command | re-run only if the rebase changes what the sandbox copies (C10's rule, R-11)
Q15 | answered in C21 Deliverable | yes: `scripts/e2e/run` installs and starts both
Q16 | answered in C22, C28 Device part; R7P-03 | local sender over adb reverse, real FCM, run-local VAPID key, test build at :8731
Q17 | answered in U1 step 5; D2-17 | read-only deploy key on travel-data, created in U1 (L0's call)
Q18 | answered in U1 When | C22's merging unit sets Next action to U1; the driver exits before it
Q19 | answered in U1 step 6, P1 step 8, P4 | U1 installs and pairs with test-pat and `trip pair`'s code; the suite removes it, P1/P4 repeat
Q20 | answered in C23 Acceptance | one per new screen reached; the chunk adds them to gates.md
Q21 | answered in C24 Acceptance; D2-25 | L0 on the chunk branch after ci-checks, 1.25 × measured, gates.md and TEST_E2E_BUDGET
Q22 | answered in C25 Device part, P1 step 3; D2-20 | C25 adds an `avd-throwaway` leg to `scripts/test-device`
Q23 | answered in C25 Acceptance, Device part | fixture Activity; the device fixture gains an Activity on an active trip
Q24 | answered in C27 Acceptance | cases added for "Add to calendar" (download) and re-export
Q25 | residue R7P-04 | DESIGN sets no horizon length; C28 takes the guess
Q26 | answered in C29 Deliverable; D2-26 | DESIGN §10.2's five ids; no phase field added
Q27 | answered in P1 step 0, step 4; D2-18 | flip is step 0 before the RC pin (L0's call)
Q28 | answered in P1 step 6; D2-19; residue R7P-06 | general-purpose subagent, brief in P1, local RC build, zero issues valid
Q29 | answered in P1 step 8 | push leg on the emulator WebAPK via device-tester; L0 extends the step log
Q30 | answered in P1 step 8 | `trip-drive walk <dir> --user` on a copy under /tmp/claude-1000 (v0.1's form)
Q31 | answered in P1 step 5 | yes, BUILD §4.5's full form in the background
Q32 | answered in P2 Acceptance; D2-28 | read on the host over ssh in the interactive unit; no new route
Q33 | answered in P2 Preparation; D2-27 | its own driver unit before the interactive session
Q34 | answered in P3 | phone post times plus the sender's delivery log; owner pairs Wi-Fi adb in P2
Q35 | answered in P6 | yes, P6 writes the next DEPLOY revision (R7P-01's form)
Q36 | residue R7P-05 | no diagnostics field shows them; C25 takes the guess, P5 reads there
Q37 | answered in P6 | P6 runs it by hand (BUILD leg (4)); the direct push stays S7P-05's open question
Q38 | answered in P7 | ratchet merged on `chunk/s7-ratchet` with CI wait, then pages.yml; score is P1 step 4's
```

Counts: 36 answered in the plan, 2 residue (Q25, Q36), 0 not a defect.
