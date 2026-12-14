# Operating Rules: `.ai/operating-rules.md`

Copied from the ai-infra template (`templates/operating-rules.md`) at stage 4 and edited for
travel-app (ai-infra `phases/04-prepare.md` step 7). Every implementer prompt should point at it.
Where this file and BUILD disagree, BUILD wins (`CLAUDE.md`). Between the sources: BUILD, then the
`.gvp/` library on decisions, then GLOSSARY on wording, then DESIGN (`CLAUDE.md`; DESIGN header;
GLOSSARY header).

> **Why this file exists.** Fixing "use a worktree" after a git collision patches one
> symptom; the next unforeseen situation produces the next collision. This file answers
> the _general_ question — **"I need to do this kind of thing; what is the rule here?"** —
> before the situation arises. It is keyed by **situation**, not by topic, because that is
> how an agent meets it.
>
> An agent that finds no rule for its situation **adds one** rather than improvising
> silently. A missing rule is the finding.

**Caught by** names what stops a violation, where the source names one (`F-10`: writing the rule
does not install the rule). "None named" means the rule rests on the agent alone; that is a
candidate for a check.

---

## Working with files and history

**I need to make a change, any size.**
Work in your chunk's own git worktree, `.claude/worktrees/<chunk>` (gitignored), on
`chunk/<n>-<slug>`, never in the shared main checkout. Here and below, `<chunk>` is `<n>-<slug>`,
`<n>` being the chunk's issue number (`.claude/agents/chunk-supervisor.md`; `.ai/plan-v0.1.md`
"Chunk issues", D-19); L1 creates it, at most 3 run at once, and
it is removed on merge (`CLAUDE.md` "Worktrees"; BUILD §3 rules table; §4.1). Path-disjoint is not
state-disjoint: the index is shared mutable state and another agent's `commit` will take your
staged work. A two-repo chunk has a second worktree under `travel-data/.claude/worktrees/` (BUILD
§8 "Two repos").
_Caught by:_ `guard-git` limits a subagent's mutating `git` to worktree paths (`git -C` outside
worktrees is denied from a subagent; BUILD §7.2).

**I need to run git in my worktree.**
Use `git -C <repo>/.claude/worktrees/<chunk> …` or `cd <repo>/.claude/worktrees/<chunk> && git …`
(a single `&&` into a worktree path) (BUILD §7.2 "Allowed shapes"; `CLAUDE.md`). Use the `git` on
`PATH` (the wrapper, which sets authorship and signing); never a git binary by full path (BUILD
§7.1 "Git wrapper"; `CLAUDE.md` "Git").
_Caught by:_ `guard-git` for the shapes. Calling git by full path: none named.

**I need to commit.**
Stage only the paths you authored, `git add -- <explicit paths>`, then `git commit -F <file>`
(`CLAUDE.md` "Git"); `git commit -o <paths> -F <file>` is also allowed (BUILD §7.2). Never
`git add -A`. Check `git status --porcelain` first and stop if anything you did not author is
staged. Messages are conventional commits written to a file; `feat`/`fix` in `packages/core` carry
a GVP `Refs:` trailer (BUILD §7.1 commit-msg; `CLAUDE.md`). Never `--no-verify`/`-n`,
`-c core.hooksPath=`, `-c wrapper.*`, or an env-var prefix such as `LEFTHOOK=0` on a mutating
command (BUILD §7.2 "Denied everywhere").
_Caught by:_ `guard-git` (allowlist of commit forms; the denied forms), which also denies `git add
-A`: it allows `git add` only as `git add -- <explicit file paths>`, with no glob, pathspec magic or
directory (`.claude/hooks/lib/guard-git.mjs`, the `add` case: "git add takes only -- <explicit file
paths>"); lefthook `commit-msg` (commitlint, `scripts/gates/refs-trailer`) and `pre-commit` (BUILD
§7.1). Staging others' files by explicit path: none named.

**I need to push.**
Don't. **Agents push nothing**: chunk branches stay local and are never pushed (BUILD §4.1, §7.2;
`CLAUDE.md`). The one exception is the `spike-runner`'s `spike/*` pushes from a sandbox worktree
(BUILD §7.2 "Main-session paths").
_Caught by:_ `guard-git` (`push origin main` is main-session only; refspecs naming `main` from a
subagent and `+`-forced refspecs are denied).

**I need to merge to `main`.**
Only L0, the main session, merges, one chunk at a time: it rebases the chunk on `main`, merges only
if the rebase is clean, runs `scripts/gates/ci-checks` and the chunk's acceptance command on the
rebased tree, then makes a local `--no-ff` merge with `Chunk:`, `Closes #<n>` and `Refs:` trailers
and pushes `main`: one merge per push, each push waiting for its `ci.yml` run through
`scripts/wait-ci` before the next (BUILD §3 rules table; §3.1 "Red `main`"; §6 "L0's merge
procedure"). A `--no-ff` merge keeps git's `Merge branch '<b>' into <target>` subject
(`CLAUDE.md`), and every trailer (`Chunk:`, `Closes`, `Refs:`, `Co-Authored-By`) goes in one closing
paragraph: git and the gates read only the last paragraph as trailers (#33).
_Caught by:_ `guard-git` (`merge`, `rebase`, `push origin main` main-session only); lefthook
`commit-msg` (`merge-trailers`); lefthook `pre-push` on `main` (`approval-check`, one merge per push, `ci-checks`; BUILD §7.1, §6.1 A35).

**I need to write `.ai/STATE.md`.**
Only L0 writes it (the driver writes only `stop:`, between its L0 runs). A subagent puts what L0
needs in its reply, and an L1 in its report file `.ai/reports/<chunk>.json` (BUILD §3 rules table;
`CLAUDE.md` "State"). STATE.md is gitignored and never committed (BUILD §8 stage 0 step 6).
_Caught by:_ `guard-state.sh` denies STATE.md writes from any subagent (BUILD §7.2).

**I need to write a chunk report.**
L1 writes `.ai/reports/<chunk>.json` against `.ai/schemas/chunk-report.schema.json`, findings per
`review-finding.schema.json` (BUILD §4.3).
_Caught by:_ `report-check.sh` (SubagentStop, `chunk-supervisor` only; blocks at most twice, then
records `report-invalid` for L0; BUILD §4.3, §7.2).

**I need to edit a document another agent may also be editing.**
Edit surgically. **Never rewrite a whole file from a read taken earlier in your run** — the
file may have changed and you will silently destroy the difference. Re-read immediately
before writing.
_Caught by:_ none named.

**I need to delete something.**
Read it first, in full. Say what it was and why it is going. Deleting a mechanism is a
decision; deleting a _check_ is a decision. **In v0** it escalates to the owner only when the check
enforces a stated requirement; any other check change merges once the checks pass ("A gate is
failing" below; BUILD §6 "The v0 approval scope"; `travel-app:H23`). Never run `git clean` (not on
the allowlist; any added later excludes `.ai/`, BUILD §8 stage 0 step 6).
_Caught by:_ `guard-git` for `git clean`. Other deletions: none named.

**I need to move or rename something.**
Grep for references first. If a fact or path appears in N places, either single-source it
or add a check that fails on drift. Silent disagreement between two documents is the most
common defect class in this system.
_Caught by:_ none named.

**I need to write text into `travel-app`.**
`travel-app` is public and generic: no personal identifiers, owner names, accounts, places, trips
or deployment infra. Say "the owner", "the deployment"; owner-specific material goes to
`travel-data` (BUILD §6 genericness gate; `travel-app:R2`; BUILD §8 stage 2 "Genericness"). App
tests use synthetic data only (`travel-app:R16`; DESIGN §21 "Data import").
_Caught by:_ `guard-generic.sh` on Edit/Write (BUILD §7.2); the genericness gate in pre-commit
(staged) and `ci-checks` (BUILD §6, §7.1). Since build:D20 the gate fails only on the
owner's own words (from travel-data's private lists, hashed into `genericness.d/deny.sha256`) and
on hosts, emails, IPs, `~name` forms and home paths not in `identifiers.txt`; ordinary technical
words need no list entry. A generic host the gate rejects goes in `identifiers.txt`.

---

## When something is unclear

**The spec does not determine what I should do.**
Do not guess silently. Record the choice in the chunk report's `hypotheses`, cite the residue
item in `residueCited` if one exists, or write it in the chunk's own residue file
`.ai/residue/<chunk>.md`, and proceed (`.ai/residue/stage3.md` "Standing instruction for
implementers"; BUILD §4.3). If no residue item exists, that is a spec gap — say so. Open items
live in the `.ai/residue/` topic files, listed in `.ai/decisions.md` "Residue" (no `.ai/residue.md`,
BUILD §2 row 3).
_Caught by:_ none named.

**I made a decision the design doesn't record.**
It goes to `.gvp/` plus an entry in `.ai/residue/<chunk>.md`; DESIGN changes only in stage 3,
never in a chunk (BUILD §8, stage 3/4; §2 "Rules"). See `.ai/decisions.md`.
_Caught by:_ `cairn validate --coverage` in `ci-checks` (a decision with no refs; BUILD §6). A
DESIGN edit from a chunk: none named.

**I think an instruction is wrong.**
Say so and stop. Do not route around it, and do not comply with something you believe is
wrong without flagging it. Being overruled with reasons is a fine outcome; a silent
work-around is not.
_Caught by:_ none named.

**A guard denied my command.**
A `[guard:<name>]` denial names the allowed form: retry in that form, never the same denied form
twice, and never work around it (`CLAUDE.md` "Git"; BUILD §3.1 stop conditions).
_Caught by:_ the driver stops on the same guard denial twice in a row (BUILD §3.1).

**I found a defect outside my scope.**
Report it; do not fix it. A fix outside your scope is not reviewed by anyone who understands
that area, and it makes your own change harder to review. Exception: it blocks you — then
fix the minimum, and declare it.
_Caught by:_ none named.

**I do not know whether to ask or proceed.**
Ask if a wrong answer would be discovered late or would force rework of merged work.
Proceed with a recorded assumption if it would be discovered on the next run.
_Caught by:_ none named.

**I think the owner needs to decide something.**
Only two kinds of request go to the owner, each saying which it is: (a) a change to a guiding
element, put as the value trade-off it settles; (b) anything affecting a requirement the owner
stated, including removing or weakening a check that enforces one. Nothing else waits on the owner
(BUILD §3 "Human in the loop"; `travel-app:U15`, `travel-app:H23`). It becomes a GitHub issue with
the owner label (its name is local config, `git config trip.ownerLabel`) carrying the options as
guiding-element patches with a recommendation (BUILD §3). A subagent reports it to L0; only the
main session edits that label (BUILD §7.2).
_Caught by:_ `guard-git` for the label edit. Whether a question qualifies: none named.

---

## Gates and checks

**A gate is failing and I think the gate is wrong.**
Stop. Report it. Never lower a threshold, delete a test, loosen an assertion, add an
ignore, or widen an exclusion to go green — changing a gate is a decision and decisions
escalate (in v0, to the owner only as the end of this paragraph says). If no legal action exists, say so plainly: that is a defect in the gate's
design, not in your work. In v0 a gate change merges without owner approval once the checks pass,
except one that removes or weakens a check enforcing a stated requirement, which goes to the owner
(BUILD §6 "The v0 approval scope"; `travel-app:H23`).
_Caught by:_ none named for gates in general (no path is protected in v0, BUILD §6).

**I need to check my change before handing it on (an L2 worker).**
Run the targeted checks for your change: the affected package's tests, typecheck and lint; if it
touches a page, that page's e2e and visual specs, creating or updating their baselines and
committing them with the change. Never run the full `scripts/gates/ci-checks`, the full
`test:e2e`, or a Stryker run: those are L0's, in its session before the merge (a `core` chunk's
record-only `--mutate` once, not again after a rebase) (BUILD-v55 §4.2, §5.6, §10).
_Caught by:_ none named; L0's full `ci-checks` before the merge catches what the targeted checks
missed (BUILD §6 merge step 2).

**A check cannot run.**
Report `skipped-<reason>` with a distinct exit code. Never a pass, never a fail, never a
silently substituted alternative. A run that asserted nothing is a failure. Tiers count
assertions and report skipped tiers as skipped (BUILD §6 "tests per tier"); a busy emulator exits
75 `device-busy` and the device tier is reported skipped, never passed (`.ai/residue/device-owner.md`
R2).
_Caught by:_ the tests-per-tier gate's non-zero assertion counts (BUILD §6).

**I am adding a check.**
Prove it bites before trusting it: break what it guards, observe the failure, restore,
paste both outputs. One cycle. A check nobody has watched reject something is a claim. Every gate
whose subject exists is watched rejecting a planted fixture at stage 5 (BUILD §2 row 5).
_Caught by:_ none named.

**I am adding a register, budget, exemption, or debt file.**
It ships with the check that reads it, demonstrated rejecting a violating edit. Rules
stated only inside a data file are documentation, not enforcement.
_Caught by:_ none named.

**I am about to touch an approval record or run `scripts/approve`.**
Don't. Only `scripts/approve`, run by the owner, writes `refs/approvals/*` (BUILD §6; §6.1 A12).
_Caught by:_ `guard-git` (every write to `refs/approvals/*`; running `scripts/approve`) and
`guard-protected.sh` (writes under the git dir's `refs/approvals/` and to `packed-refs`) (BUILD
§7.2).

**I changed a guiding `.gvp/` element.**
The chunk waits for the owner's approval record before it merges; Decisions and refs merge freely
(BUILD §6; `build:D7`; `travel-app:U16`).
_Caught by:_ `scripts/gates/approval-check` in pre-push on `main` (enforcing, fails closed); the
`guidance` job in `ci.yml` (advisory, violations-only) (BUILD §6).

---

## Producing artifacts

**I made something and do not know where it goes.**
`inbox/`, dated, with a line saying what produced it and why it had no home. Do not invent
a location. A recurring inbox item means a home is missing — that is the signal. (This project
names no `inbox/` path; see `.ai/prepare/s4-flags-w1.md`. Until one is named, report it to L0.)
_Caught by:_ none named.

**I am writing a report.**
Observations only: what you ran, what it printed, the exit code. Anything about _cause_ is
a hypothesis and goes in the report's `hypotheses` field (BUILD §4.3). Never claim an outcome you
did not observe. Big output goes to files; L3 helpers return ≤ 200 words (BUILD §3).
_Caught by:_ none named.

**I am recording a decision.**
Capture rationale **at the moment of deciding**, verbatim where a human gave it. Rationale
reconstructed later is a justification after the fact. Where none was given, mark it as not given
and ask — an invented rationale is worse than an absent one because it looks authoritative. The
owner's verbatim words stay in the private decision log; a `.gvp/` element holds a pointer to a
fixed revision; Claude's-call rationale is inline (BUILD §8 stage 1 "Genericness of `.gvp/`").
_Caught by:_ the genericness gate keeps owner words out of `.gvp/` (BUILD §8 stage 1). Invented
rationale: none named.

---

## Changing the environment

**I need to install something or change the machine.**
Prefer not to. If required, it is a declared deviation: say what, why, and the command that
proves it is still needed. Log it in this machine's change log (BUILD §5.5 names the file).
Narrowing a config to avoid an install is usually weakening a gate.
_Caught by:_ none named.

**I need something outside `travel-app` and `travel-data` while running headless.**
Headless units get no new external authority: every outside write goes by a named, pre-allowed,
bite-tested route (the sandbox, a secret gist of `.ai/spikes/public/` files, `adb reverse`, the
existing broker user, local mosquitto), and nothing needs the owner or a server change mid-stage
(BUILD §8 stage 2; `build:D6`). The sandbox's `main` is pushed only in an interactive session
(BUILD §7.2).
_Caught by:_ `guard-git` (sandbox `main` push denied with `TRIP_DRIVER=1`; gist forms
main-session only and limited to those files) (BUILD §7.2).

**My work needs the push sender's host, the relay broker, or the deployment's settings.**
Not from a headless unit or a chunk. The push sender's deployment (its server unit, web server,
DNS, VAPID keys, the broker side, the follow timer that moves its pinned sha; `.ai/plan-v0.2.md`
D2-09), the CSP-reaching repository variables
(`RELAY_URL`, `RELAY_TOPIC_ROOT`, `PUSH_SENDER_URL`, `VAPID_PUBLIC_KEY`, owner steps) and the test
places in the deployment's data belong to v0.2's interactive units (BUILD-v55 §9, §3.1 step 2;
§7.2). Test against the real sender in test mode or the local mosquitto with toxiproxy
(`.ai/testing-strategy.md` §5); report anything that needs the host to L0. Host names and paths
stay out of `travel-app` (DEPLOY-v14 lives in `travel-data`).
_Caught by:_ `guard-git` for the variables (BUILD §7.2). Reaching the host itself: `guard-host`
(`.claude/hooks/guard-host.sh`, PreToolUse Bash) denies, with `TRIP_DRIVER=1`, `ssh` with any
destination and `scp`/`rsync` with a remote operand (`host:…`, `user@host:…`), as `[guard:host]`
naming the allowed form: report the need to L0; the interactive unit does it (`.ai/plan-v0.2.md`
C17 item 4; flag S7S-01).

**I am running headless and hit a guard denial.**
Since build:D21 the driver runs L0 with `--permission-mode bypassPermissions`: there are no
permission prompts or allow-list refusals any more, and the guard hooks (`[guard:<name>]`) are the
only denials. A guard denial says the allowed form; use it on the next try rather than trying
variants. A guard denial is an accident prevented, not an attack stopped: if the same one keeps
coming, the instruction or the process is what's wrong, so say so in your report. Habits that
still help: run scripts as `cd <your worktree> && scripts/…`; `git commit -F -` with a heredoc;
spell out literal values rather than `$VAR` or `$(…)` in git commands (the git guard can't evaluate
them). A new dependency is added from your worktree with
`cd <your worktree> && pnpm --filter <package> add <name>@<version>` (or `pnpm add -w …` for the
root); `.npmrc` pins it exact, and the lockfile change lands in your commit.
_Caught by:_ the driver's stop conditions (BUILD §3.1) and its `.ai/driver-denials.md` log.

**I need to open an interactive session while the driver runs.**
Stop the driver first: `scripts/next-unit --stop`, which returns once it has exited (BUILD §3.1;
`CLAUDE.md` "The driver").
_Caught by:_ `scripts/l0-running` (the driver refuses to start, or exits, while another Claude
session is in the checkout); `/next-unit` without `TRIP_DRIVER` only reports while a driver runs
(`scripts/next-unit --check`); the SessionStart hook warns (BUILD §3.1, §7.2).

**I need to start an oversight or usage review.**
Start it with `scripts/review-session "<the review's brief>"`, from any directory: it opens the
interactive session in the main checkout, so the project's hooks (the context ceiling) load, and
prepends a fixed paragraph telling the session to delegate log crunching (JSONL accounting) to a
subagent (`.ai/plan-v0.2.md` C17 item 3). It is for oversight and usage-review sessions only,
never L0: L0 is started by the driver or by the owner (BUILD-v55 §3.1; D2-45).
_Caught by:_ none named.

**I need the emulator.**
Every emulator boot goes through `scripts/avd-run`, which holds the AVD lock; `trip-main` is never
wiped; wipe tests use throwaway AVDs; no agent-driven device carries a person's real account
(`.claude/agents/device-tester.md`; BUILD §5.4, §11 item 10; `travel-app:R17`).
_Caught by:_ the AVD lock `scripts/avd-run` holds (BUILD header, v35; §8 stage 2; device runs are
serialized under it, §10). Real accounts: none named.

**I need a tool that does not exist.**
Check whether the need is general before building it. A tool is a chunk with no natural
stopping point — it needs an explicit acceptance criterion or it becomes its own project. Tools
go up a tier: tier 2 at minimum for the CLI, the bridge, `trip-drive` and the mocks (BUILD §4.2).
_Caught by:_ none named.

---

## Finishing

**I am done.**
Re-run every command in your report against the tree **as committed**, not as it was
mid-run. Evidence that does not re-derive from the committed state is not evidence. The report's
`acceptance.pastedOutput` holds the acceptance command's output (BUILD §4.3).
_Caught by:_ L0 re-runs `ci-checks` and the acceptance command on the rebased, committed tree
before merging (BUILD §3 rules table).

**I deviated from the plan.**
Report it in `deviationsFromPlan`, present even when empty. Quiet divergence is the
failure this prevents. A criterion you satisfied differently is a deviation, not a pass. A chunk
that finds it needs the data side says so there; L0 then moves its label to `repo:both` (BUILD §8
"Two repos").
_Caught by:_ `.ai/schemas/chunk-report.schema.json` requires the field, checked by
`report-check.sh` (BUILD §4.3).

**Something cost far more than expected.**
Say so, with the number. Cost surprises are the earliest signal that a task was routed to the
wrong tier or a property is unbounded. Context budget: every agent hands off past 150k tokens of context, as the
`context-ceiling` hook tells it (build:D19); `chunk-supervisor` has `maxTurns: 120`, workers 60
(BUILD §3.1 "Context budget").
_Caught by:_ `.claude/hooks/context-ceiling.sh` and `maxTurns` in the agent definitions (BUILD §3.1).

---

## Project-specific rules

_Add below. Anything above that does not fit this project should be edited, not silently
ignored — and an agent that needed a rule and found none should add it here._

**I am writing an ICS golden.**
Store it with LF line endings, converted to CRLF only at comparison (BUILD §5.5).
_Caught by:_ the git wrapper's trailing-whitespace pre-commit check, which treats CR as trailing
whitespace (BUILD §5.5, §7.1).

**`main` is red, or STATE.md has a `stop:`.**
Not a worker's job: L0 handles it, and a recorded `stop:` is taken only by an interactive L0
(BUILD §3.1 "Red `main`", stop conditions).
_Caught by:_ `guard-git` (revert, rerun and `reset --keep` forms are main-session only; BUILD §7.2).
