# Stage 7 prepare: slot transcription flags

Flags found while bringing the `.ai/` slots up to BUILD-v55, DESIGN-v25 and DEPLOY-v14 (travel-data
`6453b84`). Each flag: what is missing or contradictory, anchors, severity, proposed routing.

### S7S-01 · Nothing stops a headless unit reaching the push sender's host — medium

- **What**: BUILD-v55 §9 and residue R7-13 say headless units "don't reach" the sender's host and
  cite §7.2, but §7.2 lists no guard for it. `guard-git` covers git and gh only, and with
  bypassed permissions an `ssh` to the host is not denied (`.claude/hooks/lib/classify.mjs` has no
  ssh rule). The rule rests on the agent alone (build:D6, "no new external authority").
- **Anchors**: BUILD-v55 §9 (sender unit), §7.2; DEPLOY-v14 "Which build it runs"; residue R7-13;
  `.ai/operating-rules.md` "My work needs the push sender's host".
- **Routing**: machinery: a guard denying ssh/scp to hosts other than the sandbox's routes when
  `TRIP_DRIVER=1` or in a subagent, with a bite test; or back to stage 3 to state the rule as
  agent-only.
- **Status:** fixed in plan (C17 item 4: a guard denying `ssh`/`scp`/`rsync` to remote hosts with `TRIP_DRIVER=1`, bite tests in `tests/hooks/`; L0's call, D2-12). `.ai/operating-rules.md` _Caught by_ updated to name it.

### S7S-02 · BUILD header still says "v52" — low

- **What**: BUILD.md's line 1 title reads "build process, v52"; its Status line and §65 are v55.
- **Anchors**: BUILD-v55 line 1, Status line.
- **Routing**: back to stage 3 (a one-word fix in travel-data).
- **Status:** routed (to: stage 3, the one-word title fix).

### S7S-03 · BUILD §4.2's tier-2 row contradicts build:D19 — low

- **What**: §4.2's table still gives tier 2 as "two lenses … fix loop cap 2"; build:D19 (in
  `.ai/routing.md` and `chunk-supervisor.md`) makes routine tier 2 one lens and one fix round. The
  slot follows build:D19 (the library wins on decisions).
- **Anchors**: BUILD-v55 §4.2; `build:D19`; `.ai/routing.md` "Lenses".
- **Routing**: back to stage 3 (point §4.2 at build:D19).
- **Status:** routed (to: stage 3, point §4.2 at build:D19). Slot follow-up: `.ai/gates.md` "tier lenses" row still said "at most two review-first fix rounds" for every tier 2; fixed to one round routine, two high-risk (build:D19).

### S7S-04 · The broker integration suite's chunk has no tier — low

- **What**: BUILD-v55 §4.5 and §9 give the suite's route (sandbox branch, spike-runner) but not its
  tier; C10, the same route, was tier 2. `.ai/routing.md` leaves it to the v0.2 plan.
- **Anchors**: BUILD-v55 §4.5, §9; `.ai/routing.md` work types.
- **Routing**: the v0.2 plan (the parallel worker) names it; fix the routing row once it does.
- **Status:** closed in plan (C21: tier 2 routine, D2-13, L0's call); `.ai/routing.md` row fixed.

### S7S-05 · The mutation remedy chunk has no tier or route — low

- **What**: BUILD-v55 §5.6 (d) allows "one test-writing chunk" when the tag's score is below
  `floor − 1.0`, without its tier, pipeline, or whether it runs inside the pre-tag unit.
- **Anchors**: BUILD-v55 §5.6 mutation row, §2 stage 7 exit.
- **Routing**: residue (stage-7 file) or the v0.2 plan.
- **Status:** closed in plan (P1 step 4: tier 1, an ordinary chunk L0 supervises, P1 restarting at step 1 after its merge; D2-13, L0's call); `.ai/routing.md` row fixed.

### S7S-06 · The pre-sitting check had no gates row — low (fixed in slot)

- **What**: v54 added the pre-sitting check as a precondition of every owner sitting; `.ai/gates.md`
  never got a row. Added under "Release gates", with each field from BUILD-v55 §5.4 and §64; the
  cap ("no owner sitting until met") reads BUILD's "the owner sees only what passed".
- **Anchors**: BUILD-v55 §5.4 "Before any owner sitting", §64; `.ai/gates.md` Release gates.
- **Routing**: fixed in slot; L0 to confirm the cap wording and that `roster-fields` passes.
- **Status:** closed (fixed in slot); the cap wording and `roster-fields` are L0's to confirm at merge.

### S7S-07 · `testing-strategy.md` gave a stale `test:e2e` budget — low (fixed in slot)

- **What**: the suite-budgets paragraph said 333 s (C13); `scripts/test-tier` and `.ai/gates.md`
  have had 256 s since chunk 24. Corrected.
- **Anchors**: `scripts/test-tier`; `.ai/gates.md` "`test:e2e` time".
- **Routing**: fixed in slot.
- **Status:** closed (fixed in slot).

### S7S-08 · `decisions.md` residue table omitted stage 6 and stage 7 files — low (fixed in slot)

- **What**: the table lacked `stage6-preflight.md` (R6-) and `stage7-preflight.md` (R7-); the ID
  ranges were also stale (`design:D213` → `D226`, `build:D8` → `D21`). Corrected.
- **Routing**: fixed in slot.
- **Status:** closed (fixed in slot); the new `stage7-prepare.md` (R7P-) row added to the same table.

### S7S-09 · The token-accounting finding isn't in LESSONS.md — low

- **What**: BUILD-v55 §4.2 and §10 record a measured, costed lesson (59 of 63 subagent cache
  re-writes were implementers waiting > 5 min on `ci-checks`, about 8% of weighted spend), which
  qualifies under LESSONS.md's bar, but no `L-` entry exists. Not transcribed: lessons are L0's to
  move (from `lessonsQueued`), and the slot is not filled from design.
- **Anchors**: BUILD-v55 §4.2, §10; travel-app `.ai/reports/v0.1-token-accounting.md`;
  `.ai/LESSONS.md`.
- **Routing**: L0 (add an `L-1`, `any-project`).
- **Status:** routed (to: L0, an `L-` entry moved from `lessonsQueued`; not a slot or plan item).

### S7S-10 · No route stated for the sender's "test mode" fake — low

- **What**: `.ai/testing-strategy.md` §5 carries BUILD-v2 §5.5's "the real sender in test mode +
  simulated push delivery over CDP + a recording fake subscription endpoint"; BUILD-v55 and
  DESIGN-v25 §14.1 (the sender's endpoints and auth) don't say what "test mode" is or how a test
  supplies the operator credential.
- **Anchors**: BUILD-v2 §5.5; DESIGN-v25 §14.1 "The sender's endpoints", "Sender auth";
  residue R7-08.
- **Routing**: residue (R7-08 covers routes and payloads; extend it), or the chunk's spec gate.
- **Status:** routed (to: residue R7P-03, extending R7-08).

## Count

Status: closed 6 (S7S-01, -04, -05 in plan; -06, -07, -08 in slot) · routed to residue 1 (S7S-10 → R7P-03) · routed to stage 3 2 (S7S-02, -03) · closed by L0 1 (S7S-09: L-1 added to `.ai/LESSONS.md`).
