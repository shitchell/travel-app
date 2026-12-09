/**
 * Presets (DESIGN §8: `resolved = merge(…merge(merge({}, P1), P2)…, trip)`, left to right, the trip
 * last, `extends` expanded in place; design:D70; residue C4-09).
 *
 * `resolvePresets(trip, presets, opts?)` lives in `./merge.js` (and the package index): `presets`
 * is the preset collection keyed by ID, the order is the trip's own `presets` list, and `opts` is
 * the engine's (C4-01). Each preset below appends its own name to `trace` with `trace+`, so the
 * application order is visible in the output.
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { MergeError, resolvePresets } from './merge.js';

type Obj = Record<string, unknown>;

/** A preset that appends its name to `trace`, plus `extra` fields. */
const traced = (name: string, extra: Obj = {}): Obj => ({ 'trace+': [name], ...extra });

function denial(fn: () => unknown): MergeError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(MergeError);
    return err as MergeError;
  }
  throw new Error('expected a MergeError, but nothing was thrown');
}

describe('resolvePresets: export', () => {
  it('is re-exported from the package index', () => {
    expect((core as unknown as Obj)['resolvePresets']).toBe(resolvePresets);
  });
});

describe('order: left to right, the trip last (DESIGN §8)', () => {
  it("applies the trip's presets in list order, then the trip", () => {
    const presets = { 'example-a': traced('a'), 'example-b': traced('b') };
    const trip = { presets: ['example-b', 'example-a'], 'trace+': ['trip'] };
    expect((resolvePresets(trip, presets) as Obj)['trace']).toEqual(['b', 'a', 'trip']);
  });

  it("a later preset's scalar beats an earlier one's, and the trip's beats both", () => {
    const presets = {
      'example-a': { pace: 'slow', bags: 1, meals: 'self' },
      'example-b': { pace: 'fast', bags: 2 },
    };
    const out = resolvePresets({ presets: ['example-a', 'example-b'], bags: 3 }, presets) as Obj;
    expect(out).toMatchObject({ pace: 'fast', bags: 3, meals: 'self' });
  });

  it("the trip's presets list is kept in the output as data", () => {
    const out = resolvePresets({ presets: ['example-a'] }, { 'example-a': { pace: 'slow' } });
    expect(out).toEqual({ presets: ['example-a'], pace: 'slow' });
  });

  it('a trip with no presets resolves to itself', () => {
    expect(resolvePresets({ name: 'Harbor visit' }, { 'example-a': { pace: 'slow' } })).toEqual({
      name: 'Harbor visit',
    });
  });

  it('the trip layer uses the engine: null deletes a preset field and operators apply', () => {
    const presets = { 'example-a': { pace: 'slow', tags: ['coast'] } };
    const out = resolvePresets(
      { presets: ['example-a'], pace: null, 'tags+': ['city'] },
      presets,
    ) as Obj;
    expect(Object.hasOwn(out, 'pace')).toBe(false);
    expect(out['tags']).toEqual(['coast', 'city']);
  });
});

describe('extends, expanded in place (DESIGN §8; C4-09)', () => {
  it('extends as a string applies the named preset just before the one extending it', () => {
    const presets = {
      'example-base': traced('base'),
      'example-a': traced('a', { extends: 'example-base' }),
    };
    const trip = { presets: ['example-a'], 'trace+': ['trip'] };
    expect((resolvePresets(trip, presets) as Obj)['trace']).toEqual(['base', 'a', 'trip']);
  });

  it('extends as a list expands left to right, depth-first, before the preset', () => {
    const presets = {
      'example-a': traced('a', { extends: ['example-b', 'example-c'] }),
      'example-b': traced('b', { extends: 'example-d' }),
      'example-c': traced('c'),
      'example-d': traced('d'),
    };
    const trip = { presets: ['example-a'], 'trace+': ['trip'] };
    expect((resolvePresets(trip, presets) as Obj)['trace']).toEqual(['d', 'b', 'c', 'a', 'trip']);
  });

  it('a diamond applies the shared base once, at its first position', () => {
    const presets = {
      'example-base': traced('base', { x: 'base', y: 'base' }),
      'example-left': traced('left', { extends: 'example-base', x: 'left' }),
      'example-right': traced('right', { extends: 'example-base', y: 'right' }),
    };
    const out = resolvePresets({ presets: ['example-left', 'example-right'] }, presets) as Obj;
    expect(out['trace']).toEqual(['base', 'left', 'right']);
    // Applying the base again before example-right would have put x back to "base".
    expect(out).toMatchObject({ x: 'left', y: 'right' });
  });

  it('a preset the trip lists after it was already pulled in by extends is not applied again', () => {
    const presets = {
      'example-base': traced('base'),
      'example-a': traced('a', { extends: 'example-base' }),
    };
    const out = resolvePresets({ presets: ['example-a', 'example-base'] }, presets) as Obj;
    expect(out['trace']).toEqual(['base', 'a']);
  });

  it('extends is stripped from the output', () => {
    const presets = {
      'example-base': { pace: 'slow' },
      'example-a': { extends: ['example-base'], bags: 1 },
    };
    const out = resolvePresets({ presets: ['example-a'] }, presets) as Obj;
    expect(Object.hasOwn(out, 'extends')).toBe(false);
    expect(out).toMatchObject({ pace: 'slow', bags: 1 });
  });

  it("a preset's own presets field is ordinary data: the presets it names are not applied", () => {
    const presets = {
      'example-a': { presets: ['example-hidden'], pace: 'slow' },
      'example-hidden': traced('hidden', { secret: true }),
    };
    const out = resolvePresets({ presets: ['example-a'] }, presets) as Obj;
    expect(Object.hasOwn(out, 'secret')).toBe(false);
    expect(Object.hasOwn(out, 'trace')).toBe(false);
    expect(out['pace']).toBe('slow');
    expect(out['presets']).toEqual(['example-a']);
  });
});

describe('denials (C4-09)', () => {
  it('extends-cycle: a extends b, b extends a', () => {
    const presets = {
      'example-a': { extends: 'example-b' },
      'example-b': { extends: 'example-a' },
    };
    expect(denial(() => resolvePresets({ presets: ['example-a'] }, presets)).code).toBe(
      'extends-cycle',
    );
  });

  it('extends-cycle: a preset extending itself', () => {
    const presets = { 'example-a': { extends: ['example-a'] } };
    expect(denial(() => resolvePresets({ presets: ['example-a'] }, presets)).code).toBe(
      'extends-cycle',
    );
  });

  it('unknown-preset: the trip names a preset that does not exist', () => {
    const e = denial(() => resolvePresets({ presets: ['example-missing'] }, {}));
    expect(e.code).toBe('unknown-preset');
    expect(e.message).toContain('example-missing');
  });

  it('unknown-preset: extends names a preset that does not exist', () => {
    const presets = { 'example-a': { extends: 'example-missing' } };
    const e = denial(() => resolvePresets({ presets: ['example-a'] }, presets));
    expect(e.code).toBe('unknown-preset');
    expect(e.message).toContain('example-missing');
  });
});

describe('identity from opts (C4-01, C4-02)', () => {
  it('legs+ is deduped by ["location","from"], keeping the preset\'s leg unchanged', () => {
    const identity = (path: readonly string[]): string[] | undefined =>
      path.join('.') === 'legs' ? ['location', 'from'] : undefined;
    const presets = {
      'example-coast': {
        legs: [{ location: 'example.harbor', from: '2026-11-06', note: 'preset' }],
      },
    };
    const trip = {
      presets: ['example-coast'],
      'legs+': [
        { location: 'example.harbor', from: '2026-11-06', note: 'trip' },
        { location: 'example.harbor', from: '2026-11-09' },
        { location: 'example.cove', from: '2026-11-08' },
      ],
    };
    const out = resolvePresets(trip, presets, { identity }) as Obj;
    expect(out['legs']).toEqual([
      { location: 'example.harbor', from: '2026-11-06', note: 'preset' },
      { location: 'example.harbor', from: '2026-11-09' },
      { location: 'example.cove', from: '2026-11-08' },
    ]);
  });
});
