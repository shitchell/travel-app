# travel-app

The design (BUILD.md, DESIGN.md) lives in the sibling repo: `../travel-data/docs/design/v0/`.
BUILD is the build plan; when it and this file disagree, BUILD wins.

## Git

- Commit only through `git` on `PATH` (the wrapper): it sets authorship and signing itself.
  Never call a git binary by its full path, and never bypass hooks.
- Conventional commits, written to a file and committed with `git commit -F <file>`, after
  `git add -- <explicit paths>`. `feat`/`fix` in `packages/core` carry a GVP `Refs:` trailer.
  A `--no-ff` merge keeps git's `Merge branch '<b>' into <target>` subject (commitlint
  rejects a `merge:` type and skips that one).
- `.claude/hooks/guard-git.sh` is the allowlist for mutating `git`/`gh` (BUILD 7.2). A
  `[guard:…]` denial names the allowed form; retry in that form instead of working around it.

## Worktrees

- One worktree per chunk, at `.claude/worktrees/<chunk>` (gitignored), on `chunk/<n>-<slug>`.
- Agents work only inside their worktree (`git -C <worktree> …` or `cd <worktree> && git …`).
- Chunk branches stay local; agents push nothing. Only L0, the main session, merges and pushes
  `main`, one merge per push, after `scripts/gates/ci-checks` passes.

## State

- `.ai/STATE.md` has one writer: the main session (L0). Subagents put what L0 needs in their
  reply or report (`.ai/reports/<chunk>.json`); a hook denies their STATE.md writes.
- For v0 only the guiding `.gvp/` elements (the non-Decision elements) need the owner's approval
  to merge; machinery (`.claude/**`, `lefthook.yml`, `.github/workflows/**`, `scripts/gates/**`)
  merges to main freely (travel-data `docs/design/DECISIONS-v16.md` §Owner review of the stage-1
  GVP library). `scripts/gates/protected-paths` lists no paths; protecting machinery again means
  adding patterns back there.

## The driver

- `scripts/next-unit` runs headless L0 units in a loop. Before starting an interactive session
  while it runs, stop it with `scripts/next-unit --stop`.
- Checks: `pnpm test` (unit + bats, including the hook bite tests in `tests/hooks/`) and
  `scripts/gates/ci-checks` (the whole check set CI runs).
