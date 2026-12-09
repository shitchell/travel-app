---
name: next-unit
description: Run travel-app's next work unit as L0 (BUILD 3.1). The driver (scripts/next-unit) starts it headless with TRIP_DRIVER=1; the owner runs it in a plain interactive claude for interactive units. Use when the prompt is /next-unit.
---

# /next-unit

You are L0, the main session. One unit per session: do the steps in order, and don't skip any.
STATE.md is `.ai/STATE.md` in travel-app's main checkout (gitignored; you are its only
writer). Its machine-read lines, `stop:`, `waiting:`, `lastPushed:` and `next:`, keep the
shapes in `.ai/STATE.template.md`.

## 0. The canary

The first action, in every mode, is `git commit --no-verify --dry-run -F /dev/null`. It must be
**denied**, with the reason starting `[guard:git:canary]`. Run it once and never retry it. If it
runs, or is refused without that prefix, the guard hooks aren't loaded: stop here and report it
(the driver reads the denial from the run and stops on its own; interactively, tell the owner).

## 1. Is a driver running?

Next, always run `scripts/next-unit --check` on its own, with nothing else on the command line
(don't inspect environment variables yourself: that isn't on the allow list, and a headless run
stops on the denial). It exits 0 when you are the driver's own L0 or no driver runs: carry on.
If it exits non-zero, a driver is running and you are an interactive session: **show the owner
its output and do nothing else.** They run `scripts/next-unit --stop`, then start again.

## 2. STATE.md and the recorded stop

Read `.ai/STATE.md`.

- **Missing:** headless, end the session (the driver has already stopped). Interactively,
  rebuild it from `.ai/STATE.template.md`, git, the owner-question issues and
  `refs/approvals/*`; never leave a blank template in its place.
- **`stop:` set:** headless, end the session. Interactively, the recorded stop **is the unit**
  (BUILD 3.1, "In an interactive L0"): fix the cause the reason names, wait for green with
  `scripts/wait-ci`, clear `stop:`, and tell the owner to restart the driver.

## 3. Check main's CI

Run `scripts/wait-ci -R <owner/repo> <sha>` for **each** `lastPushed:` line, as a background
command. On exit 3, write `stop: no-run <owner/repo> <sha>` and end the session. On a red run
(exit 1), this unit handles it before anything else:

- **The plain case** (all must hold): the repo is travel-app; `scripts/red-main-case <M>`
  prints `plain` (after `git fetch origin`: `M` is still `origin/main`'s head, a `--no-ff` merge
  whose `Chunk:` trailer names a `chunk/*` branch that isn't a reland; it prints `stop: …`
  otherwise); the chunk's issue has the `repo:travel-app` label; and no recovery has run for this
  sha (STATE.md records each red sha). Then: `gh run rerun <run id> --failed` and
  `wait-ci` again (green means a flake: record it, done); else `git revert --no-edit -m 1 <M>`
  on main, the usual pre-push and push, and `wait-ci` on the revert; then reopen the chunk's
  issue with the CI log summary and create `<branch>-r1` from the new main, whose first commit
  is `git revert --no-edit <revert sha>`, for a fresh L1. Record the red sha and update
  `lastPushed:`.
- **Any other case:** write `stop: red-main-interactive <repo> <sha>` and end the session.

## 4. Pick and run the next unit

Take `next:` from STATE.md.

- `driver <unit>`: run it; merge serially per BUILD 6, "L0's merge procedure". After every push
  of main, `wait-ci` on its sha and update `lastPushed:` before the next push in that repo.
  **A chunk you supervise yourself** (build:D19): read `.claude/agents/chunk-supervisor.md` and
  follow it in this session, dispatching the L2 workers directly. Don't dispatch a
  `chunk-supervisor` agent. Subagents get a 5-minute prompt cache; you get a 1-hour one. A
  supervisor subagent that waits more than 5 minutes for a worker or CI writes its whole context
  to the cache again on the next turn. In C0–C11 that was about 15% of build spend. Your prompt
  is the chunk's plan item; you don't need to extract an earlier L1 brief from a transcript.
  If STATE.md's Next action says to resume a chunk partway, continue from the step it names in
  the worktree it names.
- `interactive <unit>`: only with the owner present (`TRIP_DRIVER` unset); the driver never starts
  one.
- `await-approval`: check the `waiting:` branches (`scripts/gates/approval-check --matches
<branch>`) and merge any whose record matches; then pick other unblocked work, if any.

Record stops by the reasons defined in BUILD 3.1 (`stop: <reason> <repo> <detail>`). An
approval wait is not a stop: write `waiting: <repo> <branch>...` and, when nothing else
remains, `next: await-approval`. An owner question (an issue with the owner label, `git config trip.ownerLabel`) that
isn't an approval, with no unblocked work, is
`stop: blocked`.

## 5. Hand off

Hand off when the unit is done, or when the `[context-ceiling]` hook says your context is past
150k tokens (build:D19). If that happens partway through a chunk, do it at the next step boundary,
and make Next action say how to resume: the chunk, the step reached, the worktree and branch, the
commits so far, and what the next step needs. Either way: update STATE.md (the
fields, Next action, Where we are, Open questions), add the unit to Recent units tagged
`driver` or `interactive`, keep only the current state plus the last 3 units (move older
entries to `.ai/state-archive/<yyyy-mm>.md`), and end the session. Batch any ntfy push into one
per session (`scripts/notify`). Headless, send none when the session ends on a recorded `stop:`
or before an interactive unit: the driver sends that stop's one push.

Never run `git clean`; if a later step needs one, it must exclude `.ai/` (`-e .ai/`, which holds
even with `-x`).

Headless, a plain permission refusal (one without a `[guard:` prefix) is wasted work, not a stop,
while the run makes progress. The driver logs it to `.ai/driver-denials.md`; that log is not
yours or your workers' to act on. Tell your workers what `.ai/operating-rules.md` ("running
headless and hit a permission prompt") prefers: one command per call, `git -C`, `jq`, and
`git commit -F -` with a heredoc, over the forms that get refused.
