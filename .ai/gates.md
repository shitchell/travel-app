# Gates roster (stub for stage 5)

A transcription of BUILD §6 (v51), with the checks BUILD §7.1, §5.6 and §4.5 add. Stage 5 fills
what is marked **FLAG (stage 5)**, bite-proves every gate whose subject exists, records the bites
here, and keeps the deferred table current (BUILD §2 stage 5, §8 stage 5). The testing strategy
these gates are pointed at is `.ai/testing-strategy.md`. Transcription flags:
`.ai/prepare/s4-flags-w2.md`.

Each gate carries the four-field bound: **defends against · met when · out of scope · cap**
(ai-infra `reference/pre-implementation-gate.md`). Where BUILD gives a field it is quoted with its
section; where it doesn't, the field says FLAG.

## How gates are wired (BUILD §6 "Pre-authorized wiring")

- `scripts/gates/ci-checks` is the one check set; `ci.yml`, lefthook's pre-push, the chunk's tier
  pipeline and L0's pre-merge run all call it (BUILD §7.1; `travel-app:R26`).
- It dispatches from `.ai/gates-active.json` to the scripts in `scripts/gates/`; a deferred gate is
  a no-op until its flag is on; flags only tighten (on, never off; checked by `ci-checks` itself)
  (BUILD §6).
- Stage 5 lands one branch, `stage/5-gates`, with the deferred table, each gate's threshold and
  all of its wiring; it is machinery and merges once its checks pass (BUILD §6, §8 stage 5).
- **Changing a gate is a decision.** A change that removes or weakens a check enforcing one of the
  owner's stated requirements goes to the owner under `travel-app:U15` (b); every other gate, hook
  or protected-path change merges once the checks pass. Never lower a threshold, delete or skip a
  test, or add an ignore just to get green (BUILD §6; `travel-app:H23`, `build:D7`).

## Active gates

From BUILD §6's active table ("bite-proven at stage 5 if their subject exists"). Command = what
`scripts/gates/ci-checks` runs today (its `CHECKS` and `GATED` lists).

| Gate                                      | Command today                                                                                                    | Defends against                                          | Met when                                                                                                                                                                   | Out of scope                                               | Cap                                                                | Active                                                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------- |
| typecheck · lint · stylelint strict-value | `pnpm run -s typecheck`, `pnpm run -s lint`, `pnpm run -s stylelint`                                             | type errors; raw style values (BUILD §6)                 | zero errors                                                                                                                                                                | taste                                                      | block                                                              | since stage 0                                                   |
| genericness                               | `scripts/gates/genericness`                                                                                      | personal identifiers or infra in `travel-app` (BUILD §6) | empty-config build hosts ⊆ allowlist; no bridge marker in production; tracked text uses only the allowlisted identifier vocabulary (a total check; skips hashes and UUIDs) | `tests/fixtures/genericness/**`, `travel-data`, `DEPLOY-*` | block                                                              | since stage 0; the empty-config scan is deferred to C16 (below) |
| secrets (gitleaks + validator patterns)   | `scripts/gates/secrets`                                                                                          | credentials (BUILD §6)                                   | zero findings                                                                                                                                                              | already-public credentials (BUILD §6)                      | block                                                              | since stage 0                                                   |
| protected guidance (the approval gate)    | `scripts/gates/approval-check` from lefthook `pre-push` on pushes to `main`; advisory `guidance` job in `ci.yml` | accidental agent changes to guiding elements (BUILD §6)  | see **BUILD §6.1** (properties, A-cases, legal moves) and "The v0 approval scope" (BUILD §6)                                                                               | a hostile agent; Decisions, refs, other paths (BUILD §6)   | enforcing at pre-push, fails closed; CI violations-only (BUILD §6) | since stage 0; residue `.ai/residue/approval-gate.md`           |
| tests per tier                            | `pnpm run -s test`, `test:golden`, `test:cli`, `test:e2e` (through `scripts/test-tier`)                          | regressions (BUILD §6)                                   | pass, with non-zero assertion counts                                                                                                                                       | skipped tiers (reported as skipped)                        | block (unit, golden, CLI, e2e)                                     | since stage 0 (tiers with no files report SKIPPED)              |
| `cairn validate --coverage`               | `cairn validate --coverage` (flag `cairn-coverage`)                                                              | decisions with no refs (BUILD §6)                        | clean at merge                                                                                                                                                             | prose                                                      | block                                                              | since stage 1                                                   |

**The approval gate is not copied here.** Its definition, record format, bite cases, legal moves
and test seam are BUILD §6.1; in v0 only guiding `.gvp/` elements are protected and
`scripts/gates/protected-paths` lists no paths (BUILD §6 "The v0 approval scope"; `build:D7`).

### Checks in the set with no row in BUILD §6

| Check              | Command                                                                                                                         | Where named                            | Four fields                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| build              | `pnpm run -s build`                                                                                                             | `ci-checks` (BUILD §7.1 lists "build") | FLAG (stage 5): all four                                                 |
| commit-msg         | commitlint · GVP `Refs:` trailer for `feat`/`fix` in `packages/core` (`scripts/gates/refs-trailer`)                             | BUILD §7.1                             | FLAG (stage 5): all four                                                 |
| pre-commit subset  | format · lint/stylelint (staged) · typecheck (affected) · genericness (staged) · `gitleaks protect --staged` · `vitest related` | BUILD §7.1                             | FLAG (stage 5): all four (the fast, staged-only subset of `ci-checks`)   |
| bats suite time    | `scripts/test-bats`                                                                                                             | BUILD §7.1                             | budget 310 s at 12 jobs, warning by default; other fields FLAG (stage 5) |
| `test:e2e` time    | budget set by C13 from the suite's first measured run (`.ai/testing-strategy.md` §2 "Suite budgets")                            | BUILD §5.3; residue R-02               | warning by default (as `scripts/test-bats`); other fields FLAG (stage 5) |
| travel-data parity | `tests/approval/travel-data-parity.bats` and the A-matrix against travel-data's copy, run by any chunk touching the gate files  | BUILD §6 tail                          | FLAG (stage 5): all four                                                 |

### travel-data's own `ci-checks`

Today: JSON and YAML that parse, plus gitleaks; `trip validate` joins at C9 (with the pinned CLI);
`apply-ops --dry-run` and `trip build` to a scratch directory join at C10; the committing fold is a
separate CI-only job (BUILD §6 tail). Same approval gate and parity as travel-app (BUILD §6 tail).
travel-data has no `.ai/gates-active.json`; its checks join its own `ci-checks` list directly (BUILD
§6 tail; the bundle budget needs "no flag in travel-data", BUILD §6 deferred table). How C9's change
meets `tests/approval/travel-data-parity.bats`: residue R4-24.

## Deferred gates

BUILD §6's deferred table ("none built before its subject exists", `F-08`), verbatim columns, plus
the four fields. Where BUILD-v2 §6 gave a field and v51 doesn't restate it, it is marked
_(BUILD-v2 §6, not restated in v51)_: stage 5 confirms or replaces it (F-12).

| Gate                                                                                                                                                                                                 | Trigger chunk | Bite fixture                                                   | Defends against                                                                            | Met when                                                                                                              | Out of scope                                                                                                                                | Cap                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `trip validate` + schemas in travel-app's `ci-checks` (invalid data; dangling refs; CEL types; a `repeat` outside the `CH1` subset or with an authored `UNTIL` after the trip end)                   | C1            | a broken fixture (C1's own acceptance)                         | invalid data, dangling refs, CEL type errors (BUILD §6)                                    | exit 0 on the demo and fixtures (BUILD §6)                                                                            | semantic warnings, reported not blocking _(BUILD-v2 §6, not restated in v51)_; travel-data, which travel-app's checks never read (BUILD §6) | block on error (BUILD §6)                                                           |
| `trip validate` exits 0 on `travel-data` (in travel-data's own `ci-checks`, pinned CLI)                                                                                                              | C9            | an invalid record planted in a travel-data worktree            | FLAG (stage 5)                                                                             | exit 0 on travel-data (BUILD §6)                                                                                      | FLAG (stage 5)                                                                                                                              | FLAG (stage 5)                                                                      |
| restricted-dialect lint for data-declared schemas (DESIGN §10.1)                                                                                                                                     | C1            | a schema using `$dynamicRef`; one with an unknown keyword      | FLAG (stage 5)                                                                             | FLAG (stage 5)                                                                                                        | FLAG (stage 5)                                                                                                                              | FLAG (stage 5)                                                                      |
| Ajv build gates (build error; metafile `external:true`; `Dynamic require of`; CSP-strict call of every validator, on a fixed test page with the eval control; C16 re-points it at the generated CSP) | C1            | an external import; a `require(expr)`; the control not blocked | unresolved imports; runtime code generation under CSP _(BUILD-v2 §6, not restated in v51)_ | no build error; no `external: true` imports; no `Dynamic require of`; CSP-strict validator calls pass _(BUILD-v2 §6)_ | performance _(BUILD-v2 §6)_                                                                                                                 | blocking _(BUILD-v2 §6)_                                                            |
| bundle budget (warn 2 MB / fail 8 MB; the data bundle, as `trip build` writes it), enforced inside `trip build`                                                                                      | C10           | an oversized fixture bundle                                    | bundle growth _(BUILD-v2 §6, not restated in v51)_                                         | under 8 MB; warns over 2 MB (BUILD §6)                                                                                | side files _(BUILD-v2 §6)_                                                                                                                  | per threshold _(BUILD-v2 §6)_                                                       |
| a11y (axe serious+, at the journey checkpoints, BUILD §5.3)                                                                                                                                          | C12           | a button with no accessible name                               | inaccessible controls, which also break face C _(BUILD-v2 §6, not restated in v51)_        | zero serious or critical findings at the checkpoints _(BUILD-v2 §6, checkpoints per BUILD §5.3)_                      | minor and moderate, reported _(BUILD-v2 §6)_                                                                                                | block at serious+ (BUILD §6 "serious+")                                             |
| visual snapshots (at the journey checkpoints, BUILD §5.3)                                                                                                                                            | C13           | a token change                                                 | FLAG (stage 5)                                                                             | FLAG (stage 5)                                                                                                        | visual taste: the vision lens blocks only objective defects (BUILD §5.3)                                                                    | FLAG (stage 5)                                                                      |
| mutation floor (run in the pre-tag unit, BUILD §5.6; when first set: residue R-05)                                                                                                                   | after C7      | the floor set from the first measured `core` baseline          | tests that assert nothing _(BUILD-v2 §6, not restated in v51)_                             | score ≥ floor (BUILD §5.6)                                                                                            | non-`core` packages _(BUILD-v2 §6)_                                                                                                         | blocks the tag (BUILD §5.6); v0.1 records the floor without blocking (residue R-05) |
| CSP/manifest goldens + empty-config scan                                                                                                                                                             | C16           | a hardcoded host                                               | FLAG (stage 5)                                                                             | FLAG (stage 5)                                                                                                        | FLAG (stage 5)                                                                                                                              | FLAG (stage 5)                                                                      |
| outside-sends list vs the CSP allowlist (DESIGN §10.2; hosts from `extraHosts`, plugins and the `source` adapter: residue R-04)                                                                      | C16           | a CSP host the list doesn't name                               | the app reaching a host the list doesn't name (DESIGN §10.2 via BUILD §8 C16)              | every CSP host comes from a list entry (residue R-04 anchor)                                                          | FLAG (stage 5)                                                                                                                              | fails the build (BUILD §8 C16)                                                      |

Activation at the trigger chunk only flips the gate's flag in `.ai/gates-active.json` (BUILD §6).
Today that file has entries for `trip-validate` (off) and `cairn-coverage` (on) only; stage 5 adds
the rest with their wiring (F-13). **Who writes what** (hand-off run 2, Q3): stage 5 writes every
deferred gate's wiring (a `GATED` entry in `scripts/gates/ci-checks` and a flag here, off) and names
its flag in the row above (flag names: residue `.ai/residue/stage4.md` R4-15); the trigger chunk
builds the gate's subject (product code and its tests) and flips the flag (`.ai/plan-v0.1.md`
"Stage-5 note", D-06). Stage 5 also aligns the `trip-validate` command (today `pnpm exec trip
validate` with no target) with BUILD §6's row, "exit 0 on the demo and fixtures" (S4-F22).

## Release gates (no tag until met)

| Gate                    | Defends against                               | Met when                                                                     | Source                    |
| ----------------------- | --------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------- |
| release e2e             | a release the integration suite hasn't passed | `e2e.yml` dispatched on the release sha is green; red writes `stop: red-e2e` | BUILD §4.5, §8 stage 6    |
| device-run record       | a tag the device tier never ran on            | a record from the emulator suite and the interactive phone run               | BUILD §5.4                |
| mutation floor          | see the deferred table                        | score ≥ floor (from v0.2; residue R-05)                                      | BUILD §5.6                |
| deployed `version.json` | a deploy that isn't `main`'s sha              | the deployed `version.json` names `main`'s sha                               | BUILD §8 stage 6 step 2.1 |

Out of scope and cap for these: FLAG (stage 5).

## Review gates

The tier pipeline's lenses (one at tier 1; two with severity ceilings and a fix loop capped at 2 at
tier 2; BUILD §4.2) and the vision lens on new or changed baselines (blocks only objective defects,
BUILD §5.3). Findings follow `.ai/schemas/review-finding.schema.json` (BUILD §4.3). Routing, the
spec gate and the severity ceilings: `.ai/routing.md`.

## Pre-implementation gates

`G-PI/1` to `G-PI/4`, recorded as passed at stage 5 as ai-infra's
`reference/pre-implementation-gate.md` defines them, `G-PI/4`'s reconstruction loop bounded at
three rounds, gaps with a decision consequence fixed in the library or recorded in
`.ai/residue/stage5.md` (BUILD §2 stage 5, §8 stage 5).

## Hooks are not gates

The Claude Code guards (`guard-git`, `guard-protected`, `guard-generic`, `guard-state`,
`guard-readonly`) and the SessionStart, PostToolUse and SubagentStop hooks are BUILD §7.2; each was
watched firing in stage 0 and the guards fail closed (`"onFailure": "block"`). They are fast
feedback against accidents; the gates above are what enforce (BUILD §7.2).

## Bite records

None yet: stage 5 records each gate's planted fixture and the rejection it saw, here
(BUILD §2 stage 5).
