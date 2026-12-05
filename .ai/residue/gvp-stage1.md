# GVP library: residue after stage 1

The stage-1 library passed three consistency reviews (the reverse-direction GVP workflow): 50
findings, then 38, then 39, with 5, 4 and 2 blocking. The count stopped falling, so the loop
stopped there by design (bounded loops: what remains is named, not chased). The final verdict was
"coherent with residue". The two remaining blocking findings went to the owner as value questions
in the stage-1 review: place reminders while the app is closed (which decides whether D204 "no
native app" holds), and whether outside lookups are opt-in (which decides D183, D185, D186, D90 and
D87). Everything below is open, for a later GVP-maintenance unit. Each line names the finding and
what would close it.

## Major

- **build:D1 (no pull requests)** names no revisit trigger, though C17 requires one for anything
  resting on "one contributor today". Close: add the trigger.
- **D67 / D197** read as if the CLI and CI used a different expression engine from the browser,
  against P24 and D68. Close: reword so one engine runs everywhere and the other library is only a
  test oracle, or drop it.
- **D63** drops calendar alarms for every consumer because of one calendar app, the test it used
  to reject its own alternative, and it doesn't map H16. Conditional on spike 2. Close: decide after
  spike 2 reports, mapping H16.
- **D112** (live relay) rests on intent the library doesn't record. Close: record the reason, or
  mark the live channel optional.
- **D188** builds a stats export with no caller, against P4. Close: declare it as a type only until
  a caller exists.
- **D182** makes the shared catalog read-only in the browser for a reason that doesn't hold in v0
  (D203, C17), and it differs from D210's direct-edit path. Close: align browser and direct edits.
- **R12** is a decision presented as guidance and would outrank G13 when D208 is revisited. Close:
  make it a decision on D105, provisional on G13 and D208, and amend P31.
- **H14** turns D67's rejection list into a gate for every dependency. Close: keep the CSP,
  advisory and size checks; replace "a fallback behind a seam" with "implements an open spec".
- **U4, R24, R25** stop work but have no closing check. Close: add a check to each.
- **Forks with no settling guidance:** the zone for a recurring task that has a place (D55 vs D56,
  H15); settings that are both op-only and directly editable (D210 vs D156, R5); browser vs
  direct catalog editing (D182 vs D210, P38); seams with no caller (D190, D188, D6, D160 vs D191,
  D202; "minimum seams" undefined); placement as a lens (D5 vs D202, P45 vs P10).

## Guidance derived from decisions

- R12 and H14: see above. H5 and H6 stand alone; keep them.
- G14 (test branch) states a mechanism as a goal; restate it as the outcome.

## Minor

Ten weak mappings, three guidance elements nothing maps to, and six elements possibly in the wrong
category, listed in the review (kept locally with the owner's private notes, since it quotes him).
