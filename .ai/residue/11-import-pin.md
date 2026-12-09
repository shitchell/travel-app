# Residue: chunk/11-import-pin (C9)

Calls made in C9 where the spec (plan v0.1 C9; BUILD §4.5, §6 tail and merge step 7, §8 "Two
repos" and the C9 row; DESIGN §10.1, §11.4, §13, §21 "An importer seam" and "Data import";
travel-data DEPLOY "Data import (phase 1, this deployment's importer)"; `design:D194`,
`design:D14`, `design:D76`; residue R-03, R-06, R-07, R-11, R-12, R4-04, R4-05, R4-06, R4-23,
R4-24; C7-02, C8-01, C8-02, C8-05, C8-11) does not decide. Each is a proposed Decision for an
interactive unit to add to `.gvp/`. All are Claude's calls (the C9 supervisor's), made at the spec
gate before any test unless marked otherwise. Each was checked against the acceptance: "the import
validates; u/i round-trips; travel-data's `ci-checks` runs `trip validate` with the pinned CLI and
fails on a planted invalid record".

Owner-specific content (file names, trip ids, the overlay user) is named only in travel-data
(`migrate/`); this file stays generic (DESIGN §10.1).

## C9-01 · `trip import`'s grammar, and that it writes — high

- **Proposed Decision**:
  `trip import [--json] [--dry-run] [--user ~name] [--at <iso>] [--input <path>]... <adapter
module> <data dir>`. `<adapter module>` is a path to an ES module (C9-02); each `--input` is a
  file the CLI reads as UTF-8 text and hands to the adapter (zero or more, in the given order).
  It writes by default (the plan's command: "`trip import <adapter>` then `trip validate` on the
  result"); `--dry-run` computes the same result and writes nothing. `--at` stamps the ops' ULIDs
  and HLCs (default: the real clock). `--user` names the overlay the ops go to; else the only
  overlay among the data dir's and the adapter's files; none or several is a usage error (exit 2).
  `demo` is not a target (usage error). Refs: `design:D194`, `design:D200`.
- **Rationale (Claude's)**: `import` creates data, like `set`, so it writes by default; the dry
  run gives the same preview `apply-ops` gives. Inputs as flags keep the CLI blind to what the
  files are (D200: generic); the adapter knows which input is which.
- **Cost if wrong**: the flag set changes in one CLI module, its e2e file and travel-data's test.

## C9-02 · The adapter interface (R4-23) — high

- **Proposed Decision**: an adapter is a plain-JS ES module whose **default export** is a function
  `(ctx: ImportContext) => ImportResult | Promise<ImportResult>`, loaded by dynamic `import()` of
  its file URL. `core` exports the types (`packages/core/src/import.ts`):
  `ImportContext = {inputs: {path: string, text: string}[], user: string}`;
  `ImportResult = {files: Record<string, unknown>, ops: ImportOpIntent[]}`, where `files` maps a
  data-dir path (`/`-separated, relative) to a JSON value (written as
  `JSON.stringify(v, null, 2) + "\n"`) or a string (written verbatim, for markdown notes); and
  `ImportOpIntent = {target: {collection, key}, field, op: "set" | "unset", value?}`, an op
  without the parts the CLI stamps. The adapter reads nothing itself and has no dependencies, so
  it runs under the pinned CLI's node with no `package.json` (travel-data has none). Refs:
  `design:D194`.
- **Rationale (Claude's)**: pure in, pure out: the adapter is testable on fixture text, and every
  write (paths, ids, clocks) stays in one generic place. A file map, not records, because the
  manifest's file layout differs per collection and the adapter already knows the target shape.
- **Cost if wrong**: the interface is reshaped; the seam and the one adapter change.

## C9-03 · What `trip import` writes and refuses — high

- **Proposed Decision**: everything is computed in memory first; on any refusal nothing is written
  (exit 1, `{ok: false, …}`).
  - A file path that is absolute, has `..` or empty segments, or is not `travel.json`, under
    `catalog/` or under a `~<user>/` overlay, or that lies in a machine-written namespace
    (`~*/ops/**`, `~*/state/**`): refused (`errors: [{file, message}]`). Ops are the CLI's to
    write; fold outputs are CI's (DESIGN §13.2, one writer each).
  - A file that exists with different bytes: a conflict, refused (`conflicts: [path]`). One that
    exists with the same bytes is `unchanged`. Records are never merged into or overwritten, so a
    re-run never clobbers a direct edit.
  - Each op intent is stamped (C9-04), checked by the ops mirror of `schema/ops.json` (C7), then
    folded in memory against the data dir as it would be after the write (`foldFiles` over the
    merged tree); an op the fold would quarantine refuses the import with the fold's reason
    (`denials: [{index, code, message}]`), as `trip set` refuses (C8-07). A machine-made op the
    fold skips (field already set) is not a refusal: it is counted (`skipped`).
  - The adapter throwing, or returning a value not of `ImportResult`'s shape: exit 1,
    `{ok: false, errors: [{message}]}`. A module that can't be loaded or has no default function:
    usage error (exit 2).
  - JSON on success: `{ok: true, write, user, device, created: [path], unchanged: [path],
ops: {files: [path], count, skipped}}` (`device` and `ops` absent when there are no ops;
    `created` and `unchanged` list the adapter's files only, op files are in `ops.files`).
  - It does not validate records: `trip validate` runs after it (the plan's command). Refs:
    `design:D194`, `design:D126`, `design:D210`.
- **Rationale (Claude's)**: a re-run import must be harmless (DESIGN §13.3: ops on set fields are
  skipped; authored files are authoritative), and an adapter bug should fail at import, not in CI.
- **Cost if wrong**: overwrite rules change in one module; detected by the e2e conflict cases.

## C9-04 · The importer's device and op files (R4-04, C7-02) — high

- **Proposed Decision**: each run mints a new device ULID (DESIGN §13.3 "each run mints a new
  device ID"), never saved to the CLI's `device.json` (C8-05) or reused. Ops are
  `{v: 1, id, dev, actor: <user>, hlc, target, field, op, value?}` with ids and HLCs monotonic from
  `--at` (`nextUlid`, `hlcTick`), no `base` (a machine op fills only unset fields), appended in
  the adapter's order to `~<user>/ops/<device>/import-<yyyy-mm>.jsonl` (UTC month of the first op's
  HLC), rolling to `import-<yyyy-mm>.<n>.jsonl` before 512 KB as C8-06 rolls. The `import-` prefix
  is what makes the fold treat the device as an importer (C7-02). Refs: `design:D120`,
  `design:D128`, `design:D194`.
- **Cost if wrong**: the fold would apply import ops over a person's edit; detected by the e2e
  re-run case (a person's `trip set` survives a second import).

## C9-14 · Implementation calls on C9-01..C9-04 (the implementer's, accepted by the supervisor) — medium

- The in-memory fold that judges the import's ops runs at `--at`, not the real clock (`trip set`
  judges at the real clock, C8-14). An import stamped more than the clock-skew bound ahead of the
  real clock is therefore not refused here; CI's fold holds it as `clock-skew` until the clock
  catches up, then applies it (DESIGN §13.1). Reason: an import's `--at` is the time it claims, and
  the e2e suite imports at fixed instants.
- A symlink at `travel.json`, under `catalog/` or under any overlay refuses the import (it writes to
  all three), nothing written.
- `importPathProblem` takes the path only. `--user` must be `~<name>`. A file value that is neither
  a string nor valid as JSON fails the result's shape check. Op files are created exclusively
  (never overwritten).
- `--input` is a repeatable flag: the CLI's shared option parser gained a list kind.
- **Amends C9-01 (CR5)**: without `--user`, the user is the only overlay in the data dir, decided
  before the adapter runs (the adapter needs `ctx.user`), so an import into a data dir with no
  overlay needs `--user`; if the adapter's files then add a second overlay, that is a usage error.

## C9-15 · Review round 1 amendments — medium

- **Amends C9-03 (CR3)**: before any write (dry runs included), a path to be written whose parent
  is also being written, whose parent chain meets an existing non-directory, or which already
  exists as a directory is refused like a path problem (`errors: [{file, message}]`). A write that
  still fails part-way removes what this run wrote (best effort).
- **Amends C9-12 (CR2)**: the adapter's parser also fails, naming the line, on a kit input with no
  counted rows, a role id in code quotes or an `n/n` token outside a counted table, an `n/n` cell
  in a counted table with no u/i column, and a retro `u`/`i` value not written `[u:n]`/`[i:n]`;
  header names match ignoring case and spaces (`U / I`). Not in this chunk either (SF2): the past
  trip's own to-dos as ticked one-offs (they need the trip docs) and the overlay's personal notes
  on roles.
- **Amends C9-12 (CR1, SF1)**: "the committed data is the import's output" was checked once (it
  held at the first travel-data commit) and is not a standing test, since authored files are
  authoritative and may be edited directly (DESIGN §13.2), and the real import and C10's fold add
  files. The standing tests instead: a no-input import into an empty directory creates exactly the
  source-free files and they validate; over a copy of the repo's data it only adds files or, when
  it refuses (a direct edit is a conflict), leaves the copy byte-identical.
- **Amends C9-11 (SF3; reason corrected in round 2, SF2-1)**: the read-back uses `trip apply-ops
--json` (the dry run's folded files), not R4-05's `trip resolve --json`. Both faces carry the
  folded ratings (C8-15), but `resolve` reads the tables on disk, so it would need the fold written
  first (`apply-ops --write`); the dry run shows the folded values without writing. The test also
  writes the fold once to check that the folded result validates.

## C9-16 · Review round 2 amendments — low

- **Amends C9-12 (CR2-1, CR2-2, CR2-3)**: a counted kit table's header cells must each be one of
  role, name, status, tags, model, u/i; an uncounted table holding a role id (in code quotes or
  not) or a header cell naming a role is an error; a retro line holding an `n/n` rating outside
  `[u:n]`/`[i:n]` marks is an error. Each names the line.
- **Amends C9-12 (SF2-2)**: also not in this chunk: retro placements (markdown until phase 3), the
  trip's per-place notes as `md:` notes on the trip, and per-role `restock.<role>` Task templates
  (the printer cartridge's role id comes from the kit). Part (a) is complete for what DEPLOY
  specifies without a source file, except that last template.
- **Known limit, accepted**: the parser targets an assumed format; however many shapes it refuses,
  the first real run over the owner's notes is where it is proven. That run needs the source notes
  readable, and its output is reviewed against them (a lens over the import's created files and
  op count) before it is committed.

## C9-05 · The pinned CLI's cache layout and invalidation (R-03) — medium

- **Proposed Decision**: the cache is `<git common dir>/trip-cli/<full sha>/` in travel-data
  (`git rev-parse --path-format=absolute --git-common-dir`): shared by the main checkout and every
  worktree, untracked by construction (inside the git dir), keyed by the full 40-hex sha. A build
  goes to a temporary sibling directory (`git -C <travel-app> archive <sha> | tar -x`, `pnpm
install --frozen-lockfile`, `pnpm --filter "@trip/cli..." run build`), gets a `.complete` marker
  last, and is renamed into place; a directory without `.complete` is removed and rebuilt; a sha's
  directory is never reused for another sha. The CLI runs as
  `node <cache>/<sha>/packages/cli/bin/trip.js`. Nothing prunes old shas. Scripts write the git
  dir, never an Edit/Write tool.
- **Rationale (Claude's)**: R-03's guess, placed in the git common dir instead of a gitignored
  tree directory so worktrees share one build per sha and no ignore rule is needed.
- **Cost if wrong**: a stale or partial build runs a different CLI than CI (R-03's cost); the
  marker-last rename is what prevents it.

## C9-06 · The local override (R-07) — high

- **Proposed Decision**: the pinned sha is `trip-app.sha` (one 40-hex sha and a newline). Locally,
  a gitignored file **`trip-app.sha.local`** in the travel-data checkout overrides it, read by
  every hook and check that builds the pinned CLI (`ci-checks`, the pre-commit validator), and so
  does the environment variable `TRIP_APP_SHA` (BUILD §6 tail), which wins over the file. CI
  (`GITHUB_ACTIONS=true`) ignores both. With an override active, `ci-checks` says so on its first
  line and caches no tree id (a pass against another CLI is not the pin's pass). The L1 writes the
  file with its travel-app chunk head; at the pin bump it no longer matters once it is deleted or
  equals the pin. `trip-app.sha` itself holds the travel-app chunk head on the chunk branch until
  L0's bump.
- **Rationale (Claude's)**: R-07's guess; `git commit` takes no environment prefix under the guard,
  so a file is the only way the override reaches pre-commit.
- **Cost if wrong**: the L1's commits are refused or check against a stale CLI (R-07's cost).

## C9-07 · The sibling checkout (R4-06, R-12) — low

- **Proposed Decision**: locally, the travel-app repo is the directory beside the travel-data main
  checkout: the parent of the git common dir, then `../travel-app`, which works from a worktree;
  the pinned sha must exist there (`git cat-file -e <sha>^{commit}`), else a setup error naming the
  path and sha (exit 2). In CI the source is the checkout CI made at the pin (`TRIP_APP_SRC`,
  C9-08). No git config key (no agent may write one).
- **Cost if wrong**: the build fails at once in a worktree; the owner sets a config key.

## C9-08 · CI's pinned build and its toolchain (R-06) — medium

- **Proposed Decision**: travel-data's `ci.yml` `ci-checks` job reads `trip-app.sha`, checks the
  public travel-app repo out at it (no token), sets up node from that checkout's `.nvmrc` and pnpm
  from its `packageManager`, moves the checkout out of the workspace (so gitleaks and the data view
  never see it), and runs `scripts/gates/ci-checks` with `TRIP_APP_SRC` naming it; the build itself
  is the same code path as locally (archive of the sha from `TRIP_APP_SRC`, install, build, cache).
  Locally the machine's node and pnpm run the archive (pnpm's `engines` warning only). These lines
  first run on travel-data's `main` (R-06, accepted).
- **Cost if wrong**: a red travel-data `main` on C9's push (R-06's declared stop).

## C9-09 · What `trip validate` checks in travel-data — medium

- **Proposed Decision**: `ci-checks` and pre-commit validate a **data view**: a scratch copy of the
  working tree's `travel.json`, `catalog/` and every top-level `~*/` (symlinks copied as symlinks,
  so the CLI reports them), with `trip validate --json <view>` from the pinned CLI. The repo root
  also holds `docs/` (JSON the CLI would report as `unregistered-file`) and `migrate/`, which are
  not data. An empty view fails (the CLI's own "no data files" error). Exit 0 required.
- **Rationale (Claude's)**: keeps the CLI's stray-file check strict for real data dirs, with no
  ignore list in travel-app.
- **Cost if wrong**: a data file outside those roots goes unchecked; C10's `apply-ops` and `build`
  over the repo root meet the same strays (noted for C10).

## C9-10 · The pre-commit validator — low

- **Proposed Decision**: travel-data's lefthook `pre-commit` gains a job running
  `bash scripts/gates/trip-validate` (the same script `ci-checks` runs), over the working tree (not
  the index). Invoked through `bash` so it needs no executable bit.
- **Cost if wrong**: a staged-vs-working-tree difference passes pre-commit and fails pre-push.

## C9-11 · What "u/i round-trips" checks, and its command (R4-05) — high

- **Proposed Decision**: R4-05's reading: every `u` and `i` value the adapter parses from its
  inputs, imported as ops and folded (`trip apply-ops --json`, dry run, C8-02), comes back with
  the same value at the same `{trip, role, model, instance}` in the folded `ratings/usage` and
  `ratings/importance` tables; a duplicate gets its own instance. Plus: the import validates
  (`trip validate` on the result exits 0); a person's `trip set` over an imported rating survives
  a second import (C7-02, R-09's detection). It is `migrate/*.test.mjs` beside the adapter, run by
  `node --test` with the pinned CLI (`TRIP_CLI`), on fixture inputs in `migrate/fixtures/`, and
  `ci-checks` runs it (so CI and pre-push do too). Command: in the travel-data checkout,
  `scripts/gates/ci-checks` (its `import round-trip` section). "Back" is read back from the
  folded tables, not re-written into the notes' format.
- **Cost if wrong**: a reverse exporter is missing (R4-05's cost).

## C9-12 · The adapter's scope in this chunk — high

- **Proposed Decision**: the deployment's adapter (`travel-data/migrate/`) emits (a) the parts
  DEPLOY specifies without reading a source file, complete: `travel.json`, the Task templates with
  relative dues, and the dummy upcoming trip; and (b) from its two source notes: catalog roles, the
  overlay's role `status` annotations, the past trip's record, and the u/i ratings as ops
  (duplicates → `instance`). An input line it can't parse fails the import with the line, never a
  silent drop. Not in this chunk: the rest of DEPLOY's From → To table (models and `provides`,
  owned units, Requirements, `alt.*` and `one_of`/`triggers` relations, vocab, retro status
  changes and `wanted`, retro notes, the calendar and legs).
- **Rationale (Claude's)**: the source notes live outside every directory this session may read
  (a permission refusal, recorded in the report), so their exact line format is unseen. The parser
  is written against the format the design records ("role IDs …, tags, status values, and u/i
  ratings 0–5"; `[u:n] [i:n]` in the retro) and fails loudly on anything else, so the first real
  run shows the gap at once. The committed data is the source-free part (a), which re-running the
  import over the repo leaves unchanged (a test).
- **Cost if wrong**: the first real run fails on lines it can't read and the parser is fixed then;
  the deferred table rows need a later chunk with the sources readable. Escalated in the report.

## C9-13 · The parity suite's fixture (R4-24) — low

- **Proposed Decision**: `tests/approval/travel-data-parity.bats`' throwaway travel-data repo gets
  a `trip-app.sha` and a stub pinned build in its cache (`<git common dir>/trip-cli/<sha>/` with
  `.complete` and a `packages/cli/bin/trip.js` that exits 0), so the real `ci-checks` runs its
  `trip validate` path without a sibling checkout. Harmless against a travel-data without the
  check. Run with `TRAVEL_DATA_SRC=<travel-data worktree>`.
- **Cost if wrong**: the parity suite goes red locally; fixed in the fixture.
