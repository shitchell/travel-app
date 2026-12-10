/**
 * Visual snapshots at journey checkpoints (BUILD 5.3; BUILD 6 deferred table, visual; C13): where
 * a checkpoint's baseline lives, how a screenshot is compared to it, and the Chromium a journey
 * launches so that a screenshot doesn't depend on the machine taking it.
 *
 * Determinism (C13's choice): the browser sees only the fonts in `packages/trip-drive/fonts/`
 * (DejaVu Sans, through FONTCONFIG_FILE), so every family, generic or named, renders in one font
 * checked into the repo whatever the host has installed; fontconfig and the flags below fix
 * antialiasing (greyscale), hinting (none), subpixel positioning (off) and the colour profile
 * (sRGB), and rendering stays on the CPU (no GPU). The viewport is Playwright's "Desktop Chrome" one; screenshots are taken with
 * animations disabled and the caret hidden.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the baselines live, under the workspace root: `<dir>/<journey>/<checkpoint>-<scheme>.png`. */
export const VISUAL_DIR = 'tests/e2e/visual';
/** Where a differing or unbaselined screenshot is written for review (gitignored). */
export const VISUAL_ACTUAL_DIR = 'test-results/visual';
/** Set to 1 to write each checkpoint's screenshot as its baseline instead of comparing. */
export const UPDATE_ENV = 'TRIP_DRIVE_UPDATE_VISUAL';

/** The fontconfig file that confines a journey's Chromium to the repo's font. */
export const FONTCONFIG_FILE = fileURLToPath(new URL('../fonts/fonts.conf', import.meta.url));

/** Chromium flags that pin text rendering and colour, the same on every host. */
export const VISUAL_ARGS = [
  '--font-render-hinting=none',
  '--disable-lcd-text',
  '--disable-font-subpixel-positioning',
  '--force-color-profile=srgb',
  '--hide-scrollbars',
  '--disable-gpu',
];

/** The browser environment with the font confinement added. */
export function visualEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return { ...env, FONTCONFIG_FILE };
}

export interface VisualResult {
  /** The baseline's path, relative to the workspace root (whether or not it exists). */
  baseline: string;
  /** Differing pixels against the baseline; null when there is no baseline. */
  diffPixels: number | null;
  /** Where this run's screenshot was written, when it differs or has no baseline. */
  actual?: string;
}

/** `<journey file's basename>/<checkpoint>-<scheme>.png`, the key both paths share. */
function key(journeyFile: string, checkpoint: string, scheme: string): string {
  return join(basename(journeyFile).replace(/\.ya?ml$/, ''), `${checkpoint}-${scheme}.png`);
}

type Comparator = (
  actual: Buffer,
  expected: Buffer,
  options?: { maxDiffPixels?: number; threshold?: number },
) => { errorMessage: string } | null;

let comparator: Comparator | undefined;

/**
 * Playwright's own PNG comparator (pixelmatch at its default per-pixel threshold, 0.2), the one
 * `toHaveScreenshot` uses, reached through `@playwright/test`'s dependency chain.
 */
function playwrightComparator(): Comparator {
  if (comparator !== undefined) return comparator;
  const fromTest = createRequire(createRequire(import.meta.url).resolve('@playwright/test'));
  const fromPlaywright = createRequire(fromTest.resolve('playwright'));
  const core = fromPlaywright('playwright-core/lib/coreBundle') as {
    utils: { getComparator(mime: string): Comparator };
  };
  comparator = core.utils.getComparator('image/png');
  return comparator;
}

/**
 * The number of pixels that differ between two PNGs at Playwright's default per-pixel threshold.
 * Images of different sizes are compared padded to the larger, as Playwright does.
 */
export function diffPixels(actual: Buffer, expected: Buffer): number {
  const result = playwrightComparator()(actual, expected, { maxDiffPixels: 0 });
  if (result === null) return 0;
  const m = /(\d+) pixels \(ratio/.exec(result.errorMessage);
  if (m?.[1] !== undefined) return Number(m[1]);
  // A size mismatch whose padding happens to match: count the area that isn't shared.
  const size = (b: Buffer): number => b.readUInt32BE(16) * b.readUInt32BE(20);
  return Math.max(1, Math.abs(size(actual) - size(expected)));
}

/**
 * Compares `png` with the checkpoint's baseline under `root`, or writes it as the baseline when
 * `TRIP_DRIVE_UPDATE_VISUAL=1`. A differing or unbaselined screenshot is written under
 * VISUAL_ACTUAL_DIR for review.
 */
export function compareCheckpoint(
  root: string,
  journeyFile: string,
  checkpoint: string,
  scheme: string,
  png: Buffer,
): VisualResult {
  const k = key(journeyFile, checkpoint, scheme);
  const baselineAbs = resolve(root, VISUAL_DIR, k);
  const baseline = relative(root, baselineAbs);
  if (process.env[UPDATE_ENV] === '1') {
    mkdirSync(dirname(baselineAbs), { recursive: true });
    writeFileSync(baselineAbs, png);
    return { baseline, diffPixels: 0 };
  }
  const n = existsSync(baselineAbs) ? diffPixels(png, readFileSync(baselineAbs)) : null;
  if (n === 0) return { baseline, diffPixels: 0 };
  const actualAbs = resolve(root, VISUAL_ACTUAL_DIR, k);
  mkdirSync(dirname(actualAbs), { recursive: true });
  writeFileSync(actualAbs, png);
  return { baseline, diffPixels: n, actual: relative(root, actualAbs) };
}
