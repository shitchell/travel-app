import { describe, expect, it } from 'vitest';
import { bundleOrderKey } from '@trip/core';
import type { Bundle } from '@trip/core';
import type { StoredBundle } from './db.js';
import { candidateWins } from './outbox.js';

/** The ordering lives in the watermark file only (top-level fields absent: derived, H9). */
const bundle = (version: string, generation: number, w: number): Bundle =>
  ({
    version,
    files: { '~demo/state/watermark.json': { generation, files: { 'ops/a.jsonl': w } } },
    overlays: {},
  }) as never;
const held = (b: Bundle, source?: 'git' | 'mqtt'): StoredBundle => ({
  bundle: b,
  etag: null,
  version: b.version,
  fetchedAt: '',
  ...(source === undefined ? {} : { source }),
});

describe('candidateWins (H14; residue 36 B-3)', () => {
  it('the fixture orders as meant', () => {
    expect(bundleOrderKey(bundle('a', 1, 3))).toEqual({
      generation: 1,
      watermark: { '~demo/ops/a.jsonl': 3 },
    });
  });
  it('a higher watermark from mqtt replaces a git bundle', () => {
    expect(candidateWins(bundle('b', 0, 2), 'mqtt', held(bundle('a', 0, 1)))).toBe(true);
  });
  it('a cross-source tie keeps git either way', () => {
    expect(candidateWins(bundle('b', 0, 1), 'mqtt', held(bundle('a', 0, 1)))).toBe(false);
    expect(candidateWins(bundle('b', 0, 1), 'git', held(bundle('a', 0, 1), 'mqtt'))).toBe(true);
  });
  it('a same-source tie takes the candidate (an authored-only rebuild)', () => {
    expect(candidateWins(bundle('b', 0, 1), 'git', held(bundle('a', 0, 1)))).toBe(true);
  });
  it('never an older bundle, and the held version again is a no-op', () => {
    expect(candidateWins(bundle('b', 0, 1), 'git', held(bundle('a', 0, 2), 'mqtt'))).toBe(false);
    expect(candidateWins(bundle('a', 0, 9), 'git', held(bundle('a', 0, 1), 'mqtt'))).toBe(false);
  });
  it('fresh skips the ordering against the held one, not the candidate check', () => {
    expect(candidateWins(bundle('b', 0, 1), 'git', held(bundle('a', 0, 2)), true)).toBe(true);
  });
});
