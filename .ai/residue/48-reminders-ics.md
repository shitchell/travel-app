# Residue: chunk 48-reminders-ics (plan item C27, reminders and ICS export; half A, `core`)

The chunk's open choices and guesses. Each call is an implementer's (Claude's reasoning, given per
row); none changes a guiding element or a requirement the owner stated. Residue R7-01 asks for the
first as a Decision.

## C27-01 · The location half is `remind_near` (residue R7-01; `design:D234`)

- **Call (implementer):** a Task's `remind_near` is a one-key object: `{location}`, `{activity}`
  or `{geo: {lat, lon, radius_m}}` (`schema/trips.json` `remindNear`). `where` never gates a
  reminder. A Location's or Activity's radius is its own `geo.radius_m`, else
  `checkin.max_accuracy_m`, as check-in detection reads it.
- **Why:** a name apart from `where` keeps the two from being conflated; one radius rule for
  check-ins and reminders.
- **Cost if wrong:** a rename after data uses it is a schema migration across a deployment's data
  and the fixtures.

## C27-02 · Reminder and calendar settings (`design:D235`)

- **Call (implementer):** `calendar.task_alarm_minutes` default 15; `calendar.add_on_items`
  (default true) is DESIGN §14.2's "Add to calendar on every item"; every new `calendar.*` setting
  is settable at built-in, catalog, user, trip and device, except `calendar.home_tz` (built-in,
  catalog, user). `calendar.mode` declares only `export` until phase 3 (s7-r2).
- **Cost if wrong:** one data-file edit per default or level.

## C27-03 · Time-and-location states; `dueReminders` is stateless (`design:D236`)

- **Call (implementer):** `missed` when the reminder time fell while the app was closed
  (`(lastOpenMs, nowMs]`), `fire` when it came due while open and the user is inside the target,
  `passed` when it came due while open and the user was elsewhere. Location-only reminders are
  never missed.
- **Open:** `dueReminders` keeps no record: it returns every unticked occurrence with its state
  each call. The app half must hold the set of occurrence ids it has already decided (fired,
  shown as missed, dismissed) and must persist it across restarts. **Cost if wrong:** without
  that store the app re-fires or re-lists the same occurrence on every check; the guess is that
  the store belongs in the app, next to its notification layer.
- **Open:** "open throughout" is the default when the app passes no `lastOpenMs`; an app that
  forgets to pass it never reports a missed reminder.

## C27-04 · ICS choices DESIGN §14.2 leaves open (`design:D237`)

- **Call (implementer):** a Task `VEVENT` (and an Activity with no `end`) gets
  `DTEND = DTSTART + calendar.todo_window_minutes`; Activity and Scheduled UIDs are their entity
  ids; an expanded occurrence's `VTODO` has `DTSTART` and `DUE`; `SEQUENCE` is the caller's
  (default 0); `DTSTAMP` is `nowMs`; a date-only Activity's alarm rings at
  `calendar.allday_alarm_time`; a recurring Scheduled Activity is one `TZID` series built with
  `occurrences()`.
- **Open:** `SEQUENCE` from the caller means a re-export of an edited item updates in a calendar
  app only if the caller bumps it; the app half has no source for it yet. **Cost if wrong:** some
  calendar apps ignore a changed item re-imported with the same `SEQUENCE`.

## C27-05 · A recurring Scheduled Activity's golden (covered in review round 1)

- **Was:** no golden covered a recurring Scheduled Activity; `scheduledSeries` was taken as right
  because the Task series path it reuses is pinned. Review round 1 (F5) found two Activity-only
  bugs it hid: with no location it took the first Leg's zone, and each occurrence ignored the
  entry's `end`.
- **Now covered:** `goldens/ics/scheduled-series.ics` (a weekly entry with no location on a trip
  whose second Leg covers its date, and an `end` 90 minutes after `at`), parsed by both parsers
  and checked by our RFC rules like the rest (`design:D237`).

## C27-06 · `VTIMEZONE` comes from the platform's `Intl` zone data (residue C5-01)

- **Guess:** each `VTIMEZONE` is derived from `Intl.DateTimeFormat` offsets over the years used,
  not from a vendored tzdb table as DESIGN §5.5 names for ICS output.
- **Cost if wrong:** the exported bytes depend on the platform's ICU data; a stale or trimmed zone
  set gives a wrong or missing `VTIMEZONE`, and the goldens could differ between Node versions.
  **Detection:** the golden test failing on a CI image with different tz data. Fix: a vendored
  table behind `vtimezone`.

## C27-07 · node-ical mis-reads floating times; the golden test allows for it

- **Guess:** node-ical rewrites a floating `UNTIL` as UTC (the wall clock's digits, or that wall
  clock read in the zone it anchored the floating `DTSTART` to), so the golden test's second
  parser accepts either reading as agreeing with ical.js (`nodeUntil` in `ics.golden.test.ts`).
- **Cost if wrong:** the allowance could hide a real floating-time bug that ical.js also misses.
  The allowance covers node-ical only; the ical.js reading has no such relaxation.

## C27-08 · The in-app check's cadence and the closed gap (`design:D238`; half B)

- **Call (implementer):** a check on open, on each location fix, within 2 s of a clock change (a
  1 s tick) and every 30 s; a gap over 120 s between checks is closed; no record or a backwards
  clock is no record.
- **Cost if wrong:** a throttled background tab whose timers stop for over 120 s while the user
  still has the page visible would mark a time-and-location reminder missed instead of passed.

## C27-09 · The layer's record, the banner and the raised section (`design:D239`; half B)

- **Call (implementer):** notified ids are recorded only once shown; missed ones lead the banner,
  are never notified, and stay until dismissed; dismissal clears the banner, not Stuff To Do's
  `reminders` section; the location half reads the Location Service's fix, not the override.
- **Open:** granting notifications later raises every still-`fire` time-only reminder at once
  (they were never recorded). **Cost if wrong:** a burst of old notifications on the first grant.

## C27-10 · The export record, SEQUENCE and the re-export prompt (`design:D240`; half B)

- **Call (implementer):** per-trip record in kv (dates, SEQUENCE); first export records at 0; a
  plain export keeps both; Re-export bumps SEQUENCE and takes the new dates; "dates changed"
  compares `start`/`end` only; share sheet with a file, else a download.
- **Cost if wrong:** a plain export while the prompt shows writes the new dates under the old
  SEQUENCE, which some calendar apps ignore; the prompt stays until Re-export.

## C27-11 · A one-off Task's instant due keys in a fixed zone (`design:D241`; review round 1 F2)

- **Call (implementer):** an instant due's occurrence key is its wall time in the Task's place's
  zone (the §5.5 place chain, closed by UTC rather than the device), else in UTC; a date or local
  date-time due keeps its own wall clock (§5.2). The device's zone never enters an id.
- **Cost if wrong:** a key read in a zone the user didn't expect only changes the id's text, not
  when it fires; an id recorded under the old device-zone key fires once more after the upgrade.

## C27-R1 · Review round 1 (app): unchecked on no record, passed is final, item exports (`design:D242`, `design:D240`)

- **Call (review ruling, implemented):** no check record or a backwards clock counts as closed
  since forever, so a passed time-and-location reminder time is missed; `passed` is recorded and
  final; only a whole-trip export arms "Trip dates changed"; an event's record page carries its own
  Add to calendar (kind `scheduled` or `activity`), exported with the first trip by id that holds it.
- **Why:** DESIGN §14.1 "fires at its reminder time if the check, run then, places the user there"
  and "shows it as missed at the next open"; §14.2 "any Scheduled Activity, Event or Task".
- **Cost if wrong:** `lastOpenFor`, the passed set, `planExport`'s `item` mode; unit-pinned.

## C27-R2 · Review round 2 (app): a reminder that fired is decided (`design:D243`)

- **Call (review ruling, implemented):** the record keeps the ids seen as `fire` at a check
  (`fired`, notified or not); a fired id never turns missed (a backwards clock) or passed (the
  user left the target), and stays in the banner and Stuff To Do until dismissed or ticked. Only
  ids that never fired are recorded as passed.
- **Why:** DESIGN §14.1 marks missed only a reminder time that passed unchecked; `design:D239`
  makes dismissing what clears the banner.
- **Cost if wrong:** the fired set and the check loop in `reminder-layer.ts`; unit-pinned.
