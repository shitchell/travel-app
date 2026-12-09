/**
 * The fold-and-build harness itself (plan v0.1 C11; residue C11-10, R4-09; C14 reuses it): against
 * a bare C2 mock, no browser. It proves the harness folds a flushed op into a new bundle, so the
 * reinstall journey's "same state" can't pass on a harness that did nothing.
 */
import { expect, test } from '@playwright/test';
import { createGitHubMock } from '../../packages/mocks/src/index.js';
import { BUNDLE_PATH, foldAndBuild, readDataDir, seedFiles } from './support/fold-build.js';

const TRIP = '2026-11-harbor-visit';
const DEV = '01JC000000000000000000DA01';
const OP_ID = '01JB0000000000000000000011';
const OP_FILE = `~demo/ops/${DEV}/2026-11.jsonl`;
const OP = {
  v: 1,
  id: OP_ID,
  dev: DEV,
  actor: '~demo',
  hlc: `2026-11-20T10:00:00.000Z/0000/${DEV}`,
  target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: 'task-a' } } },
  field: 'done',
  op: 'set',
  value: true,
};
const TICKS = { task: { 'task-a': { _: { _: { done: true } } } } };

async function seeded(): Promise<{ mock: ReturnType<typeof createGitHubMock>; paths: string[] }> {
  const mock = createGitHubMock({ owner: 'demo-owner', repo: 'demo-data' });
  const paths = await seedFiles(mock, 'main', readDataDir());
  return { mock, paths };
}

test.describe('fold-and-build harness', () => {
  test('fold-build: the fixture alone builds a bundle on the bundle branch holding the trip', async () => {
    const { mock, paths } = await seeded();
    expect(paths).toContain(`~demo/trips/${TRIP}.json`);
    const res = await foldAndBuild({ mock, paths });
    const onBundle = mock.file('bundle', BUNDLE_PATH);
    expect(onBundle?.text).toBe(res.bundleText);
    expect(res.bundle.format).toBe(1);
    expect(res.bundle.version).toMatch(/^sha256-[0-9a-f]{64}$/);
    expect(res.build.version).toBe(res.bundle.version);
    expect(Object.keys(res.bundle.files)).toContain(`~demo/trips/${TRIP}.json`);
    // The fold wrote its state files back on main.
    expect(res.changed).toContain('~demo/state/watermark.json');
    expect(mock.file('main', '~demo/state/watermark.json')).toBeDefined();
  });

  test('fold-build: a tick op on main is folded into ticks on main and in the bundle, with no tail', async () => {
    const { mock, paths } = await seeded();
    await mock.seed('main', OP_FILE, `${JSON.stringify(OP)}\n`);
    const res = await foldAndBuild({ mock, paths: [...paths, OP_FILE] });

    const ticksOnMain = JSON.parse(
      mock.file('main', '~demo/state/ticks.json')?.text ?? '{}',
    ) as Record<string, unknown>;
    expect(ticksOnMain[TRIP]).toEqual(TICKS);
    const ticksInBundle = res.bundle.files['~demo/state/ticks.json'] as Record<string, unknown>;
    expect(ticksInBundle[TRIP]).toEqual(TICKS);

    const overlay = res.bundle.overlays['~demo'];
    expect(overlay?.foldedThrough[DEV]).toBe(OP_ID);
    expect(overlay?.tail).toEqual({});
  });

  test('fold-build: folding again with nothing new keeps the version', async () => {
    const { mock, paths } = await seeded();
    await mock.seed('main', OP_FILE, `${JSON.stringify(OP)}\n`);
    const first = await foldAndBuild({ mock, paths: [...paths, OP_FILE] });
    const again = await foldAndBuild({ mock, paths: [...paths, OP_FILE, ...first.changed] });
    expect(again.bundle.version).toBe(first.bundle.version);
    expect(mock.file('bundle', BUNDLE_PATH)?.text).toBe(again.bundleText);
  });
});
