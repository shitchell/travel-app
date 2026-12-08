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

## R3-02 · The restricted dialect's fixed format list — medium

- **Proposed Decision**: the format list DESIGN §10.1 calls "a fixed format list" is `date`,
  `time`, `date-time`, `uri`. Refs: `design:D98`, `design:D74`.
- **Rationale (Claude's)**: DESIGN names no list. Spike 3 probed `date` and `uri` and found
  `ajv-formats` and `@cfworker/json-schema` agreeing on every probe; `time` and `date-time` share
  RFC 3339's grammar with `date`, and the trip and op shapes need them. Any other format stays out
  until CI's both-validators run (F-08) can watch it.
- **Cost if wrong**: a schema needing another format is refused by the lint; adding it is a
  stage-3 design change (gates.md row), as the gate's override says.

## R3-03 · The registered `x-*` keywords — low

- **Proposed Decision**: the keywords registered with Ajv (and so allowed by the lint) are the
  ones DESIGN uses on schemas, `x-ref` and `x-visibility`, plus any the implementation needs,
  each listed in one registry module that both Ajv's `addKeyword` and the lint read. Refs:
  `design:D98`, `design:D3`.
- **Rationale (Claude's)**: one list means the lint and Ajv can't disagree about what is
  registered.

## R3-04 · `trip validate demo` validates a file projection of the demo dataset — low

- **Proposed Decision**: `demo` (R4-19's keyword) validates `demoFiles(seed, at)`, a projection of
  C0's `demoDataset` into DESIGN-shaped data files (path to JSON, each with `$schema`), generated
  from the same seed and instant. `trip demo --json` keeps C0's output. Refs: `design:D194`,
  `design:D196`.
- **Rationale (Claude's)**: C0's `trip demo --json` is the seam's contract (its e2e and CLI
  tests); changing its shape is C3's business once the loader exists. A projection lets the demo
  be checked now without breaking C0.
- **Cost if wrong**: C3 folds the projection into the demo's main output.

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
