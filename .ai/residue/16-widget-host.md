# Residue: chunk/16-widget-host (C13)

Calls made in C13 where the spec (plan v0.1 C13; DESIGN §10.1, §13.1, §15.2, §15.5, §15.8, §21
phase 1; BUILD §5.3, §6; R4-28; C7-03, C7-04) does not decide. Each is a proposed Decision for an
interactive unit to add to `.gvp/` (headless `cairn add` is refused). All are Claude's calls (the
C13 spec gate's, accepted by L0 before any test), unless marked otherwise. The "Why" lines are the
spec gate's own reasoning.

## From the spec gate (GAP list)

- **C13-01 (GAP-T1) stylelint size properties.** The strict-value list gains `width|height`
  min/max, `border-radius`, `line-height`, `inset`, `top/left/right/bottom`, `font-weight`,
  `box-shadow`; `0`, `auto`, `100%`, `none` are allowed. Why: §15.8 says "color, size and font
  properties"; the list lacked radius and size.
- **C13-02 (GAP-T2) light and dark without scheme profiles.** Built-in token defaults carry a
  `mode` pair (`{light, dark}`); the generated CSS emits `:root` plus
  `@media (prefers-color-scheme: dark)`. Why: §21 phase 1 names only `prefers-color-scheme`;
  scheme profiles and the resolver chain are phase 2.
- **C13-03 (GAP-T3) token CSS source.** `tokens.css` is generated at build time from
  `defaults/settings/theme-tokens.json`; no runtime injection yet. Why: keeps `style-src 'self'`
  and gives the validator one source of truth.
- **C13-04 (GAP-W1) built-in widget names.** `Stack`, `Columns`, `Banner`, `CollectionIndex`,
  `CollectionList`, `RecordDetail`, `SettingsRaw`, `TripList`; `Collapsible`/`Tabs` deferred.
- **C13-05 (GAP-W2) host empty and error text.** "Nothing here yet"; "This widget failed:
  <instance id> · <prop path or message>"; the boundary region has role `alert`.
- **C13-06 (GAP-W3) failure links.** A failing setting links to the raw settings page; a failing
  prop is shown as a plain path (no layout editor in phase 1).
- **C13-07 (GAP-L1) routes.** `#/` (default start page), `#/p/<pageId>`, `#/c/<collection>`,
  `#/c/<collection>/<recordId>` (id URI-encoded), `#/safe` prefix. L0 ruling: `#/` is the default
  start page holding `TripList` + `CollectionIndex`.
- **C13-08 (GAP-L2) default display template.** With no `templates` record: terse row = record id
  plus the first of `name|title|label`; detail = every top-level field by type (objects and arrays
  as JSON). Why: "any collection" must render with nothing authored.
- **C13-09 (GAP-L3) `layout.instances()` shape.** `[{page, id, w, props, stale?}]` over every page
  of the resolved layout, in order; plus `layout.source()` → `default|stored|safe|fallback`.
- **C13-10 (GAP-L4) which collections show.** Every collection in the effective manifest,
  state-ish ones included; empty ones show the host empty state.
- **C13-11 (GAP-S1) settings op shape.** `target: {collection: "settings", key: {file}}`,
  `field: <dotted setting key>`, `op: set|unset`; registry entry `settings` · `*` at `user` level;
  table `~<user>/settings/<file>.json` with `$schema` `urn:trip:schema:settings` and `v: 1`;
  default file `user`. Why: §13.1 requires an op; C7-03/C7-04 left the shape to C13.
- **C13-12 (GAP-S2) raw JSON edit scope.** User level only; Save diffs against the current user
  level and enqueues one `set`/`unset` op per changed key; device level not editable in phase 1.
- **C13-13 (GAP-S3) `trip settings set` at authored levels.** Refused with `authored-level`
  (pointing to the authored file); `device` refused with `device-level`; `--level user` is the
  default and writes an op like `trip set`. Why: authored levels are files (§15.5).
- **C13-14 (GAP-S4) layout field `widgets@.<id>`.** Registered in the fold; no UI writes it in
  C13; stored user layouts are read from `~<user>/layouts/*.json`.
- **C13-15 (GAP-S5) profiles.** `ui.profiles` concatenation and insertion implemented in the
  resolver and unit-tested; no built-in profile ships beyond what tokens need.
- **C13-16 (GAP-S6) trip layer.** The resolver takes an optional `{trip}` per §15.5 steps 2-4.
  **Deviation:** the app passes no trip context yet (no phase-1 page sets one), so the app skips
  the trip layer.
- **C13-17 (GAP-SF1) safe mode.** `#/safe` ignores catalog, user, trip and device levels for
  settings and layout (built-in only), shows status "Safe mode: defaults only" with "Leave safe
  mode" (→ `#/`); data browsing still uses the loaded bundle.
- **C13-18 (GAP-G1) visual baselines.** Committed under `tests/e2e/visual/`, one PNG per
  checkpoint × scheme, 0-pixel threshold; fonts pinned through `FONTCONFIG_FILE` to a DejaVu
  subset in `packages/trip-drive/fonts/`, greyscale antialiasing, no hinting.
- **C13-19 (GAP-G2) e2e budget.** `test:e2e` 333 s = 1.25 × the measured 266 s.

## From L0 and the workers

- **C13-20 propsSchema validator.** A small CSP-safe validator (keywords `type`, `required`,
  `properties`, `enum`, `additionalProperties`, `items`, `minimum`, `maximum`; any other keyword
  is refused). L0 ruling: no runtime ajv, since its compiled validators use `new Function`, which
  C16's CSP forbids.
- **C13-21 layer names** are kebab-case; **instance ids** are unique per page.
- **C13-22 e2e oracle.** The widget-host oracle reads the folded data; C12's exact bridge-call list
  is extended with C13's calls.
- **C13-23 lefthook stylelint** runs on `packages/**/*.css` only (the bite fixtures break the rules
  on purpose).

- **C13-24 built-in widgets registered by the app**, not by core-plugins' `register(api)` (review
  F4, accepted as a deviation from digest S2 and DESIGN §10.1). L0's reason: core-plugins stays
  free of UI code (Preact); the app calls the same `registerWidget`.

## Deferred from review

- **TV-03** the visual gate compares at pixelmatch's default per-pixel threshold 0.2, so a moderate
  token change (`#fff`→`#eee`) passes. Lowering `threshold` would tighten it, but needs its own
  runner-determinism spike first (spike/16-visual proved determinism at the default only).

## Found, out of scope

- `trip validate` and `trip build` ignore a data repo's own `schema/` directory (DESIGN §10). The
  e2e fixture's `schema/` was dropped for this reason (`field-notes` uses the open templates
  schema). Queue as its own chunk.
- The visual gate catches clear token changes only: a light surface `#fff`→`#eee` passes at
  Playwright's default per-pixel threshold 0.2 (B-24 uses `#bbb`).
- Flake watch: `sw-events.spec.ts:114` failed once inside a full ci-checks run, passed alone and
  in the next full run.
