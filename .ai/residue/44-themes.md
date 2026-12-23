# Residue: chunk 44-themes (plan item C24, themes)

The chunk's open choices and the review items it leaves open. The spec is
`.ai/reports/44-themes-spec.md` in the main checkout (untracked). Each call is **L0's** or an
implementer's (Claude's reasoning, given per row); none changes a guiding element or a requirement
the owner stated. It closes C23a-08 for the three theme selectors only (they write the device
level); C23a-08 stays open for every other setting.

## C24-01 · The scheme list is static (spec S1)

- **Call:** `ui.theme.scheme` is an enum (`base`, `aqua`) with `enum_labels`; a catalog or user
  scheme profile does not appear in the picker.
- **Why:** a static enum keeps the setting's validation independent of the loaded profiles; listing
  extra scheme profiles needs a dynamic choice source the settings core doesn't have yet (see
  C24-08).

## C24-02 · The boot cache (spec S3)

- **Call:** after each apply the app writes `localStorage` `trip.theme.v1`
  (`{v: 1, mode, light, dark}`, both modes of the current scheme and density, registered vars and
  values that passed the refusal only), and sets `data-mode` and `color-scheme` on `<html>`.
- **Why:** the boot script has to run synchronously before first paint, which IndexedDB can't;
  `data-mode` keeps `tokens.css`'s media query from fighting a mode picked against the OS.

## C24-03 · Theme picks are device-level (spec S5)

- **Call:** the three `ui.theme.*` selectors write this device's theme record; "Make this my
  default" writes the user level and clears the device pick; "Use my default" clears it. The
  per-setting Reset clears the device pick first; a second press clears the synced value. Export
  writes the selectors in effect.
- **Why:** DESIGN §15.8: theme settings are per device; one Reset per level keeps the press
  predictable.

## C24-04 · Contrast warnings toggle lives in the device record (spec S6)

- **Call:** `theme.contrastWarnings` in the device theme record, not a registered setting.
- **Why:** §15.9 places it with the device-only token edits.

## C24-05 · One extended boot script (spec S7)

- **Call:** the existing inline boot script gained the theme part, first in the script, so the
  page still carries one inline script and one `sha256`. It does nothing on a `#/safe` route
  (review SC-1).
- **Why:** a second script would add a second CSP allowance for nothing; safe mode must not
  inherit a damaged theme.

## C24-06 · The variant matrix (spec S10)

- **Call:** `first-run` is the representative journey (its checkpoints reach list rows, the trip
  page's rows and the settings page) and runs five extra variants: Aqua light, Aqua dark, compact
  light, big light, big dark. Compact dark is left out (compact changes sizes only).
- **Why:** where a big hit target or clipped text shows first, at a fraction of a full matrix's
  baselines.

## C24-07 · Implementer calls

- Under `auto`, the built-in default colours are left to `tokens.css`'s media query.
- Theme import always shows its plan and applies on "Apply theme" (review UX-03; the first build
  confirmed only when something was refused).
- settings-transfer's round-trip test uses `ui.rating_steppers`, since theme picks are now
  device-level.
- Editor groups follow the registry order: the colour groups, then Fonts, then Sizing (review
  UX-07 moved `theme.space.page` into Sizing).
- Safe mode resolves the theme from built-in profiles with no device overrides, and the theme
  page is read-only there, with theme export/import hidden, since an export would write overrides
  the page isn't showing (reviews SC-1, SC-R2-2, SC-R2-3).
- Theme writes in a tab are queued read-modify-writes of the device record; a failed save shows an
  alert (reviews SC-2, SC-R2-1).

## C24-08 · Open: not built (spec S11)

- "Save as new scheme" (DESIGN §15.8): not in the plan's deliverable.
- `prefers-contrast: more` variants: no shipped scheme provides one.
- The scheme picker listing catalog/user scheme profiles (C24-01).
- A live preview pane: the whole app re-themes live, so the Advanced page is its own preview.
- Device-level writes for non-theme settings (C23a-08 stays open).
- Trip-level selectors resolve if the stack carries them; feeding the trip level is not this
  chunk's.

## C24-09 · Open: the failed-save paths have no test

- The alert shown when a theme save fails (review SC-2), and a failed write not blocking the
  queued ones after it (SC-R2-1), are not exercised by any test: none makes the device store's
  write fail. Later: a fault-injecting kv in the app tests.
