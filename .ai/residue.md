# Residue: an index

The slot contract names one `residue.md` ("known-open spec questions, with detection stories",
ai-infra `reference/bootstrap.md` §"The slots"). **This project keeps residue as topic files,
`.ai/residue/<topic>.md`, one per stage or chunk topic, with no single residue file**: this file
is only the index (BUILD §2 row 3, v50: "residue lives in `.ai/residue/<topic>.md` … no
`.ai/residue.md`"; one convention, BUILD §60, closing SC-21).

| File                           | What it holds                                                                                                                                                             | IDs                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `.ai/residue/approval-gate.md` | what the stage-0 approval-gate chunk shipped with knowingly: fail-closed cases and accepted costs of the advisory layer (BUILD §6.1 legal moves; BUILD §8 stage 0 step 9) | unnumbered; 5 headed entries                                                   |
| `.ai/residue/device-owner.md`  | the stage-0 device-owner chunk's open items, each failing safe (BUILD §5.4.1 legal moves; BUILD §8 stage 0 step 9)                                                        | `R1`–`R4` (R1 resolved; R3 refuted for `trip-main` as it now boots)            |
| `.ai/residue/gvp-stage1.md`    | what stage 1's bounded consistency loop left open in the GVP library, for a later GVP-maintenance unit (BUILD §8 stage 1 "As run")                                        | unnumbered; by element ID                                                      |
| `.ai/residue/stage3.md`        | what stage 3's pre-flight rounds left open going into implementation, each with the implementer's guess and detection story (BUILD §2 row 3; DESIGN §22)                  | `R-01`–`R-12` (`R-07`–`R-12` from round 3, not yet cited from DESIGN or BUILD) |
| `.ai/residue/stage4.md`        | what stage 4's hand-off test (run 1) found the sources silent on, each with the implementer's guess and detection story (BUILD §2 row 4; BUILD §4.4 `handoff-test`)       | `R4-01`–`R4-13`                                                                |

DESIGN §22 records two of `gvp-stage1.md`'s items as settled in v22 (the calendar fallback,
`design:D63`; the zone for a recurring Task that has a place, D55/D56/H15); that file still lists
them as open.

The device-owner file's `R1`–`R4`, stage 3's `R-01`–`R-12` and stage 4's `R4-01`–`R4-13` are
separate ID sets; cite the file with the ID.

## Adding residue

- **New residue goes in a topic file**, `.ai/residue/<topic>.md`: a chunk's in
  `.ai/residue/<chunk>.md` (BUILD §8, stage 3/4: new decisions go to `.gvp/` plus an entry
  there), stage 4's in `.ai/residue/stage4.md` and stage 5's in `.ai/residue/stage5.md` (BUILD §2
  rows 4–5). Then add a row above.
- When you hit an existing item: don't guess silently. Record the choice in the chunk report's
  `hypotheses`, with the item ID in `residueCited`, or in the chunk's own residue file, and proceed
  (`.ai/residue/stage3.md` "Standing instruction for implementers"; BUILD §4.3 report shape).
- Each entry carries a detection story (BUILD §2 row 3: "residue with detection stories").
