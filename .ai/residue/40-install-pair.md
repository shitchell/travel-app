# Residue: chunk 40-install-pair (plan item C22c, the install-and-pair command and the push device part)

The spec gate's calls (L0, doing the supervisor role under build:D19). The spec, with the design
text and the code it builds on, is `.ai/reports/40-install-pair-spec.md` in the main checkout
(untracked); its section 3 lists the 17 open choices these settle, numbered the same. Each is
**L0's call** (Claude's reasoning, given per row); none changes a guiding element or a requirement
the owner stated.

## C22c-01 · Script, not a trip-drive verb

- **Call:** `scripts/install-pair` (bash front: usage, reachability check, then `avd-run trip-main
--task install-pair`) with the work in `tests/device-suite/install-pair.mjs`, which exports
  `installAndPair(opts)`.
- **Why:** the device bridge already lives in the suite's plain `.mjs` and `avd-run` sits in
  `scripts/`; the suite, already holding the device, imports the module in-process.

## C22c-02 · Where the join code is kept (R7P-08's answer)

- **Call:** `<config dir>/pairing.json`, which `trip pair` already writes 0600 as the join code's
  object; the command encodes it with core's `encodeJoinCode`. U1 records it in DEPLOY.
- **Why:** one file with one writer, already read by `trip push`/`pull`; a second copy could drift.

## C22c-03 · Inputs and defaults

- **Call:** `scripts/install-pair [--url <url>] [--config-dir <dir>] [--pat-file <file>]`; config
  dir as `trip`'s; PAT file default `<config dir>/test-pat`; URL default `config.json`'s
  `app.baseUrl` when it is an absolute `https:` URL, else a usage error. Input files that are
  group/other readable are refused unread.
- **Why:** the default comes from the deployment's own config, so no host name is written in
  tracked text.

## C22c-04 · Unreachable is found before the emulator

- **Call:** a host-side `GET <url>` and `GET <url>config.json` (10 s, 2xx, JSON) before `avd-run`;
  `install-pair: <url> is not reachable (<cause>)`, exit 1.
- **Why:** no boot, and testable without an emulator.

## C22c-05 · Pairing drives the app's own screen

- **Call:** over CDP on the app's page: `#/pair`, the token, "Connect", the join code, then
  "Turn on".
- **Why:** the only path that works on the deployed build; secrets travel only over the forwarded
  CDP socket, never argv, `input text` or browser history.

## C22c-06 · Granting notifications

- **Call:** the app's "Turn on" clicked over CDP with `userGesture: true` in the WebAPK's page,
  Android's "Allow" tapped through `uiautomator`; then wait for the Doorbell's "on".
- **Why:** spike 3's proven path, and it sets the Doorbell's own switch (C22b-11, C22b-25).

## C22c-07 · One install path

- **Call:** `installWebApk`/`launchWebApk`/`standalonePage` move out of `run.mjs` into the shared
  module, unchanged.
- **Why:** the suite and the command share one install path; C25b later swaps in its adapter.

## C22c-08 · A WebAPK already installed

- **Call:** uninstall it (and clear the origin's data) first, then install fresh.
- **Why:** U1/P1c expect a fresh install and a known pairing; a re-pair on an old install would hit
  the join code's "replaces" confirmation.

## C22c-09 · The test build's push config

- **Call:** `scripts/test-device` generates a VAPID pair per run and builds the suite's one test
  build with `push: {senderUrl: http://localhost:8732, vapidPublicKey}`; the private key reaches the
  suite only through the environment of the `avd-run` line (SEC-04). Sender port 8732.
- **Why:** one build, outside the device hold.

## C22c-10 · The suite's setup

- **Call:** setup's bridge `pair()` + `installWebApk()` become one `installAndPair()` call
  (`ports: false`), then the existing items and `push-notify` run on that WebAPK.
- **Why:** the plan item's "installs and pairs its WebAPK once through the install-and-pair
  command"; one install instead of two.

## C22c-11 · The real sender in the suite

- **Call:** the suite spawns `trip reminders serve` on 127.0.0.1:8732 (no test mode, real FCM
  endpoints) with an operator credential from `operator-init`, then `trip pair --json` writes
  `pairing.json` in a temp config dir.
- **Why:** proves the real binaries and the deployment's names (R7P-03); `pairing.json` is what
  U1's command reads.

## C22c-12 · Port forwards

- **Call:** the command adds `adb forward tcp:9731` and, for a `localhost` URL only, `adb reverse`
  for the app's and the sender's ports, and removes only what it added. In the suite, the suite
  owns them. A forward counts as present only under `ANDROID_SERIAL` (SEC-02/COR-03).
- **Why:** the suite's cleanup already removes every forward; a host-wide check could drive the
  attached phone's Chrome.

## C22c-13 · The data-updated push

- **Call:** the device part posts the notify route with the operator credential through core's
  `callPushSender`, not through `trip push`.
- **Why:** `trip push`'s notify is proven by C22b's CLI e2e; this part's subject is FCM delivery
  and the worker.

## C22c-14 · What the command prints

- **Call:** text: the URL, the WebAPK package, "paired", "notifications: on"; `--json` `{url,
webapk, paired, notifications}`; never the PAT, the join code, room/key/token or the endpoint.
  Exit 0 done; 1 unreachable or a named step failed; 2 usage; 75 device busy.
- **Why:** nothing secret on the terminal. The owner's phone (P2) still needs the join code text,
  which the command never prints: carried to U1.

## C22c-15 · Running on a held device

- **Call:** `--exec` runs through `avd-run --exec`.
- **Why:** cheap; a device-tester in U1/P1c may hold the device around the command.

## C22c-16 · The bite test

- **Call:** bats in `tests/device/install-pair.bats` (in `pnpm test`) runs the command against a
  dead URL with stub `adb`/`emulator`/`avd-run`: exit non-zero, stderr names the URL, and no device
  call was made.
- **Why:** it bites the real entry point with no emulator.

## C22c-17 · Secrets cleanup in the device part

- **Call:** temp config dir, sender state dir and PAT file removed on every exit path (signals
  too, COR-07); the sender process killed; evidence JSON carries no secret.

## L0's addition · Emulator only

- **Call:** the module and the suite refuse to run unless `ANDROID_SERIAL` is an `emulator-*`
  serial (SEC-03), with a bats case. The device part uses a synthetic token file, never the real
  test PAT (U1 touches that first).
- **Why:** a physical phone is attached over adb on the device host.

## C22c-18 · A Chrome restart leaves a stale subscription on the sender

- **Finding:** after offline-render force-stops Chrome, Chrome registers a new FCM endpoint and the
  sender then holds two subscriptions for the one WebAPK; a data-updated push goes to both (both
  201). No route removes the old one (C22b-23). `push-notify` accepts one 2xx send per held
  subscription (4044e3b).
- **For:** U1 / stage 3, with C22b-23: decide whether the sender drops a stale endpoint (an
  unsubscribe route, or replacing by device on re-register).

## Review rounds

Round 1: security (SEC-01..03 major, SEC-04 minor) and correctness (COR-01 major, COR-02..07
minor, COR-08 nit), fixed in f578a2d and d602905. Round 2: a verification lens closed every
round-1 id and raised R2-01 (minor) and R2-02 (nit), fixed in 5ec9751. Device run on 4044e3b:
3 items, 3 pass.

## Carried to U1

C22b-02, C22b-23, C22b-30, C22a-12, C22c-18; the owner's phone needs the join code text for P2;
`app.baseUrl` must be set in the deployment's `config.json` for the command's default URL. For
stage 3 (D2-11): add the sha route `GET v1/version` and the `v1/` route table to DESIGN §14.1.
