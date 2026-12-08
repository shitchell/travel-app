# Stage 4 transcription flags

Flags raised while filling the `.ai/` slots and writing `.ai/plan-v0.1.md` from BUILD v51, DESIGN
v23, GLOSSARY, the `.gvp/` library and `.ai/residue/`, under the instruction (phase 4 step 2):
"Transcribe, do not re-derive. Where content already exists, carry it over faithfully and cite the
section. Where you find yourself inventing, stop and flag it — that means the source is missing
something."

Each flag: **where** (slot or plan section) · **shortfall** (how the source fell short) · **did**
(what was done instead) · **material** (`yes` = a design defect stage 3 must fix; `no` = fixable in
the next BUILD revision, in stage 5, or met on an item's first run, per G-PI/3's cap). **State**:
`closed` (answered; where) or `routed` (to a named entry in `.ai/residue/stage4.md`, with its guess
and detection story). **No flag is left bare "open"**: ai-infra phase 4's exit gate reads "each flag
is closed or routed to phase 3" (`phases/04-prepare.md` "Exit gate"), and a flag routed to a residue
id meets it, since that entry carries it to stage 3's next pass with a guess and a detection story
(lens finding SC-01, L0's (Claude's) reasoning).

Count: 41 raised by three workers, 2 merged as duplicates, so 39 here, plus one from hand-off run 2
(S4-F40), so 40; **4 material** (S4-F01–F03 closed by L0's decisions; S4-F40 routed to R4-25). After
run 1 (`.ai/prepare/s4-handoff-r1.md`) 14 were closed. After run 2 (`.ai/prepare/s4-handoff-r2.md`)
and the lens review (`.ai/prepare/s4-lens-review.md`): **every flag is closed or routed**, 28 closed
and 12 routed (S4-F12 → R4-31; F13, F19, F21, F27, F28, F39 → R4-33; F20 → R4-35; F24 → R4-15;
F32, F37 → R4-34; F40 → R4-25). "L0's (Claude's) reasoning" marks a decision L0 made itself, not
the owner's.

This file is the consolidated list. The per-worker files keep each flag's full text, and the slots
and the plan cite flags by their per-worker numbers:

| Per-worker file  | Covers                                                                                                                                    | Its numbers map to                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `s4-flags-w3.md` | `plan-v0.1.md`                                                                                                                            | F-01→S4-F01, F-02→F04, F-03→F05, F-04→F06, F-05→F07, F-06→F08, F-07→F09, F-08→F10, F-09→F11, F-10→F12, F-11→F13, F-12→F14                               |
| `s4-flags-w2.md` | `testing-strategy.md`, `gates.md`, `routing.md`, `implementer-brief.md`                                                                   | F-01→S4-F15, F-02→F09, F-03→F16, F-04→F17, F-05→F18, F-06→F19, F-07→F20, F-08→F21, F-09→F22, F-10→F02, F-11→F26, F-12→F23, F-13→F24, F-14→F03, F-15→F25 |
| `s4-flags-w1.md` | `charter.md`, `glossary.md`, `decisions.md`, `residue.md` (removed, lens finding P3), `LESSONS.md`, `guardrails.md`, `operating-rules.md` | 1→S4-F27, 2→F13, 3→F28, 4→F29, 5→F30, 6→F31, 7→F32, 8→F33, 9→F34, 10→F35, 11→F36, 12→F37, 13→F38, 14→F39                                                |

## Material (route to stage 3)

### S4-F01 · Pin rule: BUILD §8 "Two repos" against residue R-08 · material: yes · closed

- Where: `plan-v0.1.md` header "Merge rule for two-repo chunks"; any item after C9 touching the
  fold, the clock-skew constant or the bundle schema.
- Shortfall (contradiction): BUILD §8 "Two repos" says a travel-app chunk that changes schemas, the
  fold, `trip build` or `trip validate` stays single-repo until the data side needs the newer CLI.
  `.ai/residue/stage3.md` R-08's guess says any change to the fold, the clock-skew constant or the
  bundle schema counts as "the data needs a newer CLI", so the chunk is two-repo and bumps the pin.
  Both are stage-3 outputs; an L1 touching the fold gets two rules, and R-08's cost (app and data
  CI folding differently, seen only at the release e2e run) is not small.
- Did: transcribed BUILD's rule (BUILD wins); noted R-08 against it in the plan header.
- **Closed** (hand-off Q27, Q45), L0's (Claude's) reasoning: BUILD §8 "Two repos" is the rule,
  since CLAUDE.md says that when BUILD and another document disagree, BUILD wins. R-08 stays open in
  `.ai/residue/stage3.md` as the known risk with its detection story (late: the release e2e run and
  the pre-tag phone run); its Anchor was corrected to name BUILD-v51 §8 "Two repos" instead of
  "DESIGN-v23's pin rule". Where: `plan-v0.1.md` header "Merge rule for two-repo chunks" ("This
  rule decides"); `.ai/residue/stage3.md` R-08 Anchor.

### S4-F02 · A skipped device part at chunk merge has no stated bar · material: yes · closed

- Where: `testing-strategy.md` §2 device row; plan C11 device part.
- Shortfall (missing): C11's device part runs at merge step 2 (BUILD §6), and the device tier is
  "skipped, never passed" when no device is up or on `device-busy` (BUILD §5.4, §5.6). BUILD doesn't
  say whether a skipped device part blocks the chunk's merge or lets it through to the pre-tag
  suite. G-PI/1 requires a bar per tier.
- Did: stated the tag-level bar (BUILD §8 Stage 6 step 1); left the chunk-level bar open.
- **Closed**, L0's (Claude's) reasoning: BUILD §3's "One merger" row has L0 run "the chunk's
  acceptance command (and its emulator suite, if it has one)" before every merge (and BUILD §6 merge
  step 2; §4.2 "Gates"), so a chunk whose device part didn't run can't merge: a skipped device part
  (`device-busy`, no device) leaves the chunk not ready, and L0 retries later. Where:
  `testing-strategy.md` §2 "Chunk-level device bar" and the device row's bar; `plan-v0.1.md` header
  "Every item's gates" and C11.

### S4-F03 · C9's tier against "tools go up a tier" · material: yes · closed

- Where: `routing.md` data-repo row; plan C9.
- Shortfall (contradiction): BUILD §4.2 says "tools go up a tier. The CLI … tier 2 at minimum".
  C9 adds `trip import <adapter>` to the CLI and creates `trip-app.sha` and the pinned-CLI build
  that every later travel-data check depends on, yet BUILD §8's table lists C9 at tier 1.
- Did: kept tier 1 as the table says (no re-scoping in stage 4).
- **Closed**, L0's (Claude's) reasoning: C9 becomes tier 2 by BUILD §4.2's own rule ("Tools go up
  a tier", "the CLI … tier 2 at minimum"), since C9 adds a CLI command and the pin every later data
  check runs on. Recorded as a deviation from BUILD §8's table. Where: `plan-v0.1.md` C9 Tier and
  "Deviations from BUILD §8" D-01; `routing.md` data-repo row.

## Not material

### Plan (`plan-v0.1.md`)

- **S4-F04 · M1 implements no recorded Decision.** Where: M1 Decisions. Shortfall: `build:D1`–`D8`
  hold neither `wait-ci`'s superseded-run rule nor the `repo:*` label move; BUILD §3.1, §7.2 carry
  them as text. Did: listed the nearest (`build:D1`, `build:D4`) marked "nearest". Open: whether to
  record a Decision (BUILD §8's override: `.gvp/` plus a residue entry). · **closed** (Q3, from
  the sources): M1 leaves both unrecorded; they are stage-3 BUILD text, a chunk records only its own
  new choices, and `cairn validate --coverage` checks Decisions with no refs, so it can't depend on
  this. Where: `plan-v0.1.md` M1 Decisions.
- **S4-F05 · Residue R-09 against `design:D120`/`design:D128`.** Where: C7, C9. Shortfall: R-09
  guesses an explicit `actor` marker; the library already says an importer writes under its own
  device id, but not how the fold knows a device id is an importer's. Did: cited both. Open: C7
  follows D120 or records a Decision change. · **closed** (Q17), L0's (Claude's) reasoning: the
  library is the authority on design decisions (BUILD header; CLAUDE.md), so the marker is the
  importer's device id, as `design:D120`/`design:D128` say; R-09's `actor` kind is rejected for that
  reason. How the fold learns which device ids are importers' is residue `.ai/residue/stage4.md`
  R4-04. Where: `plan-v0.1.md` C7 Residue, C9 Residue.
- **S4-F06 · C8's boundary; no owner for `trip pair --github`.** Where: C8, C15. Shortfall: "C8
  grows with each core chunk" names no predecessor or command set at C8's merge; `trip import` (C9)
  and `trip build` (C10) come after "CLI completed"; DESIGN §21 phase 1 lists `pair --github`
  (`design:D109`) and no row owns it, though C15's journey needs a PAT QR. Did: no edge drawn,
  no owner assigned. · **closed** (Q20, Q25, Q38; plan assignment): C8's command set named, edges
  C7→C8→C9; `trip pair --github` is C15's, `trip settings` C13's. Where: `plan-v0.1.md` C8, C15,
  "Deviations from BUILD §8" D-12, D-17.
- **S4-F07 · Acceptance commands not named.** Where: C1 (CSP-strict test), C2 (contract tests), C3
  (newer-schema refusal), C5 (time/CEL goldens), C9 ("u/i round-trips"), C16 (per-config build).
  Shortfall: outcome observable, command unnamed. Did: "not named in source", nearest BUILD §5.6
  tier command pointed at; each L1 names it in `acceptance.command` (BUILD §4.3). · **closed**
  (Q8, Q12, Q14, Q16; plan assignment): C1 `pnpm test:e2e`, C2 `pnpm test`, C3 `trip resolve
<newer-schema fixture> --json`, C5 `pnpm test:golden` (D-05, D-08, D-09, D-10); C9's round-trip
  command and C16's build interface are residue R4-05 and R4-13 (the behaviour, not only the name,
  is unstated). Where: each item's Command line.
- **S4-F08 · C1's deferred gate text needs C3 and C5.** Where: C1; `gates.md` deferred table.
  Shortfall: BUILD §6's `trip validate` gate (trigger C1) lists dangling refs (needs C3's loader)
  and CEL types (needs C5). C1's own acceptance doesn't need them. Did: recorded those checks as
  growing with C3/C5/C6. · **closed** (Q9; plan assignment): C3 adds refs, C5 CEL types, C6 the
  `repeat` checks, each with a bite case. Where: `plan-v0.1.md` C1, C3, C5, C6; D-06.
- **S4-F09 · `pnpm test:device`, `pnpm test:mutate` and the e2e runner are owned by no item.**
  Where: C11; stage-6 pre-tag unit; `testing-strategy.md` §2. Shortfall: BUILD §5.6 names them; none
  exists in `package.json`, `scripts/test-tier e2e` isn't wired, and no BUILD §8 row creates them
  (nor the mutation tool, nor how `test:device` calls `scripts/avd-run`). (Raised by two workers;
  merged.) Did: named the commands as BUILD does, marked not yet wired. · **closed** (Q4, Q30;
  plan assignment): C0 wires `pnpm test:e2e` (D-02); C11 creates `pnpm test:device` through
  `scripts/avd-run` (D-14); `pnpm test:mutate` is stage 5's (the mutation floor is a deferred gate,
  and `stage/5-gates` carries "all of its wiring", BUILD §6). Where: `plan-v0.1.md` C0, C11,
  "Dependency check"; `testing-strategy.md` §2.
- **S4-F10 · `trip-drive`'s basic verbs have no owner; edges to C12 unnamed.** Where: C0, C11, C14,
  C15. Shortfall: BUILD §5.3 lists `tap`, `fill`, `tab`, `back`, `scroll-to`; C0's row gives only
  `screen` and the world verbs, C12 is "completed". If the basic verbs are C12's, C11's "flush on
  reconnect" journey needs a later item (unless driven through the bridge). C14's and C15's
  journeys use C12's verbs and fake camera, but the Dependencies paragraph names neither C14→C12
  nor C15→C12. Did: kept BUILD's order and edges. Candidate for the hand-off test. · **closed**
  (Q6, Q31, Q32; plan assignment): the basic verbs are C12's; edges C12→C13, C12→C14, C12→C15
  named (D-03); C11's offline edit goes through the bridge (residue R4-10) and C11 builds the CDP
  sync trigger (D-14). Where: `plan-v0.1.md` C11, C12, C13, C14, C15, "Dependency graph".
- **S4-F11 · Residue widens acceptance beyond BUILD's rows.** Where: C10 (R-10), C16 (R-04, R-12).
  Shortfall: R-10 adds `scripts/e2e/run` in release form to C10's acceptance; R-04/R-12 ask four
  bite cases for C16 where BUILD names one. Did: transcribed BUILD's acceptance; cited the residue
  under each item. · **closed** (Q26, Q41; plan assignment from the residue's own "Therefore"
  lines): C10's acceptance adds one release-form run (D-13); C16's adds R-04's four bite cases
  (D-18). Where: `plan-v0.1.md` C10, C16.
- **S4-F12 · DESIGN §21 phase-1 scope no item owns.** Where: plan "Dependency check" §3.
  Shortfall: `registerDefaults` and the plugin entry point (`design:D97`), raw-JSON settings, a
  fake `Transport` (cf. `design:D190`), and CLI `set`, `settings`, `apply-ops`, `fmt` by name. None
  is in the stage-6 exit. Did: listed, assigned none. · Assigned after run 1: `registerDefaults`,
  the plugin entry point and raw-JSON settings → C13 (D-16); `set`, `apply-ops`, `fmt` → C8 and
  `settings` → C13 (D-12); phase-3 shapes → C1 (D-07) (Q11, Q20, Q34). · **routed** (lens finding
  SC-01): the one item left, a fake `Transport`, which no v0.1 item uses (the transport is phase 2),
  is `.ai/residue/stage4.md` **R4-31**, triggered by the first item that needs a transport. Where:
  `plan-v0.1.md` "Dependency check" §3.
- **S4-F13 · Stage-3 residue range stale in BUILD and DESIGN.** Where: plan residue fields; the
  residue index (then `residue.md`, now `decisions.md` "Residue"). Shortfall: BUILD's status line,
  BUILD §61 and DESIGN §22 give R-01..R-06; `stage3.md` holds R-01..R-12 (round 3 "not yet cited from
  DESIGN or BUILD"; R-11, R-12 lack the Anchor line). (Raised by two workers; merged.) Did: cited the
  residue file directly. · **routed**: R4-33 (stage 3's next pass corrects the design text).
- **S4-F14 · Words the genericness gate refuses.** Where: plan C15, M1, C9, C2, C4; several slots.
  Shortfall: none in the design; `scripts/gates/genericness.d/vocabulary.txt` lacks some generic
  words (the mock library's acronym, the noun form of "idempotent", the PAT payload prefix, the
  cairn subagent-driven skill's id, a browser install-prompt event name, the mutation tool's name,
  the to-be-decided abbreviation, the word for a change log). Owner-specific text (the GitHub
  owner, the owner label's literal name, the deployment's adapter name, a city in BUILD §5.3's
  explorer goals) was generalized as intended. Did: reworded or pointed at BUILD. Open: add the
  generic words to the vocabulary if wanted. · **closed** (Q37): added to
  `scripts/gates/genericness.d/vocabulary.txt` under a stage-4 heading: the payload prefix's letters
  (the gate splits letter runs at digits, `genericness.mjs`, so it would refuse it in code too), the
  mock library's acronym, the noun form of "idempotent", the mutation tool, the install-prompt
  event, the cairn skill id's suffix, the to-be-decided abbreviation, "changelog", and a Playwright
  API word. C15 now carries the prefix verbatim. Owner-specific text stays generalized.

### Testing, gates, routing, brief

- **S4-F15 · No face or tier for the machinery bats suites.** Where: `testing-strategy.md` §1, §2.
  Shortfall: BUILD §5 doesn't cover the stubbed-`gh`/`adb`/`claude` bats seam that stage 0 and M1
  are tested by. Did: transcribed it from BUILD §5.4.1, §6.1 "Test seam", §7.1, §8 stage 0, labelled
  as outside §5. · **closed** (answered from those sources): `testing-strategy.md` §1 "Machinery
  seam" and §2's machinery (bats) row.
- **S4-F16 · No command for a single test file or case.** Where: `testing-strategy.md` §2. Did:
  left unnamed. · **closed**: `testing-strategy.md` §2 "One test file": `scripts/test-bats <file>`
  (plan M1 Command) and `pnpm exec vitest run --project <unit|golden|cli> <file>` (the command
  `package.json` and `scripts/test-tier` run).
- **S4-F17 · DESIGN §21's test list vs BUILD §5.5/§5.6.** Where: `testing-strategy.md` §5. Shortfall:
  DESIGN lists a fake `Source` and `Transport` and fold goldens; BUILD lists neither fake and covers
  fold by properties only. Did: added the fakes citing DESIGN; kept BUILD's golden list. ·
  **closed** (Q19; plan assignment): fold goldens are C7's (D-11); the fake `Source` is C2's mock;
  the fake `Transport` is carried by S4-F12 (routed to R4-31).
- **S4-F18 · Not-tested list is BUILD-v2's.** Where: `testing-strategy.md` §6. Shortfall: it covers
  public lookups by fixtures plus a release smoke test; v0.1 has no outside lookups and no stage-6
  smoke step. Did: carried with a note. · **closed**: `testing-strategy.md` §6's row says v0.1 has
  no outside lookups, so the row covers nothing in v0.1 (BUILD-v2 §5.6, as carried).
- **S4-F19 · BUILD §5.1, §5.2, §5.5, §5.6 say "as in v2".** Where: all of `testing-strategy.md`
  citing BUILD-v2. Shortfall: facts carried from a revision 49 versions old (e.g. `pnpm test:int`,
  nightly runs, "every PR" already superseded). Did: carried v2 only where v51 is silent, cited as
  BUILD-v2. Recommend BUILD §5 point at `testing-strategy.md` or restate them. · **routed**: R4-33.
- **S4-F20 · The routing question isn't verbatim in the agent file.** Where: `routing.md`;
  `.claude/agents/chunk-supervisor.md`. Shortfall: BUILD §4.2 says L1 asks ai-infra's routing
  question verbatim; the agent file paraphrases it; BUILD v51 no longer quotes it. Did: `routing.md`
  quotes ai-infra `phases/06-build.md` step 1. · **routed** (lens finding P6): L0's fix replaces the
  agent file's sentence with the verbatim question quoted from `routing.md`; stage 4's worker was
  denied that edit by the permission system, so it waits for L1 or L0: R4-35.
- **S4-F21 · Calendar-provider access stale in BUILD §5.4.** Shortfall: still "unverified until
  spike 2"; spike 2 found it readable (`.ai/spikes/2-time-cel-ics.md` §8). Did: stated the spike
  result, cited both. · **routed**: R4-33.
- **S4-F22 · `trip-validate` gate text differs.** Where: `gates.md`. Shortfall:
  `.ai/gates-active.json` and `ci-checks` (`trip validate` with no target) vs BUILD §6 (trigger C1;
  exit 0 on the demo and fixtures). Did: transcribed BUILD. · **closed** (hand-off run 2, Q3): stage
  5 lands "all of its wiring" (BUILD §6 "Pre-authorized wiring"), so it aligns the command with
  BUILD's row; `gates.md` "Deferred gates" says so.
- **S4-F23 · Deferred gates lack four-field bounds.** Where: `gates.md` deferred table. Shortfall:
  BUILD v51 §6 gives gate, trigger and bite fixture only; BUILD-v2 gave some fields, two since
  overridden. Did: carried v2's marked "not restated in v51", flagged the rest for stage 5. ·
  **closed**: stage 5 fills them ("fill the deferred table", BUILD §8 Stage 5; G-PI/1 needs a bar per
  gate), before any trigger chunk but C0 and M1 starts (`plan-v0.1.md` "Stage-5 note"; C1 "The
  lint's bar").
- **S4-F24 · Each deferred gate needs a `gates-active.json` entry.** Where: `gates.md` "Activation".
  Did: noted for stage 5. · **routed**: the entries are stage 5's wiring (BUILD §6); their names are
  R4-15.
- **S4-F25 · No routing rule for machinery or some work types.** Where: `routing.md`. Shortfall:
  when a script counts as a tool is unstated; no tier for a reland's fix (BUILD §3.1), a
  mutation-score chunk (BUILD §5.6), or the GVP-maintenance unit. Did: split machinery rows by
  BUILD's examples; told agents to ask the question and report the missing type. · **closed**:
  `routing.md` "Anything not in this table" (ask the routing question, record it, note the missing
  type in `deviationsFromPlan` so the table grows; BUILD §4.3) is the rule for those types.
- **S4-F26 · Brief named slots that didn't exist yet.** Where: `implementer-brief.md`. Did: L1
  checked all named slots exist before commit. · closed

### Charter, glossary, decisions, residue, lessons, operating rules

- **S4-F27 · travel-app's exported `docs/DESIGN.md`, `docs/GLOSSARY.md` are stale** (v21 export;
  BUILD §8 stage 0 step 3 says regenerate on each DESIGN revision). Did: `glossary.md` names
  travel-data's GLOSSARY as canonical. Open: run `scripts/export-docs`. · **routed**: R4-33 (the
  export runs with the next DESIGN revision, BUILD §8 stage 0 step 3).
- **S4-F28 · `gvp-stage1.md` lists items DESIGN §22 settled in v22** (`design:D63`; the zone for a
  recurring Task with a place). Did: noted in the residue index (now `decisions.md` "Residue"). ·
  **routed**: R4-33 (the GVP-maintenance unit updates `gvp-stage1.md`).
- **S4-F29 · Commit form reads differently in BUILD §7.2 (`git commit -o <paths>`) and CLAUDE.md
  (`git add --` then `commit -F`).** The guard accepts both. Did: `operating-rules.md` gives both,
  cited. · **closed**: answered in `operating-rules.md` "I need to commit" (both forms, each cited;
  the guard allows both, BUILD §7.2).
- **S4-F30 · Rules with nothing to catch a violation (F-10).** Where: `operating-rules.md` "Caught
  by: none named" lines (stale-read rewrites, git by full path, a chunk editing DESIGN, invented
  rationale, agent device on a real account, and others). Did: marked "none named". · **closed**
  (lens finding P5): `git add -A` **is** caught: `guard-git` allows `git add` only as `git add --
<explicit file paths>` (`.claude/hooks/lib/guard-git.mjs`, the `add` case), now cited in
  `operating-rules.md` "I need to commit"; only staging others' files by explicit path stays
  uncaught there. Each remaining "none named" line states in place that the rule rests on the agent
  alone and is a candidate for a check (the file's "Caught by" convention), which is the answer
  F-10 asks for at this stage.
- **S4-F31 · No `inbox/` location** for homeless artifacts. Did: "report it to L0 until one is
  named". · **closed**: answered in `operating-rules.md` "I made something and do not know where it
  goes" (report it to L0; a recurring one means a home is missing, ai-infra template).
- **S4-F32 · No home for a `.gvp/` Decision's observed outcome** (ai-infra `process-log-entry.md`).
  Did: stated as not covered. · **routed**: R4-34.
- **S4-F33 · Words used in more than one sense** (Unit, Tier, Phase, Owner, Check, Token, Layer,
  Bundle, Seam, Mode, Calendar, Catalog). Did: each sense listed in `glossary.md` with citations. ·
  **closed**: answered in `glossary.md` "Words used in more than one sense".
- **S4-F34 · Terms missing from GLOSSARY** (place chain, boundary day, transfer Event — DESIGN §5.5,
  BUILD §8 C5; the PAT QR payload — DESIGN §11.4). Did: listed with DESIGN citations as "not in
  GLOSSARY". · **closed** for the slots: `glossary.md` gives each with its DESIGN citation; adding
  them to the canonical GLOSSARY is stage 3's, carried by R4-33.
- **S4-F35 · BUILD's bare GVP IDs are ambiguous.** BUILD mixes bare `P15`, `H5` with prefixed forms;
  in this repo `P15` resolves to a different element (`travel-app:P15`). Did: slots say bare IDs are
  upstream (DESIGN "Marking", Appendix D) and to prefix project IDs. · **closed**: answered in
  `decisions.md`, `charter.md` "Which ID is which" and `glossary.md`.
- **S4-F36 · ai-infra disagrees with itself on where lessons go** (bootstrap.md, 07-reflect.md,
  review-telemetry.md). Did: followed BUILD §11 item 6 and 07-reflect. · **closed**: `LESSONS.md`
  follows BUILD §11 item 6 and ai-infra `phases/07-reflect.md` step 3 (BUILD wins), now its only
  citation for routing (lens findings SC-03, P7).
- **S4-F37 · Lesson-shaped findings in BUILD §59 not recorded as lessons** (an environment API key
  overriding the login in headless runs; cairn missing from CI; serial bats at 3171 s). Did: list
  left empty; L0's call. · **routed**: R4-34.
- **S4-F38 · No agent or workflow names the slots yet (F-06).** `chunk-supervisor.md` says the slot
  bundle is "assembled by script once it exists". Did: nothing (outside stage 4 transcription). ·
  **closed** (lens finding P1): `implementer-brief.md` names the fixed worker bundle as exactly
  `.ai/implementer-brief.md`, `.ai/guardrails.md` and `.ai/testing-strategy.md` (the three paths
  ai-infra phase 4's exit gate names), and every other slot with the trigger to consult it;
  `chunk-supervisor.md` "Workers" has the L1 prepend that bundle, byte-identical per worker type.
- **S4-F39 · GLOSSARY "Calendar export" predates the opt-in feed** (DESIGN v21 header; `design:D206`,
  `design:D139`). Did: the gist omits feeds. · **routed**: R4-33.

## Added by hand-off run 2

- **S4-F40 · BUILD §4.5 vs §8 stage 2 on the race test's `workflow_dispatch`** · **material: yes**
  (a design defect for stage 3's next pass). Where: `plan-v0.1.md` C10 Acceptance. Shortfall
  (contradiction): BUILD §4.5 has the fold "also exercised through an explicit `workflow_dispatch`";
  BUILD §8 stage 2 says "a `workflow_dispatch` on a non-default branch would not be registered" (and
  §54's v44 row), and C10's run is on `spike/10-c10-race`. Did: no BUILD edit; C10 asserts the
  in-job fold and drops the dispatch leg from its sandbox run. · **routed**: R4-25 (run 2, Q22).
