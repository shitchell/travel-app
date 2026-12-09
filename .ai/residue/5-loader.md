# Residue: chunk/5-loader (C3)

Calls made in C3 where the spec (plan v0.1 C3; DESIGN §2.1, §2.5, §9, §10.1, §11.1; `design:D1`,
`D2`, `D15`, `D16`, `D17`, `D77`, `D99`, `D100`) does not decide. Each is a proposed Decision for an
interactive unit to add to `.gvp/`. All are Claude's calls. Taken from earlier residue: R4-18 (the
built-in manifest registers every DESIGN §2.3 collection), R4-19 (`demo` is a keyword; fixtures
under `tests/fixtures/`), R4-21 (what `trip resolve demo --json` prints before the resolver).

## C3-01 · The built-in manifest registers every built-in collection, not only §10.1's seven — medium

- **Proposed Decision**: `defaults/manifest.json` registers every collection DESIGN §2.3 lists, each
  with its `schema/` `$id`. §10.1's list (layouts, views, scorers, templates, profiles, settings,
  tasks) is read as the collections that also take built-in default records. A data `travel.json`
  extends it: it may add collections and may replace a built-in registration by name.
  Refs: `design:D99`, `design:D1`.
- **Rationale (Claude's)**: §10.1 says the build compiles the built-in manifest's schemas
  standalone (§9), and `schema/` holds one per §2.3 collection (R4-18), so the manifest that drives
  the compile must name them all. It also lets a data dir with no `travel.json` load.
- **Cost if wrong**: entries move from `defaults/manifest.json` to the data repo's `travel.json`.

## C3-02 · Manifest shape — medium

- **Proposed Decision**: a manifest (built-in or `travel.json`) is
  `{ "$schema": "urn:trip:schema:manifest", "schema": <int ≥ 1>, "collections": { <name>: {
"paths": [<glob relative to a mount root>…], "schema": <$id>, "roots": ["catalog" | "user"…],
"idPattern"?: <pattern string>, "identity"?: [<field>…], "behaviors"?: ["inherit" | "flatten" |
"merge" | "tickable" | "annotatable"…] } } }`; other keys (`expr`, `users`, `mounts`) are allowed
  and unread at C3. `schema/manifest.json` is its schema. Reference fields are not listed in the
  manifest: they are the `x-ref` keywords of the collection's registered schema. This amends D1,
  whose summary lists reference fields among what the manifest registers: the proposal is to
  update D1 to say the registration names them through its schema's `x-ref` keywords.
  Refs: `design:D1`.
- **Rationale (Claude's)**: D1's fields, named once each. Reference fields already live in the
  schemas as `x-ref` (C1); a second list in the manifest would drift from them.
- **Cost if wrong**: a manifest field is renamed or a `refs` list is added; fixtures change.

## C3-03 · A data dir without `travel.json` loads with the built-in manifest and no version check — low

- **Proposed Decision**: no `travel.json` means the built-in manifest alone and nothing to refuse.
  `trip demo`'s files include a `travel.json` (`schema` = the app's version). Refs: `design:D99`.
- **Rationale (Claude's)**: D99's empty-config boot; the existing `tests/fixtures/valid/*` dirs have
  no manifest and must stay valid (the trip-validate gate).
- **Cost if wrong**: a missing manifest becomes an error; each fixture dir gains a `travel.json`.

## C3-04 · The refusal: `schema` above `SCHEMA_VERSION` refuses the whole load; the JSON field is `refusal` — medium

- **Proposed Decision**: core exports `SCHEMA_VERSION` (1). A `travel.json` whose `schema` is
  greater refuses the load before anything else is read: `{ ok: false, refusal: { code:
"newer-schema", dataSchema, appSchema, message } }`, the message naming both numbers and saying to
  update the app. `trip resolve --json` prints that object and exits 1. Refs: `design:D77`.
- **Rationale (Claude's)**: DESIGN §9 "refuses newer schemas, saying why"; the field is named for
  what it is, separate from `errors` so a face can tell "won't read this" from "this is broken".
- **Cost if wrong**: the field is renamed; C3's tests and the acceptance change.

## C3-05 · Mounts and roots — medium

- **Proposed Decision**: core's loader takes ordered mounts `{ root, source, override? }` over
  DESIGN §11.1's `Source` (`list` + `read`). Roots are `/catalog` and `/~<user>`. Two mounts
  yielding the same root path is an error (`mount-collision`) unless the later sets `override`, in
  which case the later wins. The CLI mounts `<dir>/catalog` and one overlay `<dir>/~<user>`:
  `--user <~name>`, or else the only `~*` dir present; several and no `--user` is a usage error.
  Ownership (D16) is the mount root: `~<user>` or `catalog`; a record whose `owner` field disagrees
  is an error (`owner-mismatch`). Refs: `design:D100`, `design:D15`, `design:D16`.
- **Rationale (Claude's)**: annotations are per user (D17), so one load is for one user.
- **Cost if wrong**: the CLI's overlay selection changes; core's loader stays.

## C3-06 · Files to collections, and layering — medium

- **Proposed Decision**: a file under a mount belongs to the collection whose `paths` glob matches
  its path relative to the root. Files with no registered parser (`.md`, `.jsonl`) are skipped;
  a `.json` file matching no collection is an error (`unregistered-file`), as is one under a root
  the collection's `roots` doesn't allow (`root-not-allowed`), and one whose `$schema` isn't the
  collection's registered `$id` (`schema-mismatch`). Records are the file's top-level keys other
  than `$schema` (D2); an ID failing `idPattern` is an error. The same ID twice within one root, or
  in both roots of a collection that isn't `annotatable`, is an error (`duplicate-id`). For an
  `annotatable` collection, a user record whose ID is in the catalog is deep-merged onto it (plain
  objects recursively; anything else replaced) and stays catalog-owned; one that isn't is a user
  addition (D15). Only `annotatable` layers; a `merge` collection's same ID in both roots is
  `duplicate-id` until C4's merge engine layers defaults. An annotation's `owner` field, if any,
  must be `catalog` (`owner-mismatch` otherwise), since the merged record stays catalog-owned.
  Refs: `design:D2`, `design:D15`, `design:D16`, `design:D17`.
- **Rationale (Claude's)**: duplicates impossible by construction (D2). The plain deep merge is
  D17's "deep-merged"; C4's merge engine (`@`, null-deletes, identity) may replace it.
- **Cost if wrong**: annotation semantics move to C4's engine; the layering tests are updated.

## C3-07 · `trip resolve` output before the resolver — low (follows R4-21)

- **Proposed Decision**: `trip resolve <demo | dir> [--json] [--user ~name] [--seed N] [--at iso]`
  prints `{ ok: true, schema, collections: { <name>: { <id>: record } } }`, every registered
  collection present (empty `{}` when nothing is stored), records without `$schema`. Load errors:
  `{ ok: false, errors: [Finding…] }`, exit 1; usage errors as `trip validate`'s (exit 2).
- **Rationale (Claude's)**: R4-21's shape, with the same `ok`/`errors` convention `trip validate`
  uses.
- **Cost if wrong**: C6 reshapes the output (R4-21).

## C3-08 · The dangling-refs check runs in `trip validate` over the loaded data — medium

- **Proposed Decision**: before the schema check, `trip validate` reads a `demo` or data-dir
  target's `travel.json`; if it is newer than the app, the report is only the refusal (C3-09
  (3)), since the files may not fit this app's schemas. After the schema check passes, `trip validate` loads the target (as
  `trip resolve` does, once per overlay present, or catalog alone) and reports load errors as
  check `load` and each `x-ref` value naming no record in its target collection as check `refs`
  (`file`, JSON-pointer `path`, message naming the collection and ID). `--only data` skips neither;
  `--file` runs the schema check only. The valid fixtures gain the records their refs name.
  Refs: `design:D1`; DESIGN §9 pass 2.
- **Rationale (Claude's)**: references are resolved against the collections the manifest
  registers, so the check needs the loader; `--file` has no dataset to resolve against.
- **Cost if wrong**: the check moves to its own `--only refs` mode; fixtures stay.

## C3-09 · Loader edge rules — low

- **Proposed Decision**: (1) a mount collision is per path: two mounts at one root with different
  files coexist; only the same path collides. (2) `--user` naming an overlay that isn't there is a
  usage error (exit 2). (3) `trip validate` on a newer-schema target exits 1 with a `load` error,
  code `newer-schema`, carrying the refusal message. (4) In a data dir, a `.json` file outside
  `catalog/` and `~*/`, other than the root `travel.json`, is `unregistered-file`. (5) Collection
  names follow DESIGN §2.3: `rating-dimensions` at `ratings/dimensions.json`, `ratings` at
  `ratings/*.json`, `ticks` at `state/ticks.json`, `ops` at `ops/*/*.jsonl` (skipped: no jsonl
  parser yet); a path several globs match belongs to the one with a literal path (no `*`), and is
  an error if that still leaves several. (6) A provided `travel.json` whose `schema` is missing or
  not a positive integer, or with a collection registration lacking a string `schema`, non-empty
  `paths` or non-empty `roots` of `catalog`/`user`, is a `load` error with code `bad-manifest`
  (file `travel.json`, the offending pointer), never a silent drop; a newer integer `schema` is
  still the refusal, checked first. (7) The load keeps, per collection and ID, each contributing
  `{file, record}` layer (`LoadOk.layers`); the refs check walks each layer and reports a dangling
  ref against the file that holds it, so a ref an overlay annotation adds is the overlay's.
  (8) The refs check walks a merge-operator key (`<name>+`, `<name>-`, `<name>*`, `<name>@`,
  `<name>=`, `+<name>`) whose `<name>` is a declared property against that property's schema, at
  the operator key's own pointer (`/<id>/kits+/0`). (9) A source without `list` is probed at each
  of the manifest's literal paths; only the paths that read are yielded (so two list-less mounts
  at one root collide only on a file both hold), and a file that reads but doesn't parse is
  `unreadable`, as on any source. (10) `trip resolve` reports each symlink in a data dir as a
  `load` error, code `symlink` (exit 1), as `trip validate` does; a top-level `.git` is not data
  and is skipped.
  Refs: `design:D100`, `design:D1`, `design:D77`.
- **Rationale (Claude's)**: (1) DESIGN §11.1 says "a path collision", not a root collision. (2) and
  (4): a name or file that resolves to nothing must not pass silently. (3) `trip validate` is the
  gate's face, so a refused dataset must fail it. (5) §2.3's names; the literal-path rule lets
  `ratings/dimensions.json` and `ratings/*.json` both be registered. (8) DESIGN §8's operators
  hold values of the property they act on (§2.4's `"kits+": ["formal"]`), so a ref there must
  resolve too. (9) DESIGN §11.1's list-less sources try literal paths; a path that isn't there is
  not yielded, but a broken file must not pass silently. (10) the same symlink must not pass one
  face and fail the other.
- **Cost if wrong**: one rule each, in the loader or the CLI's overlay selection.

## C3-10 · `profiles` records are objects keyed by ID — low

- **Proposed Decision**: `schema/profiles.json` gains `additionalProperties: {type: object}`, so a
  `profiles/*.json` file holds records keyed by ID like every other collection. The valid
  `trip-settings` fixture gains `catalog/profiles/planning.json`, the profile its trip names.
- **Rationale (Claude's)**: C1's schema allowed only `$schema`, so no profile record could exist for
  a trip's `profiles` ref to resolve to; D2 keys every collection by ID.
- **Cost if wrong**: the profile record shape is narrowed when profiles get their real schema.
