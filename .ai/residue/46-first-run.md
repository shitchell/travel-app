# Residue: chunk 46-first-run (plan item C25b, the first-run page and the device part)

The chunk's open choices and the review items it leaves open. The spec is
`.ai/reports/46-first-run-spec.md` in the main checkout (untracked). Each call is **L0's** or an
implementer's (Claude's reasoning, given per row); none changes a guiding element or a requirement
the owner stated.

## C25b-01 · Settings may omit a default; an `iana-zone` format; `homeTz` in resolve (S1; `design:D164`)

- **Call (L0):** a core change the spec didn't expect: a setting declaration may have no
  `default`, a string setting may declare `format: iana-zone` (checked against the runtime's
  `Intl`), and resolve takes `homeTz` so `zoneFor`'s step 4 works. `calendar.home_tz` is the
  first such setting.
- **Why:** a home zone has no sensible default (the device zone is the fallback at run time, not
  a stored value), and a setting the first-run page fills but nothing reads would be dead weight.
- **Follow-up (review COR-1):** `trip settings reset` validated the missing default as the value
  and refused every reset of such a setting; reset now checks only the key and level for a
  setting with no default.

## C25b-02 · When the first-run page shows (S2)

- **Call (L0):** only right after the pairing screen's `finish` succeeds, while the device kv
  `firstRun` isn't `done`. Bridge pairing never shows it. `first-run` is not in `BUILTIN_PAGES`
  (it is a setup step drawn without the menu, like `#/pair`; widget-host A6 still asserts the
  built-in list is `['diagnostics']`).
- **Why:** §15.7 calls it a short setup after pairing; tying it to the pairing screen keeps every
  bridge-paired spec and the reload path as they were. Everything on the page is repeated in
  Settings, so the page needn't be reachable later.

## C25b-03 · Done writes the home zone only when it adds something (S2; review COR-4)

- **Call (L0):** Done writes `calendar.home_tz` only when the user edited the field, or when no
  level (catalog, trip, user) resolves the setting. An unedited prefill of a resolved value is not
  copied to the user level.
- **Why:** copying a catalog value to the user level would pin it against later catalog changes;
  writing the device zone when nothing is set is the page's purpose.

## C25b-04 · On-screen pairings skip setup; journeys swallow the install prompt (S3, S6)

- **Calls (L0):** specs and `pairOnScreen` that pair on screen outside the first-run tests tap
  "Skip setup"; trip-drive journeys swallow the native `beforeinstallprompt`.
- **Why:** the first-run page follows every on-screen pairing, so each such flow would otherwise
  stop on it; the install button depends on a browser heuristic, so baselines would differ between
  hosts if it could show.

## C25b-05 · The device build reads real geolocation (`TRIP_REAL_GEO=1`) (S7)

- **Call (L0):** `scripts/test-device` builds the test bundle with `TRIP_REAL_GEO=1`, so the app
  reads the emulator's `adb emu geo fix` instead of the test build's fake position.
- **Why:** the `location-checkin` item has to show detection working from the platform's own
  location, which the fake position would bypass.

## C25b-06 · The home zone field has no datalist (S2)

- **Call (implementer, kept by L0):** a plain text input, validated inline; no `list` of zones.
- **Why:** a `list` makes the input a combobox, and the specs and the a11y checks name it a
  textbox; the inline check refuses a zone the runtime doesn't know.

## C25b-07 · The pairing link on one settings section page (review UX-05)

- **Call (implementer, kept by L0):** the "Pair or add live updates" link shows on the
  Notifications & calendar section page as a narrow special case, sharing the index's link code;
  sections can't declare links.
- **Why:** notifications stay on the pairing screen (S2), and this is the section a user looks in
  for them; a general "section declares links" feature has one user so far. Open: make it data
  if a second section needs a link.
- The home time zone's "Empty: this device's zone" sentence is on the Settings row only: the
  first-run field is always prefilled, and Done refuses an empty value.

## C25b-08 · `first-run` runs on trip-main after a reset, not on a throwaway AVD (S7)

- **Call (L0):** the throwaway leg is gone from `scripts/test-device`; `first-run` is the last item
  on trip-main, after uninstalling the test WebAPK and clearing the test origin's site data and
  permissions over CDP.
- **Why:** on the throwaway AVD (no Google account) Play refuses the WebAPK install
  (`Finsky installapi: … not allowed`) and Chrome falls back to a home-screen shortcut, so no
  WebAPK can land there; trip-main has the account. `scripts/avd-throwaway` stays (it predates
  the chunk).
- **Open (implementer's notes):** after the reset the geolocation permission still reads
  `granted` (it didn't block the item); `acceptInstallPrompt` now taps at most one follow-up
  Install or Keep data screen (never Create shortcut), added after a run with no WebAPK, but
  that a second screen was the cause is unconfirmed.

## C25b-09 · Open: Chrome on trip-main updates itself

- Chrome on trip-main moved to 159 on 2026-12-17 (menu `Install and create shortcut`, a new
  sheet before the install dialog, new site-permission button labels), which failed every device
  item at install until the suite learned the new labels (old ones kept). Open: pin Chrome on
  trip-main (turn off Play auto-update in the image), or keep updating the suite's labels.

## C25b-10 · Open: the app keeps the scroll position across a route change

- Found by the `settings-ui-layout` baseline; it predates this chunk. A route change should start
  at the top of the page.

## C25b-11 · Flakes seen

- `mosquitto.cli.test.ts` "stop() kills the broker": failed once under the pre-commit hook's
  load, green on rerun.
- `tests/device/install-pair.bats` "device_sh bites": failed once in a full `bats tests/device/`
  run, green in 3 of 3 reruns.
- `packages/core/src/mqtt-transport.test.ts` "queued ops delivered with CONNACK, before SUBACK
  …": failed once in the full `ci-checks` (`expected [] to deeply equal [ Array(3) ]`), green
  35/35 alone. None chased in this chunk.

## Still open from earlier chunks

- C23a-08 (device-level writes for settings other than the theme selectors).
