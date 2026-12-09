# Residue: chunk/10-cli-completed (C8)

Calls made in C8 where the spec (plan v0.1 C8; BUILD-v2 §5.1 face A; DESIGN §2.5, §4.1, §5.5,
§11.4, §13.1-§13.3, §21 phase 1; `design:D200`, `design:D76`) does not decide. Each is a proposed
Decision for an interactive unit to add to `.gvp/`. All are Claude's calls (the C8 supervisor's),
made at the spec gate before any test unless marked otherwise. Each was checked against the
acceptance: one CLI e2e file per command at C8's merge (`packages/cli/src/**/*.cli.test.ts`), each
asserting the command's face A JSON, with edge cases and denials; `pnpm test:cli`.

## C8-01 · `apply-ops`' non-dry-run flag is `--write` — high

- **Proposed Decision**: `trip apply-ops` previews by default (`--dry-run`, which may also be given
  explicitly); `--write` writes the fold's output files into the data directory. `--dry-run` and
  `--write` together are a usage error (exit 2). `--write` never runs git: committing the written
  files is CI's (DESIGN §11.4 "Only CI commits folded tables"). C10's committing job runs
  `trip apply-ops --write <data dir>`. Refs: `design:D200`, `design:D121`.
- **Rationale (Claude's)**: the flag says what it does (writes files) and nothing it doesn't: not
  `--commit` (it makes no commit), not `--apply` (the dry run applies too, in memory), not
  `--no-dry-run` (a double negative CI scripts read badly). `trip fmt` uses the same word for the
  same act (C8-10), so one flag means "change files on disk" across the CLI.
- **Cost if wrong**: a renamed flag in the CLI, its e2e file and C10's workflow line.

## C8-02 · What `apply-ops` folds, prints and writes — high

- **Proposed Decision**:
  `trip apply-ops [--json] [--dry-run | --write] [--user ~name] [--at <iso>] <data dir>`.
  - It folds each user overlay (`~<name>/`) in the data directory, or only `--user`'s, with core's
    `foldFiles` (C7) over every file under that overlay at `--at` (default: the real clock).
    `demo` is not a target (nothing to fold, nowhere to write): a usage error.
  - Every overlay is folded before anything is written, so an error leaves the directory untouched.
  - A file's bytes are `JSON.stringify(doc, null, 2)` plus one `\n` (the fold already orders
    fold-owned keys, C7-08). `changed` lists the output files whose bytes differ from the file on
    disk (or that don't exist); `--write` writes exactly those, creating directories as needed.
  - JSON: `{ok: true, write: <bool>, at: <ISO instant>, users: {"~name": {changed: [<data-dir
paths>], files: {<data-dir path>: <parsed JSON>}, diagnostics, foldedThrough, machineDevices}}}`;
    `files` holds the changed files' contents, so the dry run is a full preview. `diagnostics`,
    `foldedThrough` and `machineDevices` are `foldFiles`' own. Paths are relative to the data
    directory, `/`-separated (`~demo/state/clock.json`).
  - Exit 0 when the fold ran, quarantined ops included (DESIGN §11.4: one bad op never blocks the
    run; they are reported in `diagnostics`). Exit 1 with `{ok: false, refusal}` for a newer
    `travel.json` (`newer-schema`, as `trip resolve`), and `{ok: false, errors: [{user, file?,
message}]}` when the fold throws (a table that is not JSON: authored-file errors fail hard,
    `design:D106`). Usage errors exit 2 as in every command. A second `--write` run over its own
    output changes nothing (`changed` empty).
  - It does not validate: CI runs `trip validate` before and after (DESIGN §11.4 step 1).
    Refs: `design:D121`, `design:D123`, `design:D106`, `design:D77`.
- **Rationale (Claude's)**: CI needs one command per data repo (every user root), a preview that
  can be read without writing, and a run that never half-writes. Printing the folded files in the
  preview lets C9's round-trip read folded values without a write.
- **Cost if wrong**: C10's job reads a different shape; one CLI module and its e2e file change.

## C8-03 · No `--rebuild` in v0.1 — low

- **Proposed Decision**: `apply-ops` has no `--rebuild` (DESIGN §13.2 calls editable tables "a
  rebuildable cache (`--rebuild`)"). C7-11 left the flag to C8; C8 does not build it. Refs:
  `design:D121`.
- **Rationale (Claude's)**: no phase-1 item runs it (CI folds incrementally; the plan's C8 list
  doesn't name it), and a rebuild over authored fields needs a rule C7 didn't make (with the clock
  gone, every authored field reads as directly edited, so ops would be held `stale-base`).
- **Cost if wrong**: a later chunk adds the flag and that rule.

## C8-04 · `trip set`'s argument grammar — medium

- **Proposed Decision**:
  `trip set [--json] [--user ~name] [--at <iso>] [--config-dir <dir>] <data dir> --collection
<name> --key <json object> --field <name> (--value <json> | --unset)`.
  `--collection` is the op target's registered collection name (`ratings/usage`, `state/ticks`,
  `visits`, `trips`; DESIGN §13.1); `--key` is the target key as a JSON object; `--value` is JSON
  (`3`, `true`, `"text"`, `null`). Missing or repeated flags, a `--key` that isn't a JSON object, a
  `--value` that isn't JSON, both `--value` and `--unset` or neither: usage errors (exit 2). The
  target is a data directory (`demo` is a usage error). The user is `--user`, or else the only
  overlay present (as `trip resolve`, C3-05); none present is a usage error. Refs: `design:D200`.
- **Rationale (Claude's)**: an op names a collection, a key, a field and a value (§13.1); passing
  each as its own flag, with JSON for the two structured ones, covers every registered field (any
  key shape, any value type) with no per-collection grammar in the CLI, which stays generic
  (D200). Agents call it; ergonomic shorthands can come later.
- **Cost if wrong**: the CLI's parser and its e2e file change; ops written are the same.

## C8-05 · The CLI's device ULID and where it is kept — high

- **Proposed Decision**: the CLI's device state is `<config dir>/device.json`, `{"device":
<ULID>, "lastId": <ULID|null>, "lastHlc": <HLC|null>}`. The config dir is `--config-dir`, else
  `$XDG_CONFIG_HOME/trip`, else `~/.config/trip` (DESIGN §11.4's secrets table puts CLI state in
  `~/.config/trip/`). The first `trip set` mints the device ULID and creates the file (mode 0600,
  directory 0700). It is per install: never read from or adopted out of a data directory (§11.4 "a
  fresh install … never adopts an old device's file"). A `device.json` that is not valid JSON or
  has no valid `device` ULID is an error (exit 1, `{ok: false, errors}`), never overwritten.
  `lastId`/`lastHlc` are updated after each append. The next id and HLC are monotonic from the
  later of `device.json`'s values and the last op in the device's own op files under the target
  overlay (DESIGN §13.1 "ULIDs are generated monotonically from the last persisted ID"). Refs:
  `design:D10`, `design:D122`.
- **Rationale (Claude's)**: a device id is per install, so it lives with the install's config,
  not in the shared data. Taking the later of the two lasts keeps ids monotonic when the config is
  reset (the op file still holds the last id) or when one config writes to several data repos.
- **Cost if wrong**: the CLI's ops land under a different device directory; nothing else reads it.

## C8-06 · The op `trip set` writes, and where — high

- **Proposed Decision**: before writing, `trip set` runs a preview fold (`foldFiles`) of the
  overlay at `--at` (default: the real clock). Then the op is `{v: 1, id, dev, actor: <user>, hlc,
target: {collection, key}, field, op: "set" | "unset", value?, base?}`:
  - `hlc` is `hlcObserve(last, <the field's clock entry hlc>, now, dev)` when the preview's clock
    has an entry for the field, else `hlcTick(last, now, dev)`; `id` is `nextUlid(lastId, now)`;
  - `base` is the field's value in the preview's state (the tables after pending ops), omitted
    when the field is absent; `value` only for `set`;
  - it is appended as one `\n`-terminated line to `~<user>/ops/<device>/<yyyy-mm>.jsonl`
    (`yyyy-mm`: the UTC month of the HLC's time), or to the latest part
    `<yyyy-mm>.<n>.jsonl` (n ≥ 1), rolling to the next part when the append would take the file
    to 512 KB or more (DESIGN §11.4); never to stdout as the op's home.
  - A device op file whose last line has no `\n` is not appended to: exit 1, denial
    `unterminated-op-file` (only this CLI writes that file, so a partial line is a crash to look at).
  - JSON: `{ok: true, op: <the op>, file: <data-dir path>, line: <1-based line number>}`.
    Refs: `design:D10`, `design:D122`, `design:D126`, `design:D128`, `design:D210`.
- **Rationale (Claude's)**: observing the field's entry makes the person's CLI edit later than the
  value it replaces, so it wins LWW (§13.3) even when the CLI's clock lags the device that set it.
  The base read after pending ops is what the person sees; over a folded authored field it equals
  the clock entry's value, so the direct-edit hold (C7-06) applies only when someone really edited
  the file. The UTC month and the 512 KB roll match the app's outbox (§11.4).
- **Cost if wrong**: a CLI edit loses LWW to a lagging-clock case, or is held `stale-base`.

## C8-07 · What `trip set` refuses — high

- **Proposed Decision**: the op is folded once more, in memory, against the preview state with
  core's `foldOps`; if its outcome is `quarantined`, nothing is written and `trip set` exits 1 with
  `{ok: false, denial: {code: <the fold's reason>, message}}`: `unknown-collection`,
  `unknown-field` (a rating's `note`, which v0.1 doesn't register, C7-13), `bad-key`, `bad-value`
  (a value of the wrong type, enum or range; an `unset` of a required trip field, C7-13),
  `no-record` (a trip field of a trip with no file), `stale-base` (cannot arise from the preview
  base, kept for completeness). A newer `travel.json` refuses with `{ok: false, refusal}` (as
  `trip resolve`), exit 1. Refs: `design:D106`, `design:D126`, `design:D210`.
- **Rationale (Claude's)**: the fold is the single judge of what an op may do, so the CLI asks it
  instead of re-checking; an op the fold would quarantine never enters the log, which only an edit
  the person meant should. The denial code is the reason the bundle's diagnostics would show.
- **Cost if wrong**: an op the fold would hold gets written (or one it would apply is refused);
  detected by the e2e file's denial cases.

## C8-08 · `trip now`: what it prints — medium

- **Proposed Decision**: `trip now [--json] [--at <iso>] [--tz <zone>] [--seed N] [--user ~name]
[--trip <id>] [--cel <expr>] [<demo | data dir>]`. `--at` defaults to the real clock, `--tz` to
  the process's zone (as `trip resolve`, C6-13). JSON: `{ok: true, now: <ISO instant, UTC, ms>,
tz, today: <YYYY-MM-DD in tz>, wall: <YYYY-MM-DDTHH:MM:SS in tz>, offset: <±HH:MM of tz at
now>}`, DESIGN §5.5's `now` (a timestamp) and `today` (a date in the zone the device reports).
  With a target, also `trips: {<id>: {start, end, state}}` for the loaded overlay's trips, `state`
  `upcoming` (today < start), `current` (start ≤ today ≤ end) or `past`, compared as wall dates
  (§5.5 "same-type comparison is wall-clock"). A target that doesn't load is exit 1 as `trip
resolve` (`errors` or `refusal`); usage errors exit 2. Refs: `design:D55`, `design:D56`.
- **Rationale (Claude's)**: face A's form evaluates "as of a time and place" (BUILD-v2 §5.1); the
  values every "now" feature starts from are `now`, `today` and a trip's place in time (DESIGN §21
  phase 1: the upcoming trip gives the "now" features a live range).
- **Cost if wrong**: fields are added or renamed; one CLI module and its e2e file.

## C8-09 · `trip now --cel`: evaluating an expression as of a time and place — medium

- **Proposed Decision**: `--cel <expr>` evaluates one `cel@1` expression with `now`, `today` and
  `trip` bound (core's `createEvaluator`; DESIGN §5.5, §7), for the trip `--trip` names or else the
  only trip loaded; it needs a target. Core exports `tripTimeContext(load, tripId, deviceZone)`,
  the resolver's own time context, so the CLI builds no zone logic (`travel-app:P24`). JSON adds
  `cel: {expr, value}`: a `LocalDate`, `LocalDateTime` or timestamp as core's `describeTime`
  (`{wall, zone, instant}`), an integer as a JSON number, anything else as JSON. An expression
  that fails to parse, check or evaluate is exit 1, `{ok: false, errors: [{check: "cel",
message}]}`. No `--trip` with several trips, or an unknown trip: usage error (exit 2).
  Refs: `design:D55`, `design:D56`, `design:D200`.
- **Rationale (Claude's)**: "evaluates anything as of a time and place" (BUILD-v2 §5.1) is the
  CEL environment's job; the time functions (`days_before`, `instant`, `today`) are exactly what
  agents need to check headless.
- **Cost if wrong**: the `cel` member changes; the rest of `trip now` stands.

## C8-10 · `trip fmt`: what it checks, reports and writes — medium

- **Proposed Decision**: `trip fmt [--json] [--write] <data dir>`.
  - Files: every `*.json` under the directory whose `$schema` is a `urn:trip:schema:` id (`.git`
    skipped, symlinks not followed, op logs `*.jsonl` never touched).
  - The canonical form: keys sorted by code point, `$schema` first, at every depth; arrays keep
    their order; two-space indent; LF; one trailing newline. This is the fold's own key order
    (C7-08), so fold-owned tables are fmt-clean. "Normalizes whitespace" (`design:D76`) is the
    indent and newline rule; string values are never changed.
  - It reports by default; `--write` rewrites the files not in canonical form, and only those.
  - IDs: the loader's `bad-id` findings (an ID not matching its collection's `idPattern`) for
    each overlay, reported, never renamed (plan C8: "reports, never renames").
  - JSON: `{ok, write, unformatted: [<path>], formatted: [<path>], unreadable: [{file,
message}], ids: [<Finding>]}`; `formatted` lists files `--write` rewrote, `unformatted` what is
    still not canonical. `ok` is true when `unformatted`, `unreadable` and `ids` are all empty: exit
    0, else exit 1. Never writes derived data. `demo` is not a target (usage error).
    Refs: `design:D76`, `design:D200`.
- **Rationale (Claude's)**: D76 names the behaviour; reporting by default matches `apply-ops`
  (both change files only with `--write`, C8-01), so CI and hooks can run it as a check.
- **Known interaction**: authored files the fold writes keep their key order (C7-08), so a field
  an op adds to a trip file can leave that file fmt-unclean until `trip fmt --write` runs.
- **Cost if wrong**: the report's shape or the canonical form change; files formatted once are
  formatted again.

## C8-11 · CR2-1: rating tables are one record per file — high

- **Proposed Decision**: a manifest registration may set `"recordPerFile": true`: each file the
  collection's glob matches is one record, its ID the file name's stem (the `*` part), its value
  the file's content without `$schema`; `idPattern`, when set, applies to that ID. The built-in
  `ratings` registration sets it, so the loader returns `collections.ratings = {usage: {<trip>:
…}, importance: {<trip>: …}}`, keyed by dimension (DESIGN §4.1; §13.1 names the op collection
  `ratings/<dimension>`), and two dimension files holding the same trip no longer fail with
  `duplicate-id`. `schema/manifest.json` gains the property. This changes the loader's output
  shape for `ratings` (C3's ground); no consumer reads it yet (C14's Views will). Refs:
  `design:D1`, `design:D99`, `design:D33`.
- **Rationale (Claude's)**: C7's review (CR2-1, deferred to L0) found that DESIGN's own layout
  fails validation; C8's `apply-ops` e2e (u and i ratings for one trip, folded, then validated)
  hits it. A manifest property keeps the loader generic (no collection name in its code, P10),
  and the file-is-a-record shape is what the files mean: one table per dimension.
- **Cost if wrong**: C14's Views read ratings by a different path; the loader and its tests move.

## C8-12 · The e2e files, one per command — low

- **Proposed Decision**: `demo.cli.test.ts` (C0), `validate*.cli.test.ts` (C1, C3, C6),
  `resolve*.cli.test.ts` (C3, C6; `--explain` in `resolve-explain.cli.test.ts`) stand as they are;
  C8 adds `now.cli.test.ts`, `fmt.cli.test.ts`, `set.cli.test.ts` and `apply-ops.cli.test.ts`.
  Each new file asserts face A JSON, its edge cases and its denials; they build their data
  directories from `demoFiles` in temporary directories, never in the repo.
- **Rationale (Claude's)**: the plan's acceptance names one file per command; the earlier
  commands' files already assert their JSON.
- **Cost if wrong**: a missing case is added to its file.

## C8-13 · Text output, and usage text — low

- **Proposed Decision**: without `--json` each new command prints a short human summary
  (stdout on success, stderr on a refusal, denial or error, as `trip resolve`), with the same exit
  codes; the usage text lists every command. JSON is the contract; text is not asserted beyond
  exit codes and a message substring.
- **Rationale (Claude's)**: face A asserts JSON only ("agents assert on JSON, never on log text",
  BUILD-v2 §5.1).
- **Cost if wrong**: text wording changes; nothing reads it.

## C8-14 · Review round 1 amendments — medium

- **Amends C8-05/C8-06 (CR1)**: `trip set` saves `device.json` (with the new op's `lastId` and
  `lastHlc`) before it appends the op, so a config that can't be written leaves no op under a
  device id nobody kept. A file-system error while saving or appending is exit 1, `{ok: false,
errors: [{file, message}]}`, never a crash.
- **Amends C8-07 (CR2)**: the op is judged with `foldOps` at the real clock, not `--at`, so an op
  whose HLC is past the clock-skew bound from now is refused `clock-skew` (CI's fold, at the real
  clock, would hold it), and its HLC is never saved. An op the fold would rate `lost` (its HLC is
  not later than the field's entry, e.g. `--at` more than the bound before it, where `hlcObserve`
  ignores the entry) is refused too, code `lost`: an edit that can never apply is not written.
- **Amends C8-02/C8-06 (CR3)**: a symlink anywhere under the overlay being folded (`apply-ops`)
  or written (`set`) is exit 1, `{ok: false, errors: [{file, message}]}`, and nothing is written,
  since the fold would read the overlay without it and the write would go through it (symlinks
  in a data dir are never followed, C3-09).
- **Amends C8-09 (CR4)**: `--cel` evaluates with the resolver's own CEL host (core exports it),
  so `owned`, `tagged`, `visit_count`, `last_visit` and `table` evaluate as in `trip resolve`.
- **Amends C8-08 (SF1)**: `trip now --at` also takes a local date-time with no zone
  (`YYYY-MM-DDTHH:MM[:SS]`, BUILD-v2 §5.1's own example `--at 2026-11-15T21:00 --tz
Asia/Manila`), read as wall time in `--tz` by core's time model. Every other command's `--at`
  still needs a zone (R4-02).
- **Amends C8-10 (SF2, SF7, SF8)**: `trip fmt` refuses a newer `travel.json` (`{ok: false,
refusal}`, exit 1, nothing written), as every other data command does. Without `--json` its
  failure text goes to stderr (C8-13). The canonical key order is the fold's bytes (C7-08):
  keys that are array indexes (`"9"`, `"10"`) come first in numeric order, as `JSON.stringify`
  emits them everywhere in the app, then the rest by code point; so fold-owned tables stay
  fmt-clean whatever their instance labels.
- **Tests added (SF3-SF6)**: the config-dir default (`$XDG_CONFIG_HOME/trip`) and `now`'s default
  zone (the process's `TZ`); `now --user` checks which overlay's trips came back; the 512 KB roll
  just under and exactly at the limit; a `--cel` expression that fails only at evaluation.

## C8-15 · Review round 2 amendments and known limits — medium

- **Amends C8-02 (CR2-1)**: `apply-ops --write` writes each overlay's tables first and its state
  files after them, `state/watermark.json` last, so a write that fails part-way leaves the
  watermark where it was and the next fold re-reads the same ops (the fold is idempotent, C7). A
  file-system error while writing is exit 1, `{ok: false, errors: [{user, file, message}]}`,
  never a crash.
- **Amends C8-14 (CR2-2)**: `trip set` without `--user` checks every overlay for symlinks before
  picking one, as `apply-ops` does, so a symlinked overlay is an error naming it, never a silent
  pick of the other overlay.
- **Known limit (CR2-3, nit)**: `trip fmt --write` re-serializes through JavaScript numbers, so a
  number literal a double can't hold exactly (more than 17 significant digits, or out of range)
  would be rewritten. No collection's schema has such a value; a file holding one is changed by
  `--write` only.
- **For C9 (SF2-1, rejected as stated)**: R4-05's read-back works as written: `trip resolve
--json` prints `collections`, every registered collection, so the folded ratings are at
  `collections.ratings.<dimension>.<trip>.<role>.<model>.<instance>.v` (C8-11's shape). They are
  also in `apply-ops --json`'s `users[<user>].files` for the run that changed them.
- **Correction (SF2 round-2 note)**: C8-14's "every other command's `--at` still needs a zone"
  is C0's and C5's parsing as built (`parseIsoDateTime`), not something R4-02 says.

## Carried from earlier chunks (not acted on in C8)

- C6: `during()` has no data behind it; C6-16 (visit and Activity `at` shape) deferred to the
  visits chunk; cel-js C5-14/C5-15 not worked around.
- C7-14's known limits (SF2-2, CR2-3) and its proposed D210 amendment stand; `trip set` cannot
  produce them (its base is read after pending ops, C8-06).
- The rating scale (`dimensions.json` `scale`, DESIGN §4.1) is not checked by the fold or by
  `trip set` (C7's registry has no range on `v`); out of C8's scope.
