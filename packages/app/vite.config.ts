import { defineConfig } from 'vite';

/**
 * `--mode test` is the test build (BUILD-v2 5.2): `__TRIP_TEST__` turns the test bridge on, and the
 * output goes to `dist-test/`. Every other mode defines it false, so production drops the bridge.
 */
export default defineConfig(({ mode }) => {
  const test = mode === 'test';
  return {
    base: './',
    define: { __TRIP_TEST__: JSON.stringify(test) },
    build: {
      outDir: test ? 'dist-test' : 'dist',
      emptyOutDir: true,
    },
  };
});
