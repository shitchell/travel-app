# Residue: chunk 1-wait-ci-labels (plan item M1)

Choices the chunk's L1 made beyond BUILD §3.1 step 3 and §7.2 (BUILD §8, the paragraph overriding
cairn-sdd step 6). Format as `.ai/residue/stage4.md`.

### R4-16 resolved · Which newer run `wait-ci` follows when several exist

- **Anchor**: `.ai/residue/stage4.md` R4-16; BUILD-v51 §3.1 step 3.
- **Taken**: R4-16's guess, unchanged. "Newer" is a push run (same workflow, event and branch
  filters as the first lookup, without `--commit`, the 20 most recent) created later than the
  cancelled run by `createdAt`, never by id. Candidates are asked newest first; wait-ci follows the
  first whose compare answers `ahead` or `identical`, so a newest run that answers `diverged` falls
  through to an older one that contains the sha. Each hop is a fresh lookup relative to the run
  just cancelled; the compare base is always the originally waited sha.
- **Shown by**: `tests/scripts/wait-ci.bats`, the two `R4-16:` cases.
- **Recorded as**: a `build:` Decision, pending (with M1-01): `cairn add decision … -d build`
  needed permission approval, which the headless chunk run has no surface for. Proposed: name
  "wait-ci follows the newest newer push run that contains the waited sha; a failing compare is
  retried", tags `claude-call`, `process`, maps_to `travel-app:C18`, `travel-app:P27`, ref
  `scripts/wait-ci::newer_run` (implements), rationale as this entry and M1-01.

### M1-01 · A failing compare call is a gh error, not an answer

- **Anchor**: wait-ci's existing contract ("A gh error is retried, never read as red").
- **The choice** (Claude's): a `gh api …/compare` call that fails, or answers anything but
  `ahead|identical|behind|diverged`, is retried at the poll interval and exits 2 after the
  deadline's length, like `gh run view`. Reading it as "doesn't contain" would turn a network blip
  into a red exit, which the driver then treats as a red `main`.
- **Cost if wrong**: a long GitHub outage exits 2 instead of 1. No stubbed case covers the
  persistent-failure path yet (the retry helper is shared with the newer-run list).
- **Recorded as**: the pending `build:` Decision above (R4-16).

### M1-02 · guard-git label forms (pending: the guard-git half didn't land in this chunk run)

- **Anchor**: BUILD §7.2, §4.1; plan deviation D-20.
- **The choices** (Claude's), pinned by the bite cases in `tests/hooks/guard-git.bats`:
  - `gh issue edit` label values are split on commas; every label named must be in the allowed
    set (the three `repo:*` labels plus the owner label when `trip.ownerLabel` is set).
  - The `repo:*` labels are allowed even where `trip.ownerLabel` is unset (the owner label's
    fail-closed rule protects only that label).
  - `gh label create` takes exactly one name matching
    `tier:[0-3]`, `milestone:v0.<n>` (n a non-negative integer, no leading zero), `stage:[0-9]`,
    `repo:travel-app|travel-data|both` (BUILD §4.2's tiers 0-3; BUILD §2's stages 0-9), and only
    `-c/--color`, `-d/--description`, `-R/--repo`; `--force` and a second name are denied.
- **Status**: the implementation is written but not applied: edits to `.claude/hooks/lib/guard-git.mjs`
  need permission approval, which the headless chunk run has no surface for. It sits untracked in
  the worktree as `guard-git-pending.txt`. To be recorded as a `build:` Decision when it lands.
