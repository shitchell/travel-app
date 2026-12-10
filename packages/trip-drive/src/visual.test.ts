/**
 * `compareCheckpoint` and `diffPixels` (C13, the visual gate's comparison): a screenshot against
 * `tests/e2e/visual/<journey>/<checkpoint>-<scheme>.png` under a root, at Playwright's default
 * per-pixel threshold. The PNGs are committed baselines (two different screens of one size).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FONTCONFIG_FILE, compareCheckpoint, diffPixels } from './visual.js';

const VISUAL = fileURLToPath(new URL('../../../tests/e2e/visual/', import.meta.url));
const A = readFileSync(join(VISUAL, 'checkpoint-ok', 'ok-light.png'));
const B = readFileSync(join(VISUAL, 'offline-render', 'trips-light.png'));
const JOURNEY = 'tests/e2e/journeys/demo.yaml';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'visual-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function baseline(png: Buffer): void {
  mkdirSync(join(root, 'tests/e2e/visual/demo'), { recursive: true });
  writeFileSync(join(root, 'tests/e2e/visual/demo/home-light.png'), png);
}

describe('diffPixels', () => {
  it('is 0 for the same image and more than 0 for two different screens', () => {
    expect(diffPixels(A, A)).toBe(0);
    expect(diffPixels(A, B)).toBeGreaterThan(0);
    expect(diffPixels(A, B)).toBe(diffPixels(B, A));
  });
});

describe('compareCheckpoint', () => {
  it('a matching screenshot: 0 differing pixels, the baseline path relative to the root, nothing written', () => {
    baseline(A);
    expect(compareCheckpoint(root, JOURNEY, 'home', 'light', A)).toEqual({
      baseline: 'tests/e2e/visual/demo/home-light.png',
      diffPixels: 0,
    });
    expect(existsSync(join(root, 'test-results'))).toBe(false);
  });

  it('a differing screenshot: its differing pixels, and the screenshot written under test-results/visual/', () => {
    baseline(A);
    const r = compareCheckpoint(root, JOURNEY, 'home', 'light', B);
    expect(r).toEqual({
      baseline: 'tests/e2e/visual/demo/home-light.png',
      diffPixels: diffPixels(B, A),
      actual: 'test-results/visual/demo/home-light.png',
    });
    expect(readFileSync(join(root, r.actual ?? '')).equals(B)).toBe(true);
  });

  it('no baseline: diffPixels null, and the screenshot written for review', () => {
    const r = compareCheckpoint(root, JOURNEY, 'home', 'light', A);
    expect(r).toEqual({
      baseline: 'tests/e2e/visual/demo/home-light.png',
      diffPixels: null,
      actual: 'test-results/visual/demo/home-light.png',
    });
    expect(existsSync(join(root, r.baseline))).toBe(false);
  });

  it('TRIP_DRIVE_UPDATE_VISUAL=1 writes the screenshot as the baseline, replacing a different one', () => {
    baseline(B);
    vi.stubEnv('TRIP_DRIVE_UPDATE_VISUAL', '1');
    expect(compareCheckpoint(root, JOURNEY, 'home', 'light', A).diffPixels).toBe(0);
    expect(readFileSync(join(root, 'tests/e2e/visual/demo/home-light.png')).equals(A)).toBe(true);
    vi.unstubAllEnvs();
    expect(compareCheckpoint(root, JOURNEY, 'home', 'light', A).diffPixels).toBe(0);
  });
});

describe('the font confinement', () => {
  it('points fontconfig at the repo font directory, which holds the font and its licence', () => {
    const dir = join(FONTCONFIG_FILE, '..');
    expect(readFileSync(FONTCONFIG_FILE, 'utf8')).toContain('<dir prefix="relative">.</dir>');
    for (const f of ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'LICENSE']) {
      expect(existsSync(join(dir, f)), f).toBe(true);
    }
  });
});
