# Spike 2: time model, CEL and ICS

Stage 2, spike 2 (BUILD-v49 §8, "Stage 2 · Spikes", item 2). It checks DESIGN-v21 §5.5 (the
time model, CEL time functions, recurrence encoding and the `design:D63` fallback), §14.1 (the
calendar-alarm layer) and §14.2 (calendar output and the opt-in feed of shareable items). Tier 3,
with throwaway scripts only. Owner-specific evidence (the test account, the public URL) is in the
private data repo, under `docs/spikes/`.

## Summary

- **CEL and the time model work as DESIGN §5.5 says**, in cel-js 8.0.0, with one spelling fix:
  the timestamp type is `google.protobuf.Timestamp` in signatures, not `timestamp`.
- **The TW → PH boundary rule can't be observed** with Taipei and Manila: both are UTC+08:00 with
  no DST, so either Leg's zone gives the same instants.
- **D63 fires.** Google Calendar on Android (the emulator, app 2026.03.0) **pins a floating series
  to the zone in effect at import** and keeps that instant after the device's zone changes; the
  alarm fired at the old zone's moment.
- **Imported `VALARM`s are discarded**: the calendar's default notifications replace them (30
  minutes before; all-day items the day before at 17:00).
- **Imported `EXDATE` is dropped** (the skipped occurrence still shows), and **a same-UID
  `RECURRENCE-ID` override fails to import** ("old entity must not be present").
- **A `TZID` series imports at the right instants**, but its zone is rewritten to the calendar's;
  its `EXDATE` and override fail the same way, so the failures are the importer's.
- **The subscribed feed wasn't tested**: subscribing by URL on the device needs a browser sign-in
  (section 7). It moves to the phone check (E2).
- **The calendar provider is readable over adb** as the shell user.

## How it ran

- **Host:** node 22, `@marcbachmann/cel-js` 8.0.0, `ical.js` 2.2.1 (parsing and expanding the
  generated files), `@js-temporal/polyfill` 0.5.1 (zone arithmetic). All in a scratch directory.
- **Device:** the persistent test AVD, through `scripts/avd-run` in held mode, headless. Google
  Calendar 2026.03.0, signed in to the test account. Device zone as found: `America/New_York`,
  automatic zone on; restored after each leg. The app's "Use device time zone" was on throughout.
- **Synthetic dataset:** trip `demo`, start `2026-11-06` (date-only), end `2026-11-20`; Leg TW
  (`Asia/Taipei`) 11-06 to 11-09, Leg PH (`Asia/Manila`) 11-09 to 11-20. A date-only Task `pack`
  due `days_before(trip.start, 14)`; a daily 21:00 recurring Task `meds`; a flight as an instant;
  an all-day check-in. Every calendar title starts `S2 `.

## 1. CEL time functions on real 2026-11 dates

**Question.** Do DESIGN §5.5's CEL time functions work in cel-js 8.0.0: `LocalDate` and
`LocalDateTime` types, `date()`, `days_before`/`days_after`, registered comparisons, `instant()`,
`today`, `now` and `env.check`?

**Command.** `node part1.mjs` (throwaway): registers the types, functions and operators, then
evaluates and type-checks expressions on the dataset.

**Evidence.**

```
a1    date('2026-11-06')  =>  2026-11-06[Asia/Taipei]
a2    days_before(trip.start, 14)  =>  2026-10-23[Asia/Taipei]
a3    days_after(trip.start, 3)  =>  2026-11-09[Asia/Taipei]
a4    date('2026-11-06') == trip.start  =>  true
a5    date('2026-11-07') != trip.start  // != never registered  =>  true
a7    instant(trip.start)  =>  2026-11-05T16:00:00.000Z
a11   instant(local_datetime('2026-11-09T06:00'))  =>  2026-11-08T22:00:00.000Z
a12  registering LocalDate != LocalDate separately: THROWS Operator overload already registered: LocalDate != LocalDate: bool
a13   date('2026-11-06') != trip.start  // distinct objects, same day  =>  false
a14   [trip.start, trip.end].exists(d, d == date('2026-11-20'))  =>  true
a15   [trip.start, trip.end].map(d, days_before(d, 14)).all(d, d < today)  =>  true
check days_before(trip.start, 14)  =>  valid=true type=LocalDate
check days_before(trip.start, 14) == now  =>  valid=false type= error=no such overload: LocalDate == google.protobuf.Timestamp
check days_before(trip.start, '14')  =>  valid=false type= error=found no matching overload for 'days_before(LocalDate, string)'
```

Signatures that name the type `timestamp` throw `Unknown type: timestamp`; it must be spelled
`google.protobuf.Timestamp`.

**Unknowns.** None.

**Answer.** Yes. Registering `==` gives a `!=` that uses it; registering `!=` too throws.
Overloads work inside macros. `env.check` rejects mixed `LocalDate`/timestamp comparison.

**For DESIGN-v21.** Confirms §5.5. Wording: "against timestamps" means the type
`google.protobuf.Timestamp` in cel-js signatures (C5's implementer needs this).

## 2. Wall-clock comparison and the TW → PH boundary

**Question.** Is same-type comparison wall-clock, with `instant()` needed across zones, and what
does the TW → PH boundary day change?

**Evidence.**

```
b1    a == b  // a=Taipei b=Manila  =>  true
b2    instant(a) == instant(b)  // Taipei vs Manila  =>  true
b3    a == b  // a=Taipei b=Tokyo  =>  true
b4    instant(a) == instant(b)  // Taipei vs Tokyo  =>  false
b6    x == y && instant(x) == instant(y)  // 11-09 21:00 TW vs PH  =>  true
offset Asia/Taipei on 2026-11-09: +08:00
offset Asia/Manila on 2026-11-09: +08:00
```

**Unknowns.** Whether the boundary rule ("arriving Leg after the transfer Event") picks the right
Leg: not observable here.

**Answer.** Wall-clock equality holds across zones; `instant()` differs only when offsets differ.
Taipei and Manila share +08:00 with no DST, so the boundary rule changes no instant on this trip.

**For DESIGN-v21.** Confirms §5.5. The boundary rule needs a golden with two zones of different
offsets (C5), since the reference trip can't exercise it.

## 3. Calendar-day arithmetic across DST

**Question.** Does `days_before` land on midnight across a DST change, where `duration('336h')`
doesn't?

**Evidence** (`America/New_York`, DST ends 2026-11-01):

```
c1    instant(days_before(date('2026-11-08'), 14))  =>  2026-10-25T04:00:00.000Z
c2    instant(date('2026-11-08')) - duration('336h')  =>  2026-10-25T05:00:00.000Z
c3    instant(days_before(date('2026-11-08'), 14)).getHours('America/New_York')  =>  0n
c4    (instant(date('2026-11-08')) - duration('336h')).getHours('America/New_York')  =>  1n
```

**Answer.** Yes: 00:00 against 01:00.

**For DESIGN-v21.** Confirms §5.5 and the validator warning on `duration('…h')` over `date`
fields.

## 4. A daily floating RRULE across the trip

**Question.** What does a daily 21:00 floating series give across TW → PH, and how does it move
when the device zone changes?

**Evidence** (ical.js expansion; device zone per day):

```
key               zone(itinerary)  utc              | zone(Tokyo from 11-12)  utc
2026-11-08T21:00  Asia/Taipei      2026-11-08T13:00:00Z | Asia/Taipei             2026-11-08T13:00:00Z
2026-11-09T21:00  Asia/Manila      2026-11-09T13:00:00Z | Asia/Manila             2026-11-09T13:00:00Z
2026-11-12T21:00  Asia/Manila      2026-11-12T13:00:00Z | Asia/Tokyo              2026-11-12T12:00:00Z
count 15
```

**Answer.** 15 occurrences, each 21:00 local; under a +09:00 device zone the keys stay 21:00 and
the instants move an hour earlier, as §5.5 intends for the app's own reminders.

**For DESIGN-v21.** Confirms the in-app model. Whether a calendar app does the same: section 6.

## 5. Generated ICS (RFC 5545)

**Question.** Can §5.5/§14.2's mapping be emitted as iCalendar that a parser expands correctly?

**Command.** `node gen-ics.mjs --out import.ics` then `node validate.mjs import.ics` (throwaway;
the generator takes a base date). Output: UTC one-off with `VALARM -PT30M`; all-day `VALUE=DATE`
items with `TRIGGER:PT8H`; the floating series `DTSTART:20261106T210000`,
`RRULE:FREQ=DAILY;UNTIL=20261120T210000`, `EXDATE:20261108T210000`, and an override with the same
UID, `RECURRENCE-ID:20261110T210000`, moved to 20:00 with its own `SUMMARY`, `DTEND` and `VALARM`.
No `VTIMEZONE`.

**Evidence.**

```
UID=demo.meds SEQUENCE=1 start=2026-11-06T21:00:00 (floating) summary="S2 meds" alarms=-PT10M recurring=true
  RRULE=FREQ=DAILY;UNTIL=20261120T210000 EXDATE=2026-11-08T21:00:00 overrides=2026-11-10T21:00:00
  key=2026-11-10T21:00 start=2026-11-10T20:00:00 (floating) end=2026-11-10T20:15:00 summary="S2 meds moved" alarm=-PT10M  <- override
  occurrences=14; EXDATE keys present in expansion: none
UID=demo.checkin SEQUENCE=0 start=2026-11-07 (DATE) summary="S2 hotel check in" alarms=PT8H recurring=false
  all-day; alarm fires at 2026-11-07T08:00:00 (floating local wall clock on the date)
```

**Unknowns.** ical.js is a parser, not a strict validator.

**Answer.** Yes, per the parser. (`BYHOUR=21` is left out: the `DTSTART` time carries it.)

## 6. Import into Google Calendar on the emulator

**Question.** What does Google Calendar do with an imported file's floating series, all-day
items, UTC one-off, `EXDATE`, `RECURRENCE-ID` override and `VALARM`s, and does a floating series
follow a device zone change (D63)?

**Commands.** `adb push` the file to `/sdcard/Download`, media scan, then
`am start -a android.intent.action.VIEW -t text/calendar -d <the file's MediaStore content URI>`
with read permission granted; the app's preview, "Add all" (it went to the account's own
calendar). Then `adb shell content query` on the calendar provider's `events`,
`instances/when/<begin>/<end>`, `reminders` and `calendar_alerts` tables, `dumpsys alarm`, and
`dumpsys notification --noredact`. A second file, shifted to today, had occurrences 20 to 30
minutes ahead for live alarms. Zone change:
`settings put global auto_time_zone 0; cmd alarm set-timezone America/Los_Angeles` (−05:00 →
−08:00).

**Evidence.** Import (logcat):

```
W ICalEventListController: Error importing calendar
W ICalEventListController: java.util.concurrent.ExecutionException: java.lang.IllegalStateException: old entity must not be present. id=<sync id of the imported series>
```

The other four components imported; the app showed no error. Provider rows:

```
title=S2 meds  dtstart=1794016800000 (2026-11-06 21:00 EST) duration=P900S eventTimezone=America/New_York
       rrule=FREQ=DAILY;UNTIL=20261121T020000Z;WKST=MO exdate=NULL allDay=0 hasAlarm=1 sync_data1=demo.meds
title=S2 flight TW to PH dtstart=1794189600000 (= 20261109T020000Z) eventTimezone=America/New_York allDay=0
title=S2 hotel check in dtstart=1794009600000 eventTimezone=UTC allDay=1 availability=0
```

Instances: `S2 meds` x15, 11-06 to 11-20, all 21:00, including 11-08 (the `EXDATE`) and 11-10 at
21:00 (no override). Reminders:

```
meds    (file -PT10M)  minutes=30
flight  (file -PT30M)  minutes=30
checkin (file PT8H)    minutes=420    calendar_alerts alarmTime = 17:00 the day before
```

Live alarms fired at those defaults (`dumpsys notification`: `channel=REMINDERS ...
android.title=S2 live flight TW to PH`, 30 minutes before). After the zone change to Los Angeles:

```
events   S2 live meds dtstart=1796516580000 eventTimezone=America/New_York   (unchanged)
instances S2 live meds startMinute=983 (16:23 local; the floating value was 19:23)
          S2 meds      startMinute=1080 (18:00 local; the floating value was 21:00)
notification: android.title=S2 live meds when=1796514780022 (= 15:53 PST = 18:53 EST)
```

The app showed "S2 meds, 6:00 PM – 6:15 PM". The alarm fired at the New York instant, three
hours before a floating 19:23 PST occurrence's alarm would have.

**Unknowns.** Whether the pin uses the device's zone or the calendar's zone at import (both were
`America/New_York`). The `TZID` form: section 7.

**Answer.**

- Import works and keeps the `UID` (in `sync_data1`).
- **Floating time does not follow a zone change**: the series is pinned at import and keeps that
  instant, alarm included. This is the D63 case.
- `VALUE=DATE` items land on the right day; `TRANSP:TRANSPARENT` is not kept.
- The UTC one-off keeps its instant.
- `EXDATE` is dropped; a same-UID `RECURRENCE-ID` override fails to import.
- `VALARM`s are replaced by the calendar's default notifications.

**For DESIGN-v21.**

- **D63: its fallback applies.** Exported routines carry no calendar alarm (in-app layer and the
  sealed queue only); the calendar-app limit is labelled in the export settings; recurring
  Scheduled Activities are written with a `TZID` from the place chain.
- **§14.1's calendar-alarm layer** is not exact on this calendar: the alarm is the user's default,
  not the item's. The layer table's "exact on calendars that honor `VALARM`" stands, but Google
  Calendar's import is not one; the sealed queue is the only exact closed-app path there.
- **§5.5's skip and override encoding doesn't survive this import**: a skipped occurrence still
  shows (and rings, at the default), and a moved occurrence stays at the series time. Stage 3
  decides whether a one-shot export writes overridden or skipped series differently (for example,
  each override as its own UID, or the series split), against §5.5's one-UID rule.
- The all-day alarm (`calendar.allday_alarm_time`) has no effect on import.

## 7. The opt-in feed of shareable items, and the `TZID` form

**Question.** (a) Does a subscribed feed of shareable items (synthetic: a UTC one-off, an all-day
item, a floating daily series and a `TZID` daily series, each series with an `EXDATE` and a
same-UID override) keep its alarms, skips, overrides and floating time? (b) Does the `TZID` form
that D63's fallback uses for recurring Scheduled Activities import correctly?

**Commands.** The feed was published at a secret gist's raw URL (owner-specific; in the data
repo). (a) `am start -a android.intent.action.VIEW -d <the feed URL with the webcal scheme>`;
then Chrome on the device to Google Calendar's two subscribe-by-URL pages. (b) The same feed with
its UIDs and titles renamed, imported as in section 6:

```
BEGIN:VTIMEZONE / TZID:Asia/Manila / TZOFFSETFROM:+0800 / TZOFFSETTO:+0800
DTSTART;TZID=Asia/Manila:20261208T090000
RRULE:FREQ=DAILY;UNTIL=20261214T010000Z
EXDATE;TZID=Asia/Manila:20261210T090000
RECURRENCE-ID;TZID=Asia/Manila:20261212T090000   (override: DTSTART;TZID=Asia/Manila:20261212T110000)
```

**Evidence.** (a) The intent: `Error: Activity not started, unable to resolve Intent` (nothing on
the device handles the webcal scheme). Chrome redirected both pages to Google Calendar's product
page, which offers only "Sign in": Chrome holds no Google session on the device. Signing in is
outside what a headless unit may do, so no subscription was made. (b)

```
S2 tour (renamed) dtstart=1796691600000 (2026-12-08 01:00Z = 09:00 in Manila) eventTimezone=America/New_York
                  rrule=FREQ=DAILY;UNTIL=20261214T010000Z exdate=NULL
instances: 7, 09:00 in Manila on 12-08 to 12-14, including 12-10 (the EXDATE); 12-12 stays at 09:00
logcat: Rolling back transaction ... old entity must not be present. id=<sync id of the tour series>
reminders: 30 (file -PT15M)
```

**Unknowns.**

- **Everything about the subscribed feed** on Google Calendar: whether it keeps `VALARM`s, honors
  `EXDATE` and `RECURRENCE-ID`, and how it stores floating time. It needs a calendar subscribed
  by URL, which on this device needs a browser sign-in. It moves to the interactive phone check
  (E2), where the subscription is made in the owner's own app and account.
- Whether a `TZID` series rewritten to the calendar's zone keeps its place-zone instants across a
  DST change in the calendar's zone (untested; neither Manila nor this range has one).

**Answer.** (a) Not answered on the emulator (no sign-in). (b) The instants are right, but the
stored zone is rewritten to the calendar's zone; `EXDATE;TZID` is dropped and the `TZID`
override fails exactly like the floating one. **The skip and override failures are the
importer's, not the floating form's.**

**For DESIGN-v21.**

- D63's `TZID` fallback for recurring Scheduled Activities gives the right instants on import,
  so it stands, with the DST unknown above.
- §5.5's `EXDATE` and same-UID `RECURRENCE-ID` don't survive Google Calendar's import in any time
  form (section 6's stage-3 decision covers both).
- §14.2's opt-in feed: unchanged until E2 reports.

## 8. The calendar provider over adb

**Question.** Is the calendar provider readable over adb?

**Evidence.** `adb shell content query` on the calendar provider's `calendars`, `events`,
`reminders`, `instances/when/<begin>/<end>` and `calendar_alerts` tables returns rows as the shell
user, with no permission error (rows above). Before the Calendar app first ran, the sync adapter
was `Syncable -1 Enabled false` and the provider held no calendars; app-side imports reach the
provider only after a sync.

**Answer.** Yes. `dumpsys alarm` (the app's `CHECK_NOTIFICATIONS` alarm) and
`dumpsys notification --noredact` are usable evidence too.

**For DESIGN-v21.** Device journeys can assert calendar results through the provider.
