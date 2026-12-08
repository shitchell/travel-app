/**
 * `diffScreens`, the pure line diff behind a session's later `screen()` calls (contract E: only
 * changed lines, each `+ ` or `- ` then the tree line verbatim, or exactly `(no change)`).
 */
import { describe, expect, it } from 'vitest';
import { diffScreens, NO_CHANGE } from './index.js';

const lines = (...l: string[]): string => l.join('\n');

describe('diffScreens', () => {
  it('prints exactly (no change) for identical screens', () => {
    const s = lines('- main "blank":', '  - paragraph: Stay', '  - button "Go"');
    expect(diffScreens(s, s)).toBe(NO_CHANGE);
    expect(NO_CHANGE).toBe('(no change)');
  });

  it('prints only the "+ " line for an insertion between kept lines', () => {
    const before = lines('- main "blank":', '  - paragraph: Stay', '  - paragraph: Also');
    const after = lines(
      '- main "blank":',
      '  - paragraph: Stay',
      '  - button "Go"',
      '  - paragraph: Also',
    );
    expect(diffScreens(before, after)).toBe('+   - button "Go"');
  });

  it('prints only the "- " line for a removal between kept lines', () => {
    const before = lines(
      '- main "blank":',
      '  - paragraph: Stay',
      '  - button "Go"',
      '  - paragraph: Also',
    );
    const after = lines('- main "blank":', '  - paragraph: Stay', '  - paragraph: Also');
    expect(diffScreens(before, after)).toBe('-   - button "Go"');
  });

  it('prints a changed line as "- old" then "+ new", leaving kept lines out', () => {
    const before = lines('- main "blank":', '  - button "Go"', '  - paragraph: Stay');
    const after = lines('- main "blank":', '  - button "Stop"', '  - paragraph: Stay');
    expect(diffScreens(before, after)).toBe(lines('-   - button "Go"', '+   - button "Stop"'));
  });
});
