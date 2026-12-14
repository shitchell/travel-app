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
  separate code path: the same binary and auth checks run.
- **Cost if wrong**: a credential path the tests don't exercise (a variable name, the CLI config
  file) breaks first at U1, in an owner sitting.
- **How it is detected**: C22's CLI e2e (unauthenticated call refused, the sha route with the
  operator credential); U1's acceptance from this machine; P1 step 8's rehearsal.
- **Therefore**: C22 states its test-mode setup in its report and uses the deployment's variable
  and file names, which U1 then records in DEPLOY (R7P-01).
