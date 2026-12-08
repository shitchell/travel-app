# Stage 4 transcription flags: worker 1

Slots: `.ai/charter.md`, `glossary.md`, `decisions.md`, `residue.md`, `LESSONS.md`,
`guardrails.md`, `operating-rules.md`. Each flag: where, how the source fell short, what was done,
and whether it is material (a design defect stage 3 must fix).

1. **Exported docs are stale.**
   - Where: `glossary.md` header; travel-app `docs/DESIGN.md` and `docs/GLOSSARY.md`.
   - Shortfall (stale): `docs/DESIGN.md` is the DESIGN v21 export, but DESIGN is v23, and
     `docs/GLOSSARY.md` lacks v23's wording ("Current zone", "Quarantined op"). BUILD §8 stage 0
     step 3 says the export is regenerated on each DESIGN revision (`F-05`).
   - Done: `glossary.md` names travel-data `docs/design/v0/GLOSSARY.md` as canonical. Still open:
     regenerating the export with `scripts/export-docs`.
   - material: no (a missed regeneration, not a design defect).

2. **Stage 3 residue range is out of date in BUILD and DESIGN.**
   - Where: `residue.md`, the `stage3.md` row.
   - Shortfall (stale): BUILD's header, BUILD §61 and DESIGN §22 give stage 3's residue as
     `R-01`–`R-06`. `.ai/residue/stage3.md` now holds `R-01`–`R-12`, and says itself that
     `R-07`–`R-12` (round 3) are "not yet cited from DESIGN or BUILD". `R-11` and `R-12` also lack
     the **Anchor** line the other items carry.
   - Done: the index gives `R-01`–`R-12` with that note.
   - material: no (the next BUILD/DESIGN revision should cite them).

3. **`gvp-stage1.md` lists items as open that DESIGN settled.**
   - Where: `residue.md`, the `gvp-stage1.md` row.
   - Shortfall (stale): DESIGN §22 says v22 settled `design:D63` (the calendar fallback) and the
     zone for a recurring Task that has a place (D55/D56/H15). `gvp-stage1.md` still lists both
     (Major: "D63 … Conditional on spike 2"; "Forks: the zone for a recurring task that has a
     place").
   - Done: noted in the index. The residue file itself is not edited.
   - material: no.

4. **Commit form: BUILD and `CLAUDE.md` read differently.**
   - Where: `operating-rules.md`, "I need to commit".
   - Shortfall (inconsistent wording): BUILD §7.2 lists `git commit -o <paths> -m/-F`.
     `CLAUDE.md` says `git add -- <explicit paths>`, then `git commit -F <file>` (no `-o`). The
     guard (`.claude/hooks/lib/guard-git.mjs`) takes `[-o <paths>] -m <msg> | -F <file>`, so both
     pass. BUILD's text reads as if `-o` were required, and the template's rule is
     `git commit -o <paths>`.
   - Done: the rule gives both forms, with citations.
   - material: no.

5. **Several rules have nothing to catch a violation (`F-10`).**
   - Where: `operating-rules.md`, every "_Caught by:_ none named" line.
   - Shortfall (missing): no hook or gate is named for these: `git add -A` or staging files you
     didn't author; rewriting a file from a stale read; calling git by full path (the guard
     matches `git` on `PATH`); a chunk editing DESIGN; whether an owner question qualifies under
     (a)/(b); invented rationale; an agent-driven device signed into a real account.
   - Done: each is marked "none named" rather than given an invented catcher.
   - material: no.

6. **No `inbox/` location.**
   - Where: `operating-rules.md`, "I made something and do not know where it goes".
   - Shortfall (missing): the template sends homeless artifacts to `inbox/`. Neither BUILD nor
     `CLAUDE.md` names an inbox path for this project.
   - Done: kept the template text and added "report it to L0 until one is named". I did not
     invent a path.
   - material: no.

7. **No home for a decision's observed outcome.**
   - Where: `decisions.md`, the last bullet.
   - Shortfall (missing): ai-infra's decision record has an **Observed outcome** field, "the point
     of the log" (`templates/process-log-entry.md`), and `decisions/` entries "gain their observed
     outcome later" (`reference/bootstrap.md` §Maintenance). BUILD doesn't say where an observed
     outcome is recorded for a `.gvp/` Decision.
   - Done: stated as not covered by BUILD; left open.
   - material: no (it doesn't block v0.1's chunks; it decides whether phase 7 can read outcomes).

8. **Words used in more than one sense.**
   - Where: `glossary.md`, "Words used in more than one sense".
   - Shortfall (ambiguous across documents): **Unit** (owned thing vs work unit), **Tier**
     (routing, test, candidate, Setting), **Phase** (DESIGN §21 product phases vs ai-infra phases;
     BUILD uses stages), **Owner** (the person vs a Relation's mount-root owner), **Check** (not a
     product term per GLOSSARY, BUILD's word for gates), **Token**, **Layer**, **Bundle**,
     **Seam**, **Mode**, **Calendar**, **Catalog**.
   - Done: each sense listed with its citation. GLOSSARY is not changed.
   - material: no.

9. **Terms used in DESIGN and BUILD but missing from GLOSSARY.**
   - Where: `glossary.md`, "Places and time" and "Data and sync".
   - Shortfall (missing): **place chain**, **boundary day** and **transfer Event** (DESIGN §5.5;
     BUILD §8 C5), and the **PAT QR payload** (DESIGN §11.4) have no GLOSSARY entry. Per
     GLOSSARY's header, a term goes there first.
   - Done: listed with DESIGN citations as "not in GLOSSARY".
   - material: no.

10. **BUILD's bare GVP IDs are ambiguous.**
    - Where: `charter.md` "Which ID is which"; `decisions.md`.
    - Shortfall (inconsistent citation convention): DESIGN states its convention (bare IDs are the
      upstream library; header "Marking"; Appendix D). BUILD states none and mixes forms: bare
      `P15`, `P18`, `H5`, prefixed `personal:P12`, `ai-common:C5`. Bare `P15` (BUILD §1; §6
      "per `P15`") isn't in DESIGN Appendix D, and in this repo `cairn inspect P15` finds
      `travel-app:P15` "Ownership comes from where data lives", a different element.
    - Done: both slots tell agents that bare IDs are upstream (citing DESIGN) and to always
      prefix project IDs.
    - material: no (a citation-clarity fix for the next BUILD revision).

11. **ai-infra disagrees with itself on where lessons go.**
    - Where: `LESSONS.md`.
    - Shortfall (contradictory, in the skill, not the design):
      - `reference/bootstrap.md`: `any-project` lessons graduate to "the skill's own
        `LESSONS.md`".
      - `phases/07-reflect.md`: `any-project` → `registry/LESSONS.md`, `this-project` →
        `.ai/LESSONS.md`.
      - `reference/review-telemetry.md`: `this-project` → "the project's principles file or
        design doc", `any-project` → "`LESSONS.md` in this skill".
      - BUILD §11 item 6 names the ai-infra repo's `registry/LESSONS.md`.
        I couldn't read the skill's own `LESSONS.md` (permission denied), so the entry shape comes
        from 07-reflect step 3 only.
    - Done: followed BUILD (it wins) and 07-reflect.
    - material: no.

12. **Lesson-shaped findings in BUILD that nobody recorded as lessons.**
    - Where: `LESSONS.md`, "Lessons".
    - Shortfall (missing): BUILD §59 records stage 0–1 findings with observed cost, each found
      only by a live run:
      - an environment API key overriding the account login in `claude -p`, so every L0 run
        failed;
      - cairn missing from CI, which turned the stage-1 merge red (also
        `.ai/residue/approval-gate.md`);
      - the bats suites taking 3171 s serially.
        None is recorded as a lesson. The brief says to carry over only what is recorded as a
        lesson.
    - Done: the list is left empty. Whether these become entries is L0's call.
    - material: no.

13. **No agent or workflow names the slots yet (`F-06`).**
    - Where: all slots, `operating-rules.md` above all.
    - Shortfall (missing): `.claude/agents/chunk-supervisor.md` says the worker prompt is "the
      fixed slot bundle (from `.ai/`, assembled by script once it exists)". No agent definition
      or workflow yet names `.ai/operating-rules.md`, `.ai/glossary.md` or the others.
    - Done: nothing (outside this worker's paths).
    - material: no (stage 4's own wiring task).

14. **GLOSSARY's "Calendar export" predates the opt-in feed.**
    - Where: `glossary.md`, "Calendar export".
    - Shortfall (stale): GLOSSARY says "A subscribed feed updates in place" without v21's
      qualifier that a feed is opt-in and carries only items marked shareable (DESIGN header v21
      "Calendar"; `design:D206`, `design:D139`).
    - Done: the gist doesn't mention feeds.
    - material: no.
