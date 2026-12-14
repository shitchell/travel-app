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
  graduation; `this-task` lessons die with their chunk (ai-infra `phases/07-reflect.md` step 3:
  "Route by generality").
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

### L-1 · A subagent that waits more than 5 minutes pays to re-write its whole context

- **Project / date**: travel-app · 2026-12-14
- **What happened** (with numbers): the v0.1 build spent 2,445M tokens, 73% of it in subagents. 59 of
  the 63 subagent cache re-writes left after C12 were implementers waiting more than 5 minutes on
  the full `ci-checks` run (subagents get a 5-minute prompt cache; the main session gets 1 hour).
  Moving chunk supervision into L0 (build:D19) already cut C12-C16 by 43% per chunk against C0-C11.
- **Cost**: about 8% of weighted build spend (BUILD-v55 §4.2, §10; `.ai/reports/v0.1-token-accounting.md`
  in the main checkout).
- **Generality**: any-project
- **Status**: fixed (s7 pre-flight decision 24, travel-app dde58ed)
- **Where the rule lives**: L2 workers run targeted checks; the full `ci-checks`, the full e2e budget
  and the record-only mutation run happen once in L0's session before merge
  (`.claude/agents/implementer.md`, `.claude/agents/chunk-supervisor.md`, `.ai/routing.md`).
