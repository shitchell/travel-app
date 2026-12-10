# Spec residue: stage 4 (Prepare)

What stage 4's hand-off test (run 1, `.ai/prepare/s4-handoff-r1.md`; run 2,
`.ai/prepare/s4-handoff-r2.md`), its lens review (`.ai/prepare/s4-lens-review.md`) and its
transcription flags (`.ai/prepare/s4-flags.md`) found the sources silent on: behaviour, not
ownership. Ownership gaps were assigned in the plan (`.ai/plan-v0.1.md`, "Deviations from BUILD §8");
questions the sources answer were transcribed there with citations. **Run-1 entries (R4-01 to R4-13)
are here because the sources were silent and stage 4 may not invent behaviour** (ai-infra
`phases/04-prepare.md` "Do NOT do here": "Do not invent content the design lacks — flag it and route
it back"), **not because run 1 was capped**: only run 2 is capped (BUILD §2 row 4). Run-2 entries
start at R4-14. Each entry below is a guess an implementer takes and records, not a decision: the
design documents change only in stage 3 (BUILD §8, the paragraph overriding cairn-sdd step 6). Ids
are `R4-NN`, separate from stage 3's `R-NN` (`.ai/residue/stage3.md`) and the device owner's
`R1`–`R4`; cite the file with the id.

---

## Open items

### R4-01 · What C0's blank page shows for `kill` and token injection — low · hand-off Q5

- **Anchor**: BUILD-v51 §8 C0 row ("each world verb is watched taking effect on the blank page in
  Playwright"); §5.3 (`kill`: "close all pages, then a cold SW start"); §4.5 (the token is injected
  through the test bridge).
- **The guess**: C0's blank page is a test fixture page that loads the bridge stub and registers a
  minimal service worker, so each verb has something to act on. `kill` is watched as: every page
  closed, then a new page whose service worker reports a new start (a start id or time read through
  the bridge differs from the one before). Token injection is watched as: the bridge's read of the
  stored token returns the injected value (or its presence, if C0 chooses to redact). `offline` /
  `online` and `clear-storage` are watched as a fetch that fails and then succeeds, and a stored
  value that is gone after the verb.
- **Cost if wrong**: C11 finds a verb that "took effect" on the blank page does not act on the real
  app shell (no cold service-worker start, the token not reaching the `github` source), and reworks
  the verb in C0's code. Rework in the seam only.
- **How it is detected**: C11's journeys (offline render, flush on reconnect, reinstall), which use
  every C0 world verb against the real app shell, at C11's merge.
- **Therefore**: C0 takes the guess, names each verb's observation in its acceptance output, and
  records it in its report's `hypotheses`. Blocks nothing.

### R4-02 · What date the demo dataset's "upcoming trip" is upcoming from — low · hand-off Q7

- **Anchor**: DESIGN-v23 §21 phase 1 ("The demo dataset includes an upcoming trip, so the 'now'
  features have a live date range"); `design:D194`; BUILD-v2 §5.5 (`trip demo --seed N`, a
  deterministic synthetic dataset), carried in `.ai/testing-strategy.md` §5.
- **The guess**: the trip's dates are computed relative to the clock the command runs under (the
  CLI's clock, which tests fix; in the app, the bridge's `world.setClock`), so "upcoming" holds on
  any day, and `--seed N` plus a fixed clock gives byte-identical output for goldens. **How tests fix
  the CLI's clock** (run 2, Q11; no flag or variable is named by the sources): `trip demo` takes the
  `--at <iso>` option face A already names for "as of a time" (`trip now --at <iso> --tz <zone>`,
  BUILD-v2 §5.1), defaulting to the real clock; goldens and CLI tests always pass it. C0 names the
  option in its acceptance output.
- **Cost if wrong**: if the dataset's dates were meant to be fixed, goldens that read "now" drift
  with the real date, or the trip stops being upcoming after its date passes. Rework in `trip demo`
  and the goldens that read it.
- **How it is detected**: a golden or journey that depends on "now" changes output from one day to
  the next (C5's goldens and C6's `resolve --explain` goldens, then any journey reading the trip
  page from C14).
- **Therefore**: C0 takes the guess and records it in its report. Blocks nothing.

### R4-03 · What the GitHub mock's "refs" covers — low · hand-off Q13

- **Anchor**: BUILD-v51 §8 C2 row ("… `content.sha`, refs; fixtures transcribed from spike 1");
  §5.5 (the fixture list, which has no refs response); `.ai/spikes/1-github-round-trip.md` §2–§3.
- **The guess**: "refs" is the `ref` query parameter on contents reads (the app reads the bundle
  from the `bundle` branch, DESIGN §10.1 `source.branch`; it writes ops to `main`), so the mock keeps
  content per branch. Spike 1 recorded no branch-specific response, so these handlers follow the
  same response shapes as the recorded ones, and the contract test marks them as not transcribed.
- **Cost if wrong**: if "refs" meant the git refs API (`git/refs`), the app has no handler for a
  call it makes, which shows at once as an unhandled request in a test. Rework in the mock only.
- **How it is detected**: C11's journeys (the app reads the bundle and flushes ops through the
  mock), at C11's merge; an unhandled request fails the test.
- **Therefore**: C2 takes the guess and records it in its report. Blocks nothing.

### R4-04 · How the fold knows a device id is an importer's — low · hand-off Q17 (the part the library leaves open)

- **Anchor**: `design:D120` and `design:D128` (an importer writes under its own device id, "which
  the fold treats as machine-made"); `design:D194` (a minted importer device ULID); DESIGN-v23
  §13.3 ("each run mints a new device ID"). The marker itself is settled by the library (L0's
  decision, `.ai/prepare/s4-flags.md` S4-F05); residue R-09's `actor` kind is rejected.
- **The guess**: `trip import` records each importer device ULID it mints in a tracked data-repo
  record (a list of machine device ids) in the same commit as the import's records and ops; the fold
  reads that record and treats every op from a listed device as machine-made.
- **Cost if wrong**: C7's skip rule and C9's importer disagree on where the list lives; importer ops
  overwrite a person's edit, or are wrongly applied over set fields. Rework in C7 and C9 only.
- **How it is detected**: C7's acceptance ("a re-run importer's ops over set fields leave the
  quarantine empty", with a synthetic importer device), then C9's acceptance (the import validates
  and round-trips; a re-run import over a person's edit leaves the edit, stage3 R-09's detection).
- **Therefore**: C7 defines where the fold learns the importer ids and records it in its report; C9
  uses it. Blocks nothing.

### R4-05 · What "u/i round-trips" checks, and its command — low · hand-off Q22

- **Anchor**: BUILD-v51 §8 C9 row ("the import validates; u/i round-trips"); travel-data DEPLOY v12
  "Data import (phase 1, this deployment's importer)", the row mapping the source notes' `u`/`i`
  values to `ratings/usage.json` and `importance.json`, "written as ops (migration device ULID);
  duplicates → `instance`".
- **The guess**: every `u` and `i` value read from the deployment's source notes, imported as ops,
  then folded (`trip apply-ops`, the local preview, C8) comes out with the same value for the same
  role, model and instance in the folded rating tables; a duplicate becomes its own `instance`. The
  check is a test beside the adapter in `travel-data/migrate/`, run with the pinned CLI, comparing
  the adapter's parsed values with `trip resolve --json` on the folded result. "Back" means read back
  from the folded tables, not re-written into the notes' format.
- **Cost if wrong**: if a reverse export to the notes' format was meant, C9 lacks a writer. Rework
  in the adapter only; no data changes.
- **How it is detected**: C9's review (a lens reads the acceptance against BUILD's row), at C9's
  merge.
- **Therefore**: C9 takes the guess, names the command in its report's `acceptance.command`, and
  records the reading in `hypotheses`. What runs a test "beside the adapter" when travel-data has no
  node toolchain: R4-23. Blocks nothing before C9.

### R4-06 · The sibling-checkout path without an agent `git config` write — low · hand-off Q23

- **Anchor**: stage3 R-12 (the pinned-CLI build names travel-app's main checkout by an absolute
  path in local git config); BUILD-v51 §6 tail (`git -C ../travel-app archive <sha>`); §7.2
  `guard-git` (no `git config` write is on any agent's allowlist; `classify.mjs` treats a config set
  as mutating).
- **The guess**: the pinned build finds travel-app's main checkout without a config write: from a
  travel-data worktree, `git rev-parse --path-format=absolute --git-common-dir` names the main
  checkout's `.git`, whose parent's sibling is `travel-app`. R-12's git-config key is the fallback,
  set once by the owner (as `trip.ownerLabel` and `trip.ntfyUrl` were set in stage 0), since no
  agent may write git config.
- **Cost if wrong**: the local pinned build fails in a chunk worktree (seen at once), and C9 stalls
  until the owner sets the key in an interactive session.
- **How it is detected**: C9's first pinned build in its travel-data worktree.
- **Therefore**: C9 takes the guess and records it with R-03's cache layout. Blocks nothing before
  C9.

### R4-07 · Where the app shell gets the data repo's coordinates before pairing and `config.json` — medium · hand-off Q28

- **Anchor**: DESIGN-v23 §10.1 (with an empty `config.json` "git or file sources entered at
  pairing"; runtime precedence: pairing (source repo) overrides `config.json`'s infra defaults);
  BUILD-v51 §4.5 (the integration suite injects the token through the test bridge); §8 C11 (the app
  shell), C15 (pairing), C16 (`config.json`).
- **The guess**: C11 stores the source (`kind`, `repo`, `branch`) in the same device-setting place
  pairing will write in C15, and test builds set it through the bridge together with the token (C0's
  token-injection verb carries both). C16's `config.json` `source` then fills it as the default
  offered at pairing.
- **Cost if wrong**: C15 or C16 stores or reads the source elsewhere and C11's storage is reworked.
  Rework in the app shell's source setup; no data changes.
- **How it is detected**: C15's pairing journey (the paired source is what the app reads), and C16's
  empty-config boot test, at their merges.
- **Therefore**: C11 takes the guess and records it in its report; C15 and C16 read it. Blocks
  nothing.

### R4-08 · What serves the bundle and receives the flush in the journeys and on the emulator — medium · hand-off Q29

- **Anchor**: BUILD-v51 §8 C11 (journeys; device part: offline render and the flush on the
  emulator); §5.5 (the GitHub mock); §5.4's first device note (the WebAPK "minted for a `localhost`
  origin through `adb reverse`"); DESIGN-v23 §21 phase 1 Tests (a fake `Source`).
- **The guess**: the C2 mock in both places. In Playwright journeys the test build answers GitHub
  calls through the mock's handlers; on the emulator the same test build is served from this
  machine on `localhost` through `adb reverse` (BUILD §5.4, as spike 3 minted its WebAPK), with the
  mock answering the same way. The `travel-data-e2e` sandbox is not used by C11 (it is C10's test
  route, BUILD §4.5). How the mock's handlers reach the browser beside the app's own service worker:
  R4-20.
- **Cost if wrong**: if the device part was meant to flush to real GitHub, C11's device part needs
  the sandbox route and a token. Rework in C11's device setup.
- **How it is detected**: C11's device-part run (a flush that reaches nothing fails), at C11's
  merge; the real-GitHub path is shown by the release e2e and the pre-tag phone run (plan "End
  condition").
- **Therefore**: C11 takes the guess and records it. Blocks nothing.

### R4-09 · How `pnpm test:e2e` runs "op → fold → bundle" — medium · hand-off Q35 (run 2: Q24)

- **Owner** (run 2, L0's decision on lens finding SEQ-05; plan D-23): **C11 builds this harness**,
  since C11's "reinstall → same state from the bundle" journey is the first to need a new bundle
  after a flush; C14 reuses it.
- **Anchor**: BUILD-v51 §8 C11 row ("reinstall (clear storage) → same state from the bundle"), C14
  row ("journeys: rate 4/5 → op → fold → bundle"); DESIGN-v23 §10
  ("The app shows `fold(bundle tables, bundle clock, bundle tail ops ∪ local outbox)`, using the same
  `core` fold as CI"); BUILD §4.1 (chunk branches are never pushed, so no real CI runs before merge).
- **The guess**: the journey makes the op through the UI, the outbox flushes it to the mock, then the
  test runs the `core` fold and `trip build` (as CI's committing job would, DESIGN §11.4) over the
  mock's op file and serves the new bundle from the mock; the app's next fetch shows the rating from
  the bundle with the outbox retired (face B `state.outbox()`). Real CI's fold is shown by C10's
  sandbox race test and the release e2e run. **C11's reinstall journey** (run 2, Q24): "same state"
  includes the edit flushed in the journey before it, folded into a new bundle by this harness, as
  DESIGN §21's "Done when" orders it (the ops reach the data repo, CI folds them, a reinstalled
  device shows the same state); compared as face B `state.resolvedTrip()` read before `clear-storage`
  and after the reinstall loads the new bundle, equal, with `state.outbox()` empty.
- **Cost if wrong**: if real CI was meant, C11's and C14's journeys can't run before merge at all;
  nothing to rework in code. If "same state" meant only the original bundle's, the reinstall journey
  asserts more than needed; no rework.
- **How it is detected**: C11's and C14's reviews, and the second pre-flight after C11 + C12 + C14
  (BUILD §8 Stage 6).
- **Therefore**: C11 builds the harness, takes the guess and records it; C14 reuses it. Blocks
  nothing.

### R4-10 · How C11's "flush on reconnect" makes its offline edit — medium · hand-off Q31

- **Anchor**: BUILD-v51 §8 C11 row ("journeys: offline render; flush on reconnect"); DESIGN-v23 §21
  phase 1 (ticks and the trip page arrive with C14, so C11 has no editing UI); BUILD-v2 §5.2 (face B
  groups: read state, control the world, trigger; no "make an edit" call).
- **The guess**: C11's journey enqueues an op through a test-build bridge call that goes through the
  same outbox code path a UI edit will use (BUILD-v2 §5.2: "drives the same code paths as the UI;
  never a parallel implementation"), while offline (C0's `offline`), then `online` and the sync event
  (fired through CDP, built in C11, plan D-14), and asserts the outbox empties and the mock received
  one PUT (DESIGN §11.4, one PUT per flush).
- **Cost if wrong**: if a UI edit was meant, C11 builds a minimal edit control and the basic `tap`
  verb itself (moving `tap` from C12 to C11, plan D-03). Rework in C11's journey only.
- **How it is detected**: C11's review; C14's journeys redo the flush through the real UI.
- **Therefore**: C11 takes the guess and records it. Blocks nothing.

### R4-11 · The PAT QR fixture and the secrets gate — low · hand-off Q38 (fixture part)

- **Anchor**: BUILD-v51 §5.3 (the fake camera fed a `<qr>.y4m` file); §6 secrets gate (gitleaks plus
  validator patterns; zero findings); DESIGN-v23 §11.4 (the payload: the prefix plus raw JSON
  `{v: 1, token, expires}`).
- **Owner** (run 2, L0's decision on lens finding SEQ-04; plan D-22): **C12 owns the `.y4m` QR
  fixture generator and the decoder** its fake-camera check uses; C15 reuses both, feeding the
  generator the payload from `trip pair --github`'s encoder.
- **The guess**: the fixture carries a synthetic token that matches no credential pattern (not a
  real token's prefix or shape), and the QR video is generated at test time into a gitignored path
  by C12's generator, from the payload `trip pair --github`'s encoder writes (C15), so nothing that
  looks like a credential is committed.
- **Cost if wrong**: if the app checks a token's shape before storing it, the synthetic token is
  refused and the journey fails at once; the fix is a fixture that passes the check without matching
  the secrets patterns. Rework in the fixture only.
- **How it is detected**: C15's journey (pairing fails) or the secrets gate in `ci-checks` (a
  finding), at C15's merge.
- **Therefore**: C12 builds the generator and decoder; C15 takes the guess for its fixture and
  records it. Blocks nothing.

### R4-12 · Diagnostics' "dropped messages" with no transport in v0.1 — low · hand-off Q39 (one field)

- **Anchor**: DESIGN-v23 §21 phase 1 (the diagnostics page lists "dropped messages", `P19`); §21
  phase 2 (the MQTT transport arrives in phase 2).
- **The guess**: v0.1's diagnostics page shows the field with a count of zero and a note that no live
  transport is configured; the counter is wired when the transport lands.
- **Cost if wrong**: the field is shown or hidden differently; a layout-data change. No data at risk.
- **How it is detected**: C15's review; the owner, in real use.
- **Therefore**: C15 takes the guess and records it. Blocks nothing.

### R4-13 · The per-config build command's interface — low · hand-off Q40 (the command)

- **Anchor**: DESIGN-v23 §10 ("One build per config (firm)"), §10.1 ("Built from pipeline
  variables": one JSON variable `TRAVEL_APP_CONFIG` or per-block variables; validated, then
  deployed); BUILD-v51 §8 C16 row ("per-config build"); the reference deployment's variables in
  travel-data DEPLOY v12 "`config.json` values".
- **The guess**: the per-config build is `pnpm build` with the assembled config given as a JSON file
  path in an environment variable read by the build (absent: the empty config), and `pages.yml`
  assembles that file from the repository variables before calling it. C16 names the variable in its
  acceptance output.
- **Cost if wrong**: `pages.yml` and the build disagree on how config arrives; the deployed
  `version.json` or `config.json` check in the pre-tag interactive unit fails. Rework in C16's
  workflow and build script.
- **How it is detected**: C16's acceptance (a build with a config file, then the empty-config scan),
  then the deployed `version.json` check in the pre-tag interactive unit (BUILD §8 Stage 6 step 2.1).
- **Therefore**: C16 takes the guess and records it. Blocks nothing before C16.

### R4-14 · Which two lenses a tier-2 chunk runs, and how the ceilings map onto the schema's severities — low · hand-off run 2, Q1 (the part ai-infra leaves open)

- **Anchor**: BUILD-v51 §4.2 (tier 2: "two lenses (severity ceilings)"); ai-infra
  `reference/validation-spectrum.md` "Tier 2" ("two adversarial lenses with severity ceilings") and
  "Tier 1" ("one review lens chosen for the dominant risk"); `.claude/agents/reviewer-lens.md` (lens
  examples: correctness, spec fidelity, security, tests). The spec gate and the ceilings themselves
  are answered from ai-infra in `.ai/routing.md` "Spec gate, lenses and severity ceilings".
- **The guess**: as at tier 1, L1 picks the lenses for the chunk's dominant risks, two at tier 2,
  from the agent file's examples or a named risk of its own, and records the pair and why in
  `tierRationale`. The ceilings map onto the schema's severities as: ai-infra's high (surfaces only
  after dependent work merged) may be `major` or `blocker`; medium (surfaces on the next run of an
  existing check) at most `minor`; not observable, no finding.
- **Cost if wrong**: a lens pair that misses the chunk's real risk lets a defect through to merge.
- **How it is detected**: a later chunk or the second pre-flight (after C11 + C12 + C14, BUILD §8
  Stage 6) finding a defect class neither lens looked at; the review telemetry (ai-infra
  `phases/06-build.md` step 5).
- **Therefore**: each tier-2 L1 takes the guess and records it. Blocks nothing.

### R4-15 · The deferred gates' flag names in `gates-active.json` — low · hand-off run 2, Q3

- **Anchor**: BUILD-v51 §6 "Pre-authorized wiring" (stage 5 lands `stage/5-gates` with "all of its
  wiring"; a trigger chunk "only flips its flag in `gates-active.json`"); `.ai/gates-active.json` and
  `scripts/gates/ci-checks` (`GATED`) name only `trip-validate` and `cairn-coverage`.
- **The guess**: stage 5 names each deferred gate's flag when it lands the wiring (one `GATED` entry
  and one `gates-active.json` entry per row of BUILD §6's deferred table, off), and writes the name
  into that row of `.ai/gates.md`; the trigger chunk flips the flag that row names.
- **Cost if wrong**: a trigger chunk finds no flag to flip and has to add wiring itself, against
  BUILD §6.
- **How it is detected**: stage 5's own exit (the deferred table lists every other gate, BUILD §2
  row 5), then each trigger chunk's activation (C1 first).
- **Therefore**: stage 5 takes the guess. Blocks nothing before stage 5.

### R4-16 · Which newer run `wait-ci` follows when several exist — low · hand-off run 2, Q6

- **Anchor**: BUILD-v51 §3.1 step 3 ("a newer `ci.yml` push run exists on the same branch whose
  commit contains the waited-for sha … follows that superseding run (repeating if it too is
  superseded)"); DESIGN-v23 §11.4 (the group keeps one run going and one waiting).
- **The guess**: "newer" means created after the cancelled run (the run list's creation time, not
  its id); `wait-ci` follows the newest such run whose commit contains the sha (by the compare
  call), and the "repeating" rule handles that run being cancelled in turn.
- **Cost if wrong**: `wait-ci` waits on a run that doesn't decide the sha, or exits early; rework in
  `wait-ci` only.
- **How it is detected**: M1's stubbed cases (two newer runs in the stub), then the first
  concurrency on travel-data's `main` (C10's push).
- **Therefore**: M1 takes the guess and adds a stubbed case with two newer runs. Blocks nothing.

### R4-17 · `trip-drive`'s session across calls, and what serves C0's blank page — low · hand-off run 2, Q8

- **Anchor**: BUILD-v51 §5.3 (`screen` prints the tree "as a diff against the previous step");
  BUILD-v2 §5.3 (`trip-drive journey <file.yaml>` replays a session); BUILD §8 C0 row ("`trip-drive
screen` reads a blank page"). R4-01 covers only what each world verb shows.
- **The guess**: one `trip-drive` session is one browser context, held for one journey file or one
  test in `pnpm test:e2e`; "the previous step" is the previous step of that session, and a session's
  first `screen` prints the whole tree. A standalone `trip-drive screen` call is a one-step session.
  The blank page is a static fixture page served by the e2e runner C0 wires (D-02).
- **Cost if wrong**: if separate calls had to share one browser, C0 adds a long-lived driver
  process; rework in `trip-drive` only.
- **How it is detected**: C12 replaying C11's journeys through `trip-drive journey` (D-15).
- **Therefore**: C0 takes the guess and records it. Blocks nothing.

### R4-18 · Which collections get schemas at C1 — medium · hand-off run 2, Q12

- **Anchor**: DESIGN-v23 §2.5 (`schema/`: "one per collection"), §2.3 (the collection table);
  `design:D1` (the manifest registers every collection); BUILD §8 C1 row; C13's acceptance (every
  registered collection is browsable).
- **The guess**: C1 writes a schema for every collection DESIGN §2.3 lists, the set C3's built-in
  manifest registers, not only the ones the demo uses; collections no phase-1 code reads get their
  shape as DESIGN gives it, accepted by `trip validate`.
- **Cost if wrong**: missing schemas surface when C3 registers a collection with none, or C13 browses
  one; schema work moves later. No data at risk.
- **How it is detected**: C3's built-in manifest (every entry needs a schema), then C13's
  "any collection is browsable".
- **Therefore**: C1 takes the guess and records it. Blocks nothing.

### R4-19 · `demo` as a CLI target, and where test fixtures live — low · hand-off run 2, Q14

- **Anchor**: BUILD-v51 §8 C1 row (`trip validate demo`), C3 row (`trip resolve demo --json`); C0
  row (`trip demo`, a synthetic dataset); DESIGN-v23 §2.5 (`schema/` is a repo-root directory).
- **The guess**: `demo` is a keyword: the command generates `trip demo`'s dataset in-process (same
  seed and clock options) and runs on it; any other argument is a path to a data directory. Broken,
  newer-schema and other fixtures live under `tests/fixtures/` (genericness-tripping ones under
  `tests/fixtures/genericness/`, which the gate exempts, BUILD §6).
- **Cost if wrong**: if `demo` was meant as a path, a generated copy is checked in; rework in the CLI
  argument handling only.
- **How it is detected**: C1's and C3's acceptance runs.
- **Therefore**: C1 takes the guess; C3 follows it. Blocks nothing.

### R4-20 · The mock's handlers in Node and in the browser, beside the app's service worker — medium · hand-off run 2, Q16

- **Anchor**: BUILD-v51 §8 C2 row (a mock service worker library); §5.5; DESIGN-v23 §10
  (`design:D81`, the app's own service worker); R4-08 (the mock answers the journeys and the
  emulator).
- **The guess**: C2 writes each handler once. Node tests (vitest, `trip` tests) use the library's
  Node server. The browser journeys don't register the library's service worker, which would compete
  with the app's for its scope; they apply the same handlers through Playwright's request routing at
  the browser-context level. On the emulator, a local HTTP server on this machine serves the same
  handlers behind `adb reverse`.
- **Cost if wrong**: C11 finds the app's service worker bypassing the mock, and adds the routing
  then; rework in the mock's browser glue only.
- **How it is detected**: C11's journeys and device part (an unanswered request fails the test).
- **Therefore**: C2 ships the Node path; C11 adds the browser and emulator glue and records it.
  Blocks nothing.

### R4-21 · What `trip resolve demo --json` prints before the resolver exists — low · hand-off run 2, Q17

- **Anchor**: BUILD-v51 §8 C3 row ("`trip resolve demo --json` loads"), C6 row (the resolver);
  plan "Dependency check" (C3 owns `trip resolve`, lens finding SEQ-08).
- **The guess**: at C3 the command exits 0 and prints the loaded dataset as JSON: each registered
  collection's records keyed by ID, with mounts and annotations applied; C6 adds the resolved fields
  to the same output.
- **Cost if wrong**: C6 reshapes the output; any C3 test asserting on it is updated then.
- **How it is detected**: C6's `resolve --explain` goldens.
- **Therefore**: C3 takes the guess and records it. Blocks nothing.

### R4-22 · C6's goldens: the demo dataset or their own fixtures — low · hand-off run 2, Q18

- **Anchor**: BUILD-v51 §8 C6 row (goldens incl. a triggered restock Task and an amended/`off`
  triggered Task); C0 row (`trip demo`).
- **The guess**: C6's goldens read their own synthetic fixtures beside the golden files; `trip demo`
  stays as C0 made it, so a golden change in one doesn't move the other.
- **Cost if wrong**: if the demo was meant to carry these cases, C6 copies its fixtures into
  `trip demo`; no data at risk.
- **How it is detected**: C14's trip-page journeys, which read the demo.
- **Therefore**: C6 takes the guess and records it. Blocks nothing.

### R4-23 · How `trip import` loads a data-repo adapter, and what runs its round-trip test — medium · hand-off run 2, Q20

- **Anchor**: BUILD-v51 §8 C9 row (a generic seam in travel-app; the adapter in
  `travel-data/migrate/`); §6 tail (travel-data has no node toolchain); `design:D194`; R4-05.
- **The guess**: `trip import <adapter>` takes a path to an ES module that exports one function
  with a typed signature from `core` (input file paths in; records and ops out), loaded with dynamic
  `import()` by the pinned CLI's node. The adapter is plain JavaScript with no build step and no
  dependencies of its own. Its round-trip test is a script beside it run by node's built-in test
  runner (`node --test`, no `package.json` needed), calling the pinned CLI.
- **Cost if wrong**: the adapter's interface is reshaped; rework in the seam and the adapter only.
- **How it is detected**: C9's acceptance (the import validates; u/i round-trips) in its travel-data
  worktree.
- **Therefore**: C9 takes the guess and records it with R4-05. Blocks nothing before C9.

### R4-24 · The travel-data parity test when C9 changes travel-data's `ci-checks` — low · hand-off run 2, Q21 (second part)

- **Anchor**: BUILD-v51 §6 tail (travel-data's `ci-checks` is its own check list; parity checked
  locally by `tests/approval/travel-data-parity.bats`); that file (it copies travel-data's real
  `ci-checks` into a throwaway repo and expects `ci-checks: PASS`, A2).
- **The guess**: once C9 adds `trip validate` with the pinned build, A2's throwaway repo has no pin
  or sibling checkout, so C9's travel-app half updates the parity test's fixture (a `trip-app.sha`
  and a stubbed pinned build) in the same change. The lefthook greps (gitleaks, commit-msg) still
  match after a validator line is added to pre-commit.
- **Cost if wrong**: the parity suite goes red in `pnpm test`; fixed in the test fixture only.
- **How it is detected**: `pnpm test` (the parity suite runs in it) in C9's gates.
- **Therefore**: C9 takes the guess and runs the parity suite. Blocks nothing before C9.

### R4-25 · The race test's `workflow_dispatch` leg on a non-default branch — medium · hand-off run 2, Q22 · material (flag S4-F40)

- **Anchor**: BUILD-v51 §4.5 (the fold "is also exercised through an explicit `workflow_dispatch`");
  §8 stage 2 ("a `workflow_dispatch` on a non-default branch would not be registered") and §54's
  triage row (v44: "`workflow_dispatch` works only for a workflow already on the default branch").
  The two conflict for `spike/10-c10-race`: a design defect, not stage 4's to settle.
- **The guess**: the proof on the sandbox branch is the fold that runs inside the same job, with its
  run id and output asserted (BUILD §4.5); the dispatch leg runs first at stage 6, as the release
  `e2e.yml` dispatch on the sandbox's `main` (BUILD §8 Stage 6 step 2.2).
- **Cost if wrong**: if a dispatch-triggered fold behaves differently, it shows first at the release
  dispatch: a `red-e2e` stop and one interactive fix.
- **How it is detected**: stage 6's release dispatch; and stage 3's next pass, which reads flag
  S4-F40.
- **Therefore**: C10 drops the dispatch leg from its sandbox run, says so in its report, and asserts
  the in-job fold. Blocks nothing.

### R4-26 · Which bridge calls exist at C12's merge, and how the service worker's `Date` patch is seen — low · hand-off run 2, Q26

- **Anchor**: BUILD-v51 §8 C12 row ("bridge … completed"); BUILD-v2 §5.2 (the call list); BUILD
  §5.1–5.2 (the clock patches `Date` in the service worker); DESIGN-v23 §21 (no transport before
  phase 2).
- **The guess**: C12 ships every BUILD-v2 §5.2 call whose subject exists by C12; `world.dropRelay()`
  waits for the phase-2 transport, and `world.expirePat()` lands with the PAT (C15). The patch is
  seen by reading `Date.now()` inside the service worker (CDP `Runtime.evaluate` on its target)
  after `world.setClock`, equal to the set clock.
- **Cost if wrong**: a later item adds the missing call; rework in the bridge only.
- **How it is detected**: the first item whose test needs a missing call (C15's token-expiry warning
  reads the bridge's clock).
- **Therefore**: C12 takes the guess and lists the shipped calls in its report. Blocks nothing.

### R4-27 · When C12's device adapters count as done — low · hand-off run 2, Q27 (second part)

- **Anchor**: BUILD-v51 §8 C12 row ("its device adapters first run in the pre-tag emulator suite");
  §5.4 (spike 3's notes after the first two, and the native layer); §8 Stage 6 step 1.
- **The guess**: at C12 each adapter is tested against stubbed `adb` on `PATH` (the machinery seam,
  `.ai/testing-strategy.md` §1), asserting the commands it issues and how it reads their output; the
  first real run is the pre-tag emulator suite.
- **Cost if wrong**: an adapter fails on the real emulator; fixed as chunk work before the tag
  (BUILD §8 Stage 6 step 1).
- **How it is detected**: the pre-tag emulator suite.
- **Therefore**: C12 takes the guess and records it. Blocks nothing before the tag.
- **Moved to v0.2** (stage 6's second pre-flight: PR6-02, SC6-03, SQ6-07; BUILD-v52 §5.4, §8 C12,
  stage 6 step 1.2): v0.1's pre-tag emulator suite is `pnpm test:device` as it stands (C11's items).
  Each of C12's native-layer adapters (Doze stepping, notification parsing, the permission dialog,
  the install prompt, `typeText`) first runs on a device in the v0.2 chunk that first uses it, as
  that chunk's device part, which is now this entry's detection. No v0.1 product path uses them.

### R4-28 · A raw-JSON settings edit: an op through the outbox, or a direct file edit — medium · hand-off run 2, Q28

- **Anchor**: `.ai/residue/gvp-stage1.md` "Forks with no settling guidance" ("settings that are both
  op-only and directly editable (D210 vs D156, R5)"); DESIGN-v23 §13.1 ("Editable fields (ticks,
  ratings, visits, settings, layout) still change only through ops"; authored files may also be
  edited directly, `design:D210`), §13.2 (editable fields: the op log is authoritative).
- **The guess**: a raw-JSON settings edit in the app writes an op through the outbox, like every
  other editable field (DESIGN §13.1); `design:D210`'s direct edit covers authored files, which
  settings aren't.
- **Cost if wrong**: if settings were meant to be directly editable files, C13's edit path writes to
  the settings file instead; rework in C13's settings editor.
- **How it is detected**: C13's review; the library fork settles in the GVP-maintenance unit that
  works through `gvp-stage1.md` (BUILD §8 stage 1 "As run").
- **Therefore**: C13 takes the guess and records it; nothing in `.gvp/` is edited here. Blocks
  nothing.

### R4-29 · `trip pair --github`: where it reads the PAT, and its `--json` output — low · hand-off run 2, Q29

- **Anchor**: DESIGN-v23 §11.4 "PAT handoff" (prints a QR; reads the expiry header) and its secrets
  table (the phone PAT lives only on the phone); BUILD-v51 §6 secrets gate.
- **The guess**: it reads the PAT from stdin (never an argument or environment variable, so it stays
  out of shell history and process lists), calls GitHub once to read the expiry header, and prints
  the QR. `--json` prints `{v, expires}` and never the token.
- **Cost if wrong**: the input route changes; rework in the command only.
- **How it is detected**: C15's CLI e2e test and review.
- **Therefore**: C15 takes the guess and records it. Blocks nothing.

### R4-30 · Which config the CSP and manifest goldens use — low · hand-off run 2, Q31

- **Anchor**: BUILD-v51 §6 deferred table (CSP/manifest goldens + empty-config scan, C16); DESIGN-v23
  §10.1 (the empty config; config from repository variables); plan C16 (the build with a config
  assembled from example values).
- **The guess**: both: one golden pair for the empty config (no hosts) and one for the
  example-values config (each host source present), so the goldens cover both ends of the allowlist.
- **Cost if wrong**: a golden is added or dropped; no code rework.
- **How it is detected**: C16's review; the deployed check in the pre-tag interactive unit.
- **Therefore**: C16 takes the guess and records it. Blocks nothing.

### R4-31 · The fake `Transport` no v0.1 item uses — low · flag S4-F12

- **Anchor**: DESIGN-v23 §21 phase 1 "Tests" ("a fake `Source` and `Transport`"); §21 phase 2 (the
  transport arrives); plan "Dependency check" §3.
- **The guess**: the fake `Transport` is built by the first item that needs a transport (v0.2's
  MQTT work), not in v0.1.
- **Cost if wrong**: none in v0.1, since nothing calls a transport.
- **How it is detected**: the first item that needs it (v0.2's re-plan, BUILD §2 "Rules": stages 3
  and 4 re-run before stage 7).
- **Therefore**: triggered by the first item that needs a transport. Blocks nothing in v0.1.

### R4-32 · M1's own issue carries only `repo:travel-app` — low · lens finding SEQ-01

- **Anchor**: plan D-20 (M1's issue is created with no labels, since none exists yet); BUILD-v51
  §7.2 (the main session's `gh issue edit` covers the owner label and the three `repo:*` labels
  only); §4.1 (every chunk issue's four labels); §3.1 (the plain red-`main` case reads the `repo:*`
  label).
- **The guess**: after M1's merge, L0 adds only `repo:travel-app` to M1's issue (the guard's edit
  form allows no `tier:`, `milestone:` or `stage:` label), which is the label §3.1's plain case
  reads; the other three stay absent on that one issue.
- **Cost if wrong**: a reader filtering issues by those labels misses M1; nothing mechanical.
- **How it is detected**: L0, when the guard denies a `tier:`/`milestone:`/`stage:` edit on M1's
  issue.
- **Therefore**: L0 takes the guess. Blocks nothing.

### R4-33 · Design text the slots already read past — low · flags S4-F13, F19, F21, F27, F28, F34, F39

- **Anchor**: `.ai/prepare/s4-flags.md` (each flag's shortfall): stale stage-3 residue ranges in
  BUILD and DESIGN (F13); BUILD §5's "as in v2" (F19); BUILD §5.4's calendar-provider note before
  spike 2 (F21); travel-app's exported `docs/` (F27); `gvp-stage1.md` items DESIGN v22 settled
  (F28); terms missing from GLOSSARY (F34); GLOSSARY "Calendar export" before the opt-in feed (F39).
- **The guess**: each slot already cites the newer source (the residue files, BUILD-v2 where v51
  is silent, spike 2, travel-data's canonical GLOSSARY, DESIGN §22), so an implementer reading the
  slot reads the right fact; the design text is corrected at stage 3's next pass, the export by
  `scripts/export-docs` with the next DESIGN revision (BUILD §8 stage 0 step 3), and `gvp-stage1.md`
  by the GVP-maintenance unit.
- **Cost if wrong**: an implementer reading the stale design text instead of the slot follows the
  older fact; seen in review.
- **How it is detected**: stage 3's next pass (stages 3 and 4 re-run before stage 7, BUILD §2
  "Rules"); a lens or review reading the stale text.
- **Therefore**: no item acts on it. Blocks nothing.

### R4-34 · Where a Decision's observed outcome and BUILD §59's lesson-shaped findings are recorded — low · flags S4-F32, F37

- **Anchor**: ai-infra `templates/process-log-entry.md` (the observed-outcome field); `phases/07-reflect.md`
  step 3 (lessons need an observed cost); BUILD §59 (findings while building stages 0 and 1); BUILD
  §2 row 9 (lessons graduate at stage 9).
- **The guess**: an observed outcome that cost something goes to `.ai/LESSONS.md` as a lesson naming
  the Decision; one that didn't is a line in the chunk report. BUILD §59's findings are moved into
  `.ai/LESSONS.md` at stage 9's phase-7 pass if they meet step 3's cost bar.
- **Cost if wrong**: an outcome is recorded in a second place; no rework.
- **How it is detected**: stage 9's failure-mode review and graduation (BUILD §2 row 9).
- **Therefore**: L0 takes the guess. Blocks nothing.

### R4-35 · The chunk supervisor's agent file still paraphrases the routing question — low · flag S4-F20; lens finding P6

- **Anchor**: BUILD-v51 §4.2 ("L1 asks ai-infra's routing question verbatim"); `.ai/routing.md`
  (quotes it from ai-infra `phases/06-build.md` step 1); `.claude/agents/chunk-supervisor.md`
  "Pipeline" (asks "How uncertain is this chunk, and what would being wrong cost?"). L0's fix (P6)
  replaces that one sentence with the verbatim question, citing `.ai/routing.md`; stage 4's worker
  was denied the edit to `.claude/agents/` by the permission system, so it waits for L1 or L0.
- **The guess**: until the edit lands, an L1 asks the question as `.ai/routing.md` quotes it ("ask
  it verbatim"), not the agent file's paraphrase.
- **Cost if wrong**: an L1 routes by the paraphrase; a tier may differ from what the verbatim
  question gives, seen in the report's `tierRationale`.
- **How it is detected**: L0 reading `tierRationale` in each report; the edit itself, once applied,
  closes this.
- **Therefore**: L1 or L0 applies the one-sentence edit before stage 6's first chunk. Blocks
  nothing.

---

## Standing instruction for implementers

When you hit one of these: **do not guess silently.** Take the guess, record it in the chunk
report's `hypotheses` (with the id in `residueCited`), or in the chunk's own residue file
(`.ai/residue/<chunk>.md`, `<chunk>` being `<n>-<slug>` from its branch `chunk/<n>-<slug>`), and
proceed. If it later proves wrong, that record is what makes the
rework cheap. (Same instruction as `.ai/residue/stage3.md`.)

---

## Re-review trigger

As for stage 3: the second pre-flight, after C11 + C12 + C14 (BUILD-v51 §8, stage 6). Any item above
whose detection fires before then re-enters stage 3 for that item.
