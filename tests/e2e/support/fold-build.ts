/**
 * The fold-and-build harness for the specs (plan v0.1 C11; residue C11-10, R4-09): it lives in
 * `trip-drive` since C12 (the journey runner's `fold` step); this module re-exports it, with the
 * synthetic fixture data dir as `readDataDir`'s default.
 */
import { join } from 'node:path';
import { readDataDir as readDir } from '../../../packages/trip-drive/src/fold-build.js';
import { ROOT } from './spawn.js';

export {
  BUNDLE_PATH,
  foldAndBuild,
  seedFiles,
  type FoldBuildOptions,
  type FoldBuildResult,
  type MockRepo,
} from '../../../packages/trip-drive/src/fold-build.js';

/** The synthetic data dir every journey starts from (`~demo` only). */
export const FIXTURE_DIR = join(ROOT, 'tests', 'e2e', 'fixtures', 'data');

/** Every file under `dir` (default the fixture data), keyed by its `/`-separated relative path. */
export function readDataDir(dir: string = FIXTURE_DIR): Record<string, string> {
  return readDir(dir);
}
