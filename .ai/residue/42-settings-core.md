# Residue: chunk 42-settings-core (plan item C23b, settings core)

The chunk's open choices and the review items it leaves open. The spec, with the design text it
builds on, is `.ai/reports/42-settings-core-spec.md` in the main checkout (untracked). Each call is
**L0's or a worker's** (Claude's reasoning, given per row); none changes a guiding element or a
requirement the owner stated.

## C23b-01 · How a profile is qualifier-selected

- **Call:** a profile record carries `qualifiers: {scheme?, mode?}`; `buildSettingsStack` takes the
  current `qualifiers`. A profile contributes values only when every qualifier it names equals the
  current one (none given: it doesn't apply). It is still checked (level, unknown keys, `extends`
  cycle) whatever the qualifiers (review F2).
- **Why:** DESIGN-v25 §15.5 names qualifier keys on a setting and the plan asks for "a
  qualifier-selected profile"; a qualifier record on the profile is the smallest form that serves
  both, and validation can't depend on the current theme.

## C23b-02 · The View param key form

- **Call:** `view.<name>.<param>`, beside DESIGN's `scorer.<name>.<param>`. Generated entries are
  `tier: advanced`, allowed at all five levels, in the section `View: <name>` / `Scorer: <name>`;
  the type comes from the param's default.
- **Why:** DESIGN gives only the scorer form; the parallel form keeps one rule. C23a may re-place the
  sections per DESIGN §15.9's table (Stuff To Do).

## C23b-03 · "Typed" CEL `settings`

- **Call:** the checker keeps `settings: 'dyn'`; values are typed at evaluation by their declaration:
  a `number` setting or param is always a CEL double (review F1), the rest keep their JSON type.
- **Why:** the evaluator is built without the registry; typing by declaration at evaluation fixes the
  real failure (int/double overloads) without restructuring the checker.

## C23b-04 · Trip `profiles` list

- **Call:** a trip record's `profiles` list, with its `settings['ui.profiles']`, is that trip's
  `ui.profiles` selection (the trip-profiles layer), level-checked as trip-selected.

## C23b-05 · Open: `trip settings set` on a generated param (review F3, partly fixed)

- `trip settings get/list/diff` see the param-extended registry, but `set view.<name>.<param>` is
  refused `unknown-field`: the fold's field list knows only built-in settings. Fixing it changes the
  fold (high-risk), so it waits for the chunk that next touches settings ops (C23a's page edits will
  need it).

## C23b-06 · Open: the trip block's other keys (review F4, partly fixed)

- A trip file's `settings` block keys are not yet checked against the registry: the `valid/
trip-settings` fixture sets `todo.prep_horizon_days`, which nothing registers yet. D2-38 has the
  chunk that first reads a key register it (C26 for `todo.*`); that chunk turns the check on.

## C23b-07 · Open: the app doesn't feed params into Views (review F8)

- Core evaluates a View with `params` from `paramValues`, and the acceptance holds at core level as
  the plan words it; `packages/app` (`trip-data.ts` `evaluateView`) doesn't pass them yet, so a
  user-set View param has no effect in the product. C23a, which edits params on their settings
  pages and asserts the View's on-screen result, wires it.
