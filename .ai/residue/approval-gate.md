# Approval gate: residue (BUILD-v48 §6.1, legal moves)

What the stage-0 approval-gate chunk ships with, knowingly. Each entry: what fails, what it
costs, how it's detected. Entries that "fail closed" are §6.1's legal move for a case refusal
satisfies; the others are accepted costs of the advisory layer, named so nobody relies on them.

## A19 rests on local bite tests only

- **What:** a `--no-ff` merge whose `Chunk:` branch has no record (or a mismatched one), or a
  merge with no `Chunk:` trailer, reaching CI's `guidance` job on `main`. It can't be produced on
  `main` without bypassing pre-push, so the real CI path is never exercised by it.
- **Cost:** none while pre-push enforces (`ai-common:C5`); CI only confirms.
- **Detected by:** `tests/approval/approval-check.bats` (A19 cases) run the same `--ci` code path
  against throwaway repos with a bare `origin`, in a fresh clone with `refs/approvals/*` fetched.

## A protected path whose name isn't valid UTF-8 is refused (fails closed)

- **What:** `record.json` can't hold such a name exactly, so `approval-check` and `end-states`
  refuse with `mismatch` rather than approximate it.
- **Cost:** a file with such a name under a protected path can never reach `main`; rename it.
- **Detected by:** the refusal names the path; bite test "a non-UTF-8 protected name is mismatch".

## CI's guidance job checks path items only until it installs the pinned cairn

- **What:** neither repo's `guidance` job installs `cairn`, so when a tree has `.gvp/` the `--ci`
  mode warns ("element states undetermined; checking path items only") and checks path items
  only. Pre-push and the range check still need the pinned cairn and refuse (`undetermined`)
  without it.
- **Cost:** CI can't report a `.gvp/` element change that bypassed pre-push by accident. No repo
  has `.gvp/` in stage 0, so nothing is lost yet.
- **Detected by:** the `::warning::` annotation on every run with `.gvp/`. Trigger to close it:
  the first chunk adding `.gvp/` (stage 1) adds a pinned-cairn install step to both `guidance`
  jobs (a protected change, approved with that chunk).

## travel-data parity is checked locally, not in CI

- **What:** travel-data carries byte-identical copies of the generic gate files
  (`approval-check`, `approval-lib.sh`, `end-states`, `pre-push`, `protected-paths`,
  `cairn-version`, `scripts/approve`). Neither repo's CI can see the other, so drift between them
  isn't caught there.
- **Cost:** a gate fix landed in one repo only leaves the other on the old code.
- **Detected by:** `TRAVEL_DATA_SRC=<travel-data root> bats tests/approval/travel-data-parity.bats`
  (byte-identity and modes, plus travel-data's lefthook wiring, `commit-msg` and `ci-checks`
  cache); and the whole A-matrix runs against travel-data's copy with
  `APPROVAL_GATE_SRC=<travel-data root> bats tests/approval`. Any chunk touching these files runs
  both before merge; they skip when the variables are unset (as in CI).

## `scripts/approve` doesn't nudge the driver

- **What:** §6 says approve "also nudges the driver when it's running, so the wait ends at once".
  The driver (`scripts/next-unit`) has no nudge input, so approve does nothing of the kind.
- **Cost:** after an approval the driver notices it at its next poll, at most one
  `NEXT_UNIT_INTERVAL` later (30 s by default). Escalated to L0 as an accepted cost.
- **Detected by:** n/a (latency only; `--matches` fetches the records itself on every poll).
