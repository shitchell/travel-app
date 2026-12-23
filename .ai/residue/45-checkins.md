# Residue: chunk 45-checkins (plan item C25a, Location Service, detection, Visits, check-ins)

The chunk's open choices and the review items it leaves open. The spec is
`.ai/reports/45-checkins-spec.md` in the main checkout (untracked). Each call is **L0's** or an
implementer's (Claude's reasoning, given per row); none changes a guiding element or a requirement
the owner stated.

## C25a-01 · "Don't ask for this place" is a keyed collection (spec S2; `design:D229`)

- **Call (L0):** a new collection `state/checkin` (`state/checkin.json` under the user root,
  `urn:trip:schema:checkin-state`), keyed `{user, activity}` at `/<user>/<activity>`, one field
  `dont_ask` (boolean, lww, `unsetRemovesRecord`). On is a `set` of `true`; "Ask again" in
  Settings is an `unset`.
- **Why:** a list-valued setting is one lww field, so two devices muting different places offline
  would lose one mute; a record per (user, activity) keeps both through the fold.
- **Detection story:** a mute set on one device and a different one set on another, both synced,
  must both show under Settings › Location & check-ins; the fold test "two places muted (as from
  two devices) both stay" pins it.

## C25a-02 · Check-in settings read the user layer only, with no trip layer (spec S3; COR-3)

- **Call (implementer, kept by L0):** detection reads `checkin.*` through a flat `settingsFor`
  (device, then user, then defaults); a trip-level `checkin.*` value is ignored.
- **Why:** a candidate can belong to several trips, or to none (an all-data Activity), so a trip
  layer needs a rule for which trip applies; that rule isn't in the spec, and the user layer covers
  every setting the section exposes. Open: apply the trip layer per candidate trip (§15.5) when a
  trip-level check-in setting is first wanted.

## C25a-03 · Detection and time-match cases the spec left open (R7-03; COR-5)

- **Calls (implementers, kept by L0):** a date-only `at` with no time spans its whole day (§16.2
  says "otherwise 0"; a day-long window matches how a dated item without a time is read
  elsewhere); a window with one end only has 0 duration but still narrows the match; dated items
  ignore `window` and `hours`; `hours` may cross midnight; `hours` wins over `window`; scheduled
  entries with no Activity are never candidates.
- **Why:** each is the reading least likely to prompt at a wrong time; the core tests pin each case.

## C25a-04 · Manual visits (spec S6)

- **Calls (implementers):** Add visit with no time entered uses now when the date is today, else
  local noon on that date. The record page's Check in carries no trip.
- **Why:** noon keeps a past date's visit on that date in every timezone near the device's; the
  record page is reached from All data, which has no trip context.

## C25a-05 · No trip-page list of optional Activities (UX-10)

- **Call (L0):** not built in this chunk; manual check-in is reached only through All data ›
  Activities. Spec S6 builds the trip-page row only "if the page lists them", and it doesn't.
- **Why:** a trip-page Activities widget is a page-layout change outside C25a's scope. Open: add one
  (with Check in carrying the trip) in a later chunk.

## C25a-06 · Not built here (spec S9)

- The first-run page's location step, the permission-dialog device adapter and the device leg
  (C25b).
- Location reminders (C27); the `now` View's `geo` and nearby (C26).
- Device-level writes for `location.enabled` (C23a-08 stays open).
- Background detection (§16.4: not possible on the web).
