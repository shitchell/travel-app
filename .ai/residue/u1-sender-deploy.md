# Residue: unit U1 (plan item U1, the push sender's deployment and the test places)

U1 ran over three sessions (2026-12-17, 2026-12-18 interactive; 2026-12-22 driver). The
deployment itself is recorded in travel-data `docs/design/DEPLOY-v15.md` (merged bd6059a); this
file holds what U1 found or carried that the build still has to act on. The calls below are
**L0's** (Claude's reasoning, given per row) unless marked as the owner's.

## U1-01 · The acceptance, item by item

- TLS reachable, unauthenticated call 401, burst 429, sha route = pinned sha: checked 2026-12-17.
- Follow timer run once by hand: no-op on the same sha, read logged: 2026-12-17.
- Follow redeploy to a scratch branch and back: 142 s and 303 s, inside the bound (2 × 5 min +
  build): 2026-12-18.
- Deploy key scope: one key, `read_only: true`, key file 0600 owned by the sender's user:
  2026-12-18; recorded in DEPLOY-v15.
- `pages.yml` re-run green; the deployed `config.json` names the four values: 2026-12-18.
- `scripts/install-pair --exec --json` on a held `trip-main`: WebAPK installed, paired,
  notifications on: 2026-12-18.
- Test notify: `trip push` (bundled CLI at fa50099, data from the operator's pull clone at
  travel-data 084ace7) returned `notify: {sent: 1, coalesced: false}`; the WebAPK showed "trip
  updated" (tag `data-updated`) about a minute later, on a cold-booted emulator: 2026-12-22.
- travel-data `main` holds the test Activity and Location, `trip validate` green; DEPLOY-v15
  records items 3 and 5: merged bd6059a, 2026-12-22.

## U1-02 · `install-pair` loses its VIEW intent on a cold Chrome

- **Finding:** in the driver-booted run (cold emulator boot) `install-pair` failed at `open`:
  Chrome's first start restored its old tabs and dropped the VIEW intent. A rerun on the held,
  warm device passed.
- **For:** a C22c follow-up: re-send the intent once when `open` times out.

## U1-03 · `trip pair` makes a relay-less join code silently

- **Finding:** without `<config dir>/relay-credentials.json`, `trip pair` writes a join code with
  no `relay` block and says nothing. U1 added the file in the operator's config dir (DEPLOY-v15,
  Secrets).
- **For:** a CLI follow-up: when `config.json` names a relay and no credentials are found, warn
  (or refuse unless asked for a relay-less code).

## U1-04 · Items carried into U1, and where they go

- **C22b-02** (a `senderUrl` with a path): settled for this deployment: its sender URL has no
  path. The generic limit stays as C22b-02 says.
- **C22b-23 / C22c-18** (no route drops a stale subscription): the 2026-12-22 notify reached one
  device (`sent: 1`), so the stale endpoints from earlier runs had been dropped through the push
  service's 404/410 (C22a-08). The design question stays open for stage 3's next pass, with C28's
  queue work: an unsubscribe route, or replace-by-device on re-register.
- **C22b-30** (`pushsubscriptionchange` after a VAPID key change): the deployment's key is new and
  no rotation is planned; stays open for stage 3, to be settled before any key rotation.
- **C22a-12** (endpoints whose public name resolves inward): the vhost does not mitigate it;
  accepted for v0 as C22a-12 says, open for stage 3.
- **D2-11:** the sha route `GET v1/version` and the `v1/` route table go into DESIGN §14.1 at stage
  3's next pass.
- **D2-17:** DESIGN-v25 §14.1's "holds no data credential" no longer matches the deployment (the
  sender's host holds a read-only deploy key for the pin read); stage 3's next pass rewords it.

## U1-05 · Left for the owner (not blocking)

- Delete travel-data's `scratch/u1-follow`, remote and local (L0's guard deletes only `chunk/*`
  branches; its worktree is removed).
- Rationale for the owner's two choices (the follow timer with a read-only key; `trip pull` on a
  timer): Rationale: TBD (the owner said he will hold on it, 2026-12-22).
- The owner's phone needs the join code's text for P2 (`pairing.json` in the CLI's config dir,
  encoded by `install-pair`).
