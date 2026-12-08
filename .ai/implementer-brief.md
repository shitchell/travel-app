# Implementer brief

**The project.** A static, offline-first web app with a companion `trip` CLI: one tool for every
trip, on any static host (`travel-app:G1`, `travel-app:U3`, `travel-app:U4`, `travel-app:G12`). App, CLI and
CI share one core (`travel-app:P24`); a deployment's data lives in its own private git repo, never
in this one (`travel-app:G7`).

**Non-negotiable.**

1. **Generic and synthetic.** No deployment-specific values (hosts, names, accounts, personal data)
   in this repo; tests use the synthetic demo dataset only (`travel-app:R2`, `travel-app:R16`). The
   genericness gate and the `guard-generic` hook enforce it (BUILD §6, §7.2).
2. **Prove it through the seam.** Acceptance is an observable assertion through the CLI's `--json`,
   the test bridge, `trip-drive` or the device, never a log line; never lower a threshold, skip or
   delete a test, or add an ignore to get green (`.ai/testing-strategy.md`; BUILD §5, §6).
3. **Stay in your lane.** Work only in your worktree; commit by `git add -- <paths>` and
   `git commit -F <file>`; push nothing; never write `.ai/STATE.md`; DESIGN changes only in stage 3,
   never in a chunk (`CLAUDE.md`; BUILD §2 "Rules", §4.1, §7.2).

**The fixed worker bundle** is exactly this file, `.ai/guardrails.md` and `.ai/testing-strategy.md`,
in that order (ai-infra `phases/04-prepare.md` exit gate names these three paths). **Consult the
rest when the trigger comes up** (under `.ai/` unless noted):

- `operating-rules.md`: when you meet a situation (git, files, a guard denial, a failing gate).
- `glossary.md`: when a word may mean something else here.
- `residue/`: when the plan item names a residue id, or the spec doesn't decide (topic files
  listed in `decisions.md` "Residue").
- `.gvp/` (`decisions.md` says how to query it): when you cite a Decision or add one.
- `../travel-data/docs/design/v0/`: when the plan item cites it. Order: BUILD, then the library on
  decisions, then GLOSSARY on wording, then DESIGN.
- Supervisors: `routing.md` when routing a chunk, `gates.md` for the gate roster, `LESSONS.md` for
  lessons queued.

**On an open question:** don't guess silently. If a residue item covers it, take its guess and
cite the id in the report's `residueCited`; otherwise record your choice in the report's
`hypotheses`. A new decision goes to `.gvp/` plus an entry in `.ai/residue/<chunk>.md`,
`<chunk>` being `<n>-<slug>` (BUILD §8, overriding the cairn skill's step 6; BUILD §4.3; `residue/stage3.md` "Standing
instruction"). Then proceed. Only two kinds of question go to the owner: a change to a guiding
element, or anything affecting a requirement he stated (BUILD §3 "Human in the loop";
`travel-app:U15`); raise them through your supervisor.
