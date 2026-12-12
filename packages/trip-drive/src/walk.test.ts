/**
 * Chunk 26 (R2-3) A6 (lens F4 from #24): walk learns the app's built-in pages from the test bridge
 * (`window.__trip.layout.builtinPages()`), not from a list of its own. The app side (the bridge
 * call answering `['diagnostics']`) is proved in tests/e2e/bridge-clock.spec.ts.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as walk from './walk.js';

const SOURCE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'walk.ts'), 'utf8');

describe("A6: walk reads the built-in page ids from the app's bridge", () => {
  it('walk.ts no longer exports a hard-coded BUILTIN_PAGES list', () => {
    expect(Object.keys(walk)).not.toContain('BUILTIN_PAGES');
  });

  it("walk.ts names no built-in page id itself (no 'diagnostics' literal)", () => {
    expect(SOURCE).not.toMatch(/['"`]diagnostics['"`]/);
  });

  it('walk.ts asks the bridge for them: layout.builtinPages()', () => {
    expect(SOURCE).toMatch(/\.layout\.builtinPages\(\)/);
  });
});
