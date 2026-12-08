import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * The browser e2e tier (`pnpm test:e2e`, BUILD 5.6; wired by C0). The web server builds and serves
 * C0's blank fixture page (residue R4-17), from this checkout's own build.
 *
 * The port is derived from this checkout's path, so worktrees running the tier side by side don't
 * share one server. One worker: some specs rebuild the packages the others load.
 */
const root = fileURLToPath(new URL('.', import.meta.url));
const port = 20_000 + (createHash('sha256').update(root).digest().readUInt16BE(0) % 10_000);
const baseURL = new URL('http://127.0.0.1/');
baseURL.port = String(port);

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  forbidOnly: true,
  // assertion-tally fails the run when a test passes having asserted nothing (BUILD 6).
  reporter: [['list'], ['./tests/e2e/support/assertion-tally.ts']],
  use: { baseURL: baseURL.href },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm --filter "@trip/trip-drive..." run build && node packages/trip-drive/bin/trip-drive.js serve-blank --port ${String(port)}`,
    url: new URL('/ping', baseURL).href,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
