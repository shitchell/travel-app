# Residue: chunk 2-seam-skeleton (plan item C0)

Choices the chunk's L1 and its workers made beyond the plan's C0 item and residue R4-01, R4-02 and
R4-17 (BUILD §8, the paragraph overriding cairn-sdd step 6). Format as `.ai/residue/stage4.md`.
Each is Claude's call; none is the owner's. Each entry's "Recorded as" line names the `.gvp/` Decision an
interactive unit recorded it as, or why it isn't one.

### R4-01, R4-02, R4-17 taken

- **Taken**: each guess unchanged. R4-01: the blank page is `tests/e2e/fixtures/blank/` (it loads
  the bridge stub at `/bridge.js` and registers `sw.js`, whose start id is minted when the worker
  script starts). R4-02: `trip demo --at <iso>` (a full date-time with `Z` or an offset; a bare date
  is refused as `bad-option`), default the real clock. R4-17: `openSession` is one browser context;
  `trip-drive screen` alone is a one-step session.
- **Shown by**: `tests/e2e/world-verbs.spec.ts`, `tests/e2e/screen.spec.ts`,
  `packages/cli/src/demo.cli.test.ts`, each test titled with the observation it makes.

### C0-01 · The contract L1 fixed for the three faces

- **Anchor**: plan C0 (the faces' interfaces are unnamed beyond `trip demo --json`, `trip-drive
screen` and the verb names).
- **The choices** (Claude's):
  - Face A: `packages/cli` exports `run(argv)` → `{ code, stdout, stderr }` in-process (so the
    `cli` tier needs no build); the `trip` bin is a committed shim over `dist`. JSON errors are
    `{ "error": { "code": "bad-option" | "unknown-command", "message" } }` with exit 2.
  - The dataset's shape: `{ dataset, seed, at, mount: "~demo", users[], trips[{ id, name, start,
end, legs[{ id, name, zone, start, end }] }] }`, dates `YYYY-MM-DD`. The upcoming trip keeps
    its id (`trip-upcoming`) as `--at` moves; the multi-zone trip (`trip-multi-zone`) is in the
    past. C1 refits this shape to its schemas.
  - Face B stub: `window.__trip = { version: 0, marker, token: { set, get }, sw: { startInfo } }`;
    the token lives in the origin's IndexedDB and `get` returns the plain value (test builds only).
  - Face C: `openSession({ browser, baseURL, path? })` with `screen`, `offline`, `online`, `kill`,
    `clearStorage`, `injectToken`, `close`. A `screen()` diff prints only changed lines, each
    `+ ` or `- ` followed by the tree line verbatim, or exactly `(no change)`.
  - World verbs as library calls only: no `trip-drive offline` etc. on the command line, since a
    standalone call is a one-step session (R4-17) and journeys are C12's.
- **Cost if wrong**: C11/C12 rename a call or change its shape; rework in the seam packages only.
- **How it is detected**: C11's journeys, C12's `trip-drive journey` runner.
- **Recorded as**: `build:D14`.

### C0-02 · The build flag and the test-build command

- **The choice** (Claude's): Vite `define` of `__TRIP_TEST__`, true only under `--mode test`; the
  production build drops the bridge import by dead-code elimination. The test-build command is
  `pnpm run build:test` (output `packages/app/dist-test/`, gitignored). An e2e test scans both
  outputs for `BRIDGE_MARKER`. The genericness gate's "no bridge marker in production" scan
  (BUILD §6 genericness row) is not wired into `scripts/gates/genericness` by C0: the e2e test is
  the check for now.
- **Cost if wrong**: a later build path (C16's per-config build) ships the bridge without the e2e
  test noticing. **Detected by**: C16's deploy build review; the genericness row's own met-when.
- **Recorded as**: `build:D15`.

### C0-03 · How `kill` and `clear-storage` act

- **The choices** (Claude's): `kill` opens the new page first, then closes every other page, then
  stops all service workers over CDP (`ServiceWorker.enable` + `stopAllWorkers`), so the next
  navigation cold-starts the worker. `clearStorage` is CDP `Storage.clearDataForOrigin` with all
  storage types, plus `context.clearCookies()`.
- **Cost if wrong**: the Playwright half differs from the emulator half C11 builds (`am kill`);
  C11's reinstall/kill journeys catch it.
- **Recorded as**: `build:D16`.

### C0-04 · The e2e runner

- **The choices** (Claude's): one Playwright worker (some specs rebuild packages others load); the
  web server's port is derived from the checkout path (20000–29999) so worktrees don't share a
  server; the server is `trip-drive serve-blank`, built by the web server command itself so a bare
  `pnpm run test:e2e` works on a fresh checkout.
- **Cost if wrong**: a port collision between two checkouts with the same hash bucket (a flaky
  start); `test:e2e` time grows with the build step. C13 sets the tier's budget (R-02).
- **Recorded as**: `build:D17`.

### C0-05 · `fast-feedback` now calls the real `trip` bin

- **Observed**: `.claude/hooks/fast-feedback.sh` runs `trip validate --file` on JSON/YAML edits once
  `node_modules/.bin/trip` exists. After C0 it exists, and `validate` is C1's, so the hook adds an
  advisory `unknown command validate` note to every JSON/YAML edit until C1 lands. It doesn't
  block (exit 0, `additionalContext`). C0 doesn't stub `validate` (a stub that passes would be a
  fake validator).
- **Recorded as**: not a Decision (an observation of a transient hook note that ended when C1 landed `validate`, not a choice).

### C0-06 · The root typecheck and lint read `@trip/*` from `src`

- **The choice** (Claude's): the root `tsconfig.json` maps `@trip/*` to
  `./packages/*/src/index.ts` (`compilerOptions.paths`), so `typecheck` and the type-checked
  `lint` pass on a fresh checkout before any build (review finding W1). The packages'
  `tsconfig.build.json` extend `tsconfig.base.json`, and Vite and Vitest don't read `paths`, so
  builds still resolve each package through its `package.json` exports (`dist`).
- **Cost if wrong**: Playwright honors the root `paths` too, so an e2e spec that imports `@trip/*`
  by name loads `src`, not `dist` (today's specs import `src` by relative path anyway). A package
  whose entry is not `src/index.ts`, or an import of a deeper module path, needs its own `paths`
  line.
- **How it is detected**: `typecheck` or `lint` failing on a fresh checkout in CI.
- **Recorded as**: `build:D18`.
