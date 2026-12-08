# Spec residue: stage 4 (Prepare)

What stage 4's hand-off test (run 1, `.ai/prepare/s4-handoff-r1.md`) found the sources silent on:
behaviour, not ownership. Ownership gaps were assigned in the plan (`.ai/plan-v0.1.md`, "Deviations
from BUILD §8"); questions the sources answer were transcribed there with citations. Each entry below
is a guess an implementer takes and records, not a decision: the design documents change only in
stage 3 (BUILD §8, the paragraph overriding cairn-sdd step 6). Ids are `R4-NN`, separate from stage
3's `R-NN` (`.ai/residue/stage3.md`) and the device owner's `R1`–`R4`; cite the file with the id.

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
  any day, and `--seed N` plus a fixed clock gives byte-identical output for goldens.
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
  records the reading in `hypotheses`. Blocks nothing before C9.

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
  route, BUILD §4.5).
- **Cost if wrong**: if the device part was meant to flush to real GitHub, C11's device part needs
  the sandbox route and a token. Rework in C11's device setup.
- **How it is detected**: C11's device-part run (a flush that reaches nothing fails), at C11's
  merge; the real-GitHub path is shown by the release e2e and the pre-tag phone run (plan "End
  condition").
- **Therefore**: C11 takes the guess and records it. Blocks nothing.

### R4-09 · How `pnpm test:e2e` runs "op → fold → bundle" — medium · hand-off Q35

- **Anchor**: BUILD-v51 §8 C14 row ("journeys: rate 4/5 → op → fold → bundle"); DESIGN-v23 §10
  ("The app shows `fold(bundle tables, bundle clock, bundle tail ops ∪ local outbox)`, using the same
  `core` fold as CI"); BUILD §4.1 (chunk branches are never pushed, so no real CI runs before merge).
- **The guess**: the journey makes the op through the UI, the outbox flushes it to the mock, then the
  test runs the `core` fold and `trip build` (as CI's committing job would, DESIGN §11.4) over the
  mock's op file and serves the new bundle from the mock; the app's next fetch shows the rating from
  the bundle with the outbox retired (face B `state.outbox()`). Real CI's fold is shown by C10's
  sandbox race test and the release e2e run.
- **Cost if wrong**: if real CI was meant, C14's journey can't run before merge at all; nothing to
  rework in code.
- **How it is detected**: C14's review, and the second pre-flight after C11 + C12 + C14 (BUILD §8
  Stage 6).
- **Therefore**: C14 takes the guess and records it. Blocks nothing.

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
- **The guess**: the fixture carries a synthetic token that matches no credential pattern (not a
  real token's prefix or shape), and the QR video is generated at test time into a gitignored path
  from the same encoder `trip pair --github` uses, so nothing that looks like a credential is
  committed.
- **Cost if wrong**: if the app checks a token's shape before storing it, the synthetic token is
  refused and the journey fails at once; the fix is a fixture that passes the check without matching
  the secrets patterns. Rework in the fixture only.
- **How it is detected**: C15's journey (pairing fails) or the secrets gate in `ci-checks` (a
  finding), at C15's merge.
- **Therefore**: C15 takes the guess and records it. Blocks nothing.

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

---

## Standing instruction for implementers

When you hit one of these: **do not guess silently.** Take the guess, record it in the chunk
report's `hypotheses` (with the id in `residueCited`), or in the chunk's own residue file
(`.ai/residue/<chunk>.md`), and proceed. If it later proves wrong, that record is what makes the
rework cheap. (Same instruction as `.ai/residue/stage3.md`.)

---

## Re-review trigger

As for stage 3: the second pre-flight, after C11 + C12 + C14 (BUILD-v51 §8, stage 6). Any item above
whose detection fires before then re-enters stage 3 for that item.
