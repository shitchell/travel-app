# Spec residue: stage 7 re-plan, pre-flight (s7-r1)

What the stage-7 pre-flight's decisions leave to the implementer, and the owner question one of them
defers. The findings (self-consistency `SC7-`, sequencing `SQ7-`, proportionality `PR7-`) are in
travel-data `docs/preflight/s7-r1/`; L0 triaged every one, and the decisions are applied in
DESIGN-v25 ("v25 changes"), BUILD-v55 §65 and DEPLOY-v14.

**Two fix rounds ran, the cap.** The frozen shas the lenses reviewed: travel-data `2f54819`,
travel-app `f30fc84`. Round 1 (s7-r1) lens verdicts: all three `buildable: true`; self-consistency
3 high / 6 medium / 5 low, sequencing 3 / 3 / 4, proportionality 2 / 4 / 3. Round 2, the re-review
(s7-r2, travel-data `docs/preflight/s7-r2/`, `SC7R2-` / `SQ7R2-` / `PR7R2-`): all three
`buildable: true`; self-consistency 0 high / 4 medium / 4 low, sequencing 0 / 3 / 0,
proportionality 0 / 1 / 2; every s7-r1 finding closed. The s7-r2 decisions are applied in place in
the same revisions (rows marked "(s7-r2)"); PR7R2-03 (`.ai/gates.md`'s mutation rows) is L0's.
What round 2 leaves is R7-11 onward. Ids `R7-NN`.

---

## Open items

### R7-01 · The Task's location-half field name — low · decision 1 (SC7-01)

- **Anchor**: DESIGN-v25 §14.1 "In the data" (the location half), §5.2 Task schema, GLOSSARY
  "Reminder".
- **The guess**: the implementer picks the field name (it names a Location id, an Activity id or a
  `geo` `{lat, lon, radius_m}`) and records it as a Decision. `where` keeps its meaning (zone and
  relevance) and never makes a reminder location-gated.
- **Cost if wrong**: a rename after data uses it is a schema migration across the deployment's
  data and the fixtures; a name that reads like `where` invites the two to be conflated.
- **How it is detected**: the chunk's review against §5.2 and §14.1; the validator's schema tests.
- **Therefore**: the first chunk that adds location reminders names it in its report's
  `hypotheses` and a Decision, before any data uses it. Blocks nothing.

### R7-02 · Padding step sizes and encoding — low · decision 7 (SC7-07, PR7-09)

- **Anchor**: DESIGN-v25 §10 "Padding steps", §10.2 relay row (padded sizes).
- **The guess**: the implementer chooses the step sizes and the padding encoding the receiver
  strips, recorded as a Decision, provided (a) the op step is one stated constant and (b) `trip build`
  checks the bundle budget on the padded size too.
- **Cost if wrong**: steps too coarse waste the bundle budget and relay bandwidth; too fine, sizes
  leak more about content. A git bundle that passes the budget but whose padded MQTT form doesn't is
  ruled out by (b).
- **How it is detected**: `trip build`'s budget check on the padded size; a test that git and MQTT
  agree on the budget verdict.
- **Therefore**: the relay chunk records the steps and the constant; changing them later is a
  Decision update. Blocks nothing.

### R7-03 · Check-in duration where §5.1's field is ambiguous — low · decision 14 (SC7-12)

- **Anchor**: DESIGN-v25 §16.2 items 4 (duration) and 5 (trip-day).
- **The guess**: duration is `end − at` when present, else the span `hours` or `window` gives where
  §5.1 makes that the field, else 0; trip-day is the local date in the zone the device reports. An
  item that carries both `hours` and `window`, or a kind §5.1 doesn't cover, is the implementer's
  call, recorded.
- **Cost if wrong**: a check-in sheet shows outside the intended span (early, late, or not at all
  for an undated item); "already visited this trip-day" suppresses one day too many or too few
  around midnight in a new zone.
- **How it is detected**: the check-in chunk's unit tests per kind; E6's walk (the sheet appears
  after the dwell).
- **Therefore**: the check-in chunk lists any case it decided in `hypotheses`. Blocks nothing.

### R7-04 · The theme contrast pairs — low · decision 15 (SC7-13)

- **Anchor**: DESIGN-v25 §15.8 "The pairs" (the token registry), `theme.font.*` keys,
  `levels: [built-in, catalog, device]`.
- **The guess**: the implementer chooses which token pairs get the live WCAG check (text on
  surface, and so on) and lists them in the token registry (for example a `contrast_with` field).
- **Cost if wrong**: a missing pair means no warning for an unreadable combination; the check is a
  warning, never a block, so nothing ships broken by it alone.
- **How it is detected**: the axe pass in the visual matrix (BUILD-v55 §5.3) catches real contrast
  failures in the shipped schemes; the settings chunk's review of the registry.
- **Therefore**: the token/settings chunk records the list; adding a pair later is a registry edit.
  Blocks nothing.

### R7-05 · Stuff To Do: row schema, the `now` View, section placement — medium · decision 16 (SC7-14)

- **Anchor**: DESIGN-v25 §15.2 "Sections are data", §15.4.
- **The guess**: the implementer chooses and records as Decisions the `things-to-do` row schema
  (what `starts_hours`, `due_hours`, `distance_km`, `kind` and the other fields mean, and when each
  is null), the `now` View's CEL `where` (from §15.4's prose rules), and whether a row matching
  several sections shows in each or only the first.
- **Cost if wrong**: the page sorts or groups in a way the owner doesn't expect; a null rule that
  hides rows hides things to do. Fixable in data and the View, no migration.
- **How it is detected**: the Stuff To Do chunk's fixtures and journey checkpoints; the tag
  sitting's look at the page.
- **Therefore**: the chunk records all three Decisions in its report before the journey baseline
  is taken. Blocks nothing.

### R7-06 · The push sender's DNS name and the server's paths — low · decision 9 (SQ7-02)

- **Anchor**: BUILD-v55 §9 (the sender deployment unit, interactive, early in v0.2 once
  `trip reminders serve` exists), DEPLOY-v14 (push sender, operator credential location).
- **The guess**: the deployment unit chooses the sender's host name under the deployment's domain,
  the install, config and state paths on the push sender's host, and the systemd unit's name, and
  records them in DEPLOY (and the host's change log). The server runs a pinned travel-app sha bumped
  at each tag with the pin.
- **Cost if wrong**: a name or path that clashes with an existing service on the host, or a host
  name that changes after `PUSH_SENDER_URL` is set, means the owner re-runs `gh variable set` and
  `pages.yml` re-runs; existing push subscriptions must re-subscribe.
- **How it is detected**: the unit's own checks in the sitting (TLS reachable, `limit_req` live, a
  test notify arrives); E7's rehearsal and E4 reaching the sender from the deployed app.
- **Therefore**: the unit picks and records them in DEPLOY before printing the owner's commands.
  Blocks nothing.

### R7-07 · The `reminders.digest_times` default — low · DESIGN apply (SC7-03)

- **Anchor**: DESIGN-v25 §15.5 Reminders / calendar row, §14.1 "Digest times".
- **The guess**: the default (a list of local times) is the implementer's, recorded as a Decision,
  defined once in `packages/core`. The digest itself is off by default, so the default only matters
  once a user enables it.
- **Cost if wrong**: a digest at an awkward hour until the user changes it; no data effect.
- **How it is detected**: the settings chunk's review; E4's overnight leg (the digest's arrival
  time goes into the release notes).
- **Therefore**: the chunk adding the setting records the default. Blocks nothing.

### R7-08 · The push sender's routes and payload shapes — low · DESIGN apply (SC7-03, PR7-08)

- **Anchor**: DESIGN-v25 §14.1 "The sender's endpoints" (subscribe; queue put / replace / delete
  by occurrence id; notify; sender-token registration; who calls each, with which credential).
- **The guess**: routes and payload shapes are the implementer's, defined once in `packages/core`
  and used by both the app and the CLI (`trip reminders serve`, `trip push`, `trip pair`).
- **Cost if wrong**: a shape change after the sender is deployed needs the server's pin bumped in
  step with the app; defining it once in `core` keeps the two from drifting.
- **How it is detected**: contract tests in `core` exercised from both sides; the deployment unit's
  test notify.
- **Therefore**: the sender chunk defines them in `core` and records them. Blocks nothing.

---

## Owner question deferred

### R7-09 · Who publishes the opt-in shareable feed — decision 6 (SC7-06, SQ7-06)

- **Anchor**: DESIGN-v25 §14.2 (the opt-in feed is built in phase 3), §21 phase 3; BUILD-v55 §9.
- **The question**: the feed's publisher is a new party that plaintext leaves to, a
  `travel-app:V11` value question. Which publisher is built, and the credential it needs, is decided
  then. v0.2 keeps `.ics` export only.
- **Why deferred** (Claude's reasoning, L0): marking items shareable needs the phase-3 editor;
  deferring the feed beside it keeps v0.2 headless-buildable and puts the question where it can be
  asked with the feature.
- **Therefore**: when phase 3 is planned, the owner is asked the publisher question (as a value
  trade-off, in plain words) before any feed work starts.

## Ownership notes

### R7-10 · Runtime rejection of non-allowlisted overrides is now owned — decision 22 (SQ7-09)

- **Anchor**: DESIGN-v25 §10 "Overrides may only name allowlisted hosts", §12.4 (lands with the
  join code, phase 2); residue `20-pages-deploy.md` C16-R11.
- **Now**: the v0.2 pairing (join code) item owns it; its acceptance: a join code with a
  non-allowlisted relay URL shows §10's message. C16-R11's half about the self-host nginx-include CSP
  headers still waits for a self-host deploy.

---

## Open items from fix round 2 (s7-r2)

### R7-11 · The bundle's rebase-generation field — low · s7-r2 decision 8 (SC7R2-04)

- **Anchor**: DESIGN-v25 §10 Bundle and Service worker, §12.3 "Which bundle wins", §13.2 Renames
  (the op-log rebase), GLOSSARY "Fold watermark".
- **The guess**: bundle ordering compares a rebase generation first, then the watermark; the op-log
  rebase increments the generation. The implementer names the field and where it lives (in the
  bundle, and its source of truth in the data repo's fold state), recorded as a Decision.
- **Cost if wrong**: a generation the rebase script doesn't increment leaves every device holding a
  pre-rebase bundle and rejecting every new one as older, until its cache is cleared by hand.
- **How it is detected**: a fold/bundle test across a simulated rebase (a post-rebase bundle with
  lower watermark sums wins); the rebase script's own check.
- **Therefore**: the chunk that adds the bundle's `watermark` ordering adds the generation with it
  and records the name. Blocks nothing until the first breaking v0 version with a log rebase.

### R7-12 · The E6 test trip's name and dates — low · s7-r2 decision 5 (SQ7R2-03, SC7R2-02)

- **Anchor**: BUILD-v55 §5.4 E6 leg, §9 test places; DEPLOY-v14 data-import table.
- **The guess**: the E6 walk's preparation adds a short test trip (marked test data) whose dates
  cover the walk day, holding the test Activity so it is an active trip's check-in candidate; the
  walk's clean-up removes it. Its name and dates are chosen in the walk's preparation, recorded in
  DEPLOY. The earlier dummy upcoming trip is gone from the deployment's data and nothing relies on it.
- **Cost if wrong**: dates that miss the walk day mean no check-in sheet and a wasted owner walk; a
  test trip left behind shows in the owner's "now" views.
- **How it is detected**: the walk's preparation checks the trip is active on the walk day (a
  `geo fix` route past the test place on the emulator); the clean-up's commit.
- **Therefore**: the E6 walk unit records the trip's name and dates before the walk and confirms
  its removal after. Blocks nothing.

### R7-13 · How the push sender's pin move reaches its host — medium · s7-r2 decision 3 (SQ7R2-01)

- **Anchor**: BUILD-v55 §9 (the sender deployment unit), §5.4 (the phone run, the pre-sitting
  check), stage 6 step 1.1 (the pre-tag pin bump); DEPLOY-v14 "Which build it runs". Supersedes
  R7-06's "bumped at each tag".
- **The guess**: the sender's deployed sha follows the release candidate, moving with each pre-tag
  pin bump, before the pre-sitting check. The bump is in a headless driver unit, and headless units
  get no new outside authority (BUILD §7.2), so they can't reach the sender's host. Decision 3 names
  when the sha moves, not how; this apply leaves the route to the deployment unit, recorded in DEPLOY:
  an interactive step at the bump (an extra owner-free interactive unit before the pre-sitting
  check, not in decision 4's list), or the server following the data repo's `trip-app.sha` itself
  (a timer on the host).
- **Cost if wrong**: the rehearsal and E4 run against a stale sender; a redeploy then needs an
  unplanned interactive session before the overnight leg.
- **How it is detected**: the pre-sitting check compares the sender's reported sha with
  `trip-app.sha`; E7's rehearsal reaching the sender.
- **Therefore**: the sender deployment unit picks the route and records it in DEPLOY before v0.2's
  pre-tag units are planned. L0 may prefer to decide it.

### R7-14 · The mutation-floor gate script lags BUILD-v55's rule — low · decision 17, s7-r2 decision 2 (PR7R2-02, PR7R2-03)

- **Anchor**: BUILD-v55 §5.6 (mutation row: the tag blocks only below `floor − 1.0`; the floor
  becomes max(floor, the tag's score); only (d) lowers it); `.ai/gates.md` and
  `.ai/mutation-floor.json` (updated with this pass: `tolerance`, `policy`);
  `scripts/gates/mutation-floor` (not updated).
- **The guess**: the script still compares the score with the floor directly and ignores the
  tolerance and the max-floor rule; `blocking` stays `false` (`tests/` `deferred-gates.bats` asserts
  it) until the gate turns on in v0.2.
- **Cost if wrong**: the v0.2 tag blocks on a score within the tolerance, or the floor falls at a
  tag.
- **How it is detected**: the v0.2 pre-tag unit's mutation run; the deferred-gates bats when
  `blocking` flips.
- **Therefore**: the v0.2 plan gives the script change (tolerance, ratchet, `blocking: true` and its
  bats) to the chunk or pre-tag unit that turns the mutation gate on.

---

## Standing instruction for implementers

When you hit one of these: **do not guess silently.** Record the choice in the chunk report's
`hypotheses` (and `residueCited` with the item id), or in the chunk's own residue file
(`.ai/residue/<chunk>.md`), and proceed.
