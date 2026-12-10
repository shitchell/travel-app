# Spec residue: stage 6, second pre-flight

What the second pre-flight's decisions leave to the implementer. The findings (self-consistency
`SC6-`, sequencing `SQ6-`, proportionality `PR6-`) are in travel-data `docs/preflight/s6-r1/`; L0
triaged every one, and the decisions are applied in DESIGN-v24 ("v24 changes"), BUILD-v52 §62, this
plan (marked v52), `.ai/gates.md`, and notes on R-08 (`stage3.md`) and R4-27 (`stage4.md`).

**One fix round, no re-review.** L0's reasoning (Claude's): the remaining work is two tier-1 chunks
plus the pre-tag units, each with its own review and acceptance runs, so a second blind pass would
mostly re-derive these fixes. Every finding is closed by a decision; none is left open. Ids `R6-NN`.

---

## Open items

### R6-01 · How the app learns the ops branch — low · decision 4 (SC6-01, SQ6-03)

- **Anchor**: DESIGN-v24 §10.1 (`source.branch` is the bundle branch; ops go to the repo's default
  branch); plan C15 Deliverable, C16 Acceptance.
- **The guess**: the implementer's choice, recorded: read the default branch from GitHub's repo
  metadata at pairing, or take `main` as the default.
- **Cost if wrong**: ops PUT to a branch the fold doesn't read; they stay in the outbox's log and
  are re-sent once the branch is right. No data lost.
- **How it is detected**: C16's example-values test (the stored ops branch isn't `bundle`); E7's
  offline edit reaching `travel-data`.
- **Therefore**: C15 chooses and records it in its report's `hypotheses`. Blocks nothing.

### R6-02 · The mutation tool and its wall-clock budget — low · decision 3 (PR6-03, SC6-07)

- **Anchor**: BUILD-v52 §5.6, stage 6 step 1.3; `.ai/gates.md` mutation rows; residue R-05, R5-01.
- **The guess**: Stryker, unless the pre-tag driver unit finds a reason not to; a budget the unit
  states in its report, sized so the unit doesn't outlast its turn limit.
- **Cost if wrong**: over budget, the score is partial (recorded with what was covered), so v0.2's
  first gating floor starts from a partial baseline.
- **How it is detected**: the unit's report (the budget, the coverage, the score).
- **Therefore**: the unit takes the guess; "no floor yet" is exit 0 at v0.1. Blocks nothing.

### R6-03 · Frozen clock or masked fields at the diagnostics checkpoint — low · decision 7 (PR6-06)

- **Anchor**: plan C15 Acceptance; `.ai/gates.md` visual row (0 differing pixels), "Journey
  checkpoints".
- **The guess**: `world.setClock` before the checkpoint freezes page and worker, so last sync and
  the expiry warning render fixed values. Fallback: mask the two time fields and assert their values
  through face B `state.diagnostics()`.
- **Cost if wrong**: a baseline that flakes on the next run, inside the e2e budget.
- **How it is detected**: C15's own repeated `test:e2e` runs.
- **Therefore**: C15 tries the frozen clock first and records which it used. Blocks nothing.

### R6-04 · The empty-config boot test runs on a test build — low · decision 4 (SC6-09, SQ6-05)

- **Anchor**: plan C16 Acceptance; DESIGN-v24 §10.1 "Enforced".
- **The guess**: a test build made with an empty `config.json` through the same per-config build
  path differs from the scanned production dist only by the bridge.
- **Cost if wrong**: the loop is proven on a build that differs from the shipped one in more than
  the bridge; a defect in the difference ships unseen.
- **How it is detected**: C16's review of the two build commands, which the chunk records.
- **Therefore**: C16 records the difference. Blocks nothing.

### R6-05 · `main` moving after the release-time pin bump — low · decision 1 (L1's note)

- **Anchor**: BUILD-v52 §8 "Two repos", stage 6 step 1.1.
- **The guess**: chunk work that fixes a red device-suite result moves `main` after step 1.1, so
  the bump is redone on the new head before the tag.
- **Cost if wrong**: the tag ships with the pin one fix behind; R-08's lag reopens for that tag.
- **How it is detected**: the interactive pre-tag unit compares `trip-app.sha` with the release sha
  before tagging.
- **Therefore**: L0 re-bumps when `main` has moved. Blocks nothing.

---

## Standing instruction for implementers

When you hit one of these: **do not guess silently.** Record the choice in the chunk report's
`hypotheses` (and `residueCited` with the item id), or in the chunk's own residue file
(`.ai/residue/<chunk>.md`), and proceed.
