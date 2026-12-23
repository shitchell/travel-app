# Residue: chunk 47-stuff-to-do (plan item C26, Stuff To Do: the `now` View, scorers, sections)

The chunk's open choices. The spec is `.ai/reports/47-stuff-to-do-spec.md` in the main checkout
(untracked). Each call is **L0's** or an implementer's (Claude's reasoning, given per row); none
changes a guiding element or a requirement the owner stated. Residue R7-05 asks for the first three
as Decisions.

## C26-01 · Sections place each row by first match (spec call 1; `design:D230`)

- **Call (L0):** a row the View's `where` keeps goes in the first section, in the View's order,
  whose `where` holds; rows matching none go to a trailing `section: null`. Empty sections are
  omitted. Under `showAll` the rows the `where` drops follow in one more trailing section marked
  `hidden: true`; the result's `hidden` is N for "Show all (N)" (call 2).
- **Why:** Stuff To Do cuts a long list down; a row shown twice lengthens it, and first match
  makes section order the precedence.

## C26-02 · The `things-to-do` row schema (spec call 3; `design:D231`)

- **Call (implementer):** the field list in `packages/core/src/things-to-do.ts`'s header: `id`,
  `trip`, `trip_name`, `kind`, `title`, `at` (the declared time field), `due_hours`,
  `starts_hours`, `days_away`, `distance_km`, `in_window`, `priority`, `done`, `activity`,
  `record`. Tasks from task-relevant trips (`todo.prep_horizon_days`, default 30, levels built-in,
  catalog, user, trip; `defaults/settings/todo.json`), Activities from active trips
  (`activeTripIds`, shared with check-ins).
- **Why:** the CEL reads plain precomputed numbers, so the View and the scorers stay short and
  null-guarded.

## C26-03 · The `now` View's `where` and the scorers (spec calls 4, 6; `design:D232`)

- **Call (implementer):** `defaults/views/now.json`: not done, and a Scheduled Activity today or
  tomorrow (`days_away` 0..1), a Task due within `due_hours` (overdue included) or undated within
  `nearby_km`, an Optional Activity within `nearby_km` or `in_window`. Sections per DESIGN §15.2's
  sketch, null-guarded. Scorer records are `{name, description, dir, expression}`
  (`defaults/scorers/*.json`; no `params` yet, so no generated scorer settings); `relevance` is the
  spiked DESIGN-v3 expression, kind `event` read as `scheduled`, each term guarded so it never
  errors or yields null; `time` (`due_hours`, else `starts_hours`), `distance`, `priority` give null
  for an unknown value (`dyn(...) : null`, since the checker rejects a `double`/`null` ternary).
- **Open:** an undated Task with no `where` has no distance, so it sits behind "Show all (N)" as
  §15.4 reads; revisit if that hides too much in real use. Now / next takes any row with
  `starts_hours < next_hours`, past starts included, as the sketch does.

## C26-04 · Capture is one `set` of `trips.optional_activities` (amendment "Capture")

- **Call (L0):** registered as an `authored` `lww` `array` field; capture sets the whole list. Two
  devices capturing at once keep only the later list (plain HLC LWW, accepted for v0). No fold,
  merge or op-shape change.
