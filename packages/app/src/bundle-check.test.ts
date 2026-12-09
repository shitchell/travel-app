/**
 * The boundary check a fetched bundle passes before it is swapped in (plan v0.1 C11; residue
 * C11-04, C10-02; design:D81; contract `.ai/reports/c11-contract.md` "bundle-check.ts").
 *
 *   checkBundle(value) -> {ok: true, bundle} | {ok: false, reason}
 *
 * A JSON object, `format === 1`, `version` equal to core's hash of it computed again, and core
 * `load` succeeds on its files. Good bundles here are assembled by core from a synthetic data dir.
 */
import { describe, expect, it } from 'vitest';
import { assembleBundle, bundleVersion } from '@trip/core';
import type { Bundle } from '@trip/core';
import { checkBundle } from './bundle-check.js';

const TRIP = '2026-11-harbor-visit';
const json = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;

const GOOD_DIR: Record<string, string> = {
  'travel.json': json({ $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} }),
  'catalog/locations.json': json({
    $schema: 'urn:trip:schema:locations',
    'example.harbor': { name: 'Harbor', tz: 'America/New_York' },
  }),
  'catalog/users.json': json({
    $schema: 'urn:trip:schema:users',
    '~demo': { name: 'Demo', email: 'demo@example.org' },
  }),
  [`~demo/trips/${TRIP}.json`]: json({
    $schema: 'urn:trip:schema:trips',
    [TRIP]: {
      name: 'Harbor visit',
      start: '2026-11-06',
      end: '2026-11-12',
      legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-12' }],
    },
  }),
};

const BUILT_MS = Date.parse('2026-12-01T00:00:00.000Z');
const assembled = (files: Record<string, string> = GOOD_DIR): { bundle: Bundle; text: string } =>
  assembleBundle({ files, schema: 1, builtMs: BUILT_MS });

type Checked = { ok: true; bundle: Bundle } | { ok: false; reason: string };
const check = (value: unknown): Promise<Checked> => checkBundle(value);

/** A copy of `obj` without `key`. */
function without(obj: object, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj };
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the member under test
  delete out[key];
  return out;
}

async function reasonFor(value: unknown): Promise<string> {
  const res = await check(value);
  expect(res.ok).toBe(false);
  if (res.ok) return '';
  expect(typeof res.reason).toBe('string');
  expect(res.reason.length).toBeGreaterThan(0);
  return res.reason;
}

describe('checkBundle: a good bundle (C11-04)', () => {
  it('accepts a bundle core assembled, and hands it back', async () => {
    const { bundle } = assembled();
    const res = await check(bundle);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.bundle).toEqual(bundle);
  });

  it('accepts the bundle as parsed from the text trip build writes', async () => {
    const { text, bundle } = assembled();
    const res = await check(JSON.parse(text) as unknown);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.bundle.version).toBe(bundle.version);
  });

  it('accepts a bundle whose built differs: built is not part of the version', async () => {
    const { bundle } = assembled();
    const res = await check({ ...bundle, built: '2030-01-01T00:00:00.000Z' });
    expect(res.ok).toBe(true);
  });
});

describe('checkBundle: not a bundle (C11-04)', () => {
  it.each([
    ['null', null],
    ['an array', []],
    ['a string', '{"format":1}'],
    ['a number', 1],
    ['undefined', undefined],
  ])('rejects %s with a reason', async (_name, value) => {
    await reasonFor(value);
  });

  it('rejects an object without files', async () => {
    await reasonFor(without(assembled().bundle, 'files'));
  });
});

describe('checkBundle: wrong format (C11-04)', () => {
  it('rejects format 2', async () => {
    await reasonFor({ ...assembled().bundle, format: 2 });
  });

  it('rejects a missing format', async () => {
    await reasonFor(without(assembled().bundle, 'format'));
  });
});

describe('checkBundle: version mismatch, a tampered bundle (C11-04, C10-02)', () => {
  it('rejects a bundle whose file was changed after the version was computed', async () => {
    const { bundle } = assembled();
    const trip = bundle.files[`~demo/trips/${TRIP}.json`] as Record<
      string,
      Record<string, unknown>
    >;
    const tampered: Bundle = {
      ...bundle,
      files: {
        ...bundle.files,
        [`~demo/trips/${TRIP}.json`]: { ...trip, [TRIP]: { ...trip[TRIP], name: 'Other visit' } },
      },
    };
    await reasonFor(tampered);
  });

  it('rejects a bundle whose version string was changed', async () => {
    const { bundle } = assembled();
    await reasonFor({ ...bundle, version: `sha256-${'0'.repeat(64)}` });
  });

  it('rejects a bundle with no version', async () => {
    await reasonFor(without(assembled().bundle, 'version'));
  });

  it('rejects a bundle whose overlay tail was changed after hashing', async () => {
    const { bundle } = assembled();
    const demo = bundle.overlays['~demo'];
    if (demo === undefined) throw new Error('the fixture has a ~demo overlay');
    const tail = {
      '~demo/ops/01JC000000000000000000DA01/2026-11.jsonl': { from: 0, lines: ['{}'] },
    };
    await reasonFor({ ...bundle, overlays: { ...bundle.overlays, '~demo': { ...demo, tail } } });
  });
});

describe('checkBundle: a malformed overlay, hash-consistent (C11-04)', () => {
  /** The good bundle with `~demo`'s overlay changed by `edit`, its version computed again. */
  function reshaped(edit: (overlay: Record<string, unknown>) => Record<string, unknown>): Bundle {
    const { bundle } = assembled();
    const demo = bundle.overlays['~demo'] as unknown as Record<string, unknown> | undefined;
    if (demo === undefined) throw new Error('the fixture has a ~demo overlay');
    const next = {
      ...bundle,
      overlays: { ...bundle.overlays, '~demo': edit({ ...demo }) },
    } as unknown as Bundle;
    return { ...next, version: bundleVersion(next) };
  }
  const OP_FILE = '~demo/ops/01JC000000000000000000DA01/2026-11.jsonl';

  it('accepts a well-formed tail, re-hashed (the shape check passes good overlays)', async () => {
    const res = await check(
      reshaped((o) => ({ ...o, tail: { [OP_FILE]: { from: 2, lines: [] } } })),
    );
    expect(res.ok).toBe(true);
  });

  const BAD: [string, (o: Record<string, unknown>) => Record<string, unknown>][] = [
    ['a tail entry with no lines', (o) => ({ ...o, tail: { [OP_FILE]: { from: 0 } } })],
    [
      'a tail entry whose lines are not strings',
      (o) => ({ ...o, tail: { [OP_FILE]: { from: 0, lines: [1] } } }),
    ],
    [
      'a tail entry with a negative from',
      (o) => ({ ...o, tail: { [OP_FILE]: { from: -1, lines: [] } } }),
    ],
    [
      'a tail entry with a fractional from',
      (o) => ({ ...o, tail: { [OP_FILE]: { from: 1.5, lines: [] } } }),
    ],
    ['a tail that is not an object', (o) => ({ ...o, tail: [] })],
    ['foldedThrough with a non-string id', (o) => ({ ...o, foldedThrough: { dev: 1 } })],
    ['a quarantine with no ops', (o) => ({ ...o, quarantine: { lines: {} } })],
    ['a quarantine with no lines', (o) => ({ ...o, quarantine: { ops: {} } })],
    ['an overlay that is not an object', () => [] as unknown as Record<string, unknown>],
  ];
  for (const [name, edit] of BAD) {
    it(`rejects ${name}`, async () => {
      const reason = await reasonFor(reshaped(edit));
      expect(reason).toMatch(/^overlay/);
    });
  }
});

describe('checkBundle: load failure (C11-04)', () => {
  it('rejects a self-consistent bundle whose files core load refuses', async () => {
    // A trips file declaring another collection's $schema: assembleBundle only parses JSON, so
    // the version is right, and only the load can catch it.
    const broken = {
      ...GOOD_DIR,
      [`~demo/trips/${TRIP}.json`]: json({
        $schema: 'urn:trip:schema:locations',
        [TRIP]: { name: 'Harbor visit', start: '2026-11-06', end: '2026-11-12', legs: [] },
      }),
    };
    await reasonFor(assembled(broken).bundle);
  });
});

describe('checkBundle: the reason says which check failed (C11-04)', () => {
  it('format, version and load failures give three different reasons', async () => {
    const { bundle } = assembled();
    const format = await reasonFor({ ...bundle, format: 2 });
    const version = await reasonFor({ ...bundle, version: `sha256-${'0'.repeat(64)}` });
    const broken = {
      ...GOOD_DIR,
      [`~demo/trips/${TRIP}.json`]: json({ $schema: 'urn:trip:schema:locations' }),
    };
    const load = await reasonFor(assembled(broken).bundle);
    expect(new Set([format, version, load]).size).toBe(3);
  });
});
