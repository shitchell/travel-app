/**
 * The app build's vite `define` (see vite.config.ts). It imports nothing, so a test can load it
 * straight from the source without built workspace packages (issue #46, the C25b reland:
 * loading vite.config.ts pulls in `@trip/core`'s `dist/`, which CI builds after `test:bats`).
 *
 * `__TRIP_TEST__` is true in `--mode test`; `__TRIP_REAL_GEO__` only when the env `TRIP_REAL_GEO`
 * is `1` (scripts/test-device sets it for the device suite's test build).
 */
export function appDefines(
  mode: string,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return {
    __TRIP_TEST__: JSON.stringify(mode === 'test'),
    __TRIP_REAL_GEO__: JSON.stringify(env['TRIP_REAL_GEO'] === '1'),
  };
}
