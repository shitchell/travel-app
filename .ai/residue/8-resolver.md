# Residue: chunk/8-resolver (C6)

Calls made in C6 where the spec (plan v0.1 C6; DESIGN §2.4, §3.2-§3.4, §5.1-§5.2, §5.5, §7, §8,
§9, §21 phases 1-3; `design:D11`, `D20`, `D21`, `D22`, `D28`, `D42`, `D43`, `D44`, `D45`, `D51`,
`D73`, `D79`) does not decide. Each is a proposed Decision for an interactive unit to add to
`.gvp/`. All are Claude's calls, made at the spec gate unless marked otherwise. Each was checked
against the acceptance (`resolve --explain` goldens incl. a triggered restock Task and an
amended/`off` triggered Task; the `repeat` checks in `trip validate`).

## C6-01 · The goldens read their own fixtures, not the demo (R4-22) — low

- **Proposed Decision**: each `resolve --explain` golden is a data dir
  `packages/core/goldens/resolve/<name>/` (`catalog/…`, `~demo/…`) beside
  `packages/core/goldens/resolve/<name>.json` (the clock, the device zone, the overlay and the
  hand-computed expected output per trip). `trip demo` stays as C0 made it. Refs: `design:D73`.
- **Rationale (Claude's)**: R4-22's guess. The acceptance names cases (a restock Task, an
  amended and an `off` triggered Task, requirement-driven `one_of`) that the demo has no kits,
  relations or Tasks for; putting them in the demo would make every C6 golden move whenever the
  demo changes, and the demo's trips are relative to `--at`. A data dir (not inline JSON) lets the
  CLI run the same golden: `trip resolve <dir> --explain --json`.
- **Cost if wrong**: C14 wants a demo with a Loadout; it copies one golden's fixtures into
  `trip demo`. No data at risk.

## C6-02 · Phase 1 evaluates `requires` to roles and models only; capability targets are listed, not evaluated — medium

- **Proposed Decision**: a `requires` Relation whose target is a capability spec is reported in
  `--explain` with `evaluated: false` and never affects `one_of` or the Loadout. Refs: `design:D28`,
  `design:D21`.
- **Rationale (Claude's)**: DESIGN §21 puts "`requires` to roles/models" in phase 1 and "capability
  supply, shortfall reports" in phase 3. D21's laptop example (65 W) is therefore written in the
  goldens as a role target (`laptop` requires `power.bank.large`).
- **Cost if wrong**: a capability requirement silently doesn't steer a `one_of` until phase 3.

## C6-03 · How `one_of` picks, and how it meets auto-include — high

- **Proposed Decision**: the Loadout is built in three steps. (1) Flatten the trip's kits
  depth-first; a `one_of` is a choice point left in place. (2) Take the choice points in order. For
  each option, in preference order (list form: list order, labelled `"0"`, `"1"`, …; relation form:
  `prefer`, default `["a", "b"]`), count the active hard role/model Requirements that are unmet by
  the Loadout so far plus that option's items (auto-include not applied). Pick the first option
  with none; if every option leaves one unmet, pick the one with the fewest, ties by preference
  order. Later choice points see earlier picks. (3) Auto-include: every active hard role/model
  Requirement still unmet adds its target to the Loadout (`via: requires`), repeated until nothing
  changes; auto-included items can activate further Requirements and triggers, but no choice
  point is revisited. Refs: `design:D21`, `design:D28`, `design:D20`.
- **Rationale (Claude's)**: D21 ("the first option that leaves no unmet hard Requirement") only
  works if requirements are judged before auto-include fills them, or every option would be clean
  and the small bank would be packed beside an auto-included large one. "Fewest unmet" is D21's
  rule when a clean option exists, and avoids an unrelated unmet Requirement forcing the first
  option.
- **Cost if wrong**: a different option is packed; seen in the `one_of` goldens.
- **Amended (review round 1, CR7, CR9)**: a choice point's `at` is `<kit>#<item index>`; a
  `one_of` that is itself an option of a `one_of` has `at` `<parent at>:<parent option
label>/<index within the option>` (e.g. `power#0:0/0`), and its options' `oneOf` labels on vias
  and exclusions use that `at`. A relation-form `one_of` with no options (the relation type lacks
  `one-of-source`, no `prefer` label matches, `prefer: []`) is a warning `one-of-empty` at the kit
  item's path and records no OneOfPick.

## C6-04 · When a Requirement is active and when it is met — medium

- **Proposed Decision**: a `requires` Relation is active when its `when` (if any) is true and its
  source is in the Loadout: a role (an entry with that role, or whose model lists it in `roles`),
  a model (an entry with that model), a kit (resolved into the Loadout), a list (every member), or
  `{trip: "*"}` (always). A role target is met by entries with that role or a model filling it,
  a model target only by entries with that model (strict, D28); a target `qty` (default 1) needs
  that summed `qty`. `strength` defaults to `hard`; a soft Requirement is never auto-included and
  is reported unmet in `--explain`. An auto-included model target is packed under its model's
  first role. Refs: `design:D28`.
- **Rationale (Claude's)**: DESIGN §3.4 and §5.2 ("a role or model in the Loadout"; "the from role
  (or a model filling it)") applied to every source kind.
- **Cost if wrong**: a Requirement switches on or off differently.
- **Amended (review round 1, SF4, CR10)**: when a hard Requirement auto-includes a model target
  and an entry `(role, no instance)` for that model's role exists with no model, the entry adopts
  the model (met; `autoIncluded: true`; the `requires` via appended); if it has a different model,
  the Requirement stays unmet, no via is appended, and a warning `requires-model-conflict` is
  reported at `/<relation id>`. A model with no `roles` as a requirement target or a relation-form
  option entity is a warning `model-no-roles` at `/<relation id>`.

## C6-05 · The Loadout's entries, dedupe, `qty` and exclusions — medium

- **Proposed Decision**: an entry is `{role, model?, instance?, qty, via}`. Entries are keyed by
  `(role, instance)` (the kit items' manifest identity): a repeat keeps the first entry's position
  and model, takes the larger `qty`, and appends its `via`; a different model on the repeat is a
  warning `loadout-model-conflict`. `qty` is 1 by default, or the int, or the CEL value (a
  non-integer is rounded up; an evaluation error is an error finding and `qty` 1). An item or kit
  whose `when` is false (or fails to evaluate, with an error finding), an item whose `qty` is 0,
  and the unpicked options of a `one_of` are left out and listed in `explain.excluded` with the
  reason (`when`, `qty-0`, `one_of`) (DESIGN §4.2's "not packed because"). A kit cycle is an error
  `kit-cycle` and the cyclic reference is skipped. Refs: `design:D20`, `design:D11`.
- **Rationale (Claude's)**: one phone listed by two kits is one phone; summing would double it.
- **Cost if wrong**: quantities or the not-packed history change.
- **Amended (review round 1, CR1, CR8, SF5)**: a relation-form `one_of` endpoint naming a kit
  already on the chain is the same `kit-cycle` error (path: the `one_of` item,
  `/<kit>/items/<i>`) and is skipped. A relation-form entity whose `qty` is 0 is excluded as
  `qty-0`, as the list form is, and activates nothing. Kit cycles are found while flattening a
  trip's kits; a cycle in a kit no trip uses is left to DESIGN §9's graph pass (review round 1,
  SF5, accepted).
- **Amended (review round 2, SF2-1)**: a kit is flattened once per trip, at its first reference
  in depth-first order; a later reference to the same kit (listed directly and nested, or nested
  under two parent kits) adds no entries and no choice points, but each of that kit's entries
  gains a via with the later reference's kit chain (the oneOf label kept), so the Loadout shows
  every path that brings it. A kit reached inside a `one_of` option is still flattened there and
  is not counted as a reference, since an unpicked option packs nothing (Claude's call).

## C6-06 · Relation types reach the resolver as data, with a built-in table — medium

- **Proposed Decision**: `core` carries the built-in relation types of DESIGN §3.3's table
  (`requires`, `alternatives`, `substitutes_for`, `pairs_with`, `consumes`, `triggers`,
  `depends_on`, `available_at`) with their `symmetric` flag and effects; `vocab.json#relations`
  entries replace a built-in type's entry or add types. The resolver acts on the effects it knows
  (`requirement` and `auto-include`, `one-of-source`, `include-task`, `restock-task`), never on a
  type name. Effects it doesn't act on are ignored here (D24's unknown-handler warning is not
  C6's). Refs: `design:D20`, `design:D44`, `design:D45`.
- **Rationale (Claude's)**: DESIGN §3.3 makes types data and effects named handlers, and `core` has
  no per-type branches (P10); no data repo or fixture ships a `vocab.json#relations` yet, so the
  built-ins must come from somewhere.
- **Cost if wrong**: the table moves to `defaults/vocab.json` and the loader's built-in layer.

## C6-07 · Task assembly: triggered, restock, listed, amends and off — high

- **Proposed Decision**: (1) Every active `include-task` Relation inserts `{id: <template>,
template}`; several Relations to one template give one Task listing them all in `by`. (2) Every
  active `restock-task` Relation (`consumes`, `to` a role) inserts `{id: "restock.<to>", template:
"restock.<to>" if that template exists, else "restock"}` with the `role` CEL variable bound to the
  consumed Role record (with its `id`). A `to` that isn't a role inserts nothing (warning
  `restock-target`). (3) Then the trip's `tasks` (after presets), in order: `id` defaults to
  `template`; an entry with `amends: true` patches the inserted Task with the same `id` (its fields
  replace the Task's), and with `off: true` too removes it (`explain.tasksOff`); an `amends` entry
  with nothing inserted under its `id` is inert (warning `amends-untriggered`); `off` without
  `amends` is an error `off-without-amends` and the entry is ignored; any other entry is listed and
  appears, its fields replacing an inserted copy's. (4) A Task's fields are its template's, then the
  inserted copy's, then the listing's, each replacing whole fields. (5) Order: the listed Tasks in
  list order, then the inserted Tasks not listed, by `id`. `source` is `one-off` (no template),
  `listed`, `triggered` or `restock`; `listed: true` and `amended: true` mark merged entries.
  Refs: `design:D42`, `design:D43`, `design:D44`, `design:D45`.
- **Rationale (Claude's)**: D44 gives every combination one meaning; these fill in order, field
  precedence and the shape of the result.
- **Cost if wrong**: a Task's text or due comes from a different layer, or the list order changes.
- **Amended (review round 1, SF1, CR2, CR3, CR4, CR6)**: (1) a `triggers` whose `to` is a list
  inserts every task entity of it; a `consumes` whose `to` is a list inserts a restock Task for
  each role entity (`restock-target` if any entity isn't a role). (2) Before the preset merge, the
  resolver gives every Task entry with a `template` and no `id`, in every layer's `tasks`,
  `tasks=`, `tasks+`, `+tasks`, `tasks*`, `tasks-` and `tasks@`, `id: <template>`, so the merge
  can key it; the merged `trip.tasks` shows that `id`. A layer whose merge still fails is reported
  and skipped (the other presets still apply); the trip's own layer then applies its plain keys
  only, so the merged trip never carries an operator key. (3) An entry naming an inserted Task by
  `id` alone (`{"id": "refill.rinse", "amends": true}`) is not a `task-id-clash`; see C6-08.
  (4) `off` wins for an inserted id whatever the order: the Task is absent from `tasks` and
  appears once in `tasksOff`; later entries for it (a listing, a repeated `amends`/`off`) are inert
  and are not `amends-untriggered`. (5) An id listed twice is an error `task-duplicate-id` at the
  second entry; the second listing is merged over the first (fields replace) and the id appears
  once.
- **Amended (review round 2, CR2-1, CR2-4)**: `task-id-clash` never applies to an `amends` entry
  (D43's rule is about listings and one-offs); an untriggered amends gives only
  `amends-untriggered`. Every entry is checked whatever its place relative to an `off` (layered,
  so its `repeat`/`due`/`text` findings, and counted for `task-duplicate-id`); `off` only decides
  whether the Task is in `tasks` at the end, so the findings are the same for any order of the same
  entries. `repeat-unsupported` is checked on each entry's own `repeat` as it is layered.
- A trip's `tasks+`/`+tasks` entry with the same id as an inherited entry is skipped by DESIGN §8's
  append dedupe, silently; `tasks*` patches it (review round 2, CR2-2, accepted).

## C6-08 · The validator rules the resolver reports — medium

- **Proposed Decision**: resolving a trip reports, through `trip validate`: errors
  `off-without-amends`, `task-no-id` (neither `id` nor `template`), `task-id-clash` (an explicit `id`
  equal to a different template's ID, one-offs included, D43), `restock-unrelated` (a listing of the
  `restock` template with no `consumes` behind it, DESIGN §5.2), `trigger-source` (a `triggers`
  Relation whose source is a task or a trip; it inserts nothing), `kit-cycle`, `cel-eval` (a `when`,
  `qty`, `text` or `due` that fails to evaluate); warnings `amends-untriggered`,
  `loadout-model-conflict`, `restock-target`. Check `resolve`. A finding on a merged trip list item
  names the trip's file and `/<trip id>/tasks/<index in the merged list>`, which is the file's own
  index when no preset adds Tasks. Refs: `design:D43`, `design:D44`, `design:D45`, `design:D79`.
- **Rationale (Claude's)**: DESIGN states each as a validator rule on data only the resolver sees
  whole; one resolver (D79) means the validator runs it rather than re-deriving.
- **Cost if wrong**: a finding moves between error and warning, or its path changes.
- **Amended (review round 1)**: `task-id-clash` fires only when the explicit `id` names a
  template different from the one the entry ends up using (its own `template`, else the inserted
  Task's under that id); an id equal to an inserted Task's id is never a clash (SF1). New codes,
  check `resolve`: errors `task-duplicate-id` (C6-07), `due-unreadable` (a literal `due` that
  can't be read, e.g. in a zone `Intl` rejects, at the Task's `/due`; an impossible day stays
  `impossible-date` only), `unknown-zone` (from `findResolveFindings`: a location `tz` `Intl`
  rejects, at the location's file and `/<location id>/tz`), `internal` (an unexpected exception
  while resolving a trip, at the trip's file and `/<trip id>`, the trip given with no Loadout or
  Tasks; `resolveTrip` never throws on data); warnings `one-of-empty` (C6-03),
  `model-no-roles` and `requires-model-conflict` (C6-04). A merge error in a preset is reported
  at the preset's file and `/<preset id>…` (CR2, CR5, CR6, CR9, CR10, SF4).
- **Amended (review round 2, CR2-5)**: findings are deduped on the whole finding, `message`
  included (as the CLI does), so two different `cel-eval` failures at one path are both kept.
  Template-only object anchors (`after`, `before`) in `tasks@` and `tasks*` are given
  `id: <template>` like the entries (CR2-3).
- When a trip with no presets writes its Tasks under an operator key (`tasks+`), the finding path
  still names `/tasks/<i>` of the merged list, not the key in the file (review round 2, CR2-6, nit,
  accepted).

## C6-09 · The `repeat` checks: the `CH1` subset and an authored `UNTIL` — medium

- **Proposed Decision**: a `repeat` is `;`-separated `NAME=VALUE` parts, names and values
  case-insensitive, with no `RRULE:` prefix. `FREQ` is required, `DAILY` or `WEEKLY`; `INTERVAL` a
  positive integer; `BYHOUR` a comma list of 0-23; `BYDAY` a comma list of `MO`…`SU` with no
  ordinal; `UNTIL` a date (`20261122`), a floating date-time (`20261122T210000`) or a UTC one
  (`20261122T210000Z`), a real calendar day and time. Any other part (`COUNT` and the rest of RFC
  5545's), a repeated part, an empty value or an empty rule is an error `repeat-unsupported` (check
  `repeat`), on Task templates and trip Tasks alike. On a resolved trip Task, `UNTIL` after the
  trip's end is an error `repeat-until-after-trip`: a date or floating `UNTIL` is compared by wall
  clock with `trip.end` 23:59:59; a UTC `UNTIL` with the instant of `trip.end` 23:59:59 in the zone
  the place chain gives the trip's end date (the trip's dates belong to a place, DESIGN §5.5).
  `window.to` is not applied (phase 2's bound). Refs: `design:D51`, `design:D42`.
- **Rationale (Claude's)**: DESIGN §5.2 lists the subset and "comparing a date-only end as 23:59:59
  that day"; RFC 5545 names are case-insensitive. The validator has no device zone, so a no-place
  Task's UTC `UNTIL` uses the trip's own end instant.
- **Cost if wrong**: a rule accepted here fails phase 2's expansion, or the reverse.
- **Amended (review round 1, SF3, CR5)**: for a Task with a non-empty `where`, a UTC `UNTIL` is
  bounded by `trip.end` 23:59:59 in the zone of that Task's place chain
  (`zoneFor(ctx, {kind: 'place', location: where}, trip.end)`), DESIGN §5.2's series zone; a Task
  without `where` keeps the trip's end-date zone. A zone `Intl` rejects gives no `repeat` finding;
  it is reported once as `unknown-zone` (C6-08), never thrown.

## C6-10 · The derived trip fields (D11) and the CEL `Trip` type — medium

- **Proposed Decision**: `derived` holds `nights` (calendar days from `start` to `end`),
  `locations` (each Leg's location, then its ancestors up `parent`, then every `member_of` target of
  those with its ancestors; first occurrence kept), `countries` and `languages` (distinct
  attribute-resolved `country` and `languages` of those locations, in order), `events` (calendar
  entries whose `at` date part lies in `[start, end]` and whose `location` is under a Leg's
  location, or which have no `location`; ordered by `at`, then ID), the Loadout and the Tasks. The
  phrasebook is phase 3's (language) and is not derived. CEL's `Trip` gains `nights` (`int`) and
  `languages` (`list<string>`); `trip.locations` follows the list above. The Loadout and Tasks are
  not on CEL's `Trip`, since kit and relation `when`s are evaluated while the Loadout is built.
  The Leg's CEL shape is unchanged (`location` an ID; DESIGN §3.4's `l.location` record and
  `l.climate` serve capability thresholds, phase 3). `trip.scheduled+`/`-` adjustment is not
  applied (no schema field yet). Refs: `design:D11`.
- **Rationale (Claude's)**: D11's list, minus what phase 1 has no data or use for.
- **Cost if wrong**: a CEL expression over `trip.locations` sees more (ancestors) than in C5.

## C6-11 · The CEL host functions backed in C6 (C5-08) — medium

- **Proposed Decision**: `owned(role)` is true when an owned unit with `status: active` has a model
  listing the role; `tagged(id, tag)` looks `id` up in roles, models (whose tags are their own plus
  their roles'), kits, Task templates and activities, first match; `table(name, key)` reads
  `vocab.json#tables[name][key]` (a number key as its decimal text), `null` when absent;
  `visit_count(activity)` counts the visits naming it; `last_visit(activity)` is the latest visit
  `at` as a timestamp, or `null`. `during(tag)` still has no data behind it: DESIGN names it
  without saying what it tests. Refs: `design:D11`, `design:D28`.
- **Rationale (Claude's)**: the data for each is loaded already; `during` has no defined meaning.
- **Cost if wrong**: an expression's value changes when the rule is pinned.

## C6-12 · `--explain` attribution: which layer set each field (D73) — medium

- **Proposed Decision**: the trip's layers are its expanded presets (`preset:<id>`, in
  `resolvePresets`' order) then `trip`. `explain.layers` lists them; `explain.fields` maps the JSON
  pointer of every leaf of the merged trip (an array is a leaf) to the last layer that changed it.
  The Loadout, Requirements, `one_of` picks, exclusions and off Tasks are explained in their own
  `explain` lists; each Loadout entry and Task carries its own `via` / `by`. Refs: `design:D73`.
- **Rationale (Claude's)**: "which layer set each field" for the merge; the rest of the
  resolution's choices need the same visibility to be checked.
- **Cost if wrong**: the explain output is reshaped; goldens move with it.

## C6-13 · Time inputs to the resolver — low

- **Proposed Decision**: the resolver builds C5's `TimeContext` from the merged trip, every loaded
  location and every calendar entry, with `deviceZone` and `nowMs` passed in: `trip resolve` takes
  `--tz <zone>` (default the process's zone) beside `--at`; `trip validate` resolves with `UTC` so
  its result doesn't depend on the machine. `calendar.home_tz` is not read yet (no settings
  structure in v0.1). Task owners follow C5-06 (`where` → place; none → no place). Refs:
  `design:D79`, `design:D11`.
- **Rationale (Claude's)**: the goldens must fix the device zone; validation must not vary by host.
- **Cost if wrong**: a due shown by `trip validate` differs from the device's; only `cel-eval`
  findings can depend on it.

## C6-14 · Impossible calendar days (C5-16) — low

- **Proposed Decision**: `trip validate` reports an impossible calendar day (`2026-02-30`) in a
  calendar entry's `at` or `end` and a trip Task's string `due` as an error, check `time`, code
  `impossible-date`; `repeat`'s `UNTIL` is covered by C6-09. Refs: `design:D54`.
- **Rationale (Claude's)**: the one value C5's pattern can't refuse; D98 fixes the format list, so
  it is a check, not a new format.
- **Cost if wrong**: none beyond the finding's code.

## C6-15 · Inputs the resolver carries but does not act on in v0.1 — low

- **Proposed Decision**: a Task template's `when`, `window`, `where` and `tags` and a Task's
  `overrides` are carried onto the resolved Task unchanged (relevance and occurrences are phase 2's,
  DESIGN §21); a `repeat` is carried, validated (C6-09) and never expanded. `depends_on`,
  `alternatives`' `warn-if-both`/`both`, `pairs_with`, `substitutes_for` and `available_at` have no
  effect in C6. Refs: `design:D42`, `design:D51`.
- **Rationale (Claude's)**: the plan's deliverable and DESIGN §21's phase split.
- **Cost if wrong**: a phase-2 chunk adds the effect.

## C6-16 · Visit and Activity `at` values are not shape-checked yet — low

- **Proposed Decision**: A visit's and an Activity's `at` are still not shape-checked (C5-16):
  `last_visit` skips a visit `at` it can't parse; the visits chunk adds the check (review round 1,
  SF6, deferred). Refs: `design:D11`.
- **Rationale (Claude's)**: C6 only reads visits for `visit_count` and `last_visit`; the
  collection's own checks belong with the chunk that writes visits.
- **Cost if wrong**: a malformed visit `at` silently doesn't count for `last_visit` until then.
