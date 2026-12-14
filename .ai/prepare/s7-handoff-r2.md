# Stage 7 (v0.2) hand-off test, run 2

A fresh headless agent (no part in drafting the plan or in run 1) read `.ai/plan-v0.2.md` cold as the
L0 about to execute it. It consulted the slots the plan points to (`.ai/routing.md`, `.ai/gates.md`,
`.ai/residue/stage7-preflight.md`, `.ai/residue/stage7-prepare.md`, `.claude/agents/chunk-supervisor.md`,
`.ai/mutation-floor.json`, `.ai/schemas/chunk-report.schema.json`), the code the plan cites (`scripts/`,
`tests/device-suite/run.mjs`, `packages/test-bridge`, `packages/trip-drive`,
`packages/app/src/deploy/version.ts`, `defaults/settings/`), travel-data-e2e's `e2e.yml`, and the
cited sections of BUILD-v55 (§5.4, §9), DESIGN-v25 (§12.4, §14.1, §15.5, §15.8) and DEPLOY-v14. Base:
`chunk/s7-prepare` at `28f1d35`. Run 1's file was read only after these questions were written, to
mark repeats. Run 2 is the capped re-run: the questions left here get fixed where the fix is cheap,
and the rest go to residue.

## The questions (verbatim)

Columns: id | item | question | where it looked | severity | repeat of run 1?

```text
Q1 | header | "Up to three chunks run concurrently", but the driver runs one headless L0 at a time and "L0 supervises each chunk in its own session". Does one unit move one chunk forward a step and leave the others' worktrees waiting? And how does STATE.md's single Next action track three chunks in flight? | plan "Ordering rule", header; scripts/next-unit header | minor | no
Q2 | header | The record-only Stryker `--mutate` run on a core chunk's diff has no command. `pnpm test:mutate` is `scripts/gates/mutation-floor`, which runs the full pass and takes no file list. The report schema also has no field for a score: `gates[]` holds only name/assertions/result. Which command, and where does the score go? | plan "Every item's gates"; package.json; scripts/gates/mutation-floor; chunk-report.schema.json | minor | no
Q3 | header | Non-chunk unit reports must validate against `chunk-report.schema.json`, which requires `tier` (0–3) and `tierRationale`. But routing.md says units are "not routed by tier". What goes in those fields? (Presumably `s2-phone-prep.json`'s precedent.) | plan "Chunk issues"; chunk-report.schema.json; routing.md "Units that are not chunks" | minor | no
Q4 | header | No chunk has a `<slug>` (C17…C29 are plan labels only). Is each slug L0's choice when it creates the issue? | plan "Chunk issues" | minor | no
Q5 | C17 | `--lower <score> --reason` "sets `floor`". Set it to `<score>` itself? Is the tag then judged against the new floor − tolerance on P1's restarted step 4? | plan C17 Deliverable 1; P1 step 4 | minor | no
Q6 | C17 | The launcher passes "the brief". Is that brief fixed text in the script, or the caller's argument plus a fixed delegation paragraph? Is it one launcher for both oversight and usage reviews? | plan C17 Deliverable 3 | minor | no
Q7 | C19 | R7-11 puts the generation's source of truth "in the data repo's fold state", but the plan says the travel-data half is only the pin bump. If the generation needs a stored starting value in travel-data, who adds it, and on which branch? | plan C19 Repos; residue R7-11 | minor | no
Q8 | C20 | "The app's resolved bundle is the MQTT one; a tie → the git one": which seam reads which bundle the app holds? No face B accessor reports a bundle's source or version, and D2-16 gives C20 only the transport-lock read. | plan C20 Acceptance; D2-16; packages/test-bridge/src/index.ts | minor | no
Q9 | C20, P6 | `trip pull` commits and pushes to travel-data. That repo's lefthook runs a conventional `commit-msg` check and, on pushes to `main`, `pre-push` (approval-check and ci-checks). Must `trip pull`'s commit pass them? Does "retries a rejected push" also cover a rejection by a local hook? | plan C20 Deliverable, P6; travel-data lefthook.yml | minor | partial (Q37: the direct push is still open)
Q10 | U1 | U1 deploys the sender at travel-app `main`'s sha, but the follow timer redeploys travel-data's `trip-app.sha`. At U1 that pin is still C19's merge-time sha, from before C22, so it has no `trip reminders serve`. The acceptance ("timer run once … leaves the sha unchanged") holds only if the two are equal. Does U1 bump the pin to `main` first (through which merge?), deploy the pinned sha (which lacks the sender), or start the timer only at P1? | plan U1 steps 1, 5, Acceptance; "Repos labels and the pin"; travel-data trip-app.sha | blocking | no
Q11 | U1, P1 step 8, P4 | No script installs the deployed app as a WebAPK on `trip-main` or pairs it. `run.mjs`'s `installWebApk` is internal and fixed to the test build at `localhost:8731`. U1 has "Claude" install it; P1 step 8 and P4 give the job to a `device-tester`, which has only read tools plus Bash and "runs a chunk's device criterion". Which item builds that install-and-pair command, and who runs it? | plan U1 step 6, P1 step 8, P4; tests/device-suite/run.mjs; .claude/agents/device-tester.md | blocking | partial (Q19: who was answered, not with what)
Q12 | U1, P1 step 8, P2, P4 | DESIGN-v25 §12.4: "Re-pairing rotates the room and key", and `trip pair` rotates the push sender token (§11.4; C22's acceptance). The plan pairs with "the join code `trip pair` prints" four times: U1 (emulator), P1 step 8 (emulator), P2 (phone), P4 (emulator). Is one join code minted in U1 and reused (kept where, since it is a secret)? Or does each run rotate it, so P4 breaks the phone's P2 pairing before the E6 walk and P6's drain? | plan U1 step 6, P1 step 8, P2, P4; DESIGN-v25 §12.4, §11.4 table | blocking | no
Q13 | U1 | D2-17's read-only deploy key reads all of the private travel-data repo, not just `trip-app.sha`. That contradicts DESIGN-v25 §14.1 ("holds no data credential") and DEPLOY-v14's "Removed in v12" note on this very key. Is it a value trade-off for the owner (present in U1) or does L0's call stand? Does U1's DEPLOY-v15 also rewrite the "Removed in v12" line? | plan U1 step 5, D2-17; DEPLOY-v14 "Secrets" | minor | partial (Q17: the credential was named, but the conflict wasn't settled)
Q14 | U1 | U1 makes two travel-data changes: the test places (step 7) and DEPLOY-v15 (steps 3, 5). Do they go in one `chunk/s7-sender-deploy` branch and merge, or two? | plan U1 steps 5, 7; "Chunk issues"; residue R7P-01 | minor | no
Q15 | C23 | The journey searches "density" for one result, but no density setting is registered: `defaults/settings/ui.json` has only `ui.profiles`, `ui.rating_steppers`, `ui.tab_cap`, and the densities are C24's. Does C23 register `ui.theme.density` (and the rest of DESIGN-v25 §15.5's table), or is another key the search target? | plan C23 Acceptance; defaults/settings/ui.json; DESIGN-v25 §15.5 table | minor | no
Q16 | C24 | L0 commits the new `test:e2e` budget on the chunk branch after the measuring `ci-checks` run. That changes the tree that passed. Does merge step 2 (and pre-push's "unless the pushed tree already passed") re-run `ci-checks` on it? | plan C24 Acceptance, D2-25 | minor | no
Q17 | C28 | The no-dummy-push test advances `world.advance`, which is the page's clock. But the sender that delivers stored items "at their delivery time" is a separate Node process on the real clock, and R7P-03 says test mode has "no separate code path". How does a horizon-length run reach the sender's delivery loop: a sender clock seam (owned by no item), or real elapsed time? | plan C28 Acceptance; residue R7P-03, R7P-04 | blocking | no
Q18 | P1 | The restart rules conflict. The sequence preamble says that if `main` moves, "steps 1–2 are redone … and the pre-sitting check". Step 4 says "P1 restarts at step 1", meaning every step. After a fix from step 3, 5, 6 or 8 moves `main`, which of steps 3–7 re-run on the new RC? P7 needs e2e green on the tagged sha and "the tag's score" from step 4 on that sha. | plan "The pre-tag sequence" preamble, P1 steps 3–8, P7 | blocking | partial (Q27 fixed step 0; the general rule is still split)
Q19 | P1 | Step 6 says "the deployed RC exists only at step 7", but `pages.yml` runs on every push to `main`, so the RC is deployed when it merges. Is step 7 just a confirming re-run? May step 6 use the deployed app? | plan P1 steps 6–7, sequence preamble; .github/workflows/pages.yml | minor | no
Q20 | P2 (prep) | The driver prep unit sets the test trip's dates "covering the E4 night through the planned E6 walk day", with the test Task due "during the E4 night". No owner is present then. Where do the E4 date and the walk day come from? STATE.md, an earlier owner answer, a default? | plan P2 Preparation, D2-10, D2-27 | blocking | no
Q21 | P3, P5 | A late or missing E4 delivery, or an E6 failure, is "fixed as chunk work", which moves `main` after P1. Do P1's pin, follow and pre-sitting check, and the E4/E6 legs already done, all re-run before P7? Or does the tag go on a sha whose phone legs ran on an older RC? | plan P3, P6, P7; sequence preamble | minor | no
Q22 | P6 | The phone, paired with both the PAT and the join code, may flush P5's visit op straight to GitHub. Then `trip pull` is a no-op and "the visit op landed" passes without the relay. Which path should leg (4) show? | plan P5, P6; BUILD-v55 §9 leg (4) | minor | no
Q23 | P7 | `version.json`'s `version` is the highest semver tag merged into HEAD (`packages/app/src/deploy/version.ts`). So the ratchet merge's own deploy already names `v0.2.0` there. `describe` stays `v0.2.0-1-g…` even after re-running `pages.yml` on `main`. Which field must name `v0.2.0`? Should the re-run be `gh workflow run pages.yml --ref v0.2.0`? | plan P7, Acceptance; packages/app/src/deploy/version.ts | minor | partial (Q38: the re-run was added, but it can't change `describe`)
```

## Counts

23 questions: 6 blocking (Q10, Q11, Q12, Q17, Q18, Q20) and 17 minor. None repeats a run-1 question
outright. 5 are partial repeats, where run 1's answer landed but left a narrower gap or a new
conflict: Q9 (run-1 Q37), Q11 (Q19), Q13 (Q17), Q18 (Q27), Q23 (Q38). Of those, Q11 and Q18 are
blocking.

## Answers

```text
Q1 | answered in header "Ordering rule" | ≤ 3 is the worktree cap; one unit moves one chunk; in-flight chunks in STATE.md's progress note
Q2 | answered in header "Every item's gates" | `npx stryker run --mutate <files>`; score in a `gates[]` entry, JSON report beside it (D2-37)
Q3 | answered in header "Chunk issues" | `tier: 0`, routing.md's "not routed by tier" as `tierRationale` (D2-37)
Q4 | answered in header "Chunk issues" | each slug is L0's choice at issue creation
Q5 | answered in C17 Deliverable 1 | `--lower` sets `floor` to the score; the restarted step 4 passes on it unless it falls further
Q6 | answered in C17 Deliverable 3 | one launcher; fixed delegation paragraph prepended to the caller's brief
Q7 | answered in C19 Repos | a stored generation, if C19's Decision needs one, rides C19's travel-data pin branch
Q8 | answered in C20 Acceptance, D2-16 | C20 adds a held-bundle face B read (source, version, generation, watermark)
Q9 | residue R7P-07 | commit-msg asserted in C20; hook refusal not retried; pre-push with S7P-05
Q10 | answered in U1 step 0, D2-29 | pin bump to `main` before the deploy and the timer (L0's call)
Q11 | answered in C22 "Also C22's" 1, D2-30 | C22's install-and-pair command, with a bite; a device-tester runs it (L0's call)
Q12 | answered in pre-tag preamble, P1 step 8, P2, P4, D2-31; residue R7P-08 | one `trip pair` at P1 step 8, reused by P2; where the code is kept is residue (L0's call)
Q13 | answered in U1 step 5, D2-17 | owner asked as a trade-off before the key is made; DESIGN wording to stage 3
Q14 | answered in U1 steps 0 and 7, D2-36 | two branches: `chunk/s7-sender-pin` first, `chunk/s7-sender-deploy` at the end
Q15 | answered in C23 Deliverable, D2-38 | C23 registers `ui.theme.scheme`/`mode`/`density`; the search target is `ui.theme.density`
Q16 | answered in C24 Acceptance | yes: the budget commit changes the tree, so ci-checks runs again; it doesn't re-set the budget
Q17 | answered in C22 "Also C22's" 2, C28 Acceptance, D2-32, R7P-03 | test-mode clock seam in the sender, advanced with the page's clock (L0's call)
Q18 | answered in pre-tag preamble, P1 step 4, D2-33 | any merge after P1 step 1 restarts P1 at step 1; step 0 not redone (L0's call)
Q19 | answered in P1 steps 6–7 | the merge deploys the RC; step 7 confirms and dispatches only if `version.json` lags
Q20 | answered in P2 preparation, P4, D2-34; residue R7P-09 | rolling 14-day window from the prep day; the Task's time is residue (L0's call)
Q21 | answered in pre-tag preamble, P3, D2-33 | a fix after P1 step 1 restarts P1 and the legs from P2; the tag goes on P1's last complete pass
Q22 | answered in P6 | either path satisfies BUILD-v55 §5.4 (b); P6 records which path carried the op
Q23 | answered in C17 Deliverable 5, P7, D2-35; residue R7P-10 | paths-ignore `.ai/**`; tag, dispatch at the tag, confirm, then ratchet; the Pages env allows only `main`, so the tag deploy is residue (L0's call)
```
