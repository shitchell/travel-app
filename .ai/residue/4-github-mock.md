# Residue: chunk/4-github-mock (C2)

Calls made in C2 where the spec (plan v0.1 C2, BUILD §5.5/§8, DESIGN §11.1, §11.2, §11.4, spike 1
§1–§3) does not decide. Each is a proposed Decision for an interactive unit to add to `.gvp/`
(headless `cairn add` is refused). All are Claude's calls. Ids are `C2-NN`, because the stage-4
residue already uses `R4-NN` (`.ai/residue/stage4.md`). Taken from stage 4: R4-03 (refs are the
`ref` query parameter and the PUT's `branch`, content kept per branch, tests marked not
transcribed) and R4-20 (handlers written once and exported; Node tests use `msw/node`; msw's
browser worker is never registered).

## C2-01 · The 409/422 retry rule lives in `@trip/core` as `appendLinesWithRetry` — medium

- **Proposed Decision**: the one function that applies DESIGN §11.4's retry rule is
  `appendLinesWithRetry` in `packages/core/src/github-put.ts`, exported from `@trip/core`. It takes
  an injected `fetch` and has no `node:` imports, so C11's `github` source (in the browser) calls
  it, and `@trip/mocks`' contract test drives it through msw. Refs: `design:D103`, `design:D111`,
  `design:D100`.
- **Rationale (Claude's)**: it is product logic that the app ships, and the mocks are test-only, so
  product code must not import it from `@trip/mocks`. An injected `fetch` keeps it transport-free
  and testable against the mock.
- **Cost if wrong**: C11 moves the function into its source module; the contract test's import
  changes.

## C2-02 · A 422 is retried only for a PUT with no `sha`, and only while the re-read finds the file — medium

- **Proposed Decision**: the retry decision reads the status and the client's own request, never the
  body. A 409 is retried. A 422 is retried only when that PUT carried no `sha`. If the re-read then
  returns 404, the file never appeared, so the 422 is reported (`rejected`), not retried. A 422 on a
  PUT that carried a `sha`, and any other non-2xx status, is reported at once. Refs: `design:D103`.
- **Rationale (Claude's)**: DESIGN §11.4 says which 422 counts ("the PUT carried no `sha` for a file
  that exists") and forbids keying on message text. The client already knows whether it sent a
  `sha`, and the re-read shows whether the file exists, so it can tell the two apart without reading
  the message (review finding F1, raised by both lenses).
- **Cost if wrong**: a 422 class that should be retried is reported instead; the outbox keeps its
  lines and the next flush tries again.

## C2-03 · Five PUTs at most, with full-jitter exponential backoff — low

- **Proposed Decision**: at most 5 PUTs per call (`maxAttempts`). Before each retry it waits
  `random() * min(4000, 250 * 2^retryIndex)` ms. The caller may pass `sleep` and `random` in. When
  the cap is reached it returns `exhausted` with the last status. Refs: `design:D103`.
- **Rationale (Claude's)**: DESIGN gives "jittered backoff" and spike 1 "with a cap", but neither
  gives numbers. Spike 1's retry won on its first retry, so 5 leaves headroom. Full jitter spreads
  two tabs' retries apart.
- **Cost if wrong**: the numbers change in one place; the tests pass them in.

## C2-04 · The outcomes: a result for every answer, a thrown error when the outcome is unknown — low

- **Proposed Decision**: every HTTP answer comes back as `{ ok: true, sha, content, attempts }` or
  `{ ok: false, reason: 'rejected' | 'exhausted' | 'unreadable', status, body, attempts }`. The new
  `sha` comes from the PUT body's `content.sha`, never the `ETag`. `unreadable` means the re-read
  returned `encoding: 'none'` (above 1 MB) or bytes that aren't valid UTF-8, so the function never
  overwrites content it couldn't read. A thrown `fetch` propagates, because the PUT may have landed
  with its response lost; the caller keeps its outbox, and ULID dedupe absorbs a duplicate. Refs:
  `design:D103`, `design:D85`, `design:D111`.
- **Rationale (Claude's)**: C11's outbox needs to tell "keep and retry later" from "report". A
  network error doesn't say whether the write landed, so it isn't folded into a status.
- **Cost if wrong**: C11 wraps the call to map a thrown error onto its own outcome.

## C2-05 · The mock: serial PUTs, an injected race, and every unrecorded behaviour marked — low

- **Proposed Decision**: `createGitHubMock` runs each PUT's check-and-write (and each `seed`) one
  at a time, as GitHub's own compare-and-set does: of two PUTs from one base `sha`, one gets 200
  and the other 409. Because they run serially, the loser gets the stale-`sha` message. The race
  409's commit-sha message is produced by `raceNext`, which lands another writer's content first.
  Each behaviour spike 1 didn't record is marked `transcribed: false` in `githubFixtures` and "not
  transcribed" in the contract tests:
  - 201 on create;
  - 404 on a missing path;
  - the 1,048,576-byte JSON-form boundary (spike 1 saw only 1.5 MB);
  - the JSON form's `type`/`name`/`size` and 60-column wrapping;
  - a `sha` sent for a missing path getting the stale 409;
  - the `"content"` 422;
  - the `<path>` prefix on the stale message;
  - the error bodies' `documentation_url` and `status`;
  - per-branch refs (R4-03).

  Refs: `design:D196`, `design:D85`.

- **Rationale (Claude's)**: a mock that let two concurrent PUTs both succeed would pass a client
  that real GitHub fails (review finding F2). Marking each guess lets C11 know which responses rest
  on evidence.
- **Cost if wrong**: a real response differs from a marked guess; the fixture and its test change.
