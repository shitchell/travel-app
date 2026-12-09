# Residue: chunk/13-app-shell (C11)

Calls made in C11 where the spec (plan v0.1 C11; BUILD §4.2, §5.1-§5.4.1, §5.6, §6, §8 C11 row;
DESIGN §10, §11, §13.1-§13.2, §21 phase 1; `design:D78`, `D81`, `D84`, `D86`, `D101`, `D103`,
`D104`, `D111`, `D212`, `build:D2`; spike 3 §4-§8; residue R4-07..R4-10, R4-20; C0-01..C0-04,
C2-01..C2-05, C7-09, C10-02, C10-05, C10-06) does not decide. Each is a proposed Decision for an
interactive unit to add to `.gvp/` (headless `cairn add` is refused). All are Claude's calls (the
C11 supervisor's), made at the spec gate before any test, unless marked otherwise. Each was checked
against the acceptance: the Playwright journeys under `tests/e2e/` (offline render; flush on
reconnect; reinstall → same state; export) and the device part (`pnpm test:device`: offline render
in airplane mode, Background Sync flush on reconnect).

Residue taken: **R4-07** (C11-02), **R4-08** (C11-03), **R4-09** (C11-10), **R4-10** (C11-07),
**R4-20** (C11-03, with a deviation), R4-14 (the two lenses, in the report's `tierRationale`).

## C11-01 · The app's modules and its IndexedDB schema — high

- **Proposed Decision**: one IndexedDB database `trip` (version 1) per origin, four object stores:
  - `kv` (out-of-line keys): `device` (this install's ULID, minted on first start, `design:D104`),
    `lastUlid`, `lastHlc` (so ids stay monotonic and the HLC never goes back across restarts,
    DESIGN §13.1), `source` (C11-02), `token` (the PAT, DESIGN §11.3), `persisted` (the last
    `persist()` result, for C15's diagnostics), `authFailed` (C11-06);
  - `bundle` (key `current`): `{bundle, etag, version, fetchedAt}`, the last good bundle;
  - `outbox` (key path `op.id`): `{op, delivered: boolean, deliveredAt?}`;
  - `files` (key path `path`): `{path, content, sha}`, this device's own op file as the last PUT
    left it (the next PUT's base, DESIGN §11.1 `version`).
    C0's bridge store (`trip-test-bridge`) goes: `__trip.token.set/get` read and write `kv.token`,
    so the token the bridge injects is the one the `github` source sends. Platform features are
    reached through seams typed in `packages/app/src/platform.ts` (`design:D212`): storage
    (`persist`) and background work (`requestSync`), each with one implementation.
- **Rationale (Claude's)**: one database keeps a swap or a retirement inside one transaction; the
  token living where pairing (C15) will write it is R4-07's guess.
- **Cost if wrong**: a schema bump (version 2 upgrade) in a later chunk; no data outside the
  device.

## C11-02 · Where the shell gets the data repo's coordinates (R4-07) — high

- **Proposed Decision**: `kv.source` = `{kind: 'github', owner, repo, branch, bundleBranch, user,
apiBase?}` (`branch` default `main`, `bundleBranch` default `bundle`, `user` the overlay root such
  as `~demo`, DESIGN §10.1 "the current user"). Pairing (C15) writes it; C16's `config.json`
  `source` is the default it offers. Test builds set it through the bridge
  (`__trip.source.set`), next to `__trip.token.set` (C0's `injectToken`). `apiBase` is used only
  in test builds (the bridge sets it); production always uses `https://api.github.com`. With no
  source the shell renders a "not paired" state and never fetches.
- **Rationale (Claude's)**: R4-07's guess, taken; an `apiBase` lets one test build talk to the mock
  on `localhost` in both the journeys and on the emulator (C11-03).
- **Cost if wrong**: C15 or C16 moves the record; rework in the shell's source setup.

## C11-03 · What serves the app and the mock, in the journeys and on the emulator (R4-08, R4-20) — high

- **Proposed Decision**: one Node server, `serveApp({dir, mock, port})` in `@trip/trip-drive`
  (`packages/trip-drive/src/serve-app.ts`), serves the test build (`packages/app/dist-test/`) and
  answers `<origin>/gh/…` with C2's msw handlers (`createGitHubMock({apiBase: <origin>/gh})`),
  same origin, so the app reaches the mock with no CORS and through one `adb reverse` port. The
  journeys start it in-process (the test holds the mock object, so the fold harness, C11-10, reads
  and seeds it directly); the device suite starts the same server on the host and maps it with
  `adb reverse tcp:<p> tcp:<p>` (spike 3's `localhost` origin, BUILD §5.4).
- **Deviation from R4-20's guess**: the journeys don't apply the handlers through Playwright's
  request routing; both places use the same server. One glue path, and the service worker's own
  requests (the Background Sync flush) reach it like any request, with no reliance on Playwright
  routing service-worker traffic.
- **Cost if wrong**: a journey that needs real `api.github.com` URLs adds routing then; rework in
  the glue only.

## C11-04 · The service worker, the shell precache and the bundle swap (D81, D111) — high

- **Proposed Decision**: `vite-plugin-pwa` 2.0 with the `injectManifest` strategy (Workbox 7.4's
  `workbox-precaching`; `injectRegister: 'script'` as DESIGN §10), compiling the app's own
  `src/sw.ts`: precache the shell, `cleanupOutdatedCaches`, a `sync` handler for tag `outbox`
  (C11-06), and C0's start-info message. A new worker waits (no `skipWaiting`), so a shell update
  takes effect on the next start, never mid-session. The bundle is not cached by the worker: the
  page fetches it **network-first with a 4 s timeout** (`Accept: application/vnd.github.raw`,
  `cache: 'no-store'`, its own `If-None-Match` from the stored `etag`), after rendering at once from
  IndexedDB. A fetched bundle is swapped in only if it passes the boundary check: a JSON object,
  `format === 1`, `version` equal to the content hash core computes again (C10-02), and core
  `load` succeeds on its files; the swap is one `readwrite` transaction over `bundle` and the
  outbox retirements it allows. A bad bundle leaves the old one and its `etag` in place. 304
  changes nothing.
- **Rationale (Claude's)**: DESIGN §10 names the stack; C10-02 leaves the boundary check to its
  first reader.
- **Cost if wrong**: shell-update timing changes in one module.

## C11-05 · What the shell renders and how it combines (D84) — high

- **Proposed Decision**: the view is core's `foldFiles` over the user root's bundle files, the
  bundle's tail and the local outbox: each tail entry becomes its op file's text (the `from`
  folded lines as blank lines, which count toward the watermark and are never folded, then the
  tail lines), and the non-retired outbox ops become one synthetic own-device file
  `ops/<device>/outbox.jsonl` with no watermark entry. Duplicates (an op both in the tail and the
  outbox) fold once by ULID dedupe. The folded files are mounted with core's `load` and trips
  resolved with core's resolver. v0.1's shell renders the trips list (each trip's name and dates)
  plus a "not paired" or "no data yet" state, in plain DOM; Preact arrives with C13's widget host.
  Face B: `__trip.state.resolvedTrip(id)` returns `{id, resolved, ticks}` (core's resolved trip,
  and the folded `state/ticks` entries whose key names that trip), and `__trip.state.outbox()` the
  non-retired outbox records `{op, delivered}`, sorted by op id.
- **Rationale (Claude's)**: one fold everywhere (`design:D84`); ticks are part of what "same
  state" compares, so the flushed edit shows in the comparison (R4-09).
- **Cost if wrong**: the face B shape changes; C12 re-expresses the journeys anyway.

## C11-06 · The outbox: enqueue, flush, retire (D86, D103, D104) — high

- **Proposed Decision**: `enqueue(intent)` takes `{target, field, op, value, base?}`, stamps
  `v: 1`, `id` (`nextUlid` from `kv.lastUlid`), `dev`, `actor` (the source's user) and `hlc`
  (`hlcTick` from `kv.lastHlc`), writes the record and the two counters in one transaction, then
  asks the background-work seam for a sync on tag `outbox` (one-off Background Sync; where
  `SyncManager` is absent, a flush on the next `online` event). `flush()` runs under a Web Lock
  (`trip-outbox-flush`), so the page and the worker never flush at once (writes never run in
  parallel, DESIGN §11.4): every undelivered op, in id order, as one PUT through core's
  `appendLinesWithRetry` (C2-01) to `<user>/ops/<device>/<yyyy-mm>.jsonl` on `branch` (UTC month
  of the flush), base from `files` (none on a fresh install: it creates its own file, D104),
  rolling to `<yyyy-mm>.<n>.jsonl` when the append would pass 512 KB. Success marks those ops
  delivered and stores the new `{content, sha}`. `rejected`, `exhausted`, `unreadable` and a thrown
  `fetch` keep the ops undelivered; in the worker a failed flush rejects the sync event's promise,
  so the browser retries. 401 keeps the outbox and sets `kv.authFailed` (C15's banner).
  Retirement runs after each bundle swap with core's `isRetired` (C7-09).
- **Rationale (Claude's)**: DESIGN §11.4 and §13.1 as written; a Web Lock is the cheapest way to
  keep a page and its worker in serial order.
- **Cost if wrong**: a lost or doubled flush; doubles are absorbed by ULID dedupe, losses are
  what the journeys and unit tests look for.

## C11-07 · The offline edit through a test-build bridge call (R4-10) — medium

- **Proposed Decision**: `__trip.outbox.enqueue(intent)` calls the shell's own `enqueue` (the one
  C14's tick control will call), so the op takes the UI's code path. No `__trip.outbox.flush()`:
  the flush is triggered only by the world (C0's `online`, then the sync event through CDP,
  C11-09). The bridge stays behind C0-02's `__TRIP_TEST__` flag.
- **Rationale (Claude's)**: R4-10's guess, taken.

## C11-08 · Export outbox (DESIGN §21 phase 1, D86) — medium

- **Proposed Decision**: an "Export outbox" button (accessible name exactly that) in the shell
  saves `trip-outbox-<device>-<UTC time, digits only>.json`: `{kind: 'trip-outbox', v: 1,
exportedAt, device, actor, ops}`, `ops` being every op in the outbox not yet retired (every
  unsynced op, and delivered ones CI hasn't folded yet), verbatim, in id order, pretty-printed with
  a trailing newline. The journey reads it back through Playwright's download.
- **Rationale (Claude's)**: a last-resort file should hold everything the device still owes git;
  JSON rather than JSONL so it carries its device and actor.

## C11-09 · The CDP sync trigger, in Playwright and on the emulator (D-14) — medium

- **Proposed Decision**: face C gains `session.fireSync(tag = 'outbox', {lastChance = false})`:
  `ServiceWorker.enable`, the registration id for the page's origin from
  `ServiceWorker.workerRegistrationUpdated`, then `ServiceWorker.dispatchSyncEvent`. The device half
  speaks the same CDP over `adb forward tcp:<p> localabstract:chrome_devtools_remote`, with Node's
  built-in `WebSocket`, against the WebAPK's page and its service worker targets (spike 3 §5),
  reading web content over CDP (`Runtime.evaluate`) or by screenshot, never `uiautomator`
  (BUILD §5.4).

## C11-10 · The fold-and-build harness, and "same state" (R4-09) — medium

- **Proposed Decision**: `tests/e2e/support/fold-build.ts`: reads every file on the mock's `main`
  branch into a scratch data dir, runs face A in-process (`run(['apply-ops', '--write', …])`, then
  `run(['build', '--json', '--out', …])`), seeds the folded files back on `main` and `bundle.json`
  on `bundle`, as CI's committing job would (DESIGN §11.4). The reinstall journey runs after the
  flush and the harness; it reloads so the app fetches the new bundle (outbox retired, asserted),
  reads `state.resolvedTrip(id)`, `clear-storage`, reloads (a reinstall: new device id, empty
  IndexedDB, the source and token set again through the bridge, as pairing would), and asserts the
  same `resolvedTrip(id)` and an empty `state.outbox()`.
- **Rationale (Claude's)**: R4-09's guess, taken; C14 reuses the harness.

## C11-11 · `pnpm test:device`: its shape and its skip — medium

- **Proposed Decision**: `pnpm test:device` runs `bash scripts/test-device` (invoked through
  `bash`, so no executable bit is needed), which builds the test build and runs the suite under
  `scripts/avd-run trip-main --task 'test:device' --wait <s> --timeout <s> -- node …` (D1). avd-run's
  exit 75 (`device-busy`, D4) prints `device: skipped (device-busy)` and exits 75, never 0, so a
  skip can't read as a pass. The suite (host-side Node, `tests/device-suite/`) starts `serveApp` on
  a fixed port, `adb reverse`s it, installs the WebAPK from `http://localhost:<p>/` as spike 3 §4
  did, and runs two items, each reported `pass` or `fail` with evidence under
  `.ai/reports/device/` (gitignored): **offline-render** (airplane mode on, server stopped, `am
force-stop com.android.chrome`, WebAPK launched, the trip list read over CDP plus a
  screenshot) and **flush-on-reconnect** (airplane mode on, an op enqueued over CDP through the
  bridge, no PUT reaches the mock while offline, airplane mode off, the PUT arrives from the
  Background Sync event within 60 s, the outbox marks it delivered). It also fires
  `dispatchSyncEvent` over CDP on the device once and records what it saw (not a criterion item).
  Cleanup on every exit: airplane mode off, the WebAPK uninstalled, the origin's data cleared,
  `adb reverse` and `adb forward` removed (BUILD §5.4: isolate by clearing, never wipe).

## C11-12 · Manifest and icons for the installable test build — low

- **Proposed Decision**: a generic static manifest from `vite-plugin-pwa`'s `manifest` option
  (name and short name "Trip", generic 192 and 512 icons, `start_url` `./`, `display:
standalone`); C16 replaces it with the config-generated one.

## C11-13 · Calls made while building, and review rounds 1-2 amendments — medium

Review finding ids: durability lens 1-5, test-validity lens TV-01..TV-04, round 2 R2-01..R2-02.

- **Amends C11-04 (implementer's call, accepted)**: the worker is built as a classic script
  (`rollupFormat: 'iife'`); the precache covers the shell's js, css and html plus the manifest and
  its icons. **Durability finding 4**: the boundary check also validates each overlay's shape
  (`foldedThrough` a string map, `quarantine` `{ops, lines}`, each tail entry `{from: integer ≥ 0,
lines: string[]}`), and a stored bundle whose first paint throws no longer blocks the refresh.
  **Durability finding 5**: the swap is a compare-and-swap on the `etag` the fetch was sent with
  (a newer bundle another tab stored first is never replaced by an older one).
- **Amends C11-06 (durability finding 1)**: `enqueue` stamps with `hlcObserve` against the
  field's last HLC (the combined view's clock: bundle `state/clock.json`, tail and outbox), not
  `hlcTick` alone, as the CLI's `trip set` does, so a slow device clock can't lose a newer edit to
  LWW. **(Durability findings 2, 3)**: with no Background Sync (`requestSync` reports
  `unsupported`) an online enqueue flushes from the page at once, else on the next `online`; and at
  every start, and after `source.set`/`token.set`, undelivered ops get a sync registration again
  (or that fallback). Page and worker flushes stay serial under the one Web Lock.
- **Amends C11-07 and the plan's "flush on reconnect" (Q31; TV-01)**: Background Sync is
  disabled in Playwright's headless shell (`sync.register` rejects), so the journeys open a
  persistent context on full Chromium (`channel: 'chromium'`, a temporary profile per session),
  where it is enabled. There Chromium fires the pending sync **by itself** when `online` is
  called, and the journey asserts the tag was registered, that the one PUT came from the service
  worker, and that no page request was sent. The CDP trigger (`fireSync`, D-14) is proven
  separately: with the page holding the flush lock, `fireSync` makes the worker's flush wait on
  it. Offline, a CDP-dispatched sync runs no handler (seen in Chromium and on the emulator).
  Deviation: the reconnect flush is the browser's own Background Sync, not the CDP event; that is
  the stronger evidence, and the CDP event would race it.
- **Amends C11-11 (implementer's calls; TV-02, TV-04)**: the suite waits for the page to report
  `navigator.onLine === false` before enqueuing (`adb reverse` survives airplane mode, so an op
  enqueued before Chrome notices goes straight out); it checks the sync registration holds
  `outbox`, sends the app to the background (`input keyevent HOME`) before airplane mode goes
  off, and checks over CDP (a browser-level Network watcher) that the PUT came from the service
  worker; setup uninstalls any `org.chromium.webapk.*` left by a cut-short run, and cleanup
  uninstalls before the CDP clear. Chrome's menu button may read "Update available. More
  options", so the menu match isn't anchored. The WebAPK package name changes per install.
- **Implementation calls (accepted)**: the icons are drawn as PNGs at build time (no binary in the
  repo); the genericness gate's `identifiers.txt` allows `i@izs.me`, a public npm author address
  that pnpm copies into the lockfile from glob 11's deprecation notice (pulled in by
  `workbox-build`); the alternative was a version override of a transitive dependency.
- **Open (R2-02, minor, deferred)**: setup's leftover uninstall removes every
  `org.chromium.webapk.*` on `trip-main`, not only this suite's (`localhost:<port>`) ones. No other
  WebAPK lives on `trip-main` in v0.1; narrow it to the suite's own start URL when another device
  suite installs one (C12's device adapters, or the pre-tag suite).
