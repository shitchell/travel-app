# Routing: tiers mapped onto this project's work

A lookup, not a judgement. Transcribed from BUILD §4.2 (BUILD-v55), the tier column of BUILD §8's v0.1
table, BUILD §2 and §8's stage headings, and ai-infra's `phases/06-build.md` step 1 (BUILD §4.2:
"L1 asks ai-infra's routing question verbatim"). Flags: `.ai/prepare/s4-flags-w2.md`.

## The routing question (ask it verbatim, record the answer as the report's `tierRationale`)

> _"If five competent implementers did this independently, how many materially different
> results would I get — and would I be able to tell which was right?"_

(ai-infra `phases/06-build.md` step 1; BUILD §4.2; `tierRationale` per BUILD §4.3.)

## Tiers and their pipelines (BUILD §4.2)

| Tier | ai-infra name                              | Pipeline                                                                                                                                                                |
| ---- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | forced (branch factor 1)                   | implement → gates → ready                                                                                                                                               |
| 1    | bounded (2–3 readings)                     | test-first → implement → one lens → ready                                                                                                                               |
| 2    | open (many readings)                       | spec gate → test-first → implement → one lens (severity ceilings) → one fix round → ready, or escalate (owner label); high-risk: two lenses, fix loop cap 2 (build:D19) |
| 3    | novel (nobody knows what right looks like) | spike first; nothing else until it answers                                                                                                                              |

- **Gates** = the targeted checks for the change (the affected package's tests, typecheck, lint;
  for a change that touches a page, that page's e2e and visual specs, baselines committed with the
  change) + the chunk's acceptance command (+ the emulator suite when the criterion needs a
  device), all run in the worktree; L2 workers never run the full `scripts/gates/ci-checks`, which
  runs only in L0's session before the merge, with a `core` chunk's record-only Stryker `--mutate`
  run (BUILD-v55 §4.2, §5.6); **ready** = the report is written and
  L0's merge queue can pick the chunk up (BUILD §4.2).
- **Tools go up a tier.** The CLI, the bridge, `trip-drive` and the mocks are tier 2 at minimum
  (BUILD §4.2). Mocks are tools (BUILD §8 C2: "mocks are tools, §4.2").
- Escalate a tier when later items depend on this one's shape, the work is a tool, or a wrong
  answer would surface only after dependent work merged; scoring, ranking or heuristic work is
  tier 3 by default (ai-infra `phases/06-build.md` step 1).
- **Re-route:** an implementer who finds a considered alternative mid-task was not at tier 0; stop
  and re-route rather than deciding quietly (ai-infra `phases/06-build.md` step 1).
- Proportionality stays in MEASURE until a maximal review of a chunk comes back clean
  (BUILD §10).

## Spec gate, lenses and severity ceilings (hand-off run 2, Q1)

- **The spec gate** (tier 2's first step) is the L1's: "a spec gate (stop if the spec doesn't fix
  the behavior)" (`.claude/agents/chunk-supervisor.md`). It checks whether the spec leaves "open
  choices that would **change an observable result**" (ai-infra `reference/validation-spectrum.md`
  "Routing signals"), asked as "could a competent implementer start today, and would the things
  they must guess change an observable result?" (ai-infra `reference/bounding.md` "Change the
  question"). **It passes** when no such choice is left open, or each is covered by a residue id or
  recorded in `hypotheses` (`.ai/implementer-brief.md` "On an open question"); success is stated as
  "`buildable: true` with medium and low findings outstanding" (bounding.md). A choice that changes
  an observable result and has no residue entry stops the chunk and goes to the report.
- **Lenses (build:D19 overrides the tier-2 count):** routine tier 2 runs one lens and one fix
  round, like tier 1; high-risk tier 2 (merge/ops/HLC/fold/watermark/quarantine, credentials,
  CSP or the outside-sends list, deploy, or a `blocker` from the first lens) runs two lenses and a
  fix loop capped at 2 (`.claude/agents/chunk-supervisor.md`). Before D19: tier 1 runs "**one** review lens chosen for the dominant risk"; tier 2 "two
  adversarial lenses" (validation-spectrum.md "The tiers"; ai-infra `phases/06-build.md` step 1).
  Which two at tier 2: residue `.ai/residue/stage4.md` R4-14.
- **Severity ceilings** cap a finding by when it would surface (validation-spectrum.md
  "Detectability beats severity"): no observable consequence is **not a finding**; one that
  surfaces on the next run of an existing check is **at most medium**; one that surfaces only after
  dependent work merged is **high**. A finding against something the acceptance criterion excludes
  is capped at minor or is not a finding (bounding.md "Cap severity outside the bar"). A
  `not-observable` issue can't block and doesn't count (`phases/06-build.md` step 4). Findings use
  `.ai/schemas/review-finding.schema.json`'s severities (`blocker`, `major`, `minor`, `nit`); how
  ai-infra's medium and high map onto those four isn't stated: residue R4-14.

## Work types

| Work type                                                                      | Tier                                                                                             | Examples from the plan (BUILD §8 unless noted)                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spikes (an untested assumption)                                                | 3                                                                                                | stage 2's four spikes (BUILD §2: "6, tier 3"); throwaway scripts only                                                                                                                                                                                                                      |
| Mechanisms with subtle edge cases, specified by properties and mandatory cases | 2 ("tools go up a tier")                                                                         | the approval-gate chunk (BUILD §6.1, §8 stage 0), the device-owner chunk (BUILD §5.4.1)                                                                                                                                                                                                    |
| Additions to existing machinery, with named stubbed cases                      | 1                                                                                                | M1 (`scripts/wait-ci` superseded runs; the `repo:*` label form in `guard-git`)                                                                                                                                                                                                             |
| Other machinery (scripts, hooks, CI skeleton)                                  | 0 or 1                                                                                           | stage 0's remaining work ("tier 0/1", BUILD §8 stage 0 heading); see F-15                                                                                                                                                                                                                  |
| The test seam: CLI, bridge, `trip-drive`                                       | 2 (tool)                                                                                         | C0 (CLI skeleton, bridge stub, `trip-drive` skeleton, world verbs), C8 (CLI completed), C12 (bridge and `trip-drive` completed)                                                                                                                                                            |
| Mocks                                                                          | 2 (tool)                                                                                         | C2 (GitHub contents mock, bounded by its contract test)                                                                                                                                                                                                                                    |
| Core schema and shape chunks                                                   | 2 ("shape everything depends on")                                                                | C1 (schemas, validators, Ajv gates, dialect lint), C3 (loader, mounts, manifest)                                                                                                                                                                                                           |
| Core logic                                                                     | 2                                                                                                | C4 (merge engine), C5 (CEL env and time model), C6 (resolver), C7 (ops, HLC, fold)                                                                                                                                                                                                         |
| App foundations                                                                | 2                                                                                                | C11 (app shell, service worker, IndexedDB, outbox; device part), C13 (widget host, layout-as-data, settings layers, tokens)                                                                                                                                                                |
| App features on the foundations                                                | 1                                                                                                | C14 (Views, QueryList, trip page)                                                                                                                                                                                                                                                          |
| App features that add a CLI command                                            | 2 ("tools go up a tier")                                                                         | C15 (diagnostics, PAT QR pairing, and `trip pair --github`): 2, not BUILD §8's 1 (plan deviation D-21, L0's (Claude's) reasoning on lens finding P2: the rule of D-01, "the CLI … tier 2 at minimum", BUILD §4.2)                                                                          |
| Deploy and build output                                                        | 1                                                                                                | C16 (Pages deploy, CSP, manifest, `version.json`, outside-sends check)                                                                                                                                                                                                                     |
| Data-repo chunks (two-repo, `repo:both`)                                       | 2 ("tools go up a tier")                                                                         | C9 (import seam + adapter + pin file and pinned-CLI build): 2, not BUILD §8's 1 (plan deviation D-01; S4-F03 closed by L0: BUILD §4.2 "the CLI … tier 2 at minimum", and C9 adds a CLI command and the pin every later data check runs on); C10 (`trip build`, data-repo CI, race test): 2 |
| Integration suites on a sandbox branch                                         | 2, routine (C10; v0.2's broker suite, `.ai/plan-v0.2.md` C21, D2-13; flag S7S-04)                | C10's race test; v0.2's broker integration suite, run by an L2 `spike-runner` on its chunk's `spike/<n>-<slug>` sandbox branch, a green run on the final tree being its acceptance (BUILD-v55 §4.5, §9)                                                                                    |
| Test-writing remedy chunk (mutation floor)                                     | 1 (`.ai/plan-v0.2.md` P1a step 4, D2-13; flag S7S-05); a test a real defect fails re-routes to 2 | the one test-writing chunk allowed when the v0.2 tag's full mutation pass is below `floor − 1.0` (BUILD-v55 §5.6 (d))                                                                                                                                                                      |
| Units that are not chunks (driver)                                             | not routed by tier: an L0 unit                                                                   | the pre-tag driver unit (pin bump, emulator suite, full mutation pass), the pre-sitting check (BUILD-v55 §5.4 "Before any owner sitting", §8 stage 6)                                                                                                                                      |
| Interactive units (owner present)                                              | not routed by tier: an interactive L0 unit, the driver stopped                                   | v0.2's push sender deployment (server unit, nginx vhost, DNS, VAPID keys, the test places; the owner runs the CSP-reaching `gh variable set` commands); the phone run's legs: E4 set-up, E4 read, E6 walk, then the tag (BUILD-v55 §3.1 step 2, §9)                                        |
| Docs and design (DESIGN, BUILD, GLOSSARY)                                      | not routed: design changes only in stage 3, never in a chunk                                     | BUILD §2 "Rules"; BUILD §8, the paragraph overriding the cairn skill's step 6                                                                                                                                                                                                              |
| GVP library work                                                               | not routed by tier: Decisions are free agent outputs; guiding elements go to the owner's review  | BUILD §6 "The v0 approval scope"; `build:D7`                                                                                                                                                                                                                                               |

Anything not in this table: ask the routing question, record the answer, and note the missing
work type in the report's `deviationsFromPlan` so this table grows (BUILD §4.3; F-15).
