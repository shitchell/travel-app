# Spec residue: stage 3 (Specify)

What is knowingly left open going into implementation, after stage 3's two pre-flight rounds
(the three lenses: self-consistency, sequencing, proportionality). Round 1 was applied in
DESIGN-v22 and BUILD-v50, round 2 in DESIGN-v23 and BUILD-v51; the review records are in
travel-data `docs/preflight/s3-r1/` and `s3-r2/`, and the acceptance re-review of round 2 in
`s3-r3/`. Round 2 was the last fix round (bounded at two), so what follows is named, not chased.
New findings fell each round: 51, then 23, then 10; every lens judged the design ready to build
each time. R-07 to R-12 are the round-3 findings, not yet cited from DESIGN or BUILD. Ids `R-NN`
are cited from DESIGN and BUILD.

---

## Open items

### R-01 · The clock-skew bound's value — low · found by self-consistency, proportionality (round 1)

- **Anchor**: DESIGN-v23 §13.1 (clock-skew clamp); BUILD-v51 §8 C7, §5.6 property list.
- **The guess**: the value of the one named `core` constant. Implementer's guess: 24 hours, which
  ordinary phone clock drift never reaches.
- **Cost if wrong**: too small, and a drifting phone's ops sit quarantined (retried every fold,
  applied once within the bound, no data lost); too large, and a fast clock's op can win
  last-write-wins over a newer edit for up to that long. Either way the fix is one constant.
- **How it is detected**: the mechanism by C7's property cases (just inside and just past the
  bound) at C7's merge. A too-small value shows as quarantined ops in the bundle's diagnostics on
  first real-device use (the pre-tag phone run, stage 6). A too-large value: no detection story.
- **Therefore**: proceed; C7 records the value and its reason in its report. Blocks nothing.

### R-02 · Journey checkpoints and the `test:e2e` budget — low · found by proportionality (round 1, PR2-03 in round 2)

- **Anchor**: BUILD-v51 §5.3 (checkpoints chosen by C12 for axe, reused by C13; budget set by C13),
  §6 deferred table (a11y at C12, visual at C13).
- **The guess**: one checkpoint per screen a journey reaches; the budget at the measured
  `test:e2e` time plus about 25%, warning by default (as `scripts/test-bats`).
- **Cost if wrong**: too many checkpoints make `test:e2e` slow for every chunk after C13; too few
  leave a screen's a11y or visual regression not sampled. Changing the list is cheap.
- **How it is detected**: a slow suite by the budget's warning in `ci-checks`, from C13 on. A
  screen left out by the milestone's exploratory run (its vision lens judges every screen it
  visits), at each milestone exit.
- **Therefore**: C12 writes the checkpoint list in `.ai/gates.md`; C13 reuses it and adds the
  budget. Blocks nothing.

### R-03 · The pinned CLI's cache layout and invalidation — low · found by self-consistency (round 1)

- **Anchor**: BUILD-v51 §6 tail (`trip-app.sha`, the local build from the sibling checkout); C9
  now owns it (BUILD-v51 §8 C9).
- **The guess**: a gitignored cache directory in travel-data keyed by the full pinned sha, built
  from `git -C ../travel-app archive <sha>`, never reused across shas, rebuilt when its sha
  directory is missing or incomplete.
- **Cost if wrong**: a stale cache makes local checks run a different CLI than CI, so parity
  breaks and a green pre-push can precede a red travel-data `main`.
- **How it is detected**: C9's acceptance (travel-data's `ci-checks` runs `trip validate` with the
  pinned CLI and fails on a planted invalid record), then every travel-data push's `ci.yml` run
  (merge step 7): a local/CI disagreement shows as a red run after a green pre-push.
- **Therefore**: C9 records the layout in its report. Blocks nothing.

### R-04 · Outside-sends coverage for hosts no list key names — low · found by self-consistency, proportionality (SC2-04, PR2-05)

- **Anchor**: DESIGN-v23 §10.2 (the list names parties and config keys; the build check requires
  every CSP host to come from some entry's `hosts`), §10 and §10.1 (`config.extraHosts`, plugin
  `meta.hosts` and `config.plugins[].hosts` feed the allowlist); BUILD-v51 §8 C16.
- **The guess**: `source` resolves through its adapter's declared host (the `github` adapter names
  the GitHub API host); `extraHosts` and plugin hosts are each covered by one entry naming that key
  (`extraHosts`, `plugins`), status `named-limit`, whose `reads` the deployment documents.
- **Cost if wrong**: either every fork that sets `extraHosts` or adds a plugin fails its build, or
  the check lets those hosts through with no line on the data-use page. Rework is C16's check and
  a few list entries; no data changes.
- **How it is detected**: by C16's acceptance if C16 adds one bite case per host source (a config
  key, the adapter's host, `extraHosts`, a plugin host). Without those cases, no detection story
  until a deployment sets `extraHosts` or adds a plugin, since the reference deployment sets
  neither.
- **Therefore**: C16 takes the guess or records its own mapping in `.ai/gates.md`, with the four
  bite cases as part of its acceptance. Blocks nothing before C16.

### R-05 · When the mutation floor is first set — low · found by proportionality (PR2-07)

- **Anchor**: BUILD-v51 §6 deferred table (mutation floor, trigger "after C7"), §5.6 mutation row
  (a score below the floor blocks the tag), §8 stage 6 step 1.
- **The guess**: v0.1's pre-tag driver unit runs the first full mutation run on `core`, records its
  score as the floor in `.ai/gates.md`, and doesn't block v0.1's tag on it; from v0.2 a score below
  the floor blocks the tag. No extra run at C7.
- **Cost if wrong**: if a floor was meant to gate v0.1, v0.1 ships without that gate; if a run is
  added at C7 to set it, one full mutation run is spent. Neither reworks code.
- **How it is detected**: the pre-tag driver unit itself, at stage 6 step 1: it finds no floor to
  compare against and must record one.
- **Therefore**: proceed with the guess; the pre-tag unit states it in its report. Blocks nothing.

### R-06 · The data CI's pinned-CLI steps first run on travel-data's `main` — medium · found by sequencing (SQ2-03)

- **Anchor**: BUILD-v51 §4.5 ("What the sandbox run doesn't exercise"), §6 tail; C9 builds the
  pinned-CLI steps, C10 the two jobs around them.
- **The guess**: the local proof is enough before merge. Merge step 2 and pre-push build the same
  pinned sha from the sibling checkout, and C10's sandbox run proves the fold and race with a
  bundled CLI; only the CI-side lines (checking travel-app out at the pin, installing, building)
  and C10's job wiring are first run on travel-data's `main`.
- **Cost if wrong**: a red travel-data `main` on C9's or C10's push, which is always the declared
  `red-main-interactive` stop: one interactive session to fix forward. No data lost; it is on the
  critical path, before C11.
- **How it is detected**: `scripts/wait-ci` on that push's `ci.yml` run (merge step 7), within the
  same unit, at C9's merge and again at C10's.
- **Therefore**: accepted. Blocks nothing; costs at most one interactive stop per chunk.

### R-07 · The local pin override doesn't reach travel-data's pre-commit; C9 has no pin file yet — medium · found by all three lenses (SC3-01, SQ3-02, PR3-02)

- **Anchor**: BUILD-v51 §6 tail (`trip-app.sha`, the `TRIP_APP_SHA` local override, stated for
  `ci-checks` only); §8 C9 (creates the pin file; L0 bumps it at merge); the guard's allowed forms
  for `git commit` (no environment prefix).
- **The guess**: the override is read from a gitignored local file in the travel-data worktree
  (not an environment variable), by every hook and check that builds the pinned CLI, and C9's first
  travel-data commit creates `trip-app.sha` with the chunk's own travel-app sha, which L0 rewrites
  to the pushed merge sha at merge.
- **Cost if wrong**: the L1's travel-data commits are refused by pre-commit, or check against a
  stale CLI; the chunk stalls until the mechanism is fixed. No data at risk.
- **How it is detected**: at once, on C9's first travel-data commit in its worktree (pre-commit
  refuses or passes).
- **Therefore**: C9's L1 settles the mechanism first, in its first commit, and records it in its
  report. Blocks nothing before C9.

### R-08 · A fold change in the app with the pin left behind — medium · found by proportionality (PR3-01)

- **Anchor**: BUILD-v51 §8 "Two repos" (the pin moves only when the data needs a newer CLI; a chunk
  that changes the fold stays single-repo until its data side needs the newer CLI) against
  DESIGN-v23 §13.1 and §10 (the app and the data CI run the same fold). (Anchor corrected in stage
  4: it named "DESIGN-v23's pin rule"; the rule is BUILD's, and BUILD decides, so a chunk follows
  BUILD's rule and this entry stays open as the known risk with its detection story;
  `.ai/prepare/s4-flags.md` S4-F01.)
- **The guess**: any change to the fold, the clock-skew constant or the bundle schema counts as
  "the data needs a newer CLI", so that chunk is two-repo and bumps the pin.
- **Cost if wrong**: the deployed app and the data CI fold differently; a tick or edit can render
  one way on the phone and another way after the next fold. Fixed by a pin bump; no data lost (the
  op log is the record).
- **How it is detected**: late. The release e2e run on the pre-tag sha (stage 6), and the pre-tag
  phone run. Nothing earlier unless a chunk adds a check that the pinned sha's fold sources match
  `main`'s.
  **Corrected at stage 6's second pre-flight** (PR6-01, SC6-02, SQ6-01; BUILD-v52 §8 "Two repos",
  stage 6 step 1.1): the release e2e run builds its own CLI from the release sha and can't see a
  lagging pin; only the phone run could, and only by chance. What closes it instead: the pin also
  moves to the release sha before every tag (the pre-tag driver unit's first step, through merge
  step 7's travel-data form), so the tagged app and its data CI fold the same way at every tag.
  Between tags the lag stays possible, and harmless until a tag.
- **Therefore**: chunk L1s touching the fold, the constant or the bundle schema treat it as two-repo
  (the label move). Blocks nothing now.

### R-09 · How the fold tells an importer's ops are machine-made — low · found by self-consistency (SC3-02)

- **Anchor**: DESIGN-v23 §13.3 (machine-made ops on a set field are skipped and counted); C7's
  acceptance; C9 builds the importer.
- **The guess**: machine-made ops carry an explicit marker in the op (an `actor` kind), set by the
  importer and seeders, rather than a list of device ids.
- **Cost if wrong**: C7's skip rule and C9's importer disagree; importer ops overwrite or are
  wrongly skipped. Rework in C7 and C9 only.
- **How it is detected**: C9's acceptance (the import round-trips; a re-run import over a person's
  edit leaves the edit) at C9's merge.
- **Therefore**: C7 defines the marker; C9 uses it. Blocks nothing.

### R-10 · Release e2e has neither the fold workflow nor the bundled CLI — medium · found by sequencing (SQ3-01)

- **Anchor**: BUILD-v51 §4.5 (C10's sandbox branch gets copies of the fold workflow and a bundled
  CLI; at release `scripts/e2e/run` gets neither, and a workflow token can't push a workflow file).
- **The guess**: `scripts/e2e/run` builds the CLI from the travel-app checkout it already has and
  runs the fold in-job (no workflow file pushed), as §4.5's race test already does.
- **Cost if wrong**: the pre-tag e2e run is red; one interactive fix in the pre-tag unit.
- **How it is detected**: C10's acceptance if C10 runs `scripts/e2e/run` once the way the release
  calls it; otherwise the pre-tag `red-e2e` stop (late).
- **Therefore**: C10 runs its entry script in the release form as part of its acceptance. Blocks
  nothing before C10.

### R-11 · Who builds a travel-data half found late, and whether merge re-runs the sandbox acceptance — low · found by sequencing (SQ3-03, SQ3-04)

- **The guess**: the same L1 builds both halves in two worktrees (the travel-app half merges first);
  merge step 2 re-runs the chunk's acceptance on the rebased tree, the sandbox run included.
- **Cost if wrong**: a slower merge or a stale acceptance result. Process only.
- **How it is detected**: the first such chunk's merge (C9 or C10).
- **Therefore**: L0 decides at that merge and records it. Blocks nothing.

### R-12 · The sibling-checkout path from a chunk worktree; R-04's bite cases only here — low · found by self-consistency, proportionality (SC3-03, PR3-03)

- **The guess**: the pinned-CLI build names the travel-app main checkout by an absolute path in
  local git config, not `../travel-app` (which a nested worktree doesn't reach); C16 treats R-04's
  four bite cases as part of its acceptance even though BUILD's C16 row lists one.
- **Cost if wrong**: the local pinned build fails in worktrees (seen at once), or C16 ships with one
  bite case.
- **How it is detected**: the first pinned build in a chunk worktree (C9); C16's review.
- **Therefore**: C9 and C16 take the guesses. Blocks nothing.

---

## Deliberately not residue

- **Listing the two-repo chunks up front** (SQ2-07, PR2-08's second option): rejected. The pin
  moves only when the data needs a newer CLI, so a travel-app chunk stays single-repo until its own
  L1 finds the data side needed; L0 then moves the issue label to `repo:both` (BUILD-v51 §8 "Two
  repos"). A pin that lags the app is harmless until the data uses the new shape.
- **Bumping the pin as a separate push on `main`**: rejected. A newer CLI may reject data in the
  old shape, so the bump travels inside the travel-data half's one merge (BUILD-v51 §6 step 7),
  after the travel-app push is green.
- **Running the race test straight from `e2e.yml` in v0.1 and adding the entry script at v0.2**
  (PR2-04's first option): rejected for C10 owning both, so the pre-tag sitting authors nothing.
- **Holding a machine-made op on a set field for the person** (SC2-02's second option): rejected.
  Machine values fill only unset fields, so the op never competes with the person's value; holding
  it would put every re-run importer op into the quarantine. It is skipped and counted.
- **A relative due keeping its inputs' zone** (SC2-01's second option): rejected. A Task with no
  `where` belongs to no place, and every value with no place follows the device's zone; one rule.
- **A device part for C0** (PR2-02's second option): rejected. C11 is already the first device
  run, and it builds the verbs' emulator half it uses.

---

## Standing instruction for implementers

When you hit one of these: **do not guess silently.** Record the choice in the chunk report's
`hypotheses` (and `residueCited` with the item id), or in the chunk's own residue file
(`.ai/residue/<chunk>.md`), and proceed. If it later proves wrong, that record is what makes the
rework cheap.

---

## Re-review trigger

The second pre-flight, after C11 + C12 + C14 (BUILD-v51 §8, stage 6): once the first end-to-end
slice runs, real behaviour can contradict the documents. Any item above whose detection fires
before then re-enters stage 3 for that item.
