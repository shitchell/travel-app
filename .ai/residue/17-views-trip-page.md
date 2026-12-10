# Residue: chunk/17-views-trip-page (C14)

Calls made in C14 where the spec (plan v0.1 C14; DESIGN §13.1, §15.2, §15.5, §15.6, §21 phase 1;
design:D33, D34, D36, D38, D125, D146, D163; R4-09) does not decide. Each is a proposed Decision for
an interactive unit to add to `.gvp/` (headless `cairn add` is refused). All are Claude's calls (the
C14 spec gate's, accepted by L0 before any test), unless marked otherwise. The "Why" lines are the
spec gate's own reasoning.

## From the spec gate, part A (Views)

- **C14-01 (GAP-1) the View API.** `evaluateView(view, {sources, evaluator, scope}): ViewResult`,
  exported from `@trip/core` (`packages/core/src/views.ts`). `sources` maps a row-source name to its
  rows; `scope` is a `CelScope` without `vars` (the View binds `row`). Why: keeps evaluation pure and
  testable; the row-source registry (`registerRowSource`, DESIGN §15.2) can feed `sources` later
  without changing it.
- **C14-02 (GAP-2) row sources.** `viewSources(load, trip?)` gives every loaded collection as rows
  `{id, ...record}` in record order, plus `loadout` = `loadoutRows(trip)` when a resolved trip is
  given. Why: DESIGN §15.2 names `loadout`, `ratings` and any collection as sources; phase 1 needs
  only these two kinds.
- **C14-03 (GAP-3) loadout rows.** The resolver's `LoadoutEntry` fields plus `kit: string[]`: the
  innermost kit of each `via` (the kit that lists the item), de-duplicated, in via order. Why: "group
  by kit" means the kit you pack it from; a role in two kits is multi-valued, DESIGN's `group_mode`
  case.
- **C14-04 (GAP-4) result and refusal.** `{ok: true, sections: [{section, items}]}` (one
  `{section: null}` section with no `group_by`); refusal `{ok: false, error: {code, message, path}}`,
  `path` a JSON pointer into the View; never throws. Codes: `invalid-view`, `unknown-source`,
  `cel-type`, `cel-result-type`, `cel-eval`, `unsupported-scorer` (scorers are phase 2). Why: a typed
  error per DESIGN §15.2's host error states; the codes mirror the CEL check's.
- **C14-05 (GAP-5) grouping.** `group_by` is a field name (dotted path allowed); `group_mode:
"each"` (default) or `"first"`. Section order is first appearance among the rows that pass `where`,
  in source order; a missing, null or empty value goes to a `null` section placed last; items within
  a section follow `order_by`. Why: keeps the loadout's kit order and is stable whatever the sort.
- **C14-06 (GAP-6) ordering.** `order_by` entries `{field, dir?: asc|desc, nulls?: first|last}`
  (defaults asc, last); numbers numerically, strings by code unit; missing or null values obey
  `nulls` whatever `dir`; later keys break ties; the sort is stable. An entry with both `field` and
  `scorer`, or neither, is `invalid-view`. Why: DESIGN §15.2's `{scorer | field, dir?, nulls?}`;
  code-unit order is the same on every device.
- **C14-07 (GAP-7) the loadout View record.** `defaults/views/loadout.json` holds `loadout:
{name, source: "loadout", group_by: "kit"}`, no `where`/`order_by` beyond the resolver's packing
  order. Why: DESIGN §21 phase 1 "loadout View (group by kit)".
- **C14-08 (GAP-8) `schema/views.json` typed.** `source` required, `where` string (`x-cel: "bool"`,
  so `trip validate` type-checks it), `group_by` string, `group_mode` enum, `order_by` entries with
  exactly one of `field`/`scorer`, `dir` and `nulls` enums. Why: C5-10 left Views unmarked until
  their schema was typed.
- **C14-09 (GAP-9) fixture with kits.** Part A's unit tests use the resolve golden
  `packages/core/goldens/resolve/kits-presets/`; `trip demo` and the base e2e data have no kits yet.

## From the spec gate, part B (the trip page)

- **C14-10 (GAP-B1) route.** `#/t/<trip id>` (URI-encoded, `#/safe` prefix allowed) renders layout
  page `trip` for that trip; `routeHref` inverts it. Home's TripList shows each trip as a link named
  by the trip's name. Why: `#/p/<page>` carries no record context; a dedicated segment keeps C13's
  route grammar.
- **C14-11 (GAP-B2) setting.** `ui.rating_steppers` in `defaults/settings/ui.json`: boolean, default
  false, levels built-in and user; safe mode resolves it false. Why: design:D163 "hidden by default
  (a setting)".
- **C14-12 (GAP-B3) QueryList props.** Requires `view`; allows `template` and `show_all`; refuses
  others (the `order_by`/`group_by`/`sections`/`params` overrides are phase 2).
- **C14-13 (GAP-B4) layout.** `defaults/layouts/default.json` gains page `trip` with instance
  `{id: "loadout", w: "QueryList", props: {view: "loadout"}}`, a heading and a TaskList.
- **C14-14 (GAP-B5) accessible shape.** Heading named by the trip name; one `list` per section named
  by the kit's name, in kit order; a `list` "Tasks" with one `checkbox` per Task named by its text.
- **C14-15 (GAP-B6) steppers.** With the setting on, each loadout row that has a model shows one
  stepper per gear dimension: a `group` "<Dimension> of <Role name>", buttons "Lower …"/"Raise …",
  text "<v>/<max>" ("–/<max>" unrated). A row without a model shows none (the rating key needs a
  model). Raise is disabled at the max.
- **C14-16 (GAP-B7) ops.** A step is `{target: {collection: "ratings/<dimension>", key: {trip, role,
model, instance: "_"}}, field: "v", op: "set", value}`; a tick is C7's `{target: {collection:
"state/ticks", key: {trip, item: {type: "task", id}}}, field: "done", op: "set", value: true}`.
  Why: fixed by DESIGN §13.1 and the C7 registry.
- **C14-17 (GAP-B8) face B.** `state.resolvedTrip(id)` gains `ratings: {<dimension>: <subtree for the
trip>}` (dimensions.json excluded), beside `ticks`.
- **C14-18 (GAP-B9) e2e fixture.** An overlay `tests/e2e/fixtures/data-overlays/trip-page/` (one
  trip with two kits, three roles, two models, two Tasks, two ratings); the base e2e fixture is
  untouched so C13's journeys keep their data.

## From the workers

- **C14-19** whole-number JSON values become CEL ints before `where`.
- **C14-20** a mixed-type `order_by` ranks booleans < numbers < strings < other.
- **C14-21** the loadout View's name is "Packing list"; the trip page's title is "Trip".
- **C14-22** `ratings` is added to the bridge's `resolvedTrip` read; the resolver is untouched.
- **C14-23** the first Raise on an unrated row sets min+1, and Lower is disabled while unrated;
  unticking sets `done: false`; Tasks render through a `TaskList` widget.
- **C14-24 (L0)** the rate journey goes `offline` before the Raise tap and `online` before
  `fire-sync`: online, the app sends at once, so the op is never seen undelivered.
- **C14-25 baselines.** 20 C13 baselines refreshed: every page's menu gains "Trip", TripList names
  become links, and `collection-empty` now uses `kits`, because `views` holds the loadout View.

## Untested

- The "retro view" steppers (DESIGN §15.6).

## Deferred from review

- **L1-F1 (minor)** the menu's "Trip" entry opens `#/p/trip`, which has no trip context, so the page
  shows its title over two empty states; no test covers that route. The menu lists every page
  (DESIGN §15.3), so dropping the id from `menu` wouldn't hide it. Options: the trip page's widgets
  render a pointer to the trip list off a trip route, or a layout marks a page record-scoped and the
  menu leaves it out. Queue as a small chunk, with a test for `#/p/trip`.
- **L1-F2 (nit)** QueryList names sections from the `kits` collection whatever the View's
  `group_by`. Right for the only shipped View; map `group_by` to its collection when a second
  grouped View ships.
