# STATE: travel-app

<!--
The template for .ai/STATE.md (BUILD 3.1, stage 0 step 6). Only stage 0 or an interactive
rebuild copies it to .ai/STATE.md; the driver stops on a missing STATE.md and never makes one.

.ai/STATE.md, .ai/state-archive/ and .ai/driver-stop are gitignored, live only in travel-app's
main checkout, and are never committed. The live STATE.md has no backup: a lost one is rebuilt
by an interactive L0 from git, the issues and refs/approvals/*. No step runs `git clean`; any
added later must exclude .ai/ with `-e .ai/` (which holds even with -x).

Writers: L0 only (the main session; a hook denies subagents). The driver writes only `stop:`,
and only between its own L0 runs.

Machine-read lines (scripts/next-unit, .claude/hooks/session-start.sh) start at column 0 and
are read from their first occurrence. Keep them exactly in this shape:

  stop: <reason> <repo> <detail>    empty when there is no stop
  waiting: <repo> <branch>...       one line per repo with approval waits; empty when none
  lastPushed: <owner>/<repo> <sha>  one line per repo: the sha L0 last pushed to its main
  next: <tag> <unit>                tag: driver | interactive | await-approval (no unit)

Stop reasons (each defined once, in BUILD 3.1): red-main-interactive, no-run, red-e2e,
gate-defect, blocked. A recorded stop: is always the next unit, taken only by an interactive
L0, which handles its cause and clears the field.

Cap: the current state plus the last 3 units. When a fourth unit is added, move the oldest
entry, as is, to .ai/state-archive/<yyyy-mm>.md (append).
-->

## Driver fields

stop:
waiting:
lastPushed: <owner>/travel-app <sha>
lastPushed: <owner>/travel-data <sha>

## Next action

next: driver <unit>

<!-- What the next unit is and how to start it: its issue, branch, worktree, and anything a
cold session needs. `await-approval` when nothing but approval waits remains (BUILD 6). -->

## Where we are

<!-- Stage, milestone, the chunks in flight (branch, worktree, status) and what they wait on. -->

## Open questions

<!-- Owner questions (issues with the owner label, `git config trip.ownerLabel`) by number, each with what it blocks. -->

## Recent units

<!-- The current unit plus the last 3, newest first, each tagged driver or interactive:
- [driver] <unit>: <outcome> (<date>, <sha or issue>)
-->
