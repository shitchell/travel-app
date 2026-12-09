# Residue: chunk/3-schemas-validators (C1)

Calls made by C1's supervisor where the spec (plan v0.1 C1, BUILD §6/§8, DESIGN §2, §9, §10.1)
does not decide. Each is a proposed Decision for an interactive unit to add to `.gvp/` (headless
`cairn add` is refused); refs are listed so `cairn-coverage` accepts it. All are Claude's calls.

## R3-01 · A data file's schema is chosen by its own `$schema` — low

- **Proposed Decision**: `trip validate <dir>` validates each `*.json` file under the directory
  against the schema whose `$id` equals the file's `$schema`. A file with no `$schema`, or one
  naming an unknown `$id`, is an error. Refs: `design:D74`, `design:D75`.
- **Rationale (Claude's)**: DESIGN §2.5 already requires "Every JSON file declares `$schema`", and
  C3's loader (manifest, mounts, path-to-collection) doesn't exist yet. Keying on `$schema` needs
  no manifest and stays true once C3 lands; C3 can add the manifest cross-check.
- **Cost if wrong**: C3 swaps the lookup for the manifest's; schemas and fixtures stay.
- **Recorded as**: `design:D214`.

## R3-02 · The restricted dialect's fixed format list — medium

- **Proposed Decision**: the format list DESIGN §10.1 calls "a fixed format list" is `date`,
  `time`, `date-time`, `uri`. Refs: `design:D98`, `design:D74`.
- **Rationale (Claude's)**: DESIGN names no list. Spike 3 probed `date` and `uri` and found
  `ajv-formats` and `@cfworker/json-schema` agreeing on every probe; `time` and `date-time` share
  RFC 3339's grammar with `date`, and the trip and op shapes need them. Any other format stays out
  until CI's both-validators run (F-08) can watch it.
- **Cost if wrong**: a schema needing another format is refused by the lint; adding it is a
  stage-3 design change (gates.md row), as the gate's override says.
- **Recorded as**: `design:D215`.

## R3-03 · The registered `x-*` keywords — low

- **Proposed Decision**: the keywords registered with Ajv (and so allowed by the lint) are the
  ones DESIGN uses on schemas, `x-ref` and `x-visibility`, plus any the implementation needs,
  each listed in one registry module that both Ajv's `addKeyword` and the lint read. Refs:
  `design:D98`, `design:D3`.
- **Rationale (Claude's)**: one list means the lint and Ajv can't disagree about what is
  registered.
- **Recorded as**: `design:D216`.

## R3-04 · `trip validate demo` validates a file projection of the demo dataset — low

- **Proposed Decision**: `demo` (R4-19's keyword) validates `demoFiles(seed, at)`, a projection of
  C0's `demoDataset` into DESIGN-shaped data files (path to JSON, each with `$schema`), generated
  from the same seed and instant. `trip demo --json` keeps C0's output. Refs: `design:D194`,
  `design:D196`.
- **Rationale (Claude's)**: C0's `trip demo --json` is the seam's contract (its e2e and CLI
  tests); changing its shape is C3's business once the loader exists. A projection lets the demo
  be checked now without breaking C0.
- **Cost if wrong**: C3 folds the projection into the demo's main output.
- **Recorded as**: `design:D217`.

## R3-05 · Ajv build gates and the CSP-strict page are blocked on two dependencies — high

- **Finding**: `esbuild` (DESIGN §9 names it for the bundle and all three bundle gates) and
  `ajv-formats` are not in the lockfile, and `pnpm add` is refused to headless agents. The
  `ajv-build` gate and the CSP-strict Playwright page need the esbuild bundle. C1 therefore lands
  the schemas, `trip validate` (invalid data), the restricted-dialect lint and the phase-3 shape
  fixtures, flips `trip-validate` and `schema-dialect`, and leaves `ajv-build` off with its
  placeholder body.
- **Ask (L0 / owner)**: add `esbuild@0.28.2` and `ajv-formats@3.0.1` (spike 3's pins) as dev
  dependencies of `@trip/core`; then a follow-up unit builds the bundle, fills
  `scripts/gates/ajv-build`, adds the CSP-strict page test and flips `ajv-build`.
- **Interim formats**: until `ajv-formats` lands, R3-02's four formats are added to Ajv by
  `addFormat` in core (a pattern plus a calendar check for dates); the follow-up may swap them for
  `ajv-formats`' definitions.
- **Recorded as**: not a Decision (a finding and an ask for a dependency install, not a proposed Decision); the follow-up unit that adds the bundle settles it.

## R3-06 · The `provides` entry form `{value, requires_with}` is a guess — medium

- **Proposed Decision**: a Model's `provides` maps a capability to its value, or to an object
  `{value, requires_with: <cap>}`. Refs: `design:D74`.
- **Rationale (Claude's)**: DESIGN §3.4 gives "`provides` entries may carry `requires_with:
<cap>`" with no example of the entry's shape. An object holding the value beside
  `requires_with` is the smallest form that carries both.
- **Cost if wrong**: the `provides` shape in `schema/models.json` and the `valid/provides`
  fixture change; nothing reads the field yet.
- **Recorded as**: `design:D218`.

## R3-07 · `trip validate --file <path>` checks one file, and only trip data — low

- **Proposed Decision**: `--file <path>` runs the dialect check over the schema dir, then
  validates that one file against the schema its `$schema` names. A file whose `$schema` is absent
  or isn't a `urn:trip:schema:` id is not a trip data file: exit 0 with nothing on stdout. A file
  that isn't JSON counts as trip data when its text declares a `urn:trip:schema:` `$schema`.
  `.yaml`/`.yml` files exit 0 silently at C1. `--file` with a target, or naming no file, is a usage
  error (exit 2). Refs: `design:D76`.
- **Rationale (Claude's)**: `.claude/hooks/fast-feedback.sh` calls `trip validate --file <f>` on
  every edited `*.json`/`*.yaml`, so it must stay quiet on `package.json`, `tsconfig.json` (which
  may hold comments) and the schemas themselves, and speak only on trip data. C1 reads no YAML.
- **Cost if wrong**: the hook stays quiet on a file it should check; the check itself is
  `validate`'s, so only `isTripDataFile` changes.
- **Recorded as**: `design:D219`.

## R3-08 · A data target with no data file is an error — low

- **Proposed Decision**: `trip validate <dir>` on a directory with no `*.json` data file (empty,
  or holding only skipped files such as `.jsonl` and `.md`) reports a `data` error saying no data
  files were found, and exits 1. A symlink under the target is reported as a `data` error and not
  followed. Refs: `design:D75`.
- **Rationale (Claude's)**: a wrong path or an emptied fixture directory would otherwise pass, and
  a symlink skipped in silence lets an invalid record through.
- **Cost if wrong**: a caller that validates an empty directory on purpose sees exit 1.
- **Recorded as**: `design:D220`.

## R3-09 · `$ref` is restricted to local refs and `urn:trip:schema:` ids — medium

- **Proposed Decision**: the restricted-dialect lint allows a `$ref` only if it is local (`#…`) or
  names a `urn:trip:schema:<name>` id, with an optional `#…` fragment; any other value is a
  dialect finding at the `$ref`'s pointer. The lint also reports a `$schema` other than
  `https://json-schema.org/draft/2020-12/schema` and any non-schema value in a schema position.
  Refs: `design:D98`.
- **Rationale (Claude's)**: Ajv 2020 carries the 2020-12 meta-schemas, which use
  `$dynamicRef`/`$dynamicAnchor`; a `$ref` to one brings dynamic-ref evaluation back in while the
  lint reports nothing. The schema-dialect gate runs only the lint (no Ajv meta-schema check), so
  the lint must catch malformed schemas itself. So the lint also checks each schema against the
  JSON Schema 2020-12 meta-schema (Ajv 2020's, one finding per pointer the walk didn't already
  report), each registered `x-*` keyword's value against its rule in `keywords.ts`, and each
  `pattern` value and `patternProperties` name as a regular expression with the `u` flag (the
  meta-schema's own regular-expression format isn't checked, since it isn't in the dialect's list).
- **Cost if wrong**: a schema needing an outside `$ref` is refused; allowing it is a stage-3
  design change.
- **Recorded as**: `design:D221`.

## The first implementer's calls (C1, before review)

Claude's calls where DESIGN gives no rule, listed so a later unit can confirm or change them:

- Instants are plain strings, not `format: date-time`: DESIGN's own `2026-11-08T17:40+08:00` has
  no seconds, which RFC 3339's `date-time` requires.
- ULIDs are checked as `^[0-9A-Z]{26}$`.
- The phrases language-tag pattern excludes `tr`, because DESIGN §6.2 puts translations under
  `tr`.
- Trips require `start` and `end`; legs require `location` and `from`.
- Unknown-field warnings fire only where a schema declares `properties`; a schema with no
  `properties` makes no claim about fields.

## Second unit (`chunk/3-ajv-build`): the bundled validators, `ajv-build`, the CSP-strict page

The spec (DESIGN §9, §10; BUILD §6 Ajv row; spike 3 §1–2) fixes what the bundle gates catch and
what the page test proves. The calls below fix where things live and what shape they have. All
are Claude's (the L1 supervisor's) calls, made at the tier-2 spec gate.

## R3-10 · The validators' bundle is part of `@trip/core`'s build, keyed by `$id` — medium

- **Proposed Decision**: `@trip/core`'s `build` compiles every `schema/*.json` to Ajv standalone
  ESM code with the Ajv instance `createAjv` configures (the one source of options: strict,
  `allErrors`, the registered `x-*` keywords, the fixed formats) plus only the standalone code
  options, then bundles it with esbuild (`bundle`, `format: esm`, `platform: browser`, metafile)
  into `packages/core/dist/validators.js`, with its metafile beside it. The bundle exports
  `validators`, a frozen map from each schema's `$id` to its compiled validator, published as
  `@trip/core/validators`. Refs: `design:D74`.
- **Rationale (Claude's)**: one Ajv configuration means the CLI's runtime compile (Node) and the
  browser's standalone code can't disagree about keywords or formats. Keying by `$id` matches
  R3-01's lookup. A separate export path keeps `new Ajv()` (in `createAjv`, for the CLI) out of
  what the app imports.
- **Cost if wrong**: C11 imports another path or shape; the gates read the same two files.
- **Recorded as**: `design:D222` (L0, interactive C1-finish).

## R3-11 · `ajv-formats` (full mode) supplies R3-02's four formats — low

- **Proposed Decision**: `createAjv` adds `ajv-formats`' `full` definitions for exactly `date`,
  `time`, `date-time` and `uri`, the list being one exported constant that the dialect lint also
  reads. The format checks are `ajv-formats`' own: `time` and `date-time` need a zone, and
  `date-time` takes a space or a lower-case `t` as its separator (the interim checks took a
  lower-case `t` already; only the space separator is new).
  Refs: `design:D98`, `design:D74`.
- **Rationale (Claude's)**: the standalone code then `require`s `ajv-formats/dist/formats`, which
  the bundle carries, so CLI and browser run the same checks; spike 3 found `ajv-formats` and
  `@cfworker/json-schema` agreeing on every format probe, so the later both-validators run (F-08)
  starts from agreement.
- **Recorded as**: `design:D223` (L0, interactive C1-finish).

## R3-12 · `ajv-build` builds core afresh, then checks the bundle — low

- **Proposed Decision**: `scripts/gates/ajv-build` removes the bundle and its metafile, runs
  `@trip/core`'s build (a non-zero exit is the unresolved-import gate), then fails on any metafile
  import with `external: true` (inputs or outputs) and on any `Dynamic require of` in the bundle.
  `--check <metafile> <bundle>` runs only the checks, so bats can bite each verdict without a
  build. The CSP-strict call stays in `test:e2e` (D-05). Refs: `design:D74`.
- **Rationale (Claude's)**: removing the outputs first means a failed build can't leave an old
  bundle passing the checks.
- **Recorded as**: `design:D224` (L0, interactive C1-finish).

## R3-13 · The CSP-strict page: spike 3's policy in a `<meta>`, the control checked first — medium

- **Proposed Decision**: the fixed page carries, in a `<meta>` only, `default-src 'self';
script-src 'self'; style-src 'self'; worker-src 'self' blob:; img-src 'self' data: blob:;
connect-src 'self'` (DESIGN §10's policy with no hosts; no boot-script hash, as the page has no
  inline script; spike 3's string). It loads one same-origin module script, which calls every
  bundled validator, then runs spike 3's `new Ajv2020().compile()` control. The test asserts
  the control is blocked first (`EvalError` and a `script-src` violation), then that the bundle
  holds one validator per `schema/*.json` `$id` and that each call returned a boolean with no
  violation. Refs: `design:D74`, `design:D87`.
- **Rationale (Claude's)**: GitHub Pages can only deliver the `<meta>` form (DESIGN §10
  "Meta-CSP limits"), so that is the form tested; header delivery is C16's. Checking the control
  first makes a weakened CSP fail on the control, which is what the gate's bite (c) is meant to
  prove.
- **Cost if wrong**: C16 swaps the fixed page's policy for the generated one.
- **Recorded as**: `design:D225` (L0, interactive C1-finish).

## R3-14 · `ajv-build` also scans the bundle for dynamic `import(` and runtime code generation — low

- **Proposed Decision**: `scripts/gates/ajv-build`'s checks also fail on any `import(` call left in
  the bundle (an ESM bundle with no code splitting has none once bundled) and on any `eval(`,
  `Function(` or `new Function`, matched as word-bounded calls so `isFunction(` and the like pass.
  Each hit is reported with its line, alongside the other checks. `.ai/gates.md`'s `ajv-build` row
  should name the scan in its "met when" (L0's wording). Refs: `design:D74`.
- **Rationale (Claude's)**: the review lens found that an `import(<expression>)` and a
  `new Function` on a path the CSP-strict page's `{}` call doesn't take pass every other check:
  esbuild records no metafile import and emits no `Dynamic require of` stub for the first, and the
  page only sees code that runs. DESIGN §9's "no runtime code generation" is the property; the scan
  is a tightening beyond the gates.md bar.
- **Cost if wrong**: a dependency that legitimately contains such text fails the gate and needs a
  reviewed allow.
- **Recorded as**: `design:D226` (L0, interactive C1-finish).
