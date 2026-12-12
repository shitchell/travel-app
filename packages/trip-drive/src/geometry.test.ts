/**
 * `inspect`'s sibling misalignment check (chunk 24 part 1; design:D196): siblings in a row or
 * column whose left or top edges differ by 1-3 px (a near miss, not a deliberate indent). Boxes
 * are `getBoundingClientRect()` values in CSS px.
 */
import { describe, expect, it } from 'vitest';
import { findMisaligned, type Box } from './geometry.js';

const box = (id: string, x: number, y: number, w = 100, h = 20): Box => ({ id, x, y, w, h });

describe('findMisaligned', () => {
  it('flags a column sibling whose left edge is 2px off the others', () => {
    const found = findMisaligned([box('a', 16, 0), box('b', 16, 30), box('c', 18, 60)]);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((m) => m.ids.includes('c'))).toBe(true);
    expect(found.some((m) => m.edge === 'left' && m.delta === 2)).toBe(true);
  });

  it('flags a row sibling whose top edge is 1px off', () => {
    const found = findMisaligned([box('a', 0, 100), box('b', 120, 101)]);
    expect(found).toEqual([{ ids: ['a', 'b'], edge: 'top', delta: 1 }]);
  });

  it('flags a 3px difference (the top of the range)', () => {
    expect(findMisaligned([box('a', 16, 0), box('b', 19, 40)])).toEqual([
      { ids: ['a', 'b'], edge: 'left', delta: 3 },
    ]);
  });

  it('flags nothing for exactly aligned siblings', () => {
    expect(findMisaligned([box('a', 16, 0), box('b', 16, 30), box('c', 16, 60)])).toEqual([]);
  });

  it('flags nothing for a deliberate offset (4px and more) or a sub-pixel one (under 1px)', () => {
    expect(findMisaligned([box('a', 16, 0), box('b', 20, 30)])).toEqual([]);
    expect(findMisaligned([box('a', 16, 0), box('b', 40, 30)])).toEqual([]);
    expect(findMisaligned([box('a', 16, 0), box('b', 16.4, 30)])).toEqual([]);
  });

  it('flags nothing for a single element or none', () => {
    expect(findMisaligned([box('a', 16, 0)])).toEqual([]);
    expect(findMisaligned([])).toEqual([]);
  });
});
