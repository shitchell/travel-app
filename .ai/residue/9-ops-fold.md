# Residue: chunk/9-ops-fold (C7)

Calls made in C7 where the spec (plan v0.1 C7; DESIGN §2.5, §10 "the combining rule", §11.4,
§13.1-§13.3, §15.2, §21 phase 1; `design:D10`, `D106`, `D120`-`D124`, `D126`-`D128`, `D194`, `D210`)
does not decide. Each is a proposed Decision for an interactive unit to add to `.gvp/`. All are
Claude's calls, made at the spec gate unless marked otherwise. Each was checked against the
acceptance (convergence + retirement properties; the bound just inside and just past; a re-run
importer's ops over set fields leave the quarantine empty; fold goldens covering the folded
tables, `state/clock.json` with the winning HLC per field and the authored last-set value, and the
skip count in diagnostics).

## C7-01 · The clock-skew bound is 24 hours (R-01) — low

- **Proposed Decision**: `core` exports `CLOCK_SKEW_BOUND_MS = 86_400_000`. An op whose HLC
  physical time is more than the bound ahead of the folding clock (`hlcMs - nowMs > bound`) is
  quarantined with reason `clock-skew`; exactly at the bound it applies. Refs: `design:D128`.
- **Rationale (Claude's)**: R-01's guess. Phone clocks are network-set and drift by seconds; a
  wrong time zone or a manually set clock is off by whole hours, at most about 26 h (UTC-12 to
  UTC+14), so a wrong zone on a manually set clock can still trip it, and that op waits (retried
  every fold, no data lost) rather than winning LWW for a day. A smaller bound (minutes) would
  quarantine every op of a phone whose owner set the clock by hand; a larger one lets a fast clock
  win LWW over newer edits for longer.
- **Cost if wrong**: one constant; too-small shows as `clock-skew` quarantines in diagnostics.

## C7-02 · How the fold learns importer device ids (R4-04) — high

- **Proposed Decision**: an importer writes its ops only to
  `ops/<importer-device-ulid>/import-<yyyy-mm>[.<n>].jsonl` (the `import-` prefix mirrors the CLI's
  `relayed-` file name). The fold treats a device id as an importer's, so every op whose `dev` is
  that id as machine-made, when the device's directory holds at least one `import-*.jsonl` file.
  `core` exports `importerDevices(paths)`; the op-level fold takes the set as `machineDevices`, so
  the app's local fold gets it from the bundle (C10 carries it). No new record, no new collection,
  no list with two writers. Refs: `design:D120`, `design:D128`, `design:D194`.
- **Rationale (Claude's)**: R4-04's guess (a tracked list) needs a shared file every import run
  appends to, a second writer in a machine-written namespace (DESIGN §13.2 keeps one writer each);
  a per-device descriptor file needs a new registered collection. The file-name convention already
  exists (`relayed-*`), each run's mark lives only in its own directory, and `ops/*/*.jsonl` already
  registers it. The explicit `actor` kind stays rejected (L0's Q17): nothing is added to the op.
- **Cost if wrong**: C9 writes its ops under another name; the fold's `importerDevices` changes.
  Detected at C9's acceptance (a re-run import over a person's edit leaves the edit).

## C7-03 · The editable-fields registry in v0.1 — high

- **Proposed Decision**: `core` exports `EDITABLE_FIELDS`, entries `{collection, field, type,
policy: "lww", kind: "editable" | "authored", nullable?}`. A `collection` is the op target's
  registered name; `ratings/*` matches any `ratings/<dimension>` but not `ratings/dimensions`.
  v0.1 registers:
  - `state/ticks` · `done` (boolean) · editable. Key `{trip, item: {type, id, instance?,
occurrence?}}`; table `state/ticks.json`, at
    `/<trip>/<type>/<id>/<instance|_>/<occurrence|_>/done`.
  - `ratings/*` · `v` (number), `note` (string) · editable. Key `{trip, role, model, instance?}`;
    table `ratings/<dimension>.json`, at `/<trip>/<role>/<model>/<instance|_>/<field>`.
  - `visits` · `activity`, `at`, `trip`, `user`, `source`, `note` (string), `enjoyment` (number),
    `fix` (object) · editable. Key `{id}` (a ULID); table `visits/<yyyy>.json`, the UTC year of the
    id's ULID time, at `/<id>/<field>`.
  - `trips` · `name`, `notes` (string, nullable), `start`, `end` (date) · authored. Key `{id}`;
    file `trips/<id>.json`, at `/<id>/<field>`.
    Settings and layout (C13) are not registered: C13 adds them when it builds the layer stack.
    Refs: `design:D126`, `design:D125`, `design:D127`.
- **Rationale (Claude's)**: DESIGN fixes the target shapes (§13.1, §4.1) but not the tick table's
  layout or field name (`schema/ticks.json` is open); `done` and one nested level per key part
  (instance and occurrence defaulting to `_`, as ratings' instance does) keep "no string prefixes"
  and leave room for phase 2's occurrences. "Trip details" are the only authored fields the owner
  edits (DESIGN §13.2), and the deliverable needs one authored field for the last-set value.
- **Cost if wrong**: table layouts move; goldens and C11/C14's readers move with them.

## C7-04 · `widgets@.<id>` (C4's hand-off) is left to C13 — low

- **Proposed Decision**: C7's registry does not cover the per-widget position field. The registry's
  `field` is a plain string, so C13 can register `layouts` · `widgets@.<id>`-style fields without
  changing the fold. Refs: `design:D126`, `design:D71`.
- **Rationale (Claude's)**: a layout's stored shape (changes over defaults, per-instance patches) is
  C13's to define; registering it now would fix a table layout no reader exists for.
- **Cost if wrong**: C13 extends the registry and the table mapping.

## C7-05 · Machine-made ops: when a field counts as set, and machine vs machine — high

- **Proposed Decision**: an op is machine-made when it carries `seeded_from` or its `dev` is an
  importer device (C7-02). `state/clock.json` records, per field, the winning op's `hlc`, its `op`
  id and `machine: true` when it was machine-made. Then:
  - a person's op applies when the field has no clock entry, or the entry is machine-made, or its
    `(hlc, id)` is later than the entry's; otherwise it loses silently (plain LWW, whatever `base`);
  - a machine op applies when the field has no clock entry and no value, or the entry is
    machine-made with a later `(hlc, id)` than the op (the earliest machine value wins, as if the
    ops had been folded in HLC order); it is **skipped and counted** when the entry is a person's,
    when the field holds a value with no clock entry (an authored file's value), or when an
    earlier machine value holds it;
  - an op whose id equals the entry's `op` is a duplicate: no change, not counted.
    An `unset` by a person leaves its clock entry (a tombstone), so the field still counts as set by
    a person. Refs: `design:D128`, `design:D120`.
- **Rationale (Claude's)**: §13.3 says machine values fill only what is unset, never compete with
  the person's, and that a re-run importer never fills the quarantine. Letting a person's op win
  over a machine value whatever their HLCs, and the earliest machine value win over later ones,
  makes the folded tables the same for every order and batching of the same ops (the convergence
  property); a strict "machine op on a machine-set field is skipped" would make two import runs'
  result depend on fold order.
- **Cost if wrong**: an older import run's value replaces a newer run's when folded later.

## C7-06 · The direct-edit hold on authored fields — medium

- **Proposed Decision**: for an authored field, `state/clock.json`'s entry also holds `value`, the
  value the winning op set (`unset: true` when it was an `unset`). A person's op on an authored
  field is checked against the file first: when the field has no entry, or the file's value
  differs from the entry's `value` (a direct edit), the op applies only if its `base` equals the
  file's value (absent equals absent); otherwise it is quarantined `stale-base`. When the file still
  holds the entry's value, plain LWW. An op naming a record the file doesn't have (no
  `trips/<id>.json`, or no `<id>` in it) is quarantined `no-record`: the fold never creates
  authored records. Refs: `design:D210`, `design:D128`.
- **Rationale (Claude's)**: §13.2's rule; a field no op ever set was written by a person in the
  file, so it is treated as directly edited.
- **Cost if wrong**: an app edit of a hand-written trip field is held instead of applied.

## C7-07 · Op validity: what is quarantined, and why — medium

- **Proposed Decision**: quarantine reasons: `unparseable` (not JSON or not an object), `invalid`
  (fails `schema/ops.json`, or no usable `id`), `unknown-version` (`v` ≠ 1: no upcasters in v0),
  `bad-hlc`, `clock-skew` (C7-01), `device-mismatch` (`dev` differs from the op file's directory, in
  a device's own files; `relayed-*` files hold other devices' ops), `actor-mismatch` (`actor`
  differs from the op file's user root), `unknown-collection`, `unknown-field`, `bad-key`,
  `bad-value` (fails the registration's type), `unsupported-op` (anything but `set`/`unset` in
  v0.1; no registered list fields), `stale-base` and `no-record` (C7-06). Blank lines are ignored.
  An unterminated last line is not folded and the watermark stops before it. Refs: `design:D106`,
  `design:D123`.
- **Rationale (Claude's)**: §11.4 "Invalid ops (from any device) are quarantined"; each reason is
  something the registry or §13.1 makes checkable. The user is the op file's mount root (§13.1).
- **Cost if wrong**: an op is applied or held differently; it never blocks the rest of its file.

## C7-08 · The state files' shapes, and new collections — medium

- **Proposed Decision**: three new collections under the user root, each with a schema:
  `state/clock.json` (`{$schema, fields: {"<file>#<JSON pointer>": {hlc, op, machine?, value?,
unset?}}}`), `state/watermark.json` (`{$schema, files: {"<op file path>": <lines folded>}}`),
  `state/quarantine.json` (`{$schema, ops: {"<op id>": {reason, file, line}}, lines:
{"<file>:<line>": {reason}}}`), paths relative to the user root, lines 1-based. A line with no
  usable id is held under `lines`. Quarantined ops are retried every fold from their recorded file
  and line; `lines` entries are re-read too. Fold-owned files (tables and state) are written with
  keys sorted (`$schema` first), so the same state gives the same bytes; an authored file keeps its
  key order. Refs: `design:D121`, `design:D123`.
- **Rationale (Claude's)**: DESIGN §2.5 names the files and their content, not their layout; every
  JSON file declares `$schema`, and a file under the user root that no collection registers is a
  load error (`unregistered-file`), so `trip validate` on a folded data repo needs them registered.
- **Cost if wrong**: the files are reshaped; C10's bundle and C11 read them.

## C7-09 · `folded_through`, retirement, and the skip count — medium

- **Proposed Decision**: `foldedThrough[d]` is the largest op `id` on the lines below the watermark
  in `ops/<d>/` files that are not `relayed-*` (quarantined lines included: retirement excludes them
  separately). `isRetired(op, delivered, bundle)` is `delivered && op.id <= foldedThrough[self] &&
op.id ∉ quarantine`. Diagnostics are per fold run: `applied` (count), `skipped` (machine ops on
  set fields: `{id, file, line, field}` and their count), `quarantined` (every entry after the
  fold). A machine op seen again in a later run (e.g. by relay, then by git) is counted again in that
  run. Refs: `design:D124`, `design:D128`.
- **Rationale (Claude's)**: §13.1's rule as written; no state file lists every folded id, so an
  exact lifetime skip count would need one. The bundle (C10) shows the run's diagnostics.
- **Cost if wrong**: the diagnostics count is per run rather than lifetime.

## C7-10 · HLCs and ULIDs — low

- **Proposed Decision**: an HLC is `<ISO-8601 UTC with ms>/<counter, 4 digits>/<device ULID>`, as
  in §13.1's example; ordering is by time, then counter, then device id, then op id. `hlcTick` takes
  `max(wall, last)` and bumps the counter on a tie; `hlcObserve` merges a remote HLC unless it is
  past the bound (so a fast clock can't drag the device's clock ahead). `nextUlid(last, nowMs)`
  is monotonic from the last persisted id (Crockford base32; same-ms ids increment the random
  part). Refs: `design:D10`, `design:D122`.
- **Rationale (Claude's)**: §13.1's example fixes the text form; the rest is the standard HLC and
  monotonic-ULID construction.
- **Cost if wrong**: the counter width changes; old ops still compare by time first.

## C7-11 · Not done in C7 — low

- **Proposed Decision**: no `--rebuild` mode (C8 names apply-ops' flags), no orphan-target report
  (DESIGN §13.2 "orphaned targets are reported": the validator's ref checks over the folded tables
  cover it until a chunk adds it to the fold), no upcasters or aliases (v0), no unfolded-tail or
  bundle assembly (C10), no outbox (C11; it calls `isRetired`). Refs: `design:D77`, `design:D9`.
- **Rationale (Claude's)**: the plan's deliverable and its "v0: no upcasters or aliases".
- **Cost if wrong**: a later chunk adds the piece.

## C7-12 · Details settled while writing the tests and the code — low

- **Proposed Decision** (the test-authors' and implementer's readings, accepted by the
  supervisor): blank lines count toward the watermark and line numbers but are neither folded nor
  quarantined; editable fields' clock entries are exactly `{hlc, op[, machine]}`, and only authored
  entries carry `value` / `unset`; a table holding only `$schema` counts as absent, and an `unset`
  on a field of a missing table creates no table; within one fold ops apply one at a time in
  `(hlc, id)` order, so an op replaced later in the same run still counts in `applied`;
  `import-*` files are the importer's own files for `foldedThrough`, and a device with only
  `relayed-*` files gets no entry; an `unset` on an authored field never removes the record; a
  `device-mismatch` line is held before the dedupe; a quarantine entry whose line no longer
  exists, and a watermark entry for an op file not in the input, are kept as they are; a table is
  written only when its content changed; a table file that fails to parse makes `foldFiles` throw
  (authored-file errors fail CI hard, `design:D106`) rather than be overwritten. Ops are checked
  against a hand-written mirror of `schema/ops.json` rather than Ajv, since core's fold runs in
  the app, whose CSP forbids compiling schemas at runtime (DESIGN §10). Refs: `design:D121`,
  `design:D123`, `design:D106`.
- **Rationale (Claude's)**: each is the reading closest to C7-01..C7-11; none changes a property.
- **Cost if wrong**: the case named changes; goldens show it.

## C7-13 · Review round 1 amendments — medium

- **Amends C7-03 (CR2, CR3, SF2)**: the fold never writes a file `trip validate` rejects; an op
  that would is quarantined `bad-value`. So: (1) `ratings/*` registers `v` only; `note` is left out
  of v0.1 (DESIGN §4.1's leaf is always `{v, note?}`, so a note set before `v`, or `v` unset under
  a note, would leave an invalid leaf, and phase 1's trip page has u/i steppers, not notes,
  DESIGN §21); a person's `unset` of `v` removes the whole leaf, a note from table data included;
  (2) a registration can be `required` (`trips` · `start`, `end`): an `unset` of it is `bad-value`;
  (3) a registration can carry the schema's own constraints: `visits` · `source` its `enum`,
  `visits` · `fix` the `lat`/`lon`/`acc_m` ranges; a `date` must be a real calendar day. A property
  checks every `foldFiles` output against the collection schemas. Refs: `design:D106`,
  `design:D126`.
- **Amends C7-05/C7-06 (CR4, SF1)**: on every field, an op whose `(hlc, id)` is not later than the
  clock entry's loses (or is a `duplicate` when its id is the entry's `op`) before the direct-edit
  check, so a late copy of an op that was folded and then superseded never undoes a direct edit or
  lands in the quarantine. The direct-edit check applies only to an op newer than the entry (or to
  a field with no entry). Rationale (Claude's): DESIGN §13.3 "an op is shown to be newer when its
  HLC is later than the HLC of the value it would replace"; an op older than the entry was made
  before the value the direct edit replaced. Refs: `design:D128`, `design:D210`.
- **Amends C7-07/C7-12 (CR5)**: a `device-mismatch` line is held under `lines` (by file and line),
  not under `ops` by id, since its id may be another device's good op; and an id that any copy folds
  (applied, lost, duplicate or skipped) in a run is not listed under `ops`. A copy that fails
  validation never claims its id in the dedupe: the first valid copy (in the C7-12 line order) is
  the one folded. Refs: `design:D123`, `design:D124`.
- **CR1**: a key part (at any depth of the key) or record id equal to `__proto__`, `constructor`
  or `prototype` is `bad-key` (a field so named is already `unknown-field`), and the fold reads and
  writes tables through own properties only.
- **CR6**: `foldedThrough`'s keys are sorted, like every other output.
- Settled while fixing (implementer's readings, accepted): a person's op over a machine-made entry
  counts as newer whatever its HLC (C7-05), so it goes on to the direct-edit check; `duplicate`,
  `lost` and `skipped` are decided before `no-record`, so a late copy never enters the quarantine
  because its record was since deleted; an invalid copy after a valid one is a `duplicate`; a
  carried-over `ops` entry is dropped when any copy of its id folds in the run. Registrations gain
  `required`, `enum`, `ranges` and `unsetRemovesRecord` (rating `v`).

## C7-14 · Review round 2 amendments and known limits — medium

- **SF2-1 (fixed)**: an id leaves `quarantine.ops` only when its first valid copy in the run
  folds (applied, lost, skipped, or a `duplicate` of the clock entry's `op`); a repeat in the same
  batch takes its first copy's outcome, so a held op and its re-appended copy stay held. Refs:
  `design:D123`, `design:D124`.
- **CR2-2 (fixed)**: after a batch, an op held `stale-base` whose field's final clock entry is later
  than it is `lost` instead (a later edit of the person's, which saw the file, superseded it), so
  folding the output again changes nothing. Only a person's later entry does this: over a machine
  entry a person's op goes on to the direct-edit check, so it stays held (implementer's reading,
  accepted). Refs: `design:D210`, `design:D128`.
- **C7-13's claim narrowed (SF2-3)**: the fold never writes a file its collection's schema rejects.
  Checks that span files are not the fold's: a visit's `activity`/`trip`/`user` naming a missing
  record (`dangling-ref`, CR2-4; C7-11 leaves orphans to the validator) and a trip `end` moved before
  an authored `repeat` `UNTIL` (`repeat-until-after-trip`) still turn `trip validate` red. Cost: one
  such op fails the data CI's validate until fixed by hand; the visits chunk and C10 decide whether
  the fold must quarantine them.
- **Known limit (SF2-2)**: an op never folded before whose HLC is older than the field's entry and
  whose `base` misses a direct edit is `lost`, where D210's text would hold it; the fold can't tell
  it from a late copy of a folded op without a list of folded ids. Proposed amendment to D210: "an
  op older than the field's last folded op loses".
- **Known limit (CR2-3)**: a copy of an already-folded id that fails validation in a later run
  (a corrupt or differing copy) is listed under `ops`; of two held copies of one id only the first
  is retried. Needs copies of one id whose content differs.
- **Not C7's (CR2-1, flagged to L0)**: the loader treats every `ratings/*.json` file as one
  `ratings` collection keyed by trip, so `ratings/usage.json` and `ratings/importance.json` holding
  the same trip fail `trip validate` with `duplicate-id` (loader.ts, C3). DESIGN §2.5/§4.1's layout
  makes this the normal case, folded or authored. It must be fixed before C10's CI validates a
  folded data repo with two rated dimensions.

## Carried from earlier chunks (not acted on in C7)

- C6: `during()` has no data behind it (DESIGN never says what it tests); visit and Activity `at`
  shape check deferred to the visits chunk (C6-16); cel-js bugs C5-14/C5-15 not worked around. C7
  folds a visit's `at` as a string (C7-03) and does not shape-check it either.
- C4: `widgets@.<id>` is C13's (C7-04).
