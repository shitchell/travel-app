# Spike 1: the GitHub round trip from the browser

Stage 2, spike 1 (BUILD-v49 §8, "Stage 2 · Spikes", item 1). It checks the design's GitHub sync
(DESIGN-v21 §11.2, §11.4, §13.1-13.2). Tier 3, with throwaway scripts only. Owner-specific
evidence (run links, commit ids, the approval-gate smoke run) is in the private data repo, under
`docs/spikes/`.

## How it ran

- **Where:** the private e2e sandbox repo, on the spike's own branch. One `spike-1.yml` workflow
  runs `on: push` for `spike/**` and has two jobs:
  - `fold`: job-level concurrency group, `cancel-in-progress: false`.
  - `browser`: needs `fold`.
- **Credentials:**
  - The branch was pushed with git over SSH, from the machine's own git setup.
  - Every write and every browser call inside the run used that run's own `GITHUB_TOKEN`, which
    can write only the sandbox repo.
  - The machine's general `gh` login, which can write every repo, made only read-only API calls
    (run and job records, job logs). It was never put in a browser, script or file.
- **Browser:** Playwright Chromium, inside the runner. The page was served from a local
  `http://` origin on port 8080 of the runner, and every call ran in `page.evaluate`, so Chromium
  applied CORS as it would for the app.
- **Not covered:** the fine-grained PAT of DESIGN §11.3. It wasn't available to a headless unit,
  and the only token that can write just the sandbox is the run's `GITHUB_TOKEN` (see the unknowns).

## 1. CORS on the contents API

**Question.** Can a page on another origin read, write and see errors from the contents API with
an `Authorization` header?

**Command.** From the page:

- `fetch` GET `/repos/<o>/<r>/contents/<file>?ref=<branch>`, in the JSON form and with
  `Accept: application/vnd.github.raw`;
- PUT to the same path;
- a PUT with a stale `sha`, and one with no `sha`.

The status, the body and every header JS could read were recorded.

**Evidence** (preflight and response headers, cut to the parts that matter):

```
"access-control-allow-headers": "Authorization, Content-Type, If-Match, If-Modified-Since, If-None-Match, If-Unmodified-Since, Accept-Encoding, ..."
"access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE",
"access-control-allow-origin": "*",
"access-control-expose-headers": "ETag, Link, Location, Retry-After, ..."
"access-control-max-age": "86400",
```

- The preflight returned 204.
- Error responses (409, 422) carry `access-control-allow-origin: *` too.
- JS read their status and JSON body.

**Answer: yes.**

- The preflight allows `Authorization` and `If-None-Match`.
- `ETag` is exposed.
- 409 and 422 bodies are readable, so the outbox can tell a conflict from a bad request.

**Unknown:** the same calls with a fine-grained PAT. The CORS headers above don't depend on the
token, so the same result is expected, but it wasn't observed.

**For DESIGN-v21:** confirms §11.2's browser reads and writes. No change.

## 2. ETag and 304 with the raw media type

**Question.** Does a raw read honor `If-None-Match`, and does a page see the 304?

**Command.** From the page:

1. GET with `Accept: application/vnd.github.raw`, `cache: 'no-store'`, and the previous ETag in
   `If-None-Match`.
2. Change the file, then repeat the GET.
3. The same with a file of 1.5 MB.

**Evidence:**

```
GET raw, If-None-Match: <ETag>      -> "status": 304
after a change                      -> 200, new ETag
1.5 MB file, raw                    -> 200, 1,500,012 bytes; conditional repeat -> 304
1.5 MB file, JSON form              -> "encoding": "none", empty "content"
```

- Signed-in responses carry a `cache-control` of `private` with a 60-second max age (and the same
  shared-cache max age). They don't say `public`.
- The raw response's ETag is the file's **blob sha** in quotes. It equals the JSON form's `sha`.
- A PUT response's `ETag` is something else: a weak tag that isn't the blob sha. The new blob sha
  is in the PUT body's `content.sha`.

**Answer: yes.**

- With `no-store` and a hand-set `If-None-Match`, JS gets the 304 itself.
- A raw read works above 1 MB, where the JSON form returns no content.

**For DESIGN-v21:**

- **Confirms** §11.2's one-request ETag read. Above 1 MB it works **only** in the raw form, so the
  bundle read must use `application/vnd.github.raw`.
- **Small change:** §11.4 says responses carry `Cache-Control: public, max-age=60`. Signed-in
  responses are `private`. The rule that follows (`cache: 'no-store'` plus the app's own
  `If-None-Match`) is unchanged.
- **Optional:**
  - A raw read's ETag gives the blob sha the next PUT needs, without the JSON form. This isn't
    documented by GitHub, so treat it as a shortcut, not a contract.
  - After a PUT, take the new sha from `content.sha`, never from the PUT's `ETag`.

## 3. Two tabs putting at once

**Question.** When two writers PUT the same op file with the same base `sha`, what happens, and
does the design's retry converge?

**Command.**

- Two browser contexts each PUT a line onto the same `ops/<dev>/<month>.jsonl`, at the same time,
  with the same base `sha`. This ran 3 times.
- Then the §11.4 retry: on 409 or 422, re-read the content and `sha`, append the pending lines
  again, wait a random backoff, and try again (with a cap).
- Then a PUT with a stale `sha`, and a PUT with no `sha`.

**Evidence:**

```
round 1: A 200, B 409  "is at 99b837aa... but expected 558ca3c5..."
round 2: A 200, B 409  "is at 260d6280... but expected 99b837aa..."
round 3: A 200, B 409  "is at 304e50f4... but expected 260d6280..."
stale sha:  409  "... does not match <blob sha>"
no sha:     422  "Invalid request.\n\n\"sha\" wasn't supplied."
retry: B re-read, re-appended its pending lines, and got 200 on its first retry.
file after: 10 lines, each ending "\n", none missing, none repeated.
```

- In every round, exactly one PUT won. The other got 409, and neither replaced the other's line.
- The race's 409 message names **commit** shas. The stale-sha 409 names the **blob** sha.

**Answer:**

- Parallel PUTs are refused safely with 409, never lost.
- The re-read, re-append and retry loop converges.
- 422 comes only from a missing `sha`, which is a bug in the client, not a race.

**For DESIGN-v21:**

- **Confirms** §11.4's serial writes and its retry on 409.
- The retry should key on the status, never on the message text: the 409 message names a commit
  sha for a race and a blob sha for a stale `sha`.
- Two tabs of one install share one device file. The 409-and-retry path is what keeps them safe,
  together with the single-context ownership spike 4 tests (Web Locks).

## 4. The `apply-ops -> bundle` loop under a concurrency group

**Question.**

- Does a push-triggered fold, run under a concurrency group, lose ops when pushes arrive faster
  than it runs?
- Does its rejection path (fetch, reset, fold again) converge?
- Do CI's own pushes start new runs?

**Command.**

- A throwaway fold script:
  - reads `ops/**.jsonl` past a line-count watermark (`state/watermark.json`) and dedupes by `id`;
  - writes a table under `state/` and a `bundle.json` with `fold_ran: true`;
  - asserts "fold-ran", failing the job if the watermark didn't reach the op line count.
- It pushes as in §11.4: the spike branch plus a parentless bundle commit, with `--atomic` and the
  lease read by `git ls-remote` on every attempt. It retries, up to 5 times, only on a
  non-fast-forward or "fetch first" rejection, resetting and folding again each time.
- Then 3 pushes, 4 seconds apart (c1, c2, c3), each adding op lines. A 45-second pause in the job
  forced a push race.

**Evidence** (`<spike>` is the spike's branch, `<bundle>` its bundle branch):

```
c2's fold job: cancelled, "Canceling since a higher priority waiting request for spike-1-fold exists"
c1: ! [rejected] HEAD -> <spike> (fetch first)
    reset, fold again: assert fold-ran: fold_ran=True watermark_total=9 op_lines=9 ... -> PASS
    pushed; bundle tip ... commits-in-bundle-history=1 parents=''
c3: ! [rejected] HEAD -> <spike> (non-fast-forward)
    ! [rejected] <bundle commit> -> <bundle> (atomic push failed)
    reset, nothing new: assert fold-ran: fold_ran=True watermark_total=9 op_lines=9 ... -> PASS
    pushed the bundle only
```

- The bundle that survived holds all 7 unique op ids, including the line only c2 added, and a
  repeated id was dropped.
- No run started for CI's own pushes: the fold's push, the bundle branch, or the 6 contents-API
  PUTs made with `GITHUB_TOKEN`.

**Answer:**

- The group keeps one run going and one waiting. A newer push cancels the waiting run, but no op is
  lost, because each fold reads every line past the watermark, not just the push that started it.
- Both rejection kinds were seen, and fetch-reset-fold converged.
- `GITHUB_TOKEN` pushes start no runs.

**For DESIGN-v21:**

- **Confirms** §11.4's single workflow with one concurrency group, the retry rule, and "no loops,
  no lost triggers".
- New point: a cancelled run is **normal** under the group. Anything that waits on CI for one
  commit's run (the driver's CI wait, a release check) will see `cancelled` for a commit a later
  push overtook. It should read that as "superseded", not as red.

## 5. The atomic orphan bundle push with an empty first lease

**Question.**

- Does the first push create the bundle branch with an empty lease?
- Does the bundle stay a single parentless commit?
- Does a wrong lease refuse the whole push?

**Command.**

```
git push --atomic --force-with-lease=refs/heads/<bundle>:<lease> origin \
  HEAD:refs/heads/<spike> <orphan commit>:refs/heads/<bundle>
```

- `<lease>` is the output of `git ls-remote origin refs/heads/<bundle>`, or empty on the first
  run.
- Then the same command with a deliberately wrong lease.

**Evidence:**

```
first run:  * [new branch]  ... -> <bundle>
every run:  bundle tip ... commits-in-bundle-history=1 parents=''
wrong lease:
  ! [rejected]  HEAD -> <spike> (atomic push failed)
  ! [rejected]  <bundle commit> -> <bundle> (stale info)
  WRONG-LEASE RESULT: rc=1 ... spike_unchanged=yes bundle_unchanged=yes
```

**Answer: yes, on all three.**

- The empty lease creates the branch.
- The bundle never gathers history.
- A wrong lease refuses both refs, so the main line can't advance without its bundle.

**For DESIGN-v21:** confirms §11.4 item 2 as written. No change.

## 6. Actions minutes per run

**Question.** What does one fold run cost in Actions minutes?

**Command.**

- Job start and end times from the runs' jobs API.
- The run "timing" endpoint (`GET /repos/<o>/<r>/actions/runs/<id>/timing`).

**Evidence:**

```
fold job:     8 s (54 s with the forced 45 s pause)
browser job:  44 s (23 s of it installing Chromium)
timing endpoint: "total_ms": 0 (private repo)
```

**Answer:**

- A fold job runs for seconds. Minutes are charged per job, rounded up, so it likely counts as
  **one minute per run**. The browser job is spike-only, and the design has no such job.
- The minutes actually charged are **unknown**: the timing endpoint returns 0 for this repo, and
  the account's billing view wasn't read.

**For DESIGN-v21:** consistent with §11.4's "one short CI run per outbox flush". The monthly budget
is about 1 minute times (flushes + assistant pushes). The real data repo's job adds validation and
the build, so its length is still to be measured there.

## Unknowns

- **Fine-grained PAT:** CORS with that token, and above all whether a contents-API PUT made with it
  starts the data repo's `on: push` workflow. The whole loop depends on the phone's PUT starting
  CI. GitHub documents that only `GITHUB_TOKEN` events start no workflows, so this is expected to
  work, but no spike observed it: here, `GITHUB_TOKEN` PUTs (correctly) started nothing, and the
  runs were started by an SSH push.
- **Minutes charged** per run (§6).
- Whether a raw read's ETag will **stay** equal to the blob sha (undocumented).

## Answer

The round trip DESIGN-v21 relies on works from a browser and in CI, as written.

- **CORS:** works, with errors readable.
- **ETag and 304:** work with the raw media type, also above 1 MB.
- **Two tabs at once:** one 409 per race, and the retry converges.
- **Fold loop under a concurrency group:** cancelled waiting runs lose nothing, and the rejection
  path converges.
- **Atomic orphan bundle push:** works with an empty first lease, and a wrong lease refuses both
  refs.
- **Minutes:** a fold job likely counts as one minute.

**Changes this asks of DESIGN-v21:**

1. §11.4: signed-in responses send a `private` `Cache-Control`, not `public`. The rule that
   follows is unchanged.
2. §11.2: say the bundle read **must** use the raw media type (the JSON form returns no content
   above 1 MB). Optionally, take a raw read's ETag as the next PUT's base `sha`, and after a PUT
   take the new sha from `content.sha`, not the `ETag`.
3. §11.4: retry on the status (409), never on the message text.
4. CI waits: treat `cancelled` under the concurrency group as superseded, not red.
5. Still open: confirm that a fine-grained PAT's contents PUT starts the push workflow.
