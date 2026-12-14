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
- **How it is detected**: P1b step 6's explorer, which drives Aqua at `big` density; the vision lens
  on its screenshots; the tag sitting.
- **Therefore**: C24 names the journey and records it; a defect found later adds that screen's
  journey to the matrix as chunk work.

### R7P-03 · The sender's "test mode" and how tests supply the operator credential — low · flag S7S-10

- **Anchor**: `.ai/testing-strategy.md` §5 (BUILD-v2 §5.5: "the real sender in test mode +
  simulated push delivery over CDP + a recording fake subscription endpoint"); DESIGN-v25 §14.1
  "The sender's endpoints", "Sender auth"; extends R7-08 (routes and payloads defined once in
  `core`); `.ai/plan-v0.2.md` C22a, C22b, C28.
- **The guess**: "test mode" is `trip reminders serve` run locally by the test, with a VAPID key
  pair and an operator credential generated for that run and passed through the same environment
  variables and CLI config file the deployment uses (the config pointed at a temporary directory),
  and every subscription's endpoint set to a recording fake, so no real push service is reached. No
  separate code path: the same binary and auth checks run. One exception, L0's call D2-32 (hand-off run 2 Q17): an
  injected clock seam, present only in test mode, so C28's test can advance the sender's delivery
  loop with the page's clock; the deployed sender runs on the real clock. The recording fake is for face C and
  the CLI e2e only: a device part (C22c, C28) runs the same local sender with real FCM subscription
  endpoints, which reach the emulator with a locally generated VAPID key (spike 3 §10–11;
  `.ai/plan-v0.2.md` C22c Device part).
- **Cost if wrong**: a credential path the tests don't exercise (a variable name, the CLI config
  file) breaks first at U1, in an owner sitting.
- **How it is detected**: C22a's CLI e2e (unauthenticated call refused, the sha route with the
  operator credential); U1's acceptance from this machine; P1c step 8's rehearsal.
- **Therefore**: C22a (and C22b for the clients) states its test-mode setup in its report and uses the deployment's variable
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

- **Anchor**: `.ai/plan-v0.2.md` P5 ("fix accuracy and drift … the diagnostics values"), C25a;
  DESIGN-v25 §16 (Location Service) and §21 phase 2. No diagnostics field shows a fix's accuracy
  or drift, and C25a's face B read covers only `permissionState` and a watch count.
- **The guess**: C25a adds to the diagnostics page (and its face B read) the last fixes the
  `LocationService` received: each fix's reported accuracy in metres and its distance from the
  matched place, so drift is the spread of those distances over the dwell.
- **Cost if wrong**: P5's walk records only the owner's impression, and a check-in that fails on
  a noisy fix can't be told from a detection bug.
- **How it is detected**: P5's record lacking the values; the tag sitting's review of E6.
- **Therefore**: C25a takes the guess and names the fields in its report; P5 reads them there;
  stage 3's next pass confirms the diagnostics fields.

### R7P-06 · What the milestone explorer is — low · hand-off run 1 Q28

- **Anchor**: BUILD-v55 §5.3 ("at each milestone", unscripted goals); `.ai/testing-strategy.md`
  "Exploratory testing"; `.ai/plan-v0.2.md` P1b step 6, D2-19. `.claude/agents/` has no explorer
  type, and no source gives its tools, its budget or how its findings are filed.
- **The guess**: a `general-purpose` subagent with L0's brief: the build (the RC's local test
  build through `trip-drive`), the goals, a stop condition (each goal reached or abandoned with
  the friction noted, within the agent's context ceiling), done as a findings list L0 files as
  issues, zero findings a valid result; text first (`screen`, `inspect`), screenshots last.
- **Cost if wrong**: an explorer without a stop condition burns the unit's context; one with too
  narrow a brief misses the friction the owner then meets in the sitting.
- **How it is detected**: P1b's report (explorer issues, and the agent's own stop reason); P7.
- **Therefore**: P1b step 6 writes the brief and keeps it with the report; if it works, a later
  pass may turn it into an agent file.

### R7P-07 · `trip pull`'s commit and push against travel-data's git hooks — medium · hand-off run 2 Q9

- **Anchor**: `.ai/plan-v0.2.md` C20 (`trip pull` "commits, pushes, and retries a rejected push"),
  P6; DESIGN-v25 §12.3, §11.4; travel-data `lefthook.yml` (a conventional `commit-msg` check; a
  `pre-push` that, on pushes to `main`, runs approval-check, then ci-checks unless the pushed tree
  already passed); S7P-05 (`trip pull`'s own push, routed to stage 3).
- **The guess**: `trip pull`'s commit message is conventional, so it passes `commit-msg` (C20
  asserts it). The hooks run only where `lefthook install` ran: on the sender's host (if U1 puts
  `trip pull` on a timer there) none run; in L0's travel-data checkout (P6) they run, and a relayed-ops
  commit touches only `relayed-*`, which approval-check doesn't hold for approval. "Retries a
  rejected push" covers only the remote refusing a non-fast-forward; a local hook's refusal is
  reported and not retried, and `trip pull` exits non-zero with the hook's output.
- **Cost if wrong**: P6's `trip pull` stops on a hook refusal and the visit op stays in the
  persistent session until L0 handles it by hand; a retry loop on a hook refusal never ends.
- **How it is detected**: C20's `trip pull` cases (stubbed remote); P6's run in L0's checkout.
- **Therefore**: C20 takes the guess and states it in its report; stage 3 settles the push with
  S7P-05.

### R7P-08 · Where the legs' join code is kept — medium · hand-off run 2 Q12

- **Anchor**: DESIGN-v25 §12.4 ("Re-pairing rotates the room and key. Secrets live only on devices
  (`CR1`)"), §11.4 secrets table (relay credentials and push sender token, "re-pair rotates");
  `.ai/plan-v0.2.md` D2-30, D2-31 (one `trip pair` at P1c step 8; P2 pairs the phone with the same
  code; P6 drains with `trip pull`). No source says where the operator keeps a printed join code,
  or where the CLI keeps the room and key `trip pull` uses.
- **The guess**: `trip pair` keeps its pairing (room, key, relay account, push token) in the
  operator's CLI config, where `trip pull` and `trip push` read it, and writes the printed join
  code to a file beside the test token (`~/.config/trip/`, mode 600, outside both repos; name C22c's).
  C22c's install-and-pair command and P2's phone pairing read that file; nothing commits it (the data
  build refuses a join code, DESIGN-v25 §9 check 8).
- **Cost if wrong**: P2 can't pair the phone without a new `trip pair`, which rotates the room and
  breaks the emulator's pairing; or P6's drain reads a different room than the phone publishes to,
  and the visit op never arrives through the relay.
- **How it is detected**: U1 (the command reads the stored code); P1c step 8's push leg; P2's
  stored items for the phone; P6's `trip pull`.
- **Therefore**: C22c takes the guess, names the file in its report, and U1 records it in DEPLOY
  (R7P-01); stage 3 confirms the CLI's pairing state.

### R7P-09 · The test Task's time inside the rolling test-trip window — low · hand-off run 2 Q20 · **closed** (plan D2-39: a one-off added in the P2 session)

- **Anchor**: `.ai/plan-v0.2.md` P2 preparation, D2-10, D2-34 (dates: the prep day to 14 days
  later); BUILD-v55 §5.4 (a) (E4: a sealed-queue reminder delivered overnight); R7-12 (the trip's
  name and dates). The prep unit runs before the owner picks the E4 night, so no single due time
  is known.
- **The guess**: the test Task repeats daily (C18's `CH1` subset) at a fixed early-morning hour
  over the window, with no location half, so whichever night is E4 has one queued occurrence; the
  test trip's name marks it as test data. P2's record names the occurrence expected that night.
- **Cost if wrong**: the owner's phone gets one test notification every night until P6 removes
  the trip; a one-off time set for a guessed night misses the actual E4 night and E4 records
  nothing.
- **How it is detected**: P2's stored items (one occurrence for the night); P3's read.
- **Therefore**: the P2 prep unit takes the guess and names the hour in its report; if nightly
  notifications bother the owner, P2's session skips the remaining occurrences by override.

### R7P-10 · Deploying `pages.yml` at the release tag — medium · hand-off run 2 Q23 · **closed** (plan D2-40: dispatch on `main` while its head is the tagged sha)

- **Anchor**: `.ai/plan-v0.2.md` P7, C17 item 5, D2-35; `.github/workflows/pages.yml`
  (`workflow_dispatch`, `deploy` job in the `github-pages` environment); `packages/app/src/deploy/
version.ts` (`describe` from `git describe --tags --always`). Read 2026-12-14 with `gh api`: the
  `github-pages` environment has a custom deployment policy allowing only the branch `main`, so a
  dispatch at `--ref v0.2.0` builds but its deploy job is refused.
- **The guess**: in P7 (owner present), before the dispatch, the environment gains a tag rule for
  `v*` (`gh api -X POST repos/<owner>/<repo>/environments/github-pages/deployment-branch-policies
-f name='v*' -f type=tag`, run by the owner or by Claude in that interactive session, as
  v0.1's sitting enabled Pages and set the variables, BUILD-v55 §3.1), recorded in the tag's record; once added, it
  serves every later release.
- **Cost if wrong**: the deployed `describe` stays at the pre-tag sha's form and P7's acceptance
  fails, or a later `main` push without `.ai/`-only paths redeploys over the tag's build.
- **How it is detected**: P7's `version.json` read; the `deploy` job's refusal in the run log.
- **Therefore**: P7 checks the policy first and adds the rule with the owner present; if adding it
  is unwanted, P7 accepts `version` (the highest tag merged) as the name and records that
  `describe` reads `v0.2.0-N-g…`, and stage 3's next pass settles which field names the release.

### R7P-11 · BUILD's "no launcher script" and C17's oversight launcher — low · lens review SC-06

- **Anchor**: BUILD-v55 §3.1 ("no launcher script"); `.ai/plan-v0.2.md` C17 item 3 (a launcher
  under `scripts/` that starts oversight and usage-review sessions from the main checkout), D2-45.
  BUILD's sentence doesn't say whose start it rules out.
- **The guess**: §3.1's "no launcher script" is about L0, which the driver or the owner starts;
  C17's launcher serves oversight and usage-review sessions only and never starts L0 (D2-45).
- **Cost if wrong**: if BUILD meant every session, C17 item 3 builds machinery stage 3 then
  removes, and oversight sessions go back to starting wherever the caller stands, outside the
  ceiling hook.
- **How it is detected**: stage 3's next pass reading §3.1 against C17 item 3.
- **Therefore**: C17 builds the launcher as scoped; stage 3's next pass words §3.1 to say it means
  L0.
