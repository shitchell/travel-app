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
