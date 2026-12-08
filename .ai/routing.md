# Routing: tiers mapped onto this project's work

A lookup, not a judgement. Transcribed from BUILD §4.2 (v51), the tier column of BUILD §8's v0.1
table, BUILD §2 and §8's stage headings, and ai-infra's `phases/06-build.md` step 1 (BUILD §4.2:
"L1 asks ai-infra's routing question verbatim"). Flags: `.ai/prepare/s4-flags-w2.md`.

## The routing question (ask it verbatim, record the answer as the report's `tierRationale`)

> _"If five competent implementers did this independently, how many materially different
> results would I get — and would I be able to tell which was right?"_

(ai-infra `phases/06-build.md` step 1; BUILD §4.2; `tierRationale` per BUILD §4.3.)

## Tiers and their pipelines (BUILD §4.2)

| Tier | ai-infra name                              | Pipeline                                                                                                                                |
| ---- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | forced (branch factor 1)                   | implement → gates → ready                                                                                                               |
| 1    | bounded (2–3 readings)                     | test-first → implement → one lens → ready                                                                                               |
| 2    | open (many readings)                       | spec gate → test-first → implement → two lenses (severity ceilings) → fix loop (review-first, cap 2) → ready, or escalate (owner label) |
| 3    | novel (nobody knows what right looks like) | spike first; nothing else until it answers                                                                                              |

- **Gates** = `scripts/gates/ci-checks` + the chunk's acceptance command (+ the emulator suite when
  the criterion needs a device), all run in the worktree; **ready** = the report is written and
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

## Work types

| Work type                                                                      | Tier                                                                                            | Examples from the plan (BUILD §8 unless noted)                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spikes (an untested assumption)                                                | 3                                                                                               | stage 2's four spikes (BUILD §2: "6, tier 3"); throwaway scripts only                                                                                                                                                                                                                      |
| Mechanisms with subtle edge cases, specified by properties and mandatory cases | 2 ("tools go up a tier")                                                                        | the approval-gate chunk (BUILD §6.1, §8 stage 0), the device-owner chunk (BUILD §5.4.1)                                                                                                                                                                                                    |
| Additions to existing machinery, with named stubbed cases                      | 1                                                                                               | M1 (`scripts/wait-ci` superseded runs; the `repo:*` label form in `guard-git`)                                                                                                                                                                                                             |
| Other machinery (scripts, hooks, CI skeleton)                                  | 0 or 1                                                                                          | stage 0's remaining work ("tier 0/1", BUILD §8 stage 0 heading); see F-15                                                                                                                                                                                                                  |
| The test seam: CLI, bridge, `trip-drive`                                       | 2 (tool)                                                                                        | C0 (CLI skeleton, bridge stub, `trip-drive` skeleton, world verbs), C8 (CLI completed), C12 (bridge and `trip-drive` completed)                                                                                                                                                            |
| Mocks                                                                          | 2 (tool)                                                                                        | C2 (GitHub contents mock, bounded by its contract test)                                                                                                                                                                                                                                    |
| Core schema and shape chunks                                                   | 2 ("shape everything depends on")                                                               | C1 (schemas, validators, Ajv gates, dialect lint), C3 (loader, mounts, manifest)                                                                                                                                                                                                           |
| Core logic                                                                     | 2                                                                                               | C4 (merge engine), C5 (CEL env and time model), C6 (resolver), C7 (ops, HLC, fold)                                                                                                                                                                                                         |
| App foundations                                                                | 2                                                                                               | C11 (app shell, service worker, IndexedDB, outbox; device part), C13 (widget host, layout-as-data, settings layers, tokens)                                                                                                                                                                |
| App features on the foundations                                                | 1                                                                                               | C14 (Views, QueryList, trip page), C15 (diagnostics, PAT QR pairing)                                                                                                                                                                                                                       |
| Deploy and build output                                                        | 1                                                                                               | C16 (Pages deploy, CSP, manifest, `version.json`, outside-sends check)                                                                                                                                                                                                                     |
| Data-repo chunks (two-repo, `repo:both`)                                       | 2 ("tools go up a tier")                                                                        | C9 (import seam + adapter + pin file and pinned-CLI build): 2, not BUILD §8's 1 (plan deviation D-01; S4-F03 closed by L0: BUILD §4.2 "the CLI … tier 2 at minimum", and C9 adds a CLI command and the pin every later data check runs on); C10 (`trip build`, data-repo CI, race test): 2 |
| Docs and design (DESIGN, BUILD, GLOSSARY)                                      | not routed: design changes only in stage 3, never in a chunk                                    | BUILD §2 "Rules"; BUILD §8, the paragraph overriding the cairn skill's step 6                                                                                                                                                                                                              |
| GVP library work                                                               | not routed by tier: Decisions are free agent outputs; guiding elements go to the owner's review | BUILD §6 "The v0 approval scope"; `build:D7`                                                                                                                                                                                                                                               |

Anything not in this table: ask the routing question, record the answer, and note the missing
work type in the report's `deviationsFromPlan` so this table grows (BUILD §4.3; F-15).
