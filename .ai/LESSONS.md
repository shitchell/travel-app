# Lessons: travel-app

Project-local lessons. This file accumulates; its `any-project` entries graduate to the ai-infra
skill's cross-project lessons log, "a lesson learned once is paid for once" (ai-infra
`reference/bootstrap.md` §Maintenance). For this project, graduation is at stage 9 and whenever
ai-infra phase 7 runs: `any-project` lessons, failure-mode instances and verbatim rationale go into
the ai-infra repo's `registry/LESSONS.md`, `registry/FAILURE-MODES.md` and `docs/rationale/`,
following that repo's contribution rules (BUILD §11 item 6; §2 row 9).

## What goes here

- A lesson qualifies only if it **cost something observable**: tokens, runs or wall clock. "An
  entry without a cost, or with an instance but no general form, is noise." Speculation does not
  go here (ai-infra `phases/07-reflect.md` step 3).
- Route by generality: `this-project` lessons stay here; `any-project` lessons are queued here for
  graduation; `this-task` lessons die with their chunk (07-reflect.md step 3; the `generality` field
  of `.ai/schemas/review-finding.schema.json`).
- Chunks queue lessons in their report's `lessonsQueued` (BUILD §4.3); L0 moves them here.
- The scheduled failure-mode review counts new instances here: a weekly count, triggered at about 5
  new instances or a 3+ session (BUILD §4.6).

## Entry shape

From ai-infra `phases/07-reflect.md` step 3 (the fields are its "project/date · what happened,
with numbers · cost · generality · status · where the rule lives"):

```
### L-<number> · <short general form>

- **Project / date**: travel-app · YYYY-MM-DD
- **What happened** (with numbers):
- **Cost**: tokens, runs or wall clock
- **Generality**: this-project | any-project
- **Status**:
- **Where the rule lives**:
```

## Lessons

None recorded yet. DESIGN, BUILD, the spikes and the residue files record no entry as a lesson.
