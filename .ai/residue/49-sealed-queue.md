# Residue: chunk 49-sealed-queue (plan item C28, the content-free digest and the sealed queue; `core` half)

The chunk's open choices and guesses. Each call is L0's spec call or the implementer's (Claude's
reasoning, given per row); none changes a guiding element or a requirement the owner stated.
Residue R7-07 and R7P-04 ask for the first two as Decisions.

## C28-01 · Reminder layer settings (residue R7-07; `design:D244`)

- **Call:** `defaults/settings/reminders.json`: `reminders.layers.digest`, `reminders.layers.sealed`
  (booleans, default false), `reminders.layers.slot_minutes` (number, min 0, default 0),
  `reminders.digest_times` (default `["08:00"]`); levels built-in, user, device. Dotted keys, as
  `calendar.*`.
- **Why:** the push layers belong to one device's subscription; 08:00 is the date-only alarm's
  default, so one morning digest covers the day.
- **Cost if wrong:** one data-file edit per default or level.

## C28-02 · The horizon is 14 days (residue R7P-04; `design:D245`)

- **Call:** `SEALED_HORIZON_MS` = 14 days, for the queue and the digest instants.
- **Why:** two weeks of an unopened app; far under the 1000-item queue cap with padding.
- **Cost if wrong:** one constant.

## C28-03 · Dummy padding (`design:D246`)

- **Call:** pad to the next multiple of 16 (minimum 16); dummy `deliverAt` uniform over
  whole-minute (or whole-slot) instants in `(now + horizon, now + 2·horizon]`; a sync keeps a
  dummy (id and time) while its time is still in that range and on the grid, and re-draws it
  otherwise (review round 1, PS2: re-drawing all at every sync made each paint a burst of calls);
  dummy ids are an HMAC of a random nonce (a real id's shape); the queue is ordered by
  opaque id; randomness defaults to `crypto.getRandomValues`.
- **Why:** hides the count from a store reader who doesn't know the horizon; grid-aligned times
  don't stand out against real items.
- **Cost if wrong:** the dummy loop in `sealed-queue.ts`.

## C28-04 · Opaque occurrence id (`design:D247`)

- **Call:** base64url(HMAC-SHA-256(device secret, `DueReminder.id`)), first 22 characters.
- **Cost if wrong:** one function; a change re-keys the queue (one replace).

## C28-05 · Sealed plaintext and fixed padding (`design:D248`)

- **Call:** `{kind:'sealed', id, title, body?, at, zone}` and `{kind:'dummy'}`; `SEALED_PAD_TO` =
  1024 bytes; title then body trimmed at code points to fit. Title is the Task text (an
  override's text for an occurrence), body the trip name. A slot-rounded `deliverAt` at or before
  now is kept (the sender sends it at once; L0), unless the last synced queue already holds that
  id at that time: then it is neither put again nor deleted (the sender has sent it or is
  retrying), so it can't fire twice (review rounds 1-2, C5, R2-C5a). A whole-queue replace puts
  it again: a rare second firing within one slot, rather than a reminder never sent.
- **Guess:** a `DueReminder.id` so long that even an empty title doesn't fit (over ~950 bytes)
  is encoded unpadded-to-size rather than dropped; its ciphertext is then longer than the rest.
  Ids that long aren't expected from real trip and Task ids.

## C28-06 · `toICS({sealedQueue})` (`design:D249`)

- **Call:** under `sealedQueue: true`, a time-only Task (no `remind_near`) has no `VALARM`,
  whatever its date; Activities and time-and-location Tasks keep theirs.

## C28-07 · Digest instants across DST (L0's call)

- A local digest time in a spring-forward gap is skipped that day; one in a fall-back overlap is
  its first (earlier) instant.

## C28-R1 · Dummies are distinguishable by a sender that knows the rule (spec call 3; stage 3)

- A dummy's `deliverAt` lies past put time + horizon, and a dummy is re-drawn (deleted, a fresh
  one put) once its time leaves that range while real items stay put until they're sent, so a sender that
  knows the horizon, or watches successive syncs, can tell dummies from real items. Padding hides
  the count only from a store reader without that knowledge (DESIGN 14.1 already says dummies
  "pad what the sender stores, not what it sends"). For stage 3.

## C28-08 · The digest's "today" (`design:D250`)

- A digest push lists the due reminders whose reminder time falls on the device zone's current
  date, titled by the Task's resolved text (`reminderLabel`), not an occurrence override's text.

## C28-09 · A settings snapshot for the service worker (`design:D251`)

- The page writes kv `reminderSettings` (resolved reminder settings and `calendar.home_tz`); the
  worker reads it and skips its sync with none. Periodic Background Sync tag `reminders-refresh`.

## C28-R3 · The sender can infer the device's UTC offset (privacy lens PS1; stage 3)

- The digest schedule is posted as UTC instants of local round times (`08:00` in Paris is 07:00Z,
  06:00Z after the EU spring change), and real items' exact `deliverAt` cluster on local round
  times the same way; a re-post or a whole-queue replace also marks when the zone changed. So
  DESIGN's "the sender learns no zone" (DESIGN 821, 1123, 1135; `design:D132`, `design:D207`
  summaries) holds for the zone's name only: offset and DST rule leak, as part of the delivery
  timing DESIGN 821 already names. Inherent to a sender-timed digest; slot rounding narrows it
  for queue items only. For stage 3: correct the claim, or decide a mitigation.

## C28-R4 · Notification polish (UX lens UX-06, UX-07; later)

- The digest lists Task titles without their trip, so same-titled Tasks on two trips look alike;
  its empty form is titled just "Today".
- Tapping a sealed reminder or the digest focuses or opens the app's home, not the Task or today's
  list (the spec asks for no deep link).

## C28-10 · Leaving the sender clean (review round 1: C1, PS3; L0's call)

- **Call:** a sealed sync (page or worker) runs under the Web Lock `trip-sealed-sync`, unlocked
  where a browser has no locks. On a subscription change the old sub's queue is emptied first (best
  effort). Turning notifications off empties the queue and posts an empty digest before
  unsubscribing (`beforeDisable`, 10 s limit, best effort): C22b-23 left a sender call on disable
  to this chunk, and a switched-off device's opaque ids and times would otherwise stay stored for
  up to 28 days.
- A failed sync restores the settled record only when nothing landed and every failure was a
  refusal (`refused`, `unauthorized`); an unreachable or bad-reply call may have landed, so the
  record stays `unsettled` and the next sync replaces the queue.

## C28-11 · No theme-matrix checkpoint for the push-only settings (plan acceptance; later)

- The plan's acceptance adds the chunk's screens to C24's theme matrix. The new toggles show only
  with a push block in the join code and notifications on, and no journey step form reaches that
  state (pairing with push, the permission grant, "Turn on"), so the a11y/visual gates still sample
  19 journeys and 94 checkpoints. The settings page with the toggles shown has its axe check in
  `tests/e2e/sealed-queue.spec.ts`; it has no visual sample in any theme.
- **Next:** a journey step that pairs with a push block and turns notifications on, then a
  checkpoint on Settings › Notifications & calendar with the toggles shown.
- **Why later (L0):** a new journey step form is its own small feature; the fix loop was used up,
  and the page's a11y is checked already.

## C28-12 · sealed-doze's restore can't read the switch back within 15 s (device run 3)

- Run 3 passed 18/18, but its restore step reported `the switch reading off: not within 15000 ms
  (last: false)` after the un-force had put light and deep Doze back to ACTIVE; `cleanup.json` was
  clean. The restore's wait (or what it reads) needs a look before the item runs in a longer suite.

## C28-R2 · `calendar.task_alarm_minutes`: DESIGN says 60, the defaults say 15 (stage 3)

- DESIGN §15.5's Reminders/calendar row gives `calendar.task_alarm_minutes` a default of 60, and
  since v25 it is also the in-app layer's and the sealed queue's lead time for a timed Task (§14.1).
  `defaults/settings/calendar.json` (C27) ships 15, which this chunk's queue uses. One side is wrong;
  stage 3 settles which (one data-file edit, or one DESIGN cell).
