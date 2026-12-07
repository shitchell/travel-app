# Spec residue: stage 3 (Specify)

What is knowingly left open going into implementation, after stage 3's two pre-flight rounds
(the three lenses: self-consistency, sequencing, proportionality). Round 1 was applied in
DESIGN-v22 and BUILD-v50, round 2 in DESIGN-v23 and BUILD-v51; the review records are in
travel-data `docs/preflight/s3-r1/` and `s3-r2/`. Round 2 was the last fix round (bounded at two),
so what follows is named, not chased. Ids `R-NN` are cited from DESIGN and BUILD.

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
