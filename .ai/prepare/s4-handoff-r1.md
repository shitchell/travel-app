# Stage 4 hand-off test, run 1

Stage 4 hand-off test, run 1. A fresh agent got only `.ai/plan-v0.1.md` and the `.ai/` slots (base 4693594) and listed every question it would ask before starting each item (BUILD §4.4; ai-infra
phase 4 step 9). Each question is a defect, fixed before run 2.

## The questions (verbatim)

Columns: id | item | question | where it looked | severity.

```text
Q1 | M1 | In the "a superseding run itself superseded" case, what exit code and printed line count as a pass? Every other case names one. | plan M1 Acceptance; BUILD §3.1 step 3 | minor
Q2 | M1 | Is the owner-label `gh issue edit` form new work in M1, or does `guard-git` already allow it? The Deliverable mixes it into the `repo:*` label work, and the acceptance only says "the label form's bite cases". | plan M1 Deliverable/Acceptance | minor
Q3 | M1 | Should the superseded-run rule be recorded as a new `build:` Decision, or left unrecorded? F-02 leaves this open, and a `cairn validate --coverage` result depends on it. | plan M1 Decisions; s4-flags-w3 F-02 | minor
Q4 | C0 | Who wires `pnpm test:e2e` to Playwright? testing-strategy §2 says `scripts/test-tier e2e` fails once `tests/e2e/` has files, and no item is named as fixing that. | testing-strategy §2; plan C0 Command | blocking
Q5 | C0 | On a blank page with no app and no service worker, what observable result shows `kill` ("cold SW start") and token injection "taking effect"? | plan C0 Acceptance | blocking
Q6 | C0 | Does C0 own `trip-drive`'s basic verbs (`tap`, `fill`, …)? F-08 says no item owns them, and C11, C14 and C15 need them. | plan C0 Residue; F-08 | blocking
Q7 | C0 | What shape does the demo dataset take before C1's schemas exist? Is `--seed N` and a multi-zone trip (testing-strategy §5) in C0's scope, or only "an upcoming trip" (plan)? And upcoming relative to what fixed date? | plan C0 Deliverable vs testing-strategy §5 "Demo data" | minor
Q8 | C1 | What command runs the CSP-strict browser test that the Ajv gate's bite depends on? | plan C1 Command (F-05) | blocking
Q9 | C1 | Must C1's `trip validate` gate already check dangling refs and CEL types, as the BUILD §6 gate row says, or only the C1 acceptance cases? | plan C1 Residue; F-06 | minor
Q10 | C1 | The restricted-dialect lint's "met when", "out of scope" and "cap" are all FLAG (stage 5). If stage 5 leaves them blank, what bar is the lint built to? | gates.md deferred table | minor
Q11 | C1 | Does C1 own DESIGN §21's "schema acceptance of the phase 3 shapes" (`provides`, `fit`, `strength`, …)? No item names it. | plan C1 Deliverable; DESIGN §21 phase 1 | minor
Q12 | C2 | What command runs the contract tests, and which tier/file pattern do they belong in? | plan C2 Command (F-05); testing-strategy §3 | minor
Q13 | C2 | The Deliverable says "refs", but spike 1's fixture list has no refs response to transcribe. What does the refs part of the mock cover, and from what evidence? | plan C2 Deliverable; BUILD §5.5 | minor
Q14 | C3 | What command shows the newer-schema refusal, and what counts as "with a message" (a JSON field, an exit code, text)? | plan C3 Command (F-05) | minor
Q15 | C4 | Only idempotence and layer order are named. Is there any acceptance for the `@`/`key@` operators and list identity, which are in the Deliverable and cite design:D71/D72/D144? | plan C4 Acceptance | minor
Q16 | C5 | Through which face and command do the time/CEL goldens run? The golden tier (BUILD §5.6) doesn't list them, and `trip now --at --tz` (testing-strategy §1) has no owning item. | plan C5 Command (F-05); testing-strategy §1 | blocking
Q17 | C7 | Is the machine-made marker the importer's device id (design:D120/D128, library wins) or an explicit `actor` kind (R-09's guess)? C9 must match whichever is picked. | plan C7 Residue; F-03 | blocking
Q18 | C7 | Is the "outbox never retires an op git lacks" property C7's or C11's, given the outbox is app-shell work? | plan C7 Command; testing-strategy §2 | minor
Q19 | C7 | DESIGN §21 asks for fold goldens and C7's Deliverable includes `state/clock.json`, but C7's acceptance covers neither. Are they required? | plan C7 Acceptance; DESIGN §21 Tests | minor
Q20 | C8 | Which commands must exist at C8's merge, what does "the CLI e2e suite" contain, and who owns `set`, `settings`, `apply-ops`, `fmt` and `pair --github`? | plan C8; F-04, F-10 | blocking
Q21 | C9 | Where is the deployment's adapter specified (input files, record mapping, output paths in travel-data)? DESIGN §21 "Data import" points to the deployment's DEPLOY doc, and the plan doesn't cite it. | plan C9 Deliverable | blocking
Q22 | C9 | What does "u/i round-trips" mean as a check (from which source to which form and back), and what command shows it? | plan C9 Acceptance/Command (F-05) | blocking
Q23 | C9 | BUILD §6 says travel-data has no node toolchain. What builds the pinned CLI locally there (which node/pnpm), and where does the R-12 absolute path in git config come from? | plan C9 Detail; BUILD §6 tail; R-12 | minor
Q24 | C10 | What race does the race test set up (which writers, which timing, which assertion besides fold-ran), and which section specifies it? | plan C10 Deliverable/Acceptance; BUILD §4.5 | blocking
Q25 | C10 | `apply-ops --dry-run` joins travel-data's `ci-checks` here, but no item owns `trip apply-ops` (F-10). Is it C10's to build? | plan C10 Deliverable; F-10 | blocking
Q26 | C10 | Is running `scripts/e2e/run` in the release form (R-10) part of C10's acceptance or not? BUILD's row says no, the residue says yes. | plan C10 Residue; F-09 | blocking
Q27 | C10, C11–C16 | For a chunk after C9 that changes the fold, the clock-skew constant or the bundle schema, which rule decides single-repo vs `repo:both`: BUILD "Two repos" or R-08? | plan "Merge rule"; F-01 | blocking
Q28 | C11 | Where does the app shell get the data repo's coordinates before C16's `config.json` exists? | plan C11; C16 Deliverable | blocking
Q29 | C11 | In the journeys and on the emulator, what serves the bundle and what receives the flush: the C2 mock, the sandbox repo, or something else? And how is the app served to the emulator for the WebAPK install? | plan C11 Acceptance/Device part | blocking
Q30 | C11 | Who creates `pnpm test:device`? It doesn't exist (F-07), and C11's device part is its first use. | plan C11 Command; F-07 | blocking
Q31 | C11 | In "flush on reconnect", how is the offline edit made, and how is Background Sync fired, if the basic `trip-drive` verbs and the CDP sync trigger are C12's? | plan C11; F-08 | blocking
Q32 | C12 | What makes up "the journey suite", and what observable check shows each new verb (gestures, notifications, fake camera) works, since the only acceptance is "runs against C11"? | plan C12 Acceptance | blocking
Q33 | C13 | Which collections must "any collection is browsable" cover, and what observation proves it? What does "`#/safe` works" assert? | plan C13 Acceptance | minor
Q34 | C13 | Settings layers and tokens have no acceptance criterion beyond the visual bite. Do `registerDefaults`, the plugin entry point and raw-JSON settings (F-10) belong to C13? | plan C13; F-10 | minor
Q35 | C14 | How does `pnpm test:e2e` run "op → fold → bundle": the core fold against the mock, or real CI? | plan C14 Acceptance | blocking
Q36 | C14 | Phase 1 has no Task text editing. How is "reword a Task's text" done in the journey (a data edit plus a rebuilt bundle?), and what shows the tick survived? | plan C14 Acceptance; DESIGN §21 | blocking
Q37 | C15 | The PAT payload prefix is left out of the plan because the vocabulary gate refuses it. Will the same gate refuse it in code, and must it be added to `genericness.d/vocabulary.txt`? | plan C15; operating-rules "write text into travel-app" | blocking
Q38 | C15 | Who builds `trip pair --github`, and how does a QR video fixture carrying a PAT get past the secrets gate? | plan C15; F-04; gates.md secrets | blocking
Q39 | C15 | What is the acceptance criterion for the diagnostics page (persist state, unsynced ops, last sync, token expiry, dropped messages)? Only pairing is tested. | plan C15 Acceptance | blocking
Q40 | C16 | What is the per-config build command, and what are the repository-variable names that `config.json` reads, given the owner sets them later from commands the pre-tag unit prints? | plan C16 Command (F-05); BUILD §8 stage 6 | blocking
Q41 | C16 | Are R-04's four bite cases acceptance, or is BUILD's single case enough? | plan C16 Residue; F-09; R-04/R-12 | blocking
Q42 | C16 | How is the rewritten `pages.yml` verified before Pages is enabled? And is DESIGN §21's empty-config "boot test" in C16's scope? | plan C16 Deliverable; DESIGN §21 Hosting | minor
Q43 | Plan End condition | Which item or command shows "the ops reach travel-data; CI folds them, and the bundle updates" through the seam against real GitHub? No item's acceptance runs the app against the real data repo. | plan "End condition" | blocking
Q44 | every chunk | Who creates each chunk's GitHub issue and labels, and is `<n>` in `chunk/<n>-<slug>` the issue number or the C-number? | plan header; BUILD §4.1 | minor
Q45 | residue.md / R-08 | R-08's anchor calls the pin rule "DESIGN-v23's", but the rule is in BUILD §8 "Two repos". Which document should be read? | residue/stage3.md R-08 | minor
```

Total: 45 questions, 28 blocking.

## Run-1 disposition

Kinds: **source** (the sources answer it; transcribed with a citation) · **plan** (a plan-ownership
gap: the work is assigned to the earliest item that first needs it, recorded in the plan's
"Deviations from BUILD §8") · **residue** (a real design gap: recorded in `.ai/residue/stage4.md`,
cited from the item) · **L0** (L0's decision, applied; L0's (Claude's) reasoning in
`s4-flags.md`). Where a question has a second part of another kind, the row says so; the count
uses the first kind.

Counts: source 13 · plan 20 · residue 8 · L0 4 (45).

| Q   | Kind    | Where answered                                                                                | Source cited                                                                                     |
| --- | ------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Q1  | source  | plan M1 Acceptance                                                                            | BUILD §3.1 step 3 ("repeating if it too is superseded … exits on its result")                    |
| Q2  | source  | plan M1 Deliverable, Acceptance                                                               | BUILD §7.2 `guard-git` row; `tests/hooks/guard-git.bats` (owner-label cases exist)               |
| Q3  | source  | plan M1 Decisions; S4-F04 closed                                                              | BUILD §3.1, §6 (`cairn validate --coverage` row), §7.1 commit-msg row, §8 (cairn-sdd step 6)     |
| Q4  | plan    | plan C0 Command; Deviations D-02; testing-strategy §2                                         | `scripts/test-tier`; BUILD §5.6 browser e2e row                                                  |
| Q5  | residue | `.ai/residue/stage4.md` R4-01; plan C0 Residue                                                | BUILD §5.3 (`kill`), §4.5 (token through the bridge)                                             |
| Q6  | plan    | plan C12 Deliverable; C0 Residue; Deviations D-03                                             | BUILD §5.3 verb list; §8 C12 row ("`trip-drive` completed")                                      |
| Q7  | residue | R4-02; plan C0 Deliverable (seed and multi-zone: plan, D-04)                                  | BUILD-v2 §5.5 (via testing-strategy §5); DESIGN §21 phase 1; `design:D194`                       |
| Q8  | plan    | plan C1 Command; Deviations D-05                                                              | BUILD §6 deferred table (Ajv row); §5.6 browser e2e row                                          |
| Q9  | plan    | plan C1, C3, C5, C6 Acceptance notes; Deviations D-06; S4-F08 closed                          | BUILD §6 deferred table (`trip validate` row; "none built before its subject exists")            |
| Q10 | source  | plan C1 Acceptance note                                                                       | BUILD §8 Stage 5 ("fill the deferred table"); Stage-5 note; DESIGN §10.1; BUILD §6 bite fixtures |
| Q11 | plan    | plan C1 Deliverable; Deviations D-07                                                          | DESIGN §21 phase 1 `core` list                                                                   |
| Q12 | plan    | plan C2 Command; Deviations D-08; testing-strategy §2                                         | `package.json` (`test` runs vitest's `unit` project); BUILD §5.6 unit row                        |
| Q13 | residue | R4-03; plan C2 Residue                                                                        | BUILD §8 C2 row; §5.5; spike 1 §2–§3                                                             |
| Q14 | plan    | plan C3 Command; Deviations D-09                                                              | BUILD-v2 §5.1 (assert on face output, never log text, via testing-strategy §1)                   |
| Q15 | source  | plan C4 Acceptance note                                                                       | BUILD §4.2 test-first; testing-strategy §3                                                       |
| Q16 | plan    | plan C5 Command; plan C8; Deviations D-10, D-12                                               | `scripts/test-tier` golden pattern; BUILD §5.6 golden row; BUILD-v2 §5.1 (`trip now`)            |
| Q17 | L0      | plan C7, C9 Decisions/Residue; S4-F05 closed; remaining part R4-04                            | `design:D120`, `design:D128`, `design:D194`; DESIGN §13.1, §13.3; BUILD header                   |
| Q18 | source  | plan C7 Command note                                                                          | BUILD §8 C7 row ("retirement properties"); §5.6 property list; DESIGN §13.1                      |
| Q19 | plan    | plan C7 Acceptance; Deviations D-11                                                           | DESIGN §21 phase 1 Tests ("golden tests for `resolve --explain` and fold"); §13.2                |
| Q20 | plan    | plan C8; Deviations D-12; S4-F06 closed                                                       | BUILD §8 C8 row and Dependencies; DESIGN §21 phase 1 CLI list; §13.2                             |
| Q21 | source  | plan C9 Deliverable                                                                           | travel-data DEPLOY v12 "Data import (phase 1, this deployment's importer)"                       |
| Q22 | residue | R4-05; plan C9 Command, Residue                                                               | BUILD §8 C9 row; DEPLOY v12 "Data import" (u/i row); stage3 R-09 detection                       |
| Q23 | source  | plan C9 Detail; second part residue R4-06                                                     | BUILD §6 tail; `package.json` (`packageManager`, `engines`); BUILD §7.2 (`git config` writes)    |
| Q24 | source  | plan C10 Acceptance                                                                           | BUILD §4.5 ("exactly as spike 1 ran its loop"); spike 1 §4; DESIGN §11.4 "Push races"            |
| Q25 | plan    | plan C8, C10; Deviations D-12                                                                 | DESIGN §11.4 CI step 1, "CI robustness"; §13.2                                                   |
| Q26 | plan    | plan C10 Acceptance; Deviations D-13; S4-F11 closed                                           | stage3 R-10 "Therefore"; BUILD §4.5                                                              |
| Q27 | L0      | plan header "Merge rule"; S4-F01 closed                                                       | BUILD §8 "Two repos"; CLAUDE.md ("BUILD wins"); stage3 R-08                                      |
| Q28 | residue | R4-07; plan C11 Residue                                                                       | DESIGN §10.1 (empty config; runtime precedence); BUILD §4.5                                      |
| Q29 | residue | R4-08; plan C11 Residue (app served on `localhost` through `adb reverse`: source, BUILD §5.4) | BUILD §5.4 first device note; §5.5; spike 3                                                      |
| Q30 | plan    | plan C11 Command; Deviations D-14; S4-F09 closed                                              | BUILD §5.6 device row; §5.4.1 D1                                                                 |
| Q31 | residue | R4-10; plan C11 (sync trigger: plan, D-14)                                                    | BUILD §5.3 ("fired through CDP"); §5.4 first note (C11's)                                        |
| Q32 | plan    | plan C12 Acceptance; Deviations D-15                                                          | BUILD §5.3 (each verb's assertion route); §8 C11 row (the journeys)                              |
| Q33 | source  | plan C13 Acceptance                                                                           | DESIGN §15.2 Robustness; §21 phase 1; BUILD-v2 §5.2 (face B reads)                               |
| Q34 | plan    | plan C13 Deliverable, Acceptance; Deviations D-16; S4-F12 (in part)                           | DESIGN §10.1 plugins; §21 phase 1 UI foundations; BUILD-v2 §5.2                                  |
| Q35 | residue | R4-09; plan C14 Residue                                                                       | DESIGN §10 combining rule; BUILD §4.5, §5.4 ("CI touches no device")                             |
| Q36 | source  | plan C14 Acceptance (the serving route: R4-09)                                                | DESIGN §13.1 typed tick targets; §13.2 direct edits; `design:D125`, `design:D210`                |
| Q37 | source  | plan C15 Deliverable; `genericness.d/vocabulary.txt`                                          | `scripts/gates/genericness.mjs` (letter runs); DESIGN §11.4 payload                              |
| Q38 | plan    | plan C15 Deliverable; Deviations D-17; fixture part residue R4-11                             | DESIGN §11.4 "PAT handoff"; §21 phase 1 CLI list; BUILD §6 secrets row                           |
| Q39 | plan    | plan C15 Acceptance; Deviations D-17; dropped messages residue R4-12                          | DESIGN §21 diagnostics; §10 outbox durability; §11.4; §13.1                                      |
| Q40 | source  | plan C16 Deliverable (variable names); build command interface residue R4-13                  | DESIGN §10.1 "Built from pipeline variables"; DEPLOY v12 "`config.json` values"                  |
| Q41 | plan    | plan C16 Acceptance; Deviations D-18; S4-F11 closed                                           | stage3 R-04, R-12 "Therefore"; BUILD §6 deferred table                                           |
| Q42 | plan    | plan C16 Acceptance; Deviations D-18                                                          | BUILD §8 stage 6 step 2.1; DESIGN §10.1 "Enforced"; §21 Hosting                                  |
| Q43 | L0      | plan "End condition"                                                                          | BUILD §5.4 "pre-tag device run" (v0.1's E7); §4.5; §8 Stage 6; stage3 R-06                       |
| Q44 | plan    | plan header "Chunk issues"; Deviations D-19                                                   | BUILD §4.1; §7.2 (`gh issue create`); `.claude/agents/chunk-supervisor.md`                       |
| Q45 | L0      | `.ai/residue/stage3.md` R-08 Anchor; plan header                                              | BUILD §8 "Two repos"                                                                             |
