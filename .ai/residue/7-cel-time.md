# Residue: chunk/7-cel-time (C5)

Calls made in C5 where the spec (plan v0.1 C5; DESIGN §5.5, §7, §15.5, §20, §21; spike 2;
`design:D54`, `D55`, `D56`, `D57`, `D58`, `D67`, `D68`, `D160`) does not decide. Each is a
proposed Decision for an interactive unit to add to `.gvp/`. All are Claude's calls, made at the
spec gate unless marked otherwise.

## C5-01 · Zones come from the platform's `Intl`, with no Temporal polyfill or vendored tzdb in `core` — medium

- **Proposed Decision**: `core`'s time model computes UTC offsets with `Intl.DateTimeFormat`
  (`timeZone`), which browsers and Node 22 both carry with the IANA tzdb. No
  `@js-temporal/polyfill` (spike 2's scratch tool) is added. Refs: `design:D54`, `design:D55`.
- **Rationale (Claude's)**: the app has a strict size budget, and every target already ships the
  zone data. DESIGN §5.5's "vendored tzdb table" is for ICS `VTIMEZONE` output (C9's), not for
  offset arithmetic.
- **Cost if wrong**: a platform with stale or missing ICU zone data gives wrong offsets; the fix
  is a polyfill behind the same functions.

## C5-02 · A local time that falls in a DST gap or overlap resolves as Temporal's `compatible` — medium

- **Proposed Decision**: reading a wall-clock value as an instant: a time skipped by a
  spring-forward gap moves forward by the gap's length (02:30 on a skipped hour reads as 03:30 at
  the new offset); a time repeated by a fall-back overlap takes the earlier instant (the
  pre-change offset). A `LocalDate`'s instant is its start of day (00:00), under the same rule.
  Refs: `design:D54`, `design:D57`.
- **Rationale (Claude's)**: DESIGN doesn't say. `compatible` is RFC 5545's rule for `DTSTART` in a
  gap and Temporal's default, so ICS output (C9) and the app agree.
- **Cost if wrong**: a reminder at a skipped or repeated hour fires an hour off.

## C5-03 · Legs cover `from` to `to` inclusive; a Leg with no `to` runs to the next Leg's `from`, or to `trip.end` — medium

- **Proposed Decision**: a Leg covers each date from its `from` through its `to`, both included.
  A Leg with no `to` covers through the `from` of the next Leg (Legs ordered by `from`, list order
  breaking ties), or through `trip.end` when it is the last. A date covered by two or more Legs is
  a boundary day: the departing Leg is the covering Leg with the earliest `from`, the arriving Leg
  the one with the latest `from` (list order breaking ties). A date no Leg covers falls to "the
  trip's first Leg", the first in list order. Refs: `design:D55`.
- **Rationale (Claude's)**: DESIGN's own example (TW to 11-09, PH from 11-09) shares the 11-09
  date, so both ends are inclusive. `to` is optional in the schema; ending at the next Leg's
  `from` makes that date the boundary day, as an explicit `to` would.
- **Cost if wrong**: values on a Leg's open end resolve in the wrong zone.

## C5-04 · The transfer Event: Scheduled Activities with a time, read in their own place's zone — medium

- **Proposed Decision**: the candidates are the Scheduled Activities passed in the context that
  have an `at` with a time (a `local-datetime` or an `instant`; a date-only `at` is never a
  transfer Event) and a `location` equal to or under (through `parent`, not `member_of`) the
  arriving Leg's location. An activity's `at` is read in its own location's zone (chain step 1,
  `tz` inherited through `parent`), or in the arriving Leg's zone when that chain has no `tz` (so
  the boundary rule never recurses into itself). It is "on that date" when its wall-clock date
  there is the boundary date. The earliest by instant wins; ties go to the activity whose ID
  sorts first. Refs: `design:D55`.
- **Rationale (Claude's)**: DESIGN defines the transfer Event as the earliest such activity "on
  that date" and compares as instants; these fill in what an all-day or zone-less `at` does.
- **Cost if wrong**: a different activity becomes the transfer Event, and same-day times move zone.

## C5-05 · A date-only value on a boundary day uses the departing Leg — medium

- **Proposed Decision**: the boundary rule compares a local _time_; a value with no time (a
  `date`, including `trip.start` when it falls on a boundary day) uses the departing Leg.
  Refs: `design:D55`.
- **Rationale (Claude's)**: its start of day comes before any transfer that day in practice, and
  it matches "with no transfer Event, the departing Leg applies all day".
- **Cost if wrong**: an all-day item on a travel day carries the departing zone's instant.

## C5-06 · Owners: a value belongs to a place, or to none; the caller says which — medium

- **Proposed Decision**: `core` takes an owner per value: `{ kind: 'place', location? }` (the
  place chain; `location` is a location ID or a `where` list, whose first entry is used) or
  `{ kind: 'none' }` (the device's zone). `resolveDue(ctx, record, evaluator)` applies D56's rule
  for a record's `due`: a non-empty `where` makes it a place value; no `where`, or an empty one,
  makes it a no-place value. `core` reads no collection names for this (P10); the resolver (C6)
  builds the `TimeContext` from the loaded data and picks owners. A location with no `tz` anywhere
  up its `parent` chain falls through to the chain's next step. Refs: `design:D55`, `design:D56`.
- **Rationale (Claude's)**: DESIGN's split is by whether a value belongs to a place, which only
  the caller knows per collection. An empty `where` names no place.
- **Cost if wrong**: the owner API is reshaped in C6.

## C5-07 · A CEL result is re-read in its owner's zone, keeping its wall clock — medium

- **Proposed Decision**: a relative `due`'s result keeps its wall-clock date (and time) and takes
  the zone of the due's owner: the device's for a no-place Task (D56, as DESIGN says), and, by
  the same rule, the place chain's for a Task with a `where`. An `instant` result is kept as is.
  Refs: `design:D56`, `design:D55`.
- **Rationale (Claude's)**: DESIGN states it for no-place dues; a due with a `where` "belongs to a
  place", so the chain names its zone the same way.
- **Cost if wrong**: a `where` Task's relative due lands in the trip's zone instead of its place's.

## C5-08 · One table of CEL variables, functions and operators (D68): what C5 implements, what it only declares — high

- **Proposed Decision**: `core` holds one table (D68), read by the environment and by the
  CEL-types check. Variables: `trip` (type `Trip`), `today` (`LocalDate`), `now`
  (`google.protobuf.Timestamp`), `location` and `settings` (`dyn`; reserved and not populated in
  phase 1, D160), `params`, `row`, `role` (`dyn`). `Trip`'s fields: `id`, `name` (`string`),
  `start`, `end` (`LocalDate`), `legs`, `locations` (`list<dyn>`), `countries` (`list<string>`);
  C6 widens it with its derived fields. **Implemented in C5**: `date`, `instant`, `days_before`,
  `days_after`, `least`, `greatest`, `sum`, `avg`, `in_location` (from the trip's Legs and the
  locations' `parent` and `member_of`) and the comparison operators. `least`, `greatest`, `sum`
  and `avg` take lists of numbers only (ints compared exactly, `sum` keeping CEL's int64 overflow
  error), and an empty list is an evaluation error; time values in them are not supported yet
  (review round 1, SF4). **Declared, with signatures,
  and backed by a host interface** that C6 and later chunks fill: `owned`, `visit_count`,
  `last_visit`, `tagged`, `during`, and `table` (DESIGN §7's lookup tables; D68's list omits it,
  but §7 names it, and the valid fixture `capability-target` calls it). Called with no host, they
  fail at evaluation with a message naming the function. Refs: `design:D68`, `design:D160`,
  `design:D58`.
- **Rationale (Claude's)**: the check needs every name's type now, or valid data fails it; the
  data behind `owned`, visits, tags and tables is C6's or later. `list<dyn>` for `legs` and
  `locations` lets the valid fixtures' expressions (`trip.locations.exists(l, l.bugs >= 2)`,
  `least(trip.legs.map(l, l.climate.lo_c))`) type-check before C6 defines those records.
- **Cost if wrong**: a declared signature changes when its data lands, and expressions written
  against it fail the check.

## C5-09 · One environment for every expression field — low

- **Proposed Decision**: the CEL-types check uses one environment with every variable in the
  table, whatever field the expression is in; `row`, `params` and `role` are not scoped to Views,
  scorers and restock Tasks yet. Refs: `design:D68`.
- **Rationale (Claude's)**: scoping needs per-field context the schemas don't carry yet. A wrong
  variable in the wrong field fails at evaluation.
- **Cost if wrong**: the check passes an expression that names `row` outside a View.

## C5-10 · `x-cel`: which strings are CEL, and what each must return — high

- **Proposed Decision**: a new registered schema keyword `x-cel` (keywords registry, residue
  R3-03) marks a node whose string value is a CEL expression; its value is the accepted result
  types, `|`-separated CEL type names (`bool`, `LocalDate|LocalDateTime|google.protobuf.Timestamp`,
  `int|double`, `string`). A result of type `dyn` is accepted for any. C5 marks: a trip Task's and
  a Task template's object-form `due` (`{"cel"}`: the three time types) and `text` (`string`);
  `when` on Activities, Task templates, Scheduled Activities, kit items and Relations (`bool`;
  Activities added in review round 1, SF1); a string
  `qty` on kit items and Relation entities and a Relation's object-form threshold (`int|double`).
  Views and scorers have open record shapes, so they are left unmarked until their schemas are
  typed. The check walks records against their schemas like the refs pass (generic, P10).
  Findings: check `cel`, code `cel-type` (the expression doesn't parse or type-check),
  `cel-result-type` (it does, but returns a type the field doesn't accept), and an unknown
  manifest `expr` dialect, code `unknown-dialect` at `travel.json#/expr` (expressions are then not
  checked). Refs: `design:D58`, `design:D67`, `design:D68`.
- **Rationale (Claude's)**: the field list comes from the schemas' existing CEL shapes; the
  schema is where a field's type is declared (D54), so it is where its expression's result type
  is declared too.
- **Cost if wrong**: the marker moves, or a field's accepted result types change.

## C5-11 · The two validator warnings of D57 and D58 — low

- **Proposed Decision**: the CEL check also reports two warnings (never errors): `cel-zone-ambiguous`
  for each `date(…)` call (D58; a non-literal argument's message says `date()` takes only
  literals), and `cel-duration-over-date` for a `+` or `-` whose one operand is a
  `duration(<string literal>)` call and whose other is an `instant(e)` call, unless `e` on its
  own type-checks as `LocalDateTime` or a timestamp: a `LocalDate`, a `dyn` (a Leg's `from` through
  `trip.legs`) or an `e` that can't be checked out of context (a macro variable) warns (D57;
  `LocalDate - duration` doesn't type-check at all, so `instant()` is the way into fixed-hour
  arithmetic on a date). Widened in review round 1 (SF2, SF3, CR3). Identical warnings in one
  field are reported once, as the CLI dedupes identical findings (CR6, accepted). Warnings are
  reported for any expression that parses, even one that fails the type check (C5-15).
  Refs: `design:D57`, `design:D58`.
- **Rationale (Claude's)**: both decisions are in this chunk; both warnings are cheap once the
  check walks each expression's AST.
- **Cost if wrong**: a missed or extra warning; warnings don't block (trip-validate gate).

## C5-12 · Comparison across types — low

- **Proposed Decision**: `== < <= > >=` are registered for `LocalDate`×`LocalDate` and
  `LocalDateTime`×`LocalDateTime` (wall-clock, zone ignored) and for each of the two against
  `google.protobuf.Timestamp`, both ways round (the local value's `instant()` against the
  timestamp). `LocalDate`×`LocalDateTime` is not registered, so it is a type error. `!=` comes
  from `==` (cel-js). Refs: `design:D58`.
- **Rationale (Claude's)**: DESIGN registers "same-type pairs and against timestamps"; mixing a
  date and a date-time has no single meaning (start of day?), so the checker refuses it.
- **Cost if wrong**: an expression comparing a date with a date-time fails the check.

## C5-13 · The Evaluator seam is a dialect registry with one entry, `cel@1` — low

- **Proposed Decision**: `core` exports `createEvaluator(dialect, host?)` over a registry of
  dialects; only `cel@1` (cel-js 8.0.0 with the table) is registered. A manifest without `expr`
  means `cel@1`. Refs: `design:D67`.
- **Rationale (Claude's)**: DESIGN §20 lists the seam as the flex point for switching library or
  dialect; a registry is the smallest form that does it.
- **Cost if wrong**: none beyond renaming.

## C5-14 · cel-js types an overloaded call with a `dyn` argument by its first overload — medium (found in implementation)

- **Proposed Decision**: keep the typed overloads (`days_before`/`days_after`/`instant` on
  `LocalDate`, then `LocalDateTime`) and document the limit: in cel-js 8.0.0 a call whose argument
  is `dyn` (a `row`, `params` or `role` field, a `legs` element) is checked as returning the
  **first** overload's type (`LocalDate`), so `days_before(row.at, 1) < row.at` with a
  `LocalDateTime` fails at evaluation (`no such overload: LocalDate < dyn<LocalDateTime>`).
  Wrapping the call in `dyn(…)` works. C6, which defines the typed row and Leg records, should
  give time fields their own types where it can, so expressions avoid `dyn` arguments. A pnpm
  patch to cel-js (unify overload return types for `dyn` arguments, as it does for method
  receivers) is the alternative, not taken. Refs: `design:D58`, `design:D67`.
- **Rationale (Claude's)**: the bug is in the library's checker (`Candidates.findFunction`);
  patching a pinned dependency for an input shape no v0 data has yet costs more than the
  workaround. Evidence: the implementer's reproduction (4 cases) and the `cel.test.ts`
  LocalDateTime comparison case, which uses `dyn(…)`.
- **Cost if wrong**: expressions over `dyn` LocalDateTime values need `dyn(…)` until a patch.

## C5-15 · `duration + timestamp` is typed as a duration by cel-js — low (found in implementation)

- **Proposed Decision**: record, don't work around. cel-js 8.0.0 types `duration + timestamp` as
  `google.protobuf.Duration` (the spec says timestamp), so `duration('1h') + instant(trip.start) >
now` gets a false `cel-type` error; `instant(trip.start) + duration('1h')` checks. The D57
  warning (C5-11) is still reported for any expression that parses, even one that fails the type
  check, so the warning isn't lost behind the false error. Refs: `design:D57`, `design:D67`.
- **Rationale (Claude's)**: the operand order is the user's to swap, and the error names the
  operator.
- **Cost if wrong**: an author writing the duration first sees a confusing error.

## C5-16 · The schema declares the shape of the time fields the zone chain reads — medium (review round 1, CR1)

- **Proposed Decision**: a Scheduled Activity's `at` and `end` and the string form of a trip
  Task's `due` must match one of the three time shapes (`date`, `local-datetime`, or an instant
  with `Z` or `±HH:MM`, seconds and a 1-9 digit fraction optional), by a schema `pattern`, so
  `trip validate` reports a malformed value as a data error. The pattern also bounds each field's
  range (month, day 01-31, hour 00-23, minute and second 00-59, offset hour 00-23; review round
  2, CR2-1). `readTime` accepts fractional seconds (kept to the millisecond). The transfer-Event
  search still skips an `at` it can't parse; the one such value the schema can't catch is an
  impossible calendar day (`2026-02-30`, `2026-04-31`), which a later chunk that reads calendar
  entries (C6) should report. An Activity's `at` and a visit's `at` are not yet
  shape-checked (C6 and the visits chunk read them). Refs: `design:D54`, `design:D55`.
- **Rationale (Claude's)**: a timed `at` the zone chain silently dropped moved boundary-day times
  into the departing zone, and the instant form `toISOString()` emits (with milliseconds) was
  one such value. D54 says the schema declares each field's type.
- **Cost if wrong**: a value in another ISO form (a space separator, a basic-format offset) is a
  data error rather than accepted.
