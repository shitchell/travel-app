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

describe('chunk 47: a link whose name another link on the screen shares is tapped in its landmark', () => {
  const SNAP = [
    '- navigation "Menu":',
    '  - link "Stuff To Do":',
    '    - /url: "#/p/stuff-to-do"',
    '- region "Settings":',
    '  - link "Stuff To Do":',
    '    - /url: "#/p/settings/stuff-to-do"',
    '  - link "Theme":',
    '    - /url: "#/p/settings/theme"',
    '- link "Home":',
    '  - /url: "#/"',
  ].join('\n');

  it('snapshotLinks keeps the named landmark each link is in', () => {
    expect(walk.snapshotLinks(SNAP)).toEqual([
      { name: 'Stuff To Do', url: '#/p/stuff-to-do', in: { role: 'navigation', name: 'Menu' } },
      {
        name: 'Stuff To Do',
        url: '#/p/settings/stuff-to-do',
        in: { role: 'region', name: 'Settings' },
      },
      { name: 'Theme', url: '#/p/settings/theme', in: { role: 'region', name: 'Settings' } },
      { name: 'Home', url: '#/' },
    ]);
  });

  it('linkTarget scopes a clashing name to its landmark', () => {
    const links = walk.snapshotLinks(SNAP);
    const [, settings] = links;
    if (settings === undefined) throw new Error('no second link');
    expect(walk.linkTarget(settings, links)).toEqual({
      role: 'link',
      name: 'Stuff To Do',
      in: { role: 'region', name: 'Settings' },
    });
  });

  it('linkTarget leaves an unambiguous name unscoped', () => {
    const links = walk.snapshotLinks(SNAP);
    const [, , theme] = links;
    if (theme === undefined) throw new Error('no third link');
    expect(walk.linkTarget(theme, links)).toEqual({ role: 'link', name: 'Theme' });
  });

  it('linkTarget leaves a clashing link outside any landmark unscoped', () => {
    const bare = { name: 'Go', url: '#/a' };
    const links = [bare, { name: 'Go', url: '#/b', in: { role: 'main', name: 'Page' } }];
    expect(walk.linkTarget(bare, links)).toEqual({ role: 'link', name: 'Go' });
  });
});
