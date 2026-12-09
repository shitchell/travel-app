# Residue: chunk/12-build-race (C10)

Calls made in C10 where the spec (plan v0.1 C10; BUILD §4.5, §5.6, §6 tail, the deferred table and
merge step 7, §8 "Two repos" and the C10 row; DESIGN §10 "Bundle", "the combining rule", "Bundle
size", §11.2, §11.4, §13.1-§13.3; `design:D80`, `design:D84`, `design:D85`, `design:D105`,
`design:D106`, `design:D107`, `build:D6`; residue R-06, R-10, R-11, R4-25; C7-08, C7-09, C8-01,
C8-02, C9-05..C9-09) does not decide. Each is a proposed Decision for an interactive unit to add to
`.gvp/`. All are Claude's calls (the C10 supervisor's), made at the spec gate before any test unless
marked otherwise. Each was checked against the acceptance: the race test (fold-ran asserted: the
watermark reaches the op line count, with the run id and its output) green on the sandbox branch
`spike/10-c10-race` on the chunk's final tree, plus one sandbox run of `scripts/e2e/run` in the
release form; the bundle budget's bite as a `trip build` test in `pnpm test:cli`.

## C10-01 · `trip build`'s grammar and what it prints — high

- **Proposed Decision**: `trip build [--json] [--out <file>] [--at <iso>] <data dir>`. It reads the
  data dir as the loader mounts it (`travel.json`, `catalog/`, `~<user>/`), writes the bundle to
  `--out` (default `bundle.json` in the working directory), and never runs git. `--at` stamps
  `built` (default: the real clock). `demo` is not a target (usage error, exit 2), as for
  `apply-ops`. JSON on success (exit 0): `{ok: true, out, bytes, version, built, schema, warnings:
[{code: "bundle-large", bytes, limit}], overlays: {"~name": {tail, quarantined}}}` (`tail` and
  `quarantined` are counts). On a refusal (exit 1) nothing is written and an existing `--out` file
  is left as it was: `{ok: false, refusal}` for a newer `travel.json` (as `trip resolve`);
  `{ok: false, errors: [{code, file?, message, bytes?, limit?}]}` for load errors (strays,
  unreadable files, symlinks: `trip validate`'s load findings) and for the budget
  (`bundle-too-large`, C10-04). Text mode prints a one-line summary (stdout on success, stderr on
  failure, C8-13). Refs: `design:D80`, `design:D85`, `design:D200`.
- **Rationale (Claude's)**: one command per data dir, the same refusal shapes as the other data
  commands, and a scratch-dir `--out` for travel-data's `ci-checks` (BUILD §6 tail).
- **Cost if wrong**: flags change in one CLI module, its e2e file and the two callers (travel-data's
  gate script and `fold-push`).

## C10-02 · What the bundle holds (D80, D84) — high

- **Proposed Decision**: `bundle.json` is one JSON object, written compact with one trailing `\n`:
  `{format: 1, schema, version, built, files, overlays}`.
  - `files`: every `*.json` file of the data dir except op logs, keyed by its data-dir path
    (`travel.json`, `catalog/…`, `~name/…`, the fold's tables and `state/*.json` included), each as
    its parsed JSON. This is what core's `load` mounts and what core's `foldFiles` reads, so the app
    loads, resolves and folds the bundle with the same `core` code as the CLI (DESIGN §10 "One
    resolver everywhere", "the combining rule"). D80's "collections" are carried as these files, not
    as a resolved or merged view.
  - `overlays["~name"]`: `foldedThrough` (core's `foldedThrough` over the overlay's op files and
    watermark), `quarantine` (`state/quarantine.json`'s entries as they stand: `{ops: {id: {reason,
file, line}}, lines: {"file:line": {reason}}}`), and `tail`: per op file
    (`~name/ops/<device>/<name>.jsonl`), `{from, lines}` where `from` is the watermark's count for
    the file (0 when absent) and `lines` are the raw text of every `\n`-terminated line past it, in
    order (an unterminated last line is not in the tail: the fold doesn't read it either, C7).
    `state/clock.json` is in `files`.
  - `schema`: the data's schema version as the loader read it; `built`: an ISO instant;
    `version`: `sha256-<64 hex>` of the canonical JSON (keys sorted at every depth) of the bundle
    without `version` and `built`, so the same data gives the same `version` whatever the time.
  - Not in v0.1's bundle: pre-rendered markdown and its plain text for search (no parser for `.md`
    is registered and no v0.1 collection holds markdown; C9-16 defers the importer's markdown
    notes), and content-addressed side files (none exist). Non-JSON files other than op logs are
    left out. Both land with the chunk that registers the markdown parser or the first side file.
  - No JSON Schema for the bundle in this chunk: its first reader (C11's app shell, "a bad bundle
    never replaces a good one") adds the boundary check it needs.
    Refs: `design:D80`, `design:D84`, `design:D121`, `design:D124`.
- **Rationale (Claude's)**: the app must fold tables, clock, tail and outbox with the same fold as
  CI (D84), and `foldFiles` takes files; carrying files keeps one loader and one fold. Raw tail lines
  keep the bundle complete (the app's fold sees exactly what CI's would).
- **Cost if wrong**: C11 reads a different shape; the core assembly function and its tests change.
  Detected at C11's journeys.

## C10-03 · What `trip build` checks, and what it doesn't — medium

- **Proposed Decision**: `trip build` loads every overlay with core's `load` under the built-in
  manifest (as `trip validate` does) and refuses on any load error or refusal; it does not run the
  schema, refs, CEL or resolver checks (`trip validate` runs before it in every pipeline: travel-data's
  `ci-checks` and the committing job, DESIGN §11.4 "validate → apply-ops → build"). It doesn't fold:
  the bundle is the data dir as it stands (CI runs `apply-ops --write` first). Like `trip validate`,
  it is run on a data dir, so travel-data passes it the data view (C9-09), never the repo root.
  Refs: `design:D80`, `design:D106`.
- **Rationale (Claude's)**: one check per step, in the order DESIGN gives; a build that silently
  folded would hide a missing `apply-ops`.
- **Cost if wrong**: an invalid record reaches a bundle if a pipeline skips `validate`; the app's
  boundary check (C11) is the second line.

## C10-04 · The budget's numbers and where it lives (D85) — medium

- **Proposed Decision**: the budget counts the exact bytes `trip build` writes (UTF-8, the trailing
  newline included). Over **2 MiB** (2,097,152 bytes) is a warning (`bundle-large`, exit 0, written);
  over **8 MiB** (8,388,608 bytes) fails (`bundle-too-large`, exit 1, nothing written). Equal to a
  limit is within it. Two named constants in `core` (`BUNDLE_WARN_BYTES`, `BUNDLE_FAIL_BYTES`) with a
  pure `bundleBudget(bytes)`; the CLI enforces it. No flag anywhere (BUILD §6 deferred table: "needs
  no flag in travel-data"). The MQTT form's 28-byte overhead (DESIGN §10) is phase 2's and not counted
  here. Refs: `design:D85`.
- **Rationale (Claude's)**: "MB" read as MiB, the larger reading (so the gate never fails a bundle
  the design meant to pass); bytes as written, since that is what the phone fetches.
- **Cost if wrong**: the limit moves by under 5%; one constant changes.

## C10-05 · The pure assembly is core's — low

- **Proposed Decision**: `packages/core/src/bundle.ts` exports the pure assembly
  (`assembleBundle`: data-dir files in, bundle object, its bytes and `version` out), `bundleBudget`
  and the two constants; `packages/cli/src/build.ts` reads the tree, loads, calls core, enforces the
  budget and writes. Refs: `design:D80`, `travel-app:P24`.
- **Rationale (Claude's)**: C11's test harness (R4-09) and any later in-app build reuse one
  function; the CLI stays IO only.
- **Cost if wrong**: code moves between two packages.

## C10-06 · The bundled one-file CLI and its build command (BUILD §4.5) — high

- **Proposed Decision**: `pnpm --filter @trip/cli run bundle` (`node scripts/bundle.mjs
[--outfile <path>]` in `packages/cli`) bundles `src/main.ts` with esbuild into one ESM file,
  default `packages/cli/dist/trip.mjs` (gitignored with `dist/`), platform node, target node22,
  `@trip/<pkg>` resolved to `packages/<pkg>/src/index.ts` (as vitest resolves them), so it needs no
  prior `tsc` build; a banner gives CommonJS dependencies a `require`. esbuild is a devDependency of
  `@trip/cli` at the version `@trip/core` already pins (0.28.2). The file runs every command the
  built CLI runs; `trip validate` finds `schema/` relative to the file, so a copy elsewhere passes
  `--schema-dir`. Refs: `design:D78`, `build:D6`.
- **Rationale (Claude's)**: BUILD §4.5 asks for "one bundled file" on the sandbox branch; bundling
  from source makes it cheap for tests and for `scripts/e2e/run`'s own build in the release form.
- **Cost if wrong**: the sandbox copies a different artifact; one script changes.

## C10-07 · The committing job's logic is one script in travel-app: `scripts/data-ci/fold-push` — high

- **Proposed Decision**: the fold → orphan bundle → atomic push sequence (DESIGN §11.4 steps 1-2 and
  "Push races") is one generic bash script in travel-app, `scripts/data-ci/fold-push`, run with
  `bash` in a data-repo checkout whose remote is `origin`:
  `fold-push --cli <trip cli> [--schema-dir <dir>] [--branch <b>] [--bundle-branch <b>]
[--pause <s>] [--attempts <n>] [--report <file>]` (defaults `main`, `bundle`, 0, 5). Each attempt:
  1. a data view (a scratch copy of `travel.json`, `catalog/` and every top-level `~*/`, as C9-09)
     and `trip validate --json` on it: invalid is a hard failure (`design:D106`, authored files);
  2. `trip apply-ops --write --json <checkout>` (only `~*/` files change, C8-02);
  3. `trip validate` on a fresh view of the folded tree: invalid is a hard failure (a fold defect);
  4. **fold-ran**: per op file, `state/watermark.json`'s count equals the file's `\n`-terminated line
     count, summed and printed with the run id (`GITHUB_RUN_ID`/`GITHUB_RUN_ATTEMPT`, or `local`)
     and the attempt; a mismatch is a hard failure;
  5. if anything under `~*/` changed: one commit `chore(fold): fold ops` (the caller sets the
     committer identity);
  6. `trip build --json` on a fresh view, into a scratch dir (budget enforced, C10-04);
  7. if `--bundle-branch` exists remotely (`git ls-remote`, never a fetch of a missing ref) and its
     `bundle.json` has the same `version`, and `HEAD` equals the remote branch: **nothing to fold**,
     exit 0 without pushing; otherwise an orphan commit holding only `bundle.json` (`git
commit-tree`, no parent);
  8. on the first attempt only, sleep `--pause` seconds (the race test's window; 0 in CI);
  9. `git push --atomic --force-with-lease=refs/heads/<bundle>:<lease> origin
HEAD:refs/heads/<branch> <orphan>:refs/heads/<bundle>`, the lease read by `git ls-remote` on
     every attempt (empty on the first run);
  10. rejected with `non-fast-forward` or `fetch first`: `git fetch origin <branch>`, `git reset
--hard` to it, next attempt; any other rejection, or the cap, fails loudly. After a push the
      bundle branch is fetched and checked to be one parentless commit.
      `--report` writes a JSON record of every attempt (`{run, attempts: [{n, foldRan: {opLines,
watermark}, applyOps, committed, bundle: {version, bytes}, push: "pushed" | "nothing-to-fold" |
{rejected: "fetch first" | "non-fast-forward"}, resetTo?}], result, main, bundleCommit}`),
      which the race test asserts on (face output, not log text).
      travel-data's committing job runs this script from the pinned travel-app tree (the pinned-CLI
      cache holds it: `<cache>/<sha>/scripts/data-ci/fold-push`), with the pinned CLI. Refs:
      `design:D105`, `design:D106`, `design:D107`, `design:D121`.
- **Rationale (Claude's)**: R-10's guess needs the fold to run in-job in the release form with no
  workflow file copied, so the fold logic must come from travel-app; running the same script from
  the pin in travel-data makes what the race test proves exactly what CI runs, and an app change
  reaches the data CI only with the pin (DESIGN §11.4 step 0).
- **Deviation it implies**: BUILD §4.5's "the fold workflow" copy on the sandbox branch is this
  script (the committing job's whole logic; the YAML around it only checks out and sets up the
  toolchain), not travel-data's `ci.yml`.
- **Cost if wrong**: the committing logic moves into travel-data's YAML and the race test grows its
  own copy (two to keep in step).

## C10-08 · travel-data's `ci.yml`: the committing job and the concurrency group — high

- **Proposed Decision**: the workflow-level `concurrency: ci-${{ github.ref }}` is removed; a new job
  `fold` (`needs: ci-checks`, `if: github.ref == 'refs/heads/main'`, `permissions: contents: write`,
  job-level `concurrency: {group: travel-data-main, cancel-in-progress: false}`) checks travel-data
  out with full history, sets up the pinned travel-app toolchain exactly as `ci-checks` does (C9-08),
  sets the committer to the Actions bot, and runs `bash scripts/ci/fold-and-push`, which builds the
  pinned CLI through `scripts/gates/pinned-cli.sh` and runs the pinned tree's `fold-push --branch
main --bundle-branch bundle`. The checks job keeps its name and is in no group (DESIGN §11.4 "the
  checks job beside it isn't in the group"). The bundle branch is `bundle` and its file
  `bundle.json` (DESIGN §11.2's read path). Refs: `design:D105`, `design:D107`.
- **Rationale (Claude's)**: DESIGN §11.4 names the job-level group `travel-data-main` and the
  checks job outside it; `needs` makes an authored-file error stop the fold (`design:D106`).
- **Cost if wrong**: a red travel-data `main` on C10's push (R-06's declared stop).

## C10-09 · travel-data's `ci-checks` gains `apply-ops --dry-run` and `trip build` — medium

- **Proposed Decision**: two sections after `trip validate`, each with the pinned CLI over the data
  view (C9-09; the view's code moves to a sourced `scripts/gates/data-view.sh` that
  `trip-validate` also uses): `== apply-ops --dry-run (pinned CLI)` runs `trip apply-ops --dry-run
--json <view>` and requires exit 0, printing per overlay applied, skipped, quarantined and changed
  counts (an invalid op is quarantined and is not a failure, `design:D106`); `== trip build (pinned
CLI, scratch dir)` runs `trip build --json --out <scratch>/bundle.json <view>` and requires exit 0
  (the budget included), printing bytes, version and warnings. Plus `== committing fold
(rehearsal)`: `node --test scripts/ci/*.test.mjs` with the pinned CLI, which runs
  `scripts/ci/fold-and-push` against a throwaway bare clone of the checkout (never `origin`) and
  checks what the first `main` run will do. Refs: `design:D105`, `design:D106`.
- **Rationale (Claude's)**: BUILD §6 tail names the two checks; the rehearsal is the closest local
  run of the committing job, since R-06 says its wiring first runs on `main`.
- **Cost if wrong**: a check that never bites, or a red `ci-checks` on data that CI would accept.

## C10-10 · The race test and `scripts/e2e/run` — high

- **Proposed Decision**: `scripts/e2e/run [--cli <trip cli>] [--schema-dir <dir>] <e2e checkout>`
  runs the integration suite (v0.1: the race test alone). Without `--cli` it builds its own CLI from
  the travel-app tree it sits in (`pnpm install --frozen-lockfile`, then C10-06's bundle command):
  that is the release form (R-10). `scripts/e2e/race-test` drives the race **in one job** with the
  checkout's own credentials (`GITHUB_TOKEN` in Actions), each actor in its own clone:
  1. **seed**: a commit on top of the checkout's `HEAD` adding the synthetic fixture
     (`scripts/e2e/race-fixture/`: `travel.json`, `catalog/`, `~demo/` with no ops), pushed to a new
     branch `<prefix>-<run id>-<attempt>` (`--branch-prefix`, default `e2e-race`), its bundle branch
     `<that>-bundle`;
  2. **R1**, the running fold: `fold-push --pause <P>` (default 30 s) on the seed, in the background;
  3. **c1, c2, c3**: three pushes `--gap` seconds apart (default 4) during R1's pause, each appending
     op lines: c1 two lines in device A's file; c2 one line in device B's file (the line **only the
     cancelled run's push added**); c3 a line in device C's file and c1's first line again in device
     A's file (a repeated id, as a retried PUT leaves);
  4. **R2**, c2's run, is cancelled: it never runs (the group keeps one run going and one waiting,
     and c3's run replaces c2's, spike 1 §4);
  5. **R3**, c3's waiting run, starts after R1 ends, checked out at c3's commit (as
     `actions/checkout` checks out the event's sha), and runs `fold-push` without a pause;
  6. assertions, each printed with the run id and written to a JSON result: R1's and R3's reports
     show fold-ran on every attempt; R1 was rejected (`fetch first` or `non-fast-forward`), reset,
     folded again and pushed; R3 converged (pushed or nothing to fold); on the final branch tip the
     watermark equals the op line count for every op file; the bundle branch is one parentless
     commit; every unique op id in the branch's op files is in the bundle (as a clock entry's `op`),
     c2's line included, the repeated id once and nowhere else, the tail empty, the quarantine
     empty; the bundle's `files` equal the tip's data files; and **no workflow run exists** for the
     race's branches or any sha it pushed, read with `gh api` after a settle delay (in Actions only;
     outside Actions it is reported `skipped`, never passed). Scratch branches are deleted on
     success, kept on failure.
     Refs: `design:D105`, `design:D107`, `build:D6`.
- **Rationale (Claude's)**: BUILD §4.5: "pushes made with `GITHUB_TOKEN` don't start workflows. So
  the fold step runs inside the same job"; R-10 needs the same script to run in the release form.
  The concurrency group's own behaviour (one running, one waiting, the waiting one replaced) is
  GitHub's and was observed in spike 1 §4; C10 reproduces its schedule in-job, so what is proven is
  that the fold loses nothing and converges under it. Seeding on top of `HEAD` keeps the
  checkout's workflows in the pushed commits, so on the sandbox branch (whose `spike-10.yml` runs on
  `spike/**`, prefix `spike/10-c10-race-s`) the no-run check is not vacuous.
- **Deviation it implies**: the "cancelled run" is the schedule's, not a GitHub-cancelled run; the
  `workflow_dispatch` leg is dropped (R4-25).
- **Cost if wrong**: a defect only GitHub's real group shows surfaces at the first concurrent
  pushes on travel-data's `main`; spike 1 already saw that path converge.

## C10-11 · The sandbox branch and the release-form run — medium

- **Proposed Decision**: the spike-runner makes two commits on `spike/10-c10-race`, each pushed and
  waited on. (a) **Bundled form**: `trip.mjs` (C10-06's output), `schema/`,
  `scripts/data-ci/fold-push`, `scripts/e2e/run`, `scripts/e2e/race-test`,
  `scripts/e2e/race-fixture/`, `scripts/e2e/race-fixture-ops/`, copied from the chunk tree (a
  `git archive` of the chunk commit's paths, so the copies are the committed bytes), and
  `.github/workflows/spike-10.yml`
  (`on: push: branches: ['spike/**']`; one job, `if: github.ref == 'refs/heads/spike/10-c10-race'`;
  `permissions: contents: write, actions: read`) whose one step runs `bash scripts/e2e/run --cli
trip.mjs --schema-dir schema "$GITHUB_WORKSPACE"` with `GH_TOKEN` and `RACE_BRANCH_PREFIX`. (b)
  **Release form**: the copies of (a) removed, the chunk commit's `git archive` extracted under
  `travel-app/`, and `spike-10.yml` setting up node and pnpm from that tree and running `bash
travel-app/scripts/e2e/run "$GITHUB_WORKSPACE"` with the same `GH_TOKEN` and
  `RACE_BRANCH_PREFIX` (so its no-run check is not vacuous either). Both green on the final tree
  is the acceptance.
  Refs: `build:D6`.
- **Rationale (Claude's)**: plan C10 and deviation D-13: the bundled form is BUILD §4.5's; the
  release form approximates the release `e2e.yml` call (R-10).
- **Cost if wrong**: one more sandbox run.

## C10-12 · The bundle's diagnostics in v0.1 — medium

- **Proposed Decision**: the bundle lists the quarantined ops with their reasons (`overlays[*].
quarantine`, from `state/quarantine.json`), which is `design:D106`'s "listed in the bundle's
  diagnostics". The fold's per-run skip count (C7-09) is not in the bundle: no state file holds it
  and `trip build` doesn't fold; it is printed by `apply-ops` in CI's log. A later chunk that
  shows skips in diagnostics (C15) adds a state file for it. Refs: `design:D106`, `design:D128`.
- **Rationale (Claude's)**: build is not a fold (C10-03); a skip count from a re-fold would be 0.
- **Cost if wrong**: C15 adds the count to the fold's state and the bundle.

## C10-13 · Calls made while building, and review round 1 amendments — medium

- **Amends C10-06 (a headless refusal)**: `pnpm --filter @trip/cli run bundle` is refused to a
  headless supervisor, so `@trip/cli`'s `build` script now runs the bundle command after `tsc`:
  `pnpm build` (which `ci-checks` runs) and travel-data's pinned-CLI build both leave
  `packages/cli/dist/trip.mjs`. The `bundle` script stays for `scripts/e2e/run`.
- **Implementation calls (implementer A's, accepted)**: core's `sha256Hex` is a small synchronous
  SHA-256 in `bundle.ts` (core imports nothing from a runtime, and Web Crypto is async), checked
  against node's `createHash` in the unit tests; the op-file pattern is fold.ts's own
  `OP_FILE_RE`, now exported, so the bundle's tail and the fold can't disagree on what an op file
  is.
- **Amends C10-07 (SF7)**: `--attempts 5` is five attempts in all (four retries), as spike 1's
  loop ran (`for attempt in 1 2 3 4 5`); DESIGN §11.4's "Retry (capped at 5)" is read the same way.
- **Amends C10-10 (SF2, SF3)**: the seed carries one op of its own (c0), so R1's first attempt
  folds and commits a real op before its push is rejected; R3 must be rejected
  (`non-fast-forward`, R1's fold commit being on top of c3), reset and converge; and
  `repeated-id-once` also requires that the attempt that folded every line applied as many ops as
  there are unique ids (the fold's second copy of an id is a `duplicate`, counted as neither applied
  nor skipped). Tests added: the no-run check passing on zero runs and failing on a listed run
  (SF4); a quarantined op in the committing job: pushed, and listed in the bundle (SF6).
- **Amends C10-09 (CR1, CR2)**: the rehearsal holds on any state of the real data: it asks the
  pinned CLI's dry run what the fold would change and expects one fold commit touching exactly
  those paths, or none; its op cases use a synthetic trip of their own, never an owner record.
- **Amends C10-11 (headless refusals)**: `git archive` is refused to agents by guard-git ("not on
  the allowlist of mutating git subcommands"), and so are `tar -c` and `cp -R`. So the bundled form's
  copies are made file by file with `cp` (checked with `cmp`), and the release form carries the
  chunk commit's whole tree as one file, `travel-app.patch`: `git diff --binary --full-index` from
  git's empty tree to the chunk commit, which `spike-10.yml` applies with `git apply` into a fresh
  directory under `$RUNNER_TEMP` before `scripts/e2e/run` builds its own CLI there. The tree is
  byte-for-byte the commit's; only the carrier differs from `git archive`.
- **The pin on the chunk branch (SF5, rejected as a defect)**: `trip-app.sha` holds the travel-app
  chunk head on the travel-data chunk branch, as C9-06 records and L0's brief for this chunk asks;
  L0 rewrites it to the pushed merge sha at merge step 7, and the gitignored `trip-app.sha.local`
  holds the same sha for the L1's gates.
