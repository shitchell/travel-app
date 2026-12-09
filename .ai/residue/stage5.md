# Stage 5 residue: the gate roster and G-PI/4

Stage 5 (`chunk/s5-gates`, 2026-12-08). Two parts: the G-PI/4 reconstruction loop's record and
the gaps it queued for an interactive unit, then the open items the roster leaves. Each item: what
an implementer must guess, what a wrong guess costs, and how it is detected (ai-infra
`reference/bounding.md` "Record the residue").

## G-PI/4: the reconstruction loop (ai-infra `reference/gvp-reconstruction.md`)

Reader A was a fresh agent told to Read only travel-app `.gvp/` (from round 2 on, also the
comparator's proposed patch). The comparator (B) was the L1, which compared each reconstruction
with DESIGN v23 and BUILD v51 and graded every gap by its decision consequence: _would an
implementer who believed the reconstruction build something different?_ A gap with none is not a
finding. Bounded at three rounds (BUILD §2 row 5).

**Round 1** (the whole project; library at `76921ec`). 189 numbered statements, 179 tagged with
element ids, 8 wholly and 2 partly guessed. Reader A read `config.yaml`, `build.yaml` and most of
`project.yaml` itself and had five sub-readers, each held to the same files, digest `design.yaml`
and the rest of `project.yaml` (a slight weakening of the blindness, noted). Graded:

| Gap (reader's guess or question)                                                              | Kind                              | Decision consequence                                                                                                                                  |
| --------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `design:D142`'s summary stops mid-sentence ("…falls back to the default with a banner; a")    | wrong (the element is cut off)    | **yes**: the lost clause is DESIGN §15.2's "a `#/safe` boot route loads defaults only", which C13's acceptance needs ("`#/safe` works"). Queued: G5-1 |
| how a chunk's rigor is chosen (`build:D10` lists `tier:0-3` labels only)                      | missing                           | **yes, low**: a supervisor reading only the library could give a tool chunk tier 1. Queued: G5-2                                                      |
| no test runners named; no rule that a run with no assertions fails                            | missing                           | **yes, low**: a new chunk could add a runner that keeps no tally. Queued: G5-4                                                                        |
| repository package layout; GitHub Pages as the host; branch and worktree names; commit format | guessed correctly but unsupported | none: the plan, `CLAUDE.md` and the hooks (`guard-git`, commitlint, `refs-trailer`) fix each, and a wrong guess fails at once                         |
| the owner's traveller profile; the build's relay on the owner's server                        | guessed (data, not app)           | none: data, not code                                                                                                                                  |
| driver interface; state and report files; stage-to-phase mapping; the CI check set            | open question                     | none: BUILD §3.1, §4.3, §2 and §7.1 fix them, and the machinery enforces them                                                                         |
| push sender host; feed publisher; forms library                                               | open question                     | none: the design leaves them open on purpose (later phases)                                                                                           |
| no element describes the reconstruction gate itself                                           | open question                     | none: it is ai-infra process, not project guidance                                                                                                    |

**Round 2** (focused: the build process, UI robustness, the data write path; library + round-1
patch). About 118 tagged statements, 4 guesses. The UI robustness model (`#/safe` included) and the
write path, machine-made ops included, were reconstructed in full; the patched tier rule and runners
were reconstructed as patched. New gaps:

| Gap                                                                                     | Kind                              | Decision consequence                                                                                                |
| --------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| the agent layers under L0 (L1 supervisor, L2 workers)                                   | guessed correctly but unsupported | **yes, low**: a supervisor could hand a reviewer the author's transcript. Queued with the next row: G5-3            |
| what a review lens sees (diff and spec only)                                            | missing                           | **yes**: a reviewer anchored on the author's reasoning stops catching what the author missed. Queued: G5-3          |
| "escalate" and "severity ceiling" undefined in the proposed tier decision               | missing (in the patch)            | **yes, low**: fixed in the patch (G5-2 names the owner-labelled issue)                                              |
| how the fold learns an importer's device ids                                            | missing                           | already residue `.ai/residue/stage4.md` R4-04 (C7 defines it, C9 uses it): not new                                  |
| whether `design:D164`'s first-run home-zone fill is a machine-made op                   | missing                           | low: R5-05 below                                                                                                    |
| what `#/safe` offers beyond defaults; names of the check scripts; device tier per chunk | open question                     | none: DESIGN §15.2 says defaults only; the scripts are machinery; `.ai/testing-strategy.md` §2 fixes the device bar |

**Round 3** (focused: the build process; `build.yaml`, the process elements of `project.yaml`, and
the round-2 patch). 34 tagged statements, 10 guesses. **Verdict: converged.** Every statement on the
agent layers, routing, reviewer isolation, runners, approvals and the merge flow came from an
element or the patch. Its remaining guesses (how L0 hands off to an L1; one push per merge; whether
the tier-1 lens's findings block; the severity scale; who runs the spec gate; who judges "weakens"
under `travel-app:H23`; the driver's script name; when the owner reviews library edits) are each
fixed by BUILD §3, §4.2 and §6 and by `.ai/routing.md`, and none would change what gets built: no
decision consequence. Two points it raised:

- The patch cited `H5` for escalation; in this library `H5` is "stay well under hard limits". The
  citation was the ai-infra heuristic of the same id. Dropped from G5-2 below.
- The bats budget warns rather than fails, against `travel-app:P5` ("enforced by something that
  runs"). Not a gap: BUILD §7.1 chose a warning because "a run that shares the machine with other
  work is slow without anything being wrong", and G5-4 carries that reason.

**No guiding-element gap with a decision consequence was found**, so nothing goes to the owner.

### Queued for an interactive unit (`cairn add` / `cairn edit` are refused headless)

Decisions and refs are free (`travel-app:P15`): no owner review. The rationale of each is Claude's
call, labelled so. Proposed ids are the next free ones; `cairn add` assigns the real ones.

- **G5-1 · edit `design:D142`'s summary** to: "The host renders loading, empty and error states;
  Stack, Columns, Collapsible and Tabs are ordinary widgets; each instance sits in an error boundary
  naming the failing prop; unknown widgets render as placeholders keeping their props; an invalid
  layout falls back to the default with a banner; a `#/safe` boot route loads defaults only."
  Refs unchanged. Source: DESIGN §15.2 "Robustness". Recorded as: `design:D142` edited (an `updated_by` entry).
- **G5-2 · add `build:D11` "Rigor follows uncertainty and the cost of being wrong".** Statement:
  "Each chunk's supervisor asks how uncertain the chunk is and what being wrong would cost, and
  picks a tier: 0 implement then gates; 1 tests first, implement, one review lens; 2 a spec gate,
  tests first, implement, two lenses whose findings above a severity ceiling block, at most two fix
  rounds with review first, else escalate as an issue labelled for the owner that holds the
  candidate patches and a recommendation; 3 a throwaway spike before anything else. Tools that other
  work runs on (the CLI, the test bridge, the human-like driver, the mocks, gate scripts) go up a
  tier." Rationale (Claude's call): review effort is spent where a wrong result is likely or
  expensive. Refs: `.ai/routing.md`, `.claude/agents/chunk-supervisor.md`. Decides, besides this
  chunk's tier: C9's tier (plan D-01) and every mock and tool chunk's minimum tier. Recorded as: `build:D11`.
- **G5-3 · add `build:D12` "Three agent layers, and reviewers see only the diff".** Statement: "L0
  is the one main session (merges, writes state); per chunk, a short-lived L1 supervisor owns a
  worktree, routes the tier pipeline and writes a schema-checked report; L2 workers (test author,
  implementer, review lens, spike runner, device tester) do one task each and return structured
  results. A review lens gets the diff and the spec, never the implementer's transcript or the
  supervisor's conclusions. No long-lived supervisors; one writer per shared file." Rationale
  (Claude's call): a reviewer anchored on the author's reasoning stops catching what the author
  missed; one writer per shared file removes races between agents. Refs: `.claude/agents/`,
  `.ai/schemas/chunk-report.schema.json`. Decides: the reviewer brief's contents, who writes
  `.ai/STATE.md` and the reports, and the workers' turn limits. Recorded as: `build:D12`.
- **G5-4 · add `build:D13` "Test runners and the assertion tally".** Statement: "vitest runs the
  unit, golden and CLI tiers as projects picked by file suffix, and every test must assert
  (`expect.hasAssertions`); Playwright runs the browser tier with a reporter that fails a passing
  test with no assertions; bats runs the machinery suites in parallel through one timed runner, whose
  duration budget warns because a shared machine is slow without anything being wrong. A tier with
  no files reports skipped, never passed. The mutation tool is not chosen yet." Rationale (Claude's
  call): a run that asserted nothing is a failure, so every runner keeps a tally. Refs:
  `vitest.setup.ts`, `tests/e2e/support/assertion-tally.ts`, `scripts/test-bats`,
  `scripts/test-tier`. Decides: which runner a new test goes in, the e2e reporter, and how a skipped
  tier is reported. Recorded as: `build:D13`.

## Open items the roster leaves

### R5-01 · The mutation tool is not installed — medium

- **Anchor**: BUILD §5.6 (mutation on `core` in the pre-tag unit); `.ai/testing-strategy.md` §2
  ("`pnpm test:mutate` is stage 5's").
- **The guess**: stage 5 wires `pnpm test:mutate` to `scripts/gates/mutation-floor` and the floor file
  `.ai/mutation-floor.json` (floor `null`), but installs no mutation tool: `core` holds no logic yet,
  so a run would be vacuous (`F-08`), and a tool install is a declared environment change. The first
  pre-tag unit after C7 picks and installs the tool (a Decision, G5-4's open end), measures `core`,
  and sets the floor (residue R-05).
- **Cost if wrong**: the pre-tag unit spends a step installing; no product rework.
- **How it is detected**: `pnpm test:mutate` exits 1 ("no floor set yet") in that unit.

### R5-02 · What flipping `mutation-floor` on does — low

- **Anchor**: BUILD §6 deferred table ("run in the pre-tag unit", §5.6); the flag's `GATED` entry.
- **The guess**: the flag stays off through v0.1 (R-05: v0.1 records the floor without blocking);
  the pre-tag unit runs `pnpm test:mutate` directly. Whether turning the flag on should run mutation
  in every `ci-checks` (slow) or only check the pre-tag record is for the v0.2 re-plan (stages 3 and
  4 run again before stage 7, BUILD §2 "Rules").
- **Cost if wrong**: a slow `ci-checks` after the flip, seen at once in its timing line.
- **How it is detected**: the v0.2 re-plan; `ci-checks`' per-member time.

### R5-03 · The deferred scripts' bodies — low

- **Anchor**: `scripts/gates/{schema-dialect,ajv-build,a11y,visual,csp-goldens,outside-sends}`
  fail closed until their trigger chunk fills them in; `scripts/gates/trip-validate` is complete
  (`trip validate demo`, then each `tests/fixtures/valid/*/`, residue R4-19).
- **The guess**: the trigger chunk keeps the flag, the entry point and the threshold stage 5 fixed,
  and writes only the body that reads its subject (a metafile path, a checkpoint list, a report).
  `trip-validate`'s valid-fixture directory is a new convention; C1 may move it, in the script and
  the gates row together.
- **Cost if wrong**: the trigger chunk edits one script; no product rework.
- **How it is detected**: each trigger chunk's acceptance runs `ci-checks` with its flag on; a body
  left unfilled fails it.

### R5-04 · No assertion tally for bats — low

- **Anchor**: BUILD §6 "tests per tier"; `.ai/gates.md` tests-per-tier row.
- **The guess**: bats asserts by exit status and keeps no count; an empty `@test` body passes. Left to
  the review lens (cap minor) rather than a lint that would have to model bash.
- **Cost if wrong**: a machinery test that checks nothing, until a review finds it.
- **How it is detected**: the review lens on any diff adding a bats case; a defect a bats suite should
  have caught triggers the roster review.

### R5-05 · `design:D164`'s first-run home-zone fill and the machine-made rule — low

- **Anchor**: G-PI/4 round 2 (the reader couldn't tell whether the one machine fill of `design:D164`
  is an op marked machine-made, `design:D128`).
- **The guess**: none taken here; it is the first-run page's chunk's to settle against DESIGN.
- **Cost if wrong**: a home zone filled at first run that a later machine op can't overwrite, or one
  that can.
- **How it is detected**: that chunk's spec gate (tier 2) and a property test on the fold.
