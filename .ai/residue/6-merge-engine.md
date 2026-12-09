# Residue: chunk/6-merge-engine (C4)

Calls made in C4 where the spec (plan v0.1 C4; DESIGN §8, §2 "Each collection's registration
declares", §10.1, §15 layout; `design:D70`, `D71`, `D72`, `D144`) does not decide. Each is a
proposed Decision for an interactive unit to add to `.gvp/`. All are Claude's calls.

## C4-01 · Engine API: a pure `merge(base, layer, opts)`, with identity looked up by list path — medium

- **Proposed Decision**: `core` exports `merge(base, layer, opts?)`, which returns a new value and
  never mutates its inputs, and `mergeLayers(layers, opts?)`, the left fold from `{}`
  (`merge(…merge(merge({}, L1), L2)…, Ln)`). `opts.identity(path)` returns the identity fields
  declared for the list at `path`, or `undefined`. `path` is the list's property names from the
  merge root, with array levels left out (a layout's widget list inside pages is
  `["pages", "widgets"]`). `opts.onNotice({code, path, message})` receives the non-fatal notices
  of C4-05. `core` has no per-type rule (P10). Refs: `design:D71`, `design:D72`.
- **Rationale (Claude's)**: identity is declared "for that list" (DESIGN §8), so the engine needs
  the list's position. Indices are left out of the path because one declaration covers every
  element of an enclosing list.
- **Cost if wrong**: the path format changes, along with the manifest's identity keys (C4-02).

## C4-02 · Manifest identity: an array for the whole collection, or a map from list path to fields — medium

- **Proposed Decision**: a registration's `identity` is either an array of fields, which applies
  to every object list in the collection's records (keeping C3's `tasks: ["id"]` and giving
  layouts `["id"]`: "every page and every widget instance has a required `id`", DESIGN §15), or
  an object `{ "<dotted list path>": [fields…] }` that gives each list its own identity. The
  built-in manifest gains `trips` and `presets`: `{ "legs": ["location", "from"], "tasks": ["id"],
"optional_activities": ["activity"] }`, `kits`: `{ "items": ["role", "instance"] }` and
  `layouts`: `["id"]`. `core` exports `identityFor(registration)`, which turns a registration into
  `opts.identity`. Refs: `design:D72`, `design:D1`.
- **Rationale (Claude's)**: DESIGN §2 puts `identity` on the collection's registration, and §8
  says it is declared per list (a trip has three lists with three identities). Both forms are
  needed: the map for trips, the array for collections whose lists all share one key.
- **Cost if wrong**: the registration field is reshaped, along with `schema/manifest.json` and the
  built-in manifest.

## C4-03 · What identity matches — medium

- **Proposed Decision**: a scalar item (string, number, boolean) is identified by its value, with
  type (`1` ≠ `"1"`); DESIGN names strings, and numbers and booleans follow the same rule. An
  object item is identified by the values of its list's declared fields, taken together, and a
  missing field counts as `null`. A scalar never matches an object. An identity operator
  (`key+`, `+key`, `key-`, `key*`, `key@`) meeting an object item in a list with no declared
  identity is an error, `no-identity`. A **reference** to an item (a `key-` entry, an
  `after`/`before` anchor) is either an object carrying the identity fields, or, when the
  identity has exactly one field (or the list holds scalars), the bare value:
  `"after": "todo-main"`, as in DESIGN §15's example. **An object item carrying none of its
  list's identity fields is `no-identity` under an identity operator** (a missing field counts as
  `null` only when at least one field is present), so id-less objects never collapse into one.
  **Duplicate identities already in a list are tolerated, and the operators act on every match**:
  `key-` removes all of them, `key*` merges its patch into each, a move (`key@`, or a `key*`
  anchor) moves all of them as one block, keeping their relative order, and an anchor that
  matches several items refers to the first. A replace operand is stored as given, duplicates
  included; DESIGN §9's graph pass reports duplicate identities after the merge.
  Refs: `design:D72`, `design:D144`.
- **Rationale (Claude's)**: DESIGN §8's rule, plus the bare-value anchors its own `key@` example
  uses. Review round 1 found two problems. An array identity applies to every object list, so
  with null-for-missing, `order_by+: [{scorer:…},{field:…}]` under a layout's `["id"]` collapsed
  to one item (SF4, CR5). And acting only on the first duplicate left one behind and wasn't
  idempotent (CR1). The validator, not the merge, is where duplicates are rejected (DESIGN §9
  pass 3).
- **Cost if wrong**: the matching rule changes in one function.

## C4-04 · Operand shapes, and the within-layer order — medium

- **Proposed Decision**: every list operator's value is an array (anything else, including
  `null`, is `bad-operand`). `key+` and `+key` take items and dedupe by identity: an item already
  present, or one appearing earlier in the same operand, is skipped, and the existing item is
  kept unchanged. **`+key` dedupes too.** `key-` takes references. `key*` takes objects (a scalar
  is `bad-operand`), each with an optional `after` or `before` reference (both at once:
  `bad-position`). These keys are removed before the item is stored, and the rest is
  §8-merged onto the existing item, or onto `{}` for a new one. `key@` takes objects, each
  holding the identity and exactly one of `after`, `before`, `first: true` or `last: true`
  (anything else is `bad-position`); naming one item twice in one `key@` or one `key*` is
  `bad-operand`. A `key*` patch is matched by the identity of the patch **after** it is
  §8-merged onto `{}` (so `{"id": null}` or nulls and operators inside an identity field can't
  match one item and store another), and every `key*` anchor is checked as a reference, even
  when a `key@` entry replaces the move (review round 2, CR2-1, CR2-2, CR2-3). Within
  one layer, a key's groups apply as replace (`key` / `key=`) → `key-` → `+key` → `key+` →
  `key*` → `key@`. `key` and `key=` together in one layer is `conflicting-replace`. A replace
  with `null` deletes the key, and the operators then start from an absent list. On an absent
  list, `key+`, `+key` and `key*` start from `[]`, and `key-` and `key@` leave it absent. A
  list operator meeting a base value that is present but isn't a list is `bad-operand`. `key=`
  with `null` deletes, like `key: null`. **A `key-` entry naming an item that the same layer adds
  back (through `+key`, `key+` or `key*`) is dropped**, so the item stays where it is, or is
  added if absent. Refs: `design:D71`, `design:D144`.
- **Rationale (Claude's)**: merging must be idempotent (BUILD §5.6). A prepend without dedupe
  would grow each time the layer is applied again, so `+key` dedupes like `key+`. Prepend runs
  before append so that an item in both operands ends up at the front. `key*` merges into the
  existing item because DESIGN §15's stored layout changes are per-instance patches
  (`{ "id": "todo-main", "props": {…} }`). The test author found that removing and re-adding an
  item in one layer isn't idempotent: base `["a","x"]` with `{"tags-":["x"],"tags+":["x","c"]}`
  gives `[a,x,c]` once and `[a,c,x]` twice. Dropping the removal keeps it idempotent. Moving the
  item with `key@` is the way to move it.
- **Amends D71** (review finding SF2): D71 and DESIGN §8 state the order replace → `-` → `+` →
  `*` → `@`. Dropping a removal that the same layer adds back changes that order's result for
  this one case, so the next stage-3 DESIGN round should restate §8's order with this exception.
  It is put forward as an amendment to D71 (a Decision, Claude's call; not a guiding element), not
  as filling a gap.
- **Cost if wrong**: one operator's handler changes, with its tests.

## C4-05 · Missing targets are no-ops; a missing anchor places the item last; both with a notice — medium

- **Proposed Decision**: a `key-` or `key@` naming an item that isn't in the list skips that
  entry. **A `key@` or `key*` anchor naming an absent item places the item last** (DESIGN §15:
  "A missing anchor places the widget last and marks it stale"), as though the entry said
  `last: true`. This applies to an existing item and to a new one. An entry anchored on itself
  is a one-item cycle, `reorder-cycle` (DESIGN §15: "Cycles are rejected"; review round 2,
  SF2-1). Each case reports a notice to `opts.onNotice` (`missing-target`,
  or `missing-anchor`, which is the "stale" mark a later face shows). Refs: `design:D144`.
- **Rationale (Claude's)**: DESIGN §15 and D144 fix the missing anchor. For a missing target, a
  stored `widgets@` must keep working after a built-in widget it names is removed, and a no-op
  keeps the merge idempotent. (Round 1 of review, finding SF1: the first version kept the item in
  place, which contradicted D144.)
- **Cost if wrong**: the notices become `MergeError`s, and each stored change has to be repaired.

## C4-06 · Positional entries apply anchor-first, so reorders are idempotent — high

- **Proposed Decision**: `key*` first upserts content, appending new items at the end in operand
  order. Then **one positional pass** handles the `key*` items that carry `after`/`before`
  together with the `key@` entries, in that order (`key*` entries first, then `key@`). When an
  item has both, its `key@` entry replaces its `key*` anchor, since `@` runs last. The pass runs
  in dependency order: an entry whose anchor is itself an entry in the pass applies after that
  entry; otherwise the pass's order holds. Each move removes the item and reinserts it
  immediately after or before its anchor, or at the front (`first`) or the end (`last`). A
  dependency cycle (`a after b`, `b after a`) is `reorder-cycle`. A missing anchor places the
  item last (C4-05).
- **Rationale (Claude's)**: in operand order, `[{a after b}, {b after c}]` gives a different
  result when applied twice, which would break the "merging is idempotent" property (BUILD §5.6).
  When anchors go first, the result depends only on the pass's entries and the relative order of
  the items it doesn't move, and applying the layer again leaves that order unchanged. The test
  author found that separate `key*` and `key@` passes break the property: base `[a,x]` with
  `{"w*":[{id:c,after:a}],"w@":[{id:a,last:true}]}` gives `[c,x,a]` once and `[x,c,a]` twice.
  One pass fixes it.
- **Amends D71** (review finding SF3): with one pass, a `key*` anchor can apply after a `key@`
  move when it depends on it, which departs from D71's "`*` then `@`" for that case. As with
  C4-04, this is put forward as an amendment to D71 and DESIGN §8. DESIGN §15's per-widget
  position field (`widgets@.<id>`, for LWW) is op storage (C7/C13), not engine behaviour.
- **Cost if wrong**: a reorder layer that relied on operand order gets a different result.

## C4-07 · What reaches the output — low

- **Proposed Decision**: a layer's object is §8-merged at every depth: an object on the right
  merged onto a non-object (or absent) base is merged onto `{}`, so nested `null`s and operator
  keys are processed and never stored. Items inside list operands (`key`, `key+`, `+key`) are
  deep-copied verbatim, and only `key*` items are §8-merged. Errors are thrown as `MergeError`
  with `code` and `path` (a JSON pointer into the layer).
- **Rationale (Claude's)**: `null` inside a listed item can be data (for example a `due: null`),
  so it isn't rewritten. Throwing keeps the engine pure, and C6's resolver decides how to report
  the error.
- **Cost if wrong**: list items get normalized, or errors become a returned list.

## C4-08 · `registerMergeOp` — low

- **Proposed Decision**: `registerMergeOp({ name, affix: "prefix" | "suffix", symbol, rank,
apply(current, operand, context) })` adds an operator and returns a function that removes it.
  `current` is the list (or `undefined` when absent). `apply` returns the new list, or `undefined`
  to leave the key absent. `context` provides `identityOf`, `find(list, ref)`, `merge`, `path` and
  `notice`. The built-ins register through the same call, with ranks `=` 0, `-` 10, prefix `+`
  20, suffix `+` 30, `*` 40, `@` 50. A plain key is replace and is not an operator. Registering a
  taken affix and symbol, or a taken `name`, throws. A key is parsed by the **longest** matching
  symbol (a custom suffix `+=` beats the built-in `=`). Refs: `design:D72`.
- **Rationale (Claude's)**: DESIGN §8 "Operators are a registry". The rank gives the within-layer
  order, and the returned remover keeps tests isolated.
- **Cost if wrong**: the registration shape changes, with its one test.

## C4-09 · Presets: `extends` expands depth-first, and each preset applies once — medium

- **Proposed Decision**: `resolvePresets(trip, presets, opts)` returns
  `mergeLayers([...expanded presets, trip], opts)`. The preset list is the trip's own `presets`
  value. Each entry expands to its `extends` (a string or a list, left to right, each expanded
  the same way), followed by itself. A preset already placed earlier in the expansion is skipped,
  so each preset applies once, at its first position. An `extends` cycle is `extends-cycle`, and
  an unknown preset ID is `unknown-preset`. `extends` is removed from each preset before merging.
  A preset's own `presets` field is ordinary data. Refs: `design:D70`.
- **Rationale (Claude's)**: DESIGN §8 says `extends` is "expanded in place". Applying a shared
  base a second time (`presets: [leisure, onebag]`, both extending one base) would override the
  presets between the two applications, so the first position wins.
- **Cost if wrong**: the expansion order changes in one function.

## C4-10 · The loader layers `merge` collections with the engine, and annotations use it too — medium

- **Proposed Decision**: a `merge` collection's record with the same ID in catalog and user is
  now layered (catalog, then user) with the §8 engine and the collection's identity, instead of
  `duplicate-id` (closes C3-06's hand-off). `annotatable` collections switch from the plain deep
  merge to the same engine. As with annotations, the layered record stays its first owner's, and a
  later layer's `owner` field must name that owner. A record with one layer is stored verbatim.
  A `MergeError` while layering is a load error: check `load`, the error's `code`, the later
  layer's file, and the path `/<id>` followed by the error's path.
  No built-in default records ship yet (`defaults/` holds only the manifest), so the built-in
  layer of DESIGN §10.1 is empty. Refs: `design:D72`, `design:D17`, `design:D99`.
- **Rationale (Claude's)**: one merge (DESIGN §15: "the same §8 merge") instead of two rules.
- **Cost if wrong**: annotations go back to the plain deep merge, and `merge` collections go back
  to `duplicate-id`.

## C4-11 · Presets are not applied in `trip resolve`'s output yet — low (follows R4-21)

- **Proposed Decision**: `trip resolve --json` still prints the collections as loaded. C6's
  resolver applies `resolvePresets` and adds resolved fields, and `--explain`'s per-layer
  attribution comes with it.
- **Rationale (Claude's)**: R4-21 gives the resolved output to C6, and the pipeline (DESIGN §9)
  runs merge as part of resolving.
- **Cost if wrong**: C6 wires it in, as planned.

## C4-12 · Engine details the items above leave open — low

- **Proposed Decision**: (1) `MergeOp` takes an optional `replaces: true`, which `key=` sets: a
  `null` operand deletes and the current value need not be a list. The `apply` context also has
  `operands` (every operator's operand on this key in this layer, by name) and `sibling(name)`
  (another operator's context), which `key-` (C4-04's dropped removals) and `key@` (C4-06's one
  pass) read. (2) A `key-` or `key@` on an absent list reports no notices. (3) When a later
  layer arrives, the loader merges the first layer onto `{}` (C4-01's fold from `{}`), so its
  operators and nulls are processed too; a `MergeError` there names the first layer's file. (4)
  A trip's `presets` that isn't a list, and non-string `presets`/`extends` entries, are ignored.
  (5) A key matching both a prefix and a suffix operator with symbols of equal length (`+a+`)
  takes the suffix one; a longer symbol wins first (C4-08). (6) In a one-field identity list that
  holds both a scalar and an object with the same value, a bare-value anchor names the object
  (scalars only when no object matches), while a bare-value `key-` entry removes both. The
  `apply` context gains `findAll(list, ref)`, the indices of every match. (7) `key-` references
  and `key@` anchors are checked for `no-identity` even when the list is absent or the entry is
  otherwise skipped. (8) A self-anchor (C4-05) is found from the entry alone, the anchor naming
  the entry's own identity, so it is `reorder-cycle` even when the target is missing or the list
  is absent (review round 2, SF2-1).
- **Rationale (Claude's)**: each is the smallest rule that keeps the engine pure and generic and
  keeps idempotence; (3) makes a layered record equal `mergeLayers` of its layers. (6) and (7)
  came out of review round 1's wider idempotence property. For (6), an anchor that named
  whichever kind came first could land next to a scalar on the first run and next to the object
  on the second, once the pass moved the object ahead; preferring the object gives one answer,
  and DESIGN §15's bare anchors name objects. Removing both kinds is what "act on every match"
  (C4-03) gives. For (7), a `key-` with an id-less reference on an absent list merged once, left
  an empty list behind (from the same layer's `key*`), and then threw on the second run.
- **Cost if wrong**: one branch each, with its test.
