import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * The browser e2e tier (`pnpm test:e2e`, BUILD 5.6; wired by C0). The web server builds and serves
 * C0's blank fixture page (residue R4-17), from this checkout's own build.
 *
 * The same command builds what the CSP-strict page test serves (residue R3-13): `@trip/core`'s
 * `dist/validators.js`, and the page's control bundled by esbuild (`@trip/core` owns esbuild) to
 * the gitignored `tests/e2e/fixtures/csp-strict/dist/control.js`.
 *
 * It also runs `pnpm run build:test` once, for the app shell's journeys (C11).
 *
 * The port is derived from this checkout's path, so worktrees running the tier side by side don't
 * share one server.
 *
 * Workers (chunk 24): the specs that rebuild what the others serve (`deploy-build`, `seam-cli`:
 * `packages/app/dist/` and `dist-test/`), and any test tagged `@builds` (deploy-runtime's example
 * build, which writes `src/tokens.css` and can put back `dist-test/`), run first, one at a time,
 * in the `builds` project; the
 * rest run in parallel once they are done (`chromium` depends on `builds`). Every server a spec
 * starts listens on port 0, and builds of their own go to temporary dirs, so the rest share
 * nothing but the read-only builds.
 */
// Every browser the tier starts (the fixture's, the specs' own, the `trip-drive` bins') runs with
// the host's D-Bus session bus cut off, as `trip-drive`'s BROWSER_ENV does: otherwise Linux
// Chromium hands notifications to the desktop's notification server, whose closing one drops it
// from `registration.getNotifications()` (the flaky `notifications()` specs), as on CI.
process.env['DBUS_SESSION_BUS_ADDRESS'] = 'disabled:';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = 20_000 + (createHash('sha256').update(root).digest().readUInt16BE(0) % 10_000);
const baseURL = new URL('http://127.0.0.1/');
baseURL.port = String(port);
const cspFixture = join(root, 'tests', 'e2e', 'fixtures', 'csp-strict');
const cspControl = JSON.stringify(join(cspFixture, 'control-entry.js'));
const cspControlOut = JSON.stringify(join(cspFixture, 'dist', 'control.js'));
const BUILDS = ['**/deploy-build.spec.ts', '**/seam-cli.spec.ts'];
/** Specs with some tests tagged `@builds`: those run in `builds`, the rest in `chromium`. */
const TAGGED = ['**/deploy-runtime.spec.ts'];

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  workers: 4,
  forbidOnly: true,
  // assertion-tally fails the run when a test passes having asserted nothing (BUILD 6).
  reporter: [['list'], ['./tests/e2e/support/assertion-tally.ts']],
  use: { baseURL: baseURL.href },
  projects: [
    {
      name: 'builds',
      testMatch: BUILDS,
      workers: 1,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'builds-tagged',
      testMatch: TAGGED,
      grep: /@builds/,
      dependencies: ['builds'],
      workers: 1,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium',
      testIgnore: BUILDS,
      grepInvert: /@builds/,
      dependencies: ['builds', 'builds-tagged'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: [
      'pnpm --filter "@trip/trip-drive..." --filter @trip/core run build',
      `pnpm --filter @trip/core exec esbuild ${cspControl} --bundle --format=esm --platform=browser --log-level=warning --outfile=${cspControlOut}`,
      // The app shell's test build (`packages/app/dist-test/`), built once for every journey that
      // serves it through `serveApp` (plan v0.1 C11).
      'pnpm run -s build:test',
      `node packages/trip-drive/bin/trip-drive.js serve-blank --port ${String(port)}`,
    ].join(' && '),
    url: new URL('/ping', baseURL).href,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
