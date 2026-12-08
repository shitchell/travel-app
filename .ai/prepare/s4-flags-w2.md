# Stage 4 transcription flags, worker 2

Files: `.ai/testing-strategy.md`, `.ai/gates.md`, `.ai/routing.md`, `.ai/implementer-brief.md`.
Sources: BUILD v51, BUILD-v2 (for the "as in v2" sections), DESIGN v23, the `.gvp/` library,
`.ai/residue/stage3.md`, `.ai/spikes/`, `scripts/`, `.claude/agents/`. `material: yes` means a
design defect for stage 3.

- **F-01** · where: `testing-strategy.md` §1 "Machinery seam", §2 machinery row · shortfall
  (missing): BUILD §5 has no face or tier for the bats suites that test machinery (stubbed `gh`,
  `adb`, `emulator`, `claude`; throwaway repos with a bare `origin`), though stage 0 and M1 are
  tested only that way · did: transcribed the seam from BUILD §5.4.1, §6.1 "Test seam", §7.1, §8
  stage 0 steps 4–6, and labelled it as not part of §5 · material: no.

- **F-02** · where: `testing-strategy.md` §2 · shortfall (missing owner): BUILD §5.6 names
  `pnpm test:device` and `pnpm test:mutate`, but neither exists in `package.json`, and the e2e
  runner isn't wired (`scripts/test-tier e2e` exits 1 once `tests/e2e/` has files). No chunk in
  BUILD §8's table owns creating `test:device` (and how it calls `scripts/avd-run`: which AVD, its
  wait deadline against D5's idle timeout), installing the mutation tool and `test:mutate`, or
  wiring the Playwright e2e runner (C0 is the likely owner, but not named). G-PI/3: "nothing an
  item needs is owned by no item" · did: listed the commands as BUILD names them and marked them
  not yet wired · material: no (the stage-4 v0.1 plan can assign owners; BUILD §8's table should
  then follow).

- **F-03** · where: `testing-strategy.md` §2 · shortfall (missing): no command for running a single
  test file or case is named anywhere · did: left it unnamed rather than invent one · material: no.

- **F-04** · where: `testing-strategy.md` §5, §2 golden row · shortfall (contradictory/missing):
  DESIGN §21 phase 1 "Tests" lists "a fake `Source` and `Transport`" and "golden tests for
  `resolve --explain` and fold"; BUILD §5.5 lists neither fake, and BUILD §5.6's golden tier covers
  `resolve --explain`, ICS, CSP and manifest, with fold covered by properties only · did: added the
  two fakes citing DESIGN; kept BUILD's golden list · material: no.

- **F-05** · where: `testing-strategy.md` §6 · shortfall (stale): the not-tested list is BUILD-v2
  §5.6's, which covers public lookup services by "recorded fixtures, plus one live smoke test at
  release"; v0.1 has no outside lookups (DESIGN-v21: opt-in, phase 2+) and no stage-6 step runs a
  smoke test · did: carried it with a note · material: no.

- **F-06** · where: all of `testing-strategy.md` that cites BUILD-v2 · shortfall (stale risk):
  BUILD v51 §5.1, §5.2, §5.5 and §5.6 say "as in v2", so the bridge's method list, the fakes table,
  the proof wording and the not-tested list come from a revision 49 versions old (its integration
  command `pnpm test:int`, nightly runs and "every PR" are already superseded). A second home for
  facts nobody updates · did: carried v2 only where v51 doesn't restate it, cited each as BUILD-v2 ·
  material: no (recommend BUILD §5 point at this file, or restate the carried items).

- **F-07** · where: `routing.md`; `.claude/agents/chunk-supervisor.md` · shortfall
  (contradictory): BUILD §4.2 says L1 asks ai-infra's routing question verbatim (BUILD-v2 §4.2
  quoted it), but the chunk-supervisor agent asks "How uncertain is this chunk, and what would being
  wrong cost?". BUILD v51 itself no longer quotes the question · did: `routing.md` quotes ai-infra
  `phases/06-build.md` step 1 verbatim · material: no (a machinery fix in the agent file).

- **F-08** · where: `testing-strategy.md` §1 face D · shortfall (stale): BUILD §5.4 still says the
  calendar provider's read access from `adb shell` "is unverified until spike 2; fallback: a tiny
  helper app"; spike 2 found it readable (`.ai/spikes/2-time-cel-ics.md` §8) · did: stated the spike
  result and cited both · material: no.

- **F-09** · where: `gates.md` deferred table · shortfall (contradictory, minor):
  `.ai/gates-active.json` describes `trip-validate` as on "when the trip CLI ships `trip validate`
  (its CLI chunk), run on the demo data", and `ci-checks` wires `pnpm exec trip validate` with no
  target; BUILD §6 says trigger C1, exit 0 on the demo and fixtures · did: transcribed BUILD ·
  material: no (stage 5 aligns the flag text and command).

- **F-10** · where: `testing-strategy.md` §2 device row · shortfall (missing): a chunk's device part
  (C11) runs at merge step 2, and the device tier is "skipped, never passed" when no device is up or
  `device-busy`; BUILD doesn't say whether a skipped device part blocks the merge or lets it through
  to the pre-tag suite. G-PI/1 needs the bar per tier · did: left the chunk-level bar open; stated
  the tag-level bar · material: yes.

- **F-11** · where: `implementer-brief.md` · shortfall (missing at transcription time): the brief
  names `charter.md`, `glossary.md`, `guardrails.md`, `operating-rules.md` and `LESSONS.md`, none of
  which exists in the worktree yet (other stage-4 workers' slots) · did: named them per the slot
  contract (F-06 unnamed steps) · material: no (the L1 checks they exist before commit).

- **F-12** · where: `gates.md` deferred table · shortfall (missing): BUILD v51 §6's deferred table
  gives only gate, trigger and bite fixture, no four-field bound. BUILD-v2 §6 gave fields for Ajv,
  bundle, a11y, mutation and `trip validate`; v51 overrides two of them (mutation now blocks the tag,
  not "warn, escalate after two nights"; the `repeat` check replaces "unbounded recurrences") · did:
  carried v2's fields marked "not restated in v51", used v51 where it differs, flagged the rest for
  stage 5 · material: no (stage 5 fills the bounds, BUILD §2).

- **F-13** · where: `gates.md` "Activation" · shortfall (missing, expected): `.ai/gates-active.json`
  has entries only for `trip-validate` and `cairn-coverage`; `ci-checks` refuses a gated name with
  no entry, so each deferred gate needs both its `GATED` line and its entry · did: noted it for
  stage 5's `stage/5-gates` branch · material: no.

- **F-14** · where: `routing.md` data-repo row · shortfall (contradictory): BUILD §4.2 says "tools go
  up a tier. The CLI … tier 2 at minimum", and routing signals escalate work that later items depend
  on; C9 adds `trip import <adapter>` to the CLI and creates `trip-app.sha` and the pinned-CLI build
  every later travel-data check depends on, yet BUILD §8 lists C9 at tier 1 · did: kept tier 1 as
  the table says, flagged · material: yes.

- **F-15** · where: `routing.md` machinery rows and "Anything not in this table" · shortfall
  (missing): BUILD gives no rule for routing machinery; the examples (approval-gate and device-owner
  chunks at tier 2 because "tools go up a tier", M1 at tier 1, the rest of stage 0 at "tier 0/1")
  leave unstated when a script counts as a tool. No tier is stated for a reland's fix (BUILD §3.1),
  the chunk that raises a mutation score (BUILD §5.6), or the GVP-maintenance unit
  (`.ai/residue/gvp-stage1.md`) · did: split machinery rows by the examples and cited them; told
  agents to ask the question and report the missing type · material: no.

## Count

15 flags; material: F-10, F-14.
