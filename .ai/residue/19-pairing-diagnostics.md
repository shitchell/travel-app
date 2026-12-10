# Residue: chunk/19-pairing-diagnostics (C15)

Calls made in C15 where the spec (plan v0.1 C15; DESIGN §10, §10.1, §11.4, §13.1, §13.3, §21 phase 1;
design:D86, D88, D102, D109; R4-07, R4-11, R4-12, R4-29, R6-01, R6-03) does not decide. Each is a
proposed Decision for an interactive unit to add to `.gvp/` (headless `cairn add` is refused). All
are Claude's calls: L0's rulings (marked L0) or the workers' (marked worker), each with its reasoning.

## Part 1: payload codec and `trip pair --github`

- **C15-01 (L0) expiry header with an offset.** `github-authentication-token-expiration` such as
  `2027-01-31 00:00:00 -0800` is recorded as the date written in it, not converted to UTC. Why: the
  header states the date GitHub shows the owner; converting could move it a day.
- **C15-02 (L0) payload strictness.** A payload with no `expires` key, or with an empty token, is
  refused; the encoder always writes `expires` (`null` for none).
- **C15-03 (L0, from review SEC-1) token charset.** `isPatToken` in `@trip/core`: 1-255 visible ASCII
  characters, no whitespace; shared by the decoder, the app and `trip pair` (refused before any GitHub
  call, exit 2). Refusals never contain the token. Why: a CR/LF token made `fetch` throw with the
  header value, token included, in its message.
- **C15-04 (worker) CLI errors.** Errors exit 1 with `{error: {code: 'github-rejected' |
'github-error', message}}`; a 401, any other status, a network failure (token scrubbed from the
  text) and an unparseable expiry header (rather than `null`, which would claim "never expires").
  Empty stdin is a usage error, exit 2. A positional argument that could be the token is refused with
  a fixed message and never echoed.
- **C15-05 (worker) terminal QR.** Drawn by the CLI's own block-character renderer from
  `QRCode.create` (byte mode, ECC L); `qrcode` 1.5.4 is a `packages/cli` dependency. The CLI calls
  `GET https://api.github.com/user` once.

## Part 2: the pairing screen

- **C15-06 (worker, R6-01) the ops branch.** Read from `GET /repos/{owner}/{repo}`'s `default_branch`
  at pairing; on any failure, `main`. The GitHub mock's repo route takes a configurable
  `defaultBranch` (review SF-02), and the pairing journey runs with a non-`main` default.
- **C15-07 (worker) an empty bundle branch is refused** with an alert rather than defaulting.
- **C15-08 (worker) one screen.** The "PAT screen" of DESIGN §10 is the pairing screen; one framing
  refusal covers both. A framed `#/pair` writes nothing at all, not even the shell placeholder
  (review SEC-3).
- **C15-09 (L0) test-build-only seams.** Only the test build points a screen-paired source at
  `<origin>/gh` (the C2 mock); `trip-drive screen` reads into iframes (pages without frames print as
  before).
- **C15-10 (L0, from review SEC-2) the paste field** is a password field, cleared on leaving `#/pair`.
- **C15-11 (worker) repo parsing** refuses segments made only of dots (review SEC-4).
- **C15-12 (worker) storage.** Pairing stores the token's expiry as `tokenExpires`; the screen takes a
  `prefill` input ready for C16's `config.json`.

## Part 3: diagnostics and the 401 path

- **C15-13 (L0) the 14-day edge** is computed at 00:00 UTC of the expiry date; "(expired)" from
  00:00 UTC the day after it (review SF-03).
- **C15-14 (L0) quarantined** counts this device's delivered ops that CI quarantined.
- **C15-15 (L0, from review SF-01) the skipped machine-op count** is the count of the fold that built
  the bundle (per fold, not cumulative), and it is **outside the bundle version hash**, so
  fold-push's no-op and race behaviour is unchanged; a bundle without it reads as 0. Accepted cost: a
  tampered count wouldn't fail the reader's version check (it is a diagnostic, not data).
- **C15-16 (L0) last sync** is the time of the last flush that delivered ops.
- **C15-17 (L0) on a 401** the outbox keeps every op and its count; the "Pair again" banner links to
  `#/pair`.
- **C15-18 (worker) diagnostics route.** The built-in page takes `#/p/diagnostics` over any layout page
  of that name; no menu link yet, so existing baselines don't change.
- **C15-19 (worker) `world.expirePat`** is a Playwright binding into the GitHub mock (a page fetch
  fails while the journey is offline); the mock then answers 401 for that token. The service worker
  tells every page, controlled or not, when a flush settles.
- **C15-20 (worker) the skipped count's route** to the bundle: `trip build --apply-ops <file>`, wired
  through `fold-build.ts` and `scripts/data-ci/fold-push`.

## Deferred

- **SEC2-T1 (nit, round-2 lens):** the SEC-2 hashchange listener is redundant (Preact unmounts the
  pairing component on route change), so its e2e test can't tell whether the listener works.
  Harmless; drop the listener or keep it as belt-and-braces in a later chunk.
- The native `BarcodeDetector` path is unexercised in v0.1 (the plan leaves it to E7's real scan).
