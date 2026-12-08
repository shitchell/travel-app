# Stage 4 transcription flags: the v0.1 plan (worker 3)

Flags raised while transcribing `.ai/plan-v0.1.md` from BUILD v51 §8 (the draft v0.1 plan table, its
Dependencies and Two repos paragraphs), DESIGN v23, `.gvp/library/` and `.ai/residue/stage3.md`,
under the instruction "Transcribe, do not re-derive … Where you find yourself inventing, stop and
flag it". `material: yes` = a design defect stage 3 must fix; `material: no` = an implementer would
meet it on the item's first run, or the source already routes it (G-PI/3's cap: `minor` for
anything discovered on the first run of the item).

Count: 12 flags, 1 material.

---

### F-01 · The pin rule: BUILD §8 "Two repos" against residue R-08 — material: yes

- **Where:** plan header, "Merge rule for two-repo chunks"; every item after C9 that might touch the
  fold, the clock-skew constant or the bundle schema.
- **Source shortfall (contradiction):** BUILD §8 "Two repos" says "a travel-app chunk that changes
  schemas, the fold, `trip build` or `trip validate` stays single-repo, and travel-data keeps
  validating and building with its pinned CLI, until a chunk's data side needs the newer one".
  Residue R-08's guess says the opposite for the fold: "any change to the fold, the clock-skew
  constant or the bundle schema counts as 'the data needs a newer CLI', so that chunk is two-repo and
  bumps the pin", and its "Therefore" tells chunk L1s to act on that. Both are stage-3 outputs; an
  L1 touching the fold gets two rules. R-08's cost (the app and the data CI folding differently, seen
  only at the release e2e run) is not small.
- **What I did:** transcribed BUILD's rule (BUILD wins) and noted R-08 against it in the header. No
  v0.1 item after C9 is planned to change the fold (C10 is two-repo anyway), so the conflict bites
  only if an L1 finds it must; it is still two contradicting instructions for the same situation.
- **Left open:** which rule governs the label move for a fold, clock-skew-constant or bundle-schema
  change.

### F-02 · M1 implements no recorded Decision — material: no

- **Where:** M1, Decisions field.
- **Source shortfall:** no Decision ID found. `.gvp/library/build.yaml` holds `build:D1`–`build:D8`;
  none records `wait-ci` following a superseded run through the compare API, or `guard-git` allowing
  the `repo:*` label move. BUILD §3.1 and §7.2 carry both as text only.
- **What I did:** listed the nearest, `build:D1` (issues stay; local merge; red `main`) and
  `build:D4` (the driver), marked as nearest, not as the implemented Decision. M1 touches `scripts/`
  and `.claude/hooks/`, not `packages/core`, so the commit-msg `Refs:` rule (BUILD §7.1) doesn't
  force a ref.
- **Left open:** whether the superseded-run rule is a Decision worth recording (L1 may add it under
  BUILD §8's override of cairn's "update the design doc" step: new decisions go to `.gvp/` plus a
  residue entry).

### F-03 · How the fold tells an importer's ops: residue R-09 against `design:D120`/`design:D128` — material: no

- **Where:** C7 (Residue, Decisions), C9 (Residue).
- **Source shortfall (contradiction):** R-09's guess is "machine-made ops carry an explicit marker in
  the op (an `actor` kind), set by the importer and seeders, rather than a list of device ids".
  The library already decides part of this: `design:D120` "an importer writes under its own device
  id, which the fold treats as machine-made (D194)", and `design:D128` "a seeder's `seeded_from`
  mark, D185, or an importer's device id, D194". The library is the authority on decisions, and it
  doesn't say how the fold knows a device id is an importer's, which is the real gap R-09 names.
- **What I did:** cited both; R-09 makes C7 the definer and C9 the user, which the plan keeps.
- **Left open:** C7 follows `design:D120` (device id, with a way to know which ids are importers')
  or records a Decision change to an explicit marker.

### F-04 · C8's boundary, and who builds `trip pair --github` — material: no

- **Where:** C8 (Deliverable, Depends on); C15; Dependency check rows for C8 and C15.
- **Source shortfall:** C8 is "CLI completed (every core op `--json`)", and the Dependencies
  paragraph says "C8 grows with each core chunk" with no predecessor named. Nothing says which
  commands C8 adds at its own merge beyond what C1–C7 already added; `trip import` (C9) and
  `trip build` (C10) come after C8, so "completed" can't include them. DESIGN §21 phase 1's CLI list
  includes `pair --github` (`design:D109`: the CLI prints the PAT QR); neither C8's nor C15's row
  names it, and C15's journey needs a PAT QR to scan.
- **What I did:** transcribed C8 as written with no edge drawn (dotted in the graph); did not assign
  `pair --github` to an item.
- **Left open:** C8's command set at merge; the owner of `trip pair --github` (C15 is the natural
  reader of the row, but the row doesn't say so).

### F-05 · Acceptance commands not named in the source — material: no

- **Where:** C1 (the CSP-strict browser test), C2 (contract tests), C3 (the newer-schema refusal),
  C5 (time/CEL goldens: BUILD §5.6's golden row lists `resolve --explain`, ICS, CSP and manifest
  only), C9 ("u/i round-trips"), C16 (the per-config build that writes `dist/version.json`).
- **Source shortfall:** the outcome is observable in each row, but no command is named.
- **What I did:** wrote "not named in source" in each, pointing at the nearest tier command in BUILD
  §5.6 where one exists, without choosing.
- **Left open:** each L1 names its command in its report's `acceptance.command` (BUILD §4.3).

### F-06 · C1's deferred gate lists checks that need C3 and C5 — material: no

- **Where:** C1 (gates activated); Dependency check row C1.
- **Source shortfall (forward dependency, in gate text):** BUILD §6's deferred table puts `trip
validate` in travel-app's `ci-checks` at trigger C1, describing it as "(invalid data; dangling refs;
  CEL types; a `repeat` outside the `CH1` subset …)". Dangling refs need the loader (C3) and CEL type
  checks need the CEL env (C5), both later than C1. C1's own acceptance (a broken fixture; a
  `$dynamicRef` schema) doesn't need them, so C1 itself isn't blocked.
- **What I did:** transcribed C1's acceptance as written; recorded the gate's later checks as
  growing with C3/C5/C6, not as C1's.
- **Left open:** whether the gate's description is meant as its final scope (filled in by C3, C5, C6)
  or C1's.

### F-07 · `pnpm test:device` and `pnpm test:mutate` are owned by no item — material: no

- **Where:** C11 (device part command); plan header, stage-6 pre-tag driver unit; Dependency check.
- **Source shortfall (artifact owned by no item):** BUILD §5.6 names `pnpm test:device` (device tier)
  and `pnpm test:mutate` (mutation; the mutation tool's score ≥ floor). Neither script exists in
  `package.json` today (it has `test`, `test:golden`, `test:cli`, `test:e2e`), and no plan item is
  named as creating either. C11 is the first item with a device part; the pre-tag driver unit is the
  first mutation run (residue R-05).
- **What I did:** named the commands as BUILD does and flagged them.
- **Left open:** C11 (for `test:device`) and some item before stage 6 (for `test:mutate`, plus
  installing the mutation tool) taking them on.

### F-08 · `trip-drive`'s basic verbs have no owner; edges to C12 are unnamed — material: no

- **Where:** C0, C11, C14, C15; Dependency check rows for C11, C14, C15.
- **Source shortfall (possible forward dependency; unnamed edges):** BUILD §5.3 lists `tap`, `fill`,
  `tab`, `back`, `scroll-to`. C0's row gives `trip-drive` only `screen` and the world verbs; C12's
  row is "completed (gestures, notifications, fake camera, …)". If the basic verbs are C12's, C11's
  "flush on reconnect" journey (an edit made offline) needs a later item, unless C11 makes the edit
  through the bridge (C0's stub). C14's "rate 4/5" journey and C15's "pair via the fake camera" use
  C12's verbs and fake camera, but the Dependencies paragraph names neither C14→C12 nor C15→C12
  (C12 comes earlier, so these are unnamed, not forward).
- **What I did:** kept BUILD's order and edges; flagged the gap. Nothing reordered.
- **Left open:** which item owns the basic verbs (C0 is the reading that keeps every edge backward);
  whether C14 and C15 should name C12.

### F-09 · Residue widens acceptance beyond BUILD's rows — material: no

- **Where:** C10 (R-10), C16 (R-04, R-12).
- **Source shortfall (BUILD vs residue):** R-10 asks C10 to run `scripts/e2e/run` "in the release
  form as part of its acceptance"; BUILD's C10 row names only the sandbox race test. R-04/R-12 ask
  C16 for four bite cases (a config key, the adapter's host, `extraHosts`, a plugin host); BUILD's
  C16 row and deferred table name one ("a CSP host the list doesn't name").
- **What I did:** transcribed BUILD's acceptance (BUILD wins) and cited the residue items under
  Residue, so the L1 sees both.
- **Left open:** whether the residue's extra cases are part of acceptance or residue guidance.

### F-10 · DESIGN §21 phase-1 scope no item owns — material: no

- **Where:** Dependency check, section 3.
- **Source shortfall (artifacts owned by no item):** DESIGN §21 phase 1 lists, with no BUILD row
  naming them: `registerDefaults` and the plugin entry point ("built-ins use it"; `design:D97`); settings
  edited as validated raw JSON; a fake `Transport` (Tests list; though `design:D190` says an
  interface with no caller is declared as a type only in phase 1); and CLI `set`, `settings`,
  `apply-ops`, `fmt` by name (C8 says "every core op"; `apply-ops --dry-run` appears in C10's
  travel-data checks).
- **What I did:** listed them; assigned none.
- **Left open:** C13 (plugin entry point, raw-JSON settings) and C8 (the commands) are the natural
  readers; none of these is in the stage-6 exit ("Done when"), so the exit is not blocked.

### F-11 · BUILD names R-01 to R-06; the residue file holds R-01 to R-12 — material: no

- **Where:** plan Residue fields (C9, C10, C16 cite R-07 to R-12).
- **Source shortfall:** BUILD v51's status line says what stays open is "`.ai/residue/stage3.md` (R-01
  to R-06)"; the file adds R-07 to R-12 as round-3 findings "not yet cited from DESIGN or BUILD".
- **What I did:** cited the residue file directly for R-07 to R-12.
- **Left open:** nothing for the plan; BUILD's next revision may cite them.

### F-12 · Text left out or generalized for the genericness gate — material: no

- **Where:** C15 Deliverable; M1 Deliverable; C9 Deliverable; C2; C4; plan header (skill name).
- **Source shortfall:** none in the design; the tracked-path vocabulary gate refuses some of BUILD's
  words.
- **What I did:** C15's PAT payload prefix (BUILD §8 C15 row, a lowercase prefix ending in `1:`) is
  left out and pointed at; the owner label's literal name is replaced by "the owner label
  (machine-local, `git config trip.ownerLabel`)"; the deployment's adapter is named generically; the
  GitHub owner in `Refs …/travel-app#<n>` is written `<owner>`; the mock library's acronym is written
  out ("mock service worker"); C4's property noun is written "merging is idempotent"; the cairn
  subagent-driven skill is named in words, not by its hyphenated id.
- **Left open:** nothing; the L1 reads the exact words in BUILD §8.
