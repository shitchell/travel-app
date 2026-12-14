# Stage 7 (v0.2) bootstrap lens review: raw findings (L0 collates into s7-lens-review.md)

Base: chunk/s7-prepare at the r2 commit. Lenses: reviewer-lens, read-only. Dispositions pending.

## Proportionality (PR)

```text
PR-01 major plan:687 restart rule restarts owner legs (E4 night, walk) for any fix; restart a leg only when the fix touches its code paths; re-pair separate trigger.
PR-02 major plan:359 C22 too big for one session; split C22a sender, C22b CLI+app client, C22c install-and-pair + device part.
PR-03 major plan:697 P1 one unit with 9 steps; split s7-pretag-gates (0-5), s7-explorer (6), s7-presitting (7-8), each with a report.
PR-04 major plan:462 U1 tests the follow timer only on a no-op; make it redeploy once (scratch pin) and watch the sha route change.
PR-05 major plan:437 deploy key scope unchecked; acceptance: gh api keys shows read_only true, one key; key file mode/owner on host; record in DEPLOY.
PR-06 major plan:275 C19 crypto: add distinct IVs over N encryptions, wrong key fails, tampered tag fails.
PR-07 minor plan:386 C22 cross-credential refusal per route.
PR-08 minor plan:473 C23 and C25 too big; split C23 (settings UI / profile-qualifier-validate core), C25 (detection+visits / first-run page + avd-throwaway leg).
PR-09 minor plan:720 tests-only/.ai-only merge restarts all of P1; re-run only steps 1,2,7, carry 3,5,6.
PR-10 minor plan:688 restart rule: say travel-app main.
PR-11 minor plan:529 C24 budget commit costs second ci-checks; commit with the last fix before L0's measuring run, or pre-push alone.
PR-12 minor plan:337 C21 "after any sequence" unbounded; each fault alone, every pair, N seeded random sequences.
PR-13 nit plan:706 P1 step 2 poll bound: timer period x2 + deploy time.
```

## Self-consistency (SC)

```text
SC-01 major plan:995 D2-35 still says P7 dispatches pages at the tag + R7P-10 open; C17 item 5 (line ~218) "the tag P7 dispatched". Align with D2-40.
SC-02 major plan:970 D2-10, R7-12 placement row (~918), S7P-03 status still put the test Task in the P2 prep unit; point to D2-39; add P2 session's Task commit (branch, green run) to P2 Acceptance (~785).
SC-03 major plan:248 testing-strategy.md:29 names `trip occurrences <trip> <task> --json` (v0.2 face A); no chunk owns it; add to C18 deliverable+acceptance.
SC-04 minor decisions.md:100 residue range R7P-01..03 -> R7P-01..10 (09, 10 closed).
SC-05 minor plan:688 restart rule: travel-app main (also D2-33). (= PR-10)
SC-06 minor plan:196 C17 item 3 launcher contradicts BUILD §3.1 "no launcher script"; add D2 row scoping it to oversight/usage reviews, not L0; route BUILD wording to stage 3.
SC-07 minor gates.md:204 budget re-set: L0 at that chunk's merge (D2-25).
SC-08 minor glossary.md:81 test trip added before E4 (D2-10).
SC-09 nit plan:372 Doorbell cite §12.3 (3) and §14.1, not §12.6.
```

## Sequencing (SQ)

```text
SQ-01 major plan:561 C25's device part needs a native install-prompt adapter and a location permission-dialog adapter; neither exists in tests/device-suite/adapters.mjs (grantNotifications only does POST_NOTIFICATIONS; installWebApk goes through Chrome's menu); testing-strategy.md:103 wrongly says C12 built them. Fix: C25 writes both (stubbed bats in device-adapters.bats); correct testing-strategy and P1 step 3's "every C12 adapter has a consumer".
SQ-02 major plan:575 missing edges C20->C25, C22->C25 (first-run's pairing and notifications steps, DESIGN §15.7; C25 baselines the pairing screen C20 changes). Fix: add edges, or C20/C22 extend first-run when they land after C25.
SQ-03 major plan:807 P4: nothing turns on the deployed app's location setting or grants location permission (C22's install-and-pair turns notifications on only). Fix: C25 extends install-and-pair with a location step (C22->C25 edge), or P1 step 8 grants it with C25's adapter.
SQ-04 minor plan:804 P4 checks the walk day the owner picked; nobody asks for it. Fix: the P2 session asks and records it.
SQ-05 minor plan:688 restart rule: travel-app main; say whether .ai/-only commits other than --lower count. (= PR-10, SC-05)
SQ-06 minor plan:769 the pre-sitting walk (P1 step 8) runs before the test trip/Task exist (BUILD §5.4 l.331). Fix: P2-prep re-runs walk (1) on the travel-data copy after the test trip lands.
SQ-07 minor plan:437 U1 step 5: L0 can't create the deploy key (guard-git denies mutating gh api). Fix: print the owner's `gh repo deploy-key add` command, as step 6 does for variables.
SQ-08 minor plan:321 C20's acceptance runs travel-data's scripts/gates/commit-msg, absent from travel-app and CI. Fix: name the source (vendored copy + parity check, or TRAVEL_DATA_SRC + CI checkout; a skip is not a pass).
SQ-09 minor plan:533 D2-14 says later pages use C24's matrix, but C25/C26/C27/C29 don't depend on C24. Fix: add C24 edges, or drop the claim and have C24 cover every checkpoint present when it merges.
SQ-10 nit plan:224 C17's yq check: no yq locally or in ci.yml. Fix: grep or node.
```
