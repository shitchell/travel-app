/** `trip-drive` targets, scoped by `in` (chunk 47: two "Stuff To Do" links to two places). */
import { describe, expect, it } from 'vitest';
import { checkTarget, describeTarget } from './target.js';

describe('checkTarget', () => {
  it('takes {role, name}', () => {
    expect(checkTarget({ role: 'link', name: 'Go' })).toEqual({ role: 'link', name: 'Go' });
  });

  it('takes {role, name, in: {role, name}}', () => {
    const t = { role: 'link', name: 'Go', in: { role: 'navigation', name: 'Menu' } };
    expect(checkTarget(t)).toEqual(t);
  });

  it.each([
    { role: 'link', name: 'Go', in: 'Menu' },
    { role: 'link', name: 'Go', in: { role: 'navigation' } },
    { role: 'link', name: 'Go', in: { role: 'navigation', name: 'Menu', selector: 'nav' } },
    { role: 'link', name: 'Go', in: { role: 'navigation', name: '' } },
    { role: 'link', in: { role: 'navigation', name: 'Menu' } },
    { role: 'link', name: 'Go', selector: '#go' },
  ])('refuses %j', (t) => {
    expect(() => checkTarget(t)).toThrow(/a target is/);
  });
});

describe('describeTarget', () => {
  it('names the scope', () => {
    expect(
      describeTarget({ role: 'link', name: 'Go', in: { role: 'region', name: 'Settings' } }),
    ).toBe('link "Go" in region "Settings"');
  });
});
