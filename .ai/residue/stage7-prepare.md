# Spec residue: stage 7 Prepare (stage 4 re-run for v0.2)

What stage 7's Prepare pass (the stage-4 re-run before stage 7, BUILD-v55 §2 "Rules") found the
sources silent on and left to the implementer or unit named in `.ai/plan-v0.2.md`. The flags are in
`.ai/prepare/s7-flags-plan.md` (`S7P-`) and `.ai/prepare/s7-flags-slots.md` (`S7S-`); each ends in a
status, and only those routed to residue are here. Each entry is a guess an implementer takes and
records, not a decision: the design documents change only in stage 3. Ids `R7P-NN`, separate from
the pre-flight's `R7-NN` (`.ai/residue/stage7-preflight.md`); cite the file with the id.

---

## Open items

### R7P-01 · How a unit records a choice "in DEPLOY" — medium · flag S7P-04

- **Anchor**: DEPLOY-v14 "Push sender" and "Data import" ("recorded here"); BUILD-v55 §9 (the
  sender unit records its route and paths); `.ai/plan-v0.2.md` U1 steps 3 and 5, P4. DEPLOY
  revisions live in travel-data `docs/design/DEPLOY-v*.md` behind the `v0/` symlinks and are never
  edited in place.
- **The guess**: a unit that must record into DEPLOY writes the next revision (DEPLOY-v15, then
  v16 …): a copy of the current one with the recorded values filled in and a change-table row
  naming the unit, then moves the `v0/DEPLOY.md` link, through L0's travel-data merge procedure. It
  changes only the values the unit records (names, paths, the pin route, the test trip's name and
  dates), never the deployment's design. Host names and paths stay in travel-data, out of
  travel-app.
- **Cost if wrong**: an edit in place loses the revision history the design docs keep; values
  recorded somewhere else (a deploy note) are missed by the next reader of DEPLOY.
- **How it is detected**: U1's acceptance ("DEPLOY records items 3 and 5"); stage 3's next pass
  reading DEPLOY's change table.
- **Therefore**: U1 writes DEPLOY-v15 with a change-table row and relinks; P4 (and any later unit)
  writes the next revision the same way. Stage 3 confirms or changes the form on its next pass.

### R7P-02 · The representative journey for the Aqua and density matrix — low · flag S7P-09

- **Anchor**: BUILD-v55 §5.3 ("one representative journey … across Aqua and the other two
  densities"); `.ai/plan-v0.2.md` C24; `.ai/gates.md` "Journey checkpoints".
- **The guess**: C24 picks the journey that reaches the most checkpoints drawn with theme tokens
  (rows, sheets, the settings pages), names it in its report and in `.ai/gates.md` "Journey
  checkpoints", and says why in one line.
- **Cost if wrong**: a screen the journey misses carries a defect in Aqua or at `big` density
  (clipped text, a hit target under 48 px) that no gate sees.
- **How it is detected**: P1 step 6's explorer, which drives Aqua at `big` density; the vision lens
  on its screenshots; the tag sitting.
- **Therefore**: C24 names the journey and records it; a defect found later adds that screen's
  journey to the matrix as chunk work.

### R7P-03 · The sender's "test mode" and how tests supply the operator credential — low · flag S7S-10

- **Anchor**: `.ai/testing-strategy.md` §5 (BUILD-v2 §5.5: "the real sender in test mode +
  simulated push delivery over CDP + a recording fake subscription endpoint"); DESIGN-v25 §14.1
  "The sender's endpoints", "Sender auth"; extends R7-08 (routes and payloads defined once in
  `core`); `.ai/plan-v0.2.md` C22, C28.
- **The guess**: "test mode" is `trip reminders serve` run locally by the test, with a VAPID key
  pair and an operator credential generated for that run and passed through the same environment
  variables and CLI config file the deployment uses (the config pointed at a temporary directory),
  and every subscription's endpoint set to a recording fake, so no real push service is reached. No
  separate code path: the same binary and auth checks run. The recording fake is for face C and
  the CLI e2e only: a device part (C22, C28) runs the same local sender with real FCM subscription
  endpoints, which reach the emulator with a locally generated VAPID key (spike 3 §10–11;
  `.ai/plan-v0.2.md` C22 Device part).
- **Cost if wrong**: a credential path the tests don't exercise (a variable name, the CLI config
  file) breaks first at U1, in an owner sitting.
- **How it is detected**: C22's CLI e2e (unauthenticated call refused, the sha route with the
  operator credential); U1's acceptance from this machine; P1 step 8's rehearsal.
- **Therefore**: C22 states its test-mode setup in its report and uses the deployment's variable
  and file names, which U1 then records in DEPLOY (R7P-01).

### R7P-04 · The sealed queue's horizon length — medium · hand-off run 1 Q25

- **Anchor**: DESIGN-v25 §14.1 ("dummy items get a delivery time past the horizon and are replaced
  before it"); `.ai/plan-v0.2.md` C28 Acceptance ("a simulated horizon-length run"). DESIGN never
  sets the horizon's length, as a constant or a setting.
- **The guess**: C28 defines the horizon once in `core`, as the span the device computes the
  queue over, records the value and why as a Decision, and the no-dummy-push test advances the
  world clock (`world.advance`) by at least that length.
- **Cost if wrong**: a horizon shorter than a real gap between openings lets a dummy reach its
  delivery time before it is replaced, so a dummy push lands on the phone; a longer one only
  stores more items.
- **How it is detected**: C28's no-dummy-push test; the E4 night (P2, P3), where a dummy arriving
  shows in `dumpsys notification`.
- **Therefore**: C28 takes the guess and names the value in its report; stage 3's next pass sets
  it in DESIGN.

### R7P-05 · Where fix accuracy and drift are read for E6 — medium · hand-off run 1 Q36

- **Anchor**: `.ai/plan-v0.2.md` P5 ("fix accuracy and drift … the diagnostics values"), C25;
  DESIGN-v25 §16 (Location Service) and §21 phase 2. No diagnostics field shows a fix's accuracy
  or drift, and C25's face B read covers only `permissionState` and a watch count.
- **The guess**: C25 adds to the diagnostics page (and its face B read) the last fixes the
  `LocationService` received: each fix's reported accuracy in metres and its distance from the
  matched place, so drift is the spread of those distances over the dwell.
- **Cost if wrong**: P5's walk records only the owner's impression, and a check-in that fails on
  a noisy fix can't be told from a detection bug.
- **How it is detected**: P5's record lacking the values; the tag sitting's review of E6.
- **Therefore**: C25 takes the guess and names the fields in its report; P5 reads them there;
  stage 3's next pass confirms the diagnostics fields.

### R7P-06 · What the milestone explorer is — low · hand-off run 1 Q28

- **Anchor**: BUILD-v55 §5.3 ("at each milestone", unscripted goals); `.ai/testing-strategy.md`
  "Exploratory testing"; `.ai/plan-v0.2.md` P1 step 6, D2-19. `.claude/agents/` has no explorer
  type, and no source gives its tools, its budget or how its findings are filed.
- **The guess**: a `general-purpose` subagent with L0's brief: the build (the RC's local test
  build through `trip-drive`), the goals, a stop condition (each goal reached or abandoned with
  the friction noted, within the agent's context ceiling), done as a findings list L0 files as
  issues, zero findings a valid result; text first (`screen`, `inspect`), screenshots last.
- **Cost if wrong**: an explorer without a stop condition burns the unit's context; one with too
  narrow a brief misses the friction the owner then meets in the sitting.
- **How it is detected**: P1's report (explorer issues, and the agent's own stop reason); P7.
- **Therefore**: P1 step 6 writes the brief and keeps it with the report; if it works, a later
  pass may turn it into an agent file.
