# Decisions: a pointer to `.gvp/`

The slot contract names a `decisions/` directory of decision records ("settled questions with
verbatim rationale (or a cairn .gvp/)", ai-infra `reference/bootstrap.md` §"The slots"). **This
project has no `decisions/` directory: its decisions are the cairn GVP library in `.gvp/`.**

Why: the library is already the authority on every decision the design describes (DESIGN header,
v21: "Where this doc and the library disagree, the library wins"; the full order: BUILD, then the
library on decisions, then GLOSSARY on wording, then DESIGN, `CLAUDE.md` and each document's
header), each decision traces to the
guiding elements it serves (`maps_to`), and `cairn validate --coverage` checks that decisions have
code refs, at merge (BUILD §6 gates table; §7.1 check parity). A second record set beside it would
be a parallel copy free to drift (`F-05`; bootstrap.md §"Transcription is a cheap review").

## Which file holds what

| File                        | `meta.name`                      | Holds                                                                                                          | IDs                                                       |
| --------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `.gvp/library/project.yaml` | `travel-app`                     | the guiding elements: goals, exclusions, values, constraints, principles, rules, heuristics, user requirements | `travel-app:G…`, `X…`, `V…`, `C…`, `P…`, `R…`, `H…`, `U…` |
| `.gvp/library/design.yaml`  | `design` (inherits `travel-app`) | product design decisions                                                                                       | `design:D1`–`design:D226`                                 |
| `.gvp/library/build.yaml`   | `build` (inherits `travel-app`)  | build-process decisions                                                                                        | `build:D1`–`build:D21`                                    |

`design.yaml` and `build.yaml` both number from `D1`, so **always write the prefix**:
`design:D7` and `build:D7` are different decisions (BUILD cites them this way, e.g. `build:D7`,
`design:D63`). Bare IDs in DESIGN and BUILD cite the owner's upstream library, not this one (DESIGN
header "Marking"; Appendix D).

Inheriting the owner's personal libraries is **local, uncommitted** config (an ignored
`.gvp/library/00-local*.yaml`), so a fork without them still validates (`.gvp/config.yaml`;
BUILD §8 stage 1 "Genericness of `.gvp/`"). Committed elements never map to inherited ones.

## How to query it

Commands per the cairn skill's `commands-reference.md`; run from the repo root.

- `cairn inspect build:D7 --hops 2`: a decision plus what it maps to, in one call.
- `cairn inspect design:D56 --trace`: its ancestor chain to the guiding elements.
- `cairn inspect --ref <file>::<identifier> --trace`: why a piece of code exists.
- `cairn query --category decision -d build` (or `-d design`): list decisions in one document.
- `cairn query --tag process`: elements by domain tag (tags are defined in `project.yaml` `meta`).
- `cairn export --format compact -d build`: a dense read of one document.
- `cairn validate --coverage`: the merge gate (in `scripts/gates/ci-checks`, BUILD §7.1).

**Refs** (hand-off run 2, Q4). A chunk records what its code implements as a `refs` entry on the
Decision itself, in `.gvp/library/design.yaml` or `build.yaml`: `file`, `identifier` (a symbol,
heading or YAML key) and `role` (`defines`, `implements`, `uses` or `extends`) (cairn skill
`SKILL.md` "Refs"); `cairn inspect --ref <file>::<identifier>` reads one back. cairn's coverage pass
reports "decisions without refs" (W013, cairn `workflow-full.md`), and the merge gate's
`cairn-coverage` flag is on (`.ai/gates-active.json`); `design.yaml` holds no `refs:` today and
`ci-checks` is green, so a Decision with no ref doesn't fail the gate. A chunk adds a ref for each
listed Decision its code implements, as cairn's subagent-driven skill does after each task (BUILD §3
"Skills used").

## Where the rationale is

- **The owner's verbatim words never enter this repo.** An element whose rationale is the owner's
  holds a pointer, `see travel-data docs/design/DECISIONS-v<N>.md §…`, to a **fixed revision** of
  the private decision log, never a paraphrase (BUILD §8 stage 1 "Genericness of `.gvp/`"; tag
  `owner-rationale` in `project.yaml` `meta`).
- **Claude's-call rationale is inline**, written generically, including for decisions agents add
  during chunks (same section; tag `claude-call`).
- Other provenance tags (`option-pick`, `no-rationale`, `upstream`, `external-fact`,
  `derived-from-decisions`) are defined in `project.yaml` `meta.definitions.tags`.

## Adding or changing a decision

- **New decisions go to `.gvp/` plus an entry in the chunk's residue file,
  `.ai/residue/<chunk>.md`** (`<chunk>` is `<n>-<slug>` from the branch `chunk/<n>-<slug>`,
  `.claude/agents/chunk-supervisor.md`), and DESIGN changes only in stage 3. This overrides step 6 ("update
  the design doc") of the cairn subagent-driven-development skill in the L1 template (BUILD §8,
  stage 3/4, the paragraph overriding that step; one residue convention, `.ai/residue/<topic>.md`,
  BUILD §2 row 3).
- **Decisions and their refs are free**: agent outputs, needing no approval (BUILD §6
  protected-guidance row). **Non-Decision elements are protected**: a branch that changes one merges
  only with the owner's approval record at `refs/approvals/<branch>` (BUILD §6, "The v0 approval
  scope"; `build:D7`; `travel-app:U16`), enforced by `scripts/gates/approval-check` in pre-push
  (BUILD §6, §6.1).
- A change to a guiding element goes to the owner as the value trade-off it settles, not the
  architecture behind it (BUILD §3 "Human in the loop", (a); `travel-app:U15`).
- Record rationale at the moment of deciding; where none was given, mark it as still to be given
  and ask (`.ai/operating-rules.md`, "I am recording a decision").
- A decision's later **observed outcome** is part of the record (ai-infra
  `templates/process-log-entry.md`; bootstrap.md §Maintenance). How this project stores an
  observed outcome on a `.gvp/` element is not stated in BUILD: residue `.ai/residue/stage4.md`
  R4-34.

## Residue: the open questions beside the decisions

There is no `.ai/residue.md` (BUILD §2 row 3: "residue lives in `.ai/residue/<topic>.md`, one file
per stage or chunk topic … no `.ai/residue.md`"). The topic files, each entry with a guess and a
detection story:

| File                              | Holds                                                                | IDs                               |
| --------------------------------- | -------------------------------------------------------------------- | --------------------------------- |
| `.ai/residue/stage3.md`           | stage 3's pre-flight residue                                         | `R-01`–`R-12`                     |
| `.ai/residue/stage4.md`           | stage 4's hand-off test, lens review and flags                       | `R4-01`–`R4-35`                   |
| `.ai/residue/stage5.md`           | stage 5's G-PI/4 loop, its queued Decisions, the roster's open items | `G5-1`–`G5-4`, `R5-01`–`R5-05`    |
| `.ai/residue/stage6-preflight.md` | stage 6's second pre-flight (BUILD-v55 §62)                          | `R6-01`–`R6-05`                   |
| `.ai/residue/stage7-preflight.md` | stage 7's re-plan pre-flight, s7-r1 and s7-r2 (BUILD-v55 §65)        | `R7-01`–`R7-14`                   |
| `.ai/residue/stage7-prepare.md`   | stage 7's Prepare (stage 4 re-run) for `.ai/plan-v0.2.md`            | `R7P-01`–`R7P-11` (09, 10 closed) |
| `.ai/residue/gvp-stage1.md`       | what stage 1's consistency loop left in the library                  | unnumbered; by element ID         |
| `.ai/residue/approval-gate.md`    | the approval-gate chunk's accepted costs (BUILD §6.1)                | unnumbered; headed entries        |
| `.ai/residue/device-owner.md`     | the device-owner chunk's open items (BUILD §5.4.1)                   | `R1`–`R4`                         |
| `.ai/residue/<chunk>.md`          | a chunk's own new decisions and guesses (BUILD §8)                   | the chunk's own                   |

The ID sets are separate: cite the file with the ID. Stage 5's go in `.ai/residue/stage5.md` (BUILD
§2 row 5). DESIGN §22 settled two `gvp-stage1.md` items in v22 (`design:D63`; the zone for a
recurring Task with a place) that the file still lists (residue R4-33).
