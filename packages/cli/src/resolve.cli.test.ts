/**
 * Face A: `trip resolve` before the resolver (plan v0.1 C3; residue C3-03 to C3-07, R4-19, R4-21).
 *
 *   trip resolve <demo | dir> [--json] [--user ~name] [--seed N] [--at <iso>]
 *
 * Prints `{ ok: true, schema, collections: { <name>: { <id>: record } } }`, every registered
 * collection present, records without `$schema`; a load error is `{ ok: false, errors }` and a
 * newer `travel.json` is `{ ok: false, refusal: { code: 'newer-schema', … } }`, both exit 1;
 * usage errors exit 2 as in `trip validate`. The CLI mounts `<dir>/catalog` and one overlay
 * `<dir>/~<user>`: `--user`, or else the only `~*` dir present.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as cli from './index.js';
import * as demo from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');
const NEWER = join(FIXTURES, 'newer-schema');
const ANNOTATIONS = join(FIXTURES, 'loader', 'annotations');
const TWO_USERS = join(FIXTURES, 'loader', 'two-users');
const DUPLICATE = join(FIXTURES, 'loader', 'duplicate-id');
const CATALOG_ONLY = join(FIXTURES, 'valid', 'provides');

const AT = '2026-11-01T00:00:00Z';

interface Finding {
  check: string;
  file: string;
  path: string;
  message: string;
  code?: string;
}
interface Resolved {
  ok: boolean;
  schema?: number;
  collections?: Record<string, Record<string, Record<string, unknown>>>;
  errors?: Finding[];
  refusal?: { code?: unknown; dataSchema?: unknown; appSchema?: unknown; message?: unknown };
  error?: { code?: unknown; message?: unknown };
}

async function resolve(...args: string[]): Promise<{ code: number; out: Resolved }> {
  const res = await run(['resolve', '--json', ...args]);
  let out: Resolved;
  try {
    out = JSON.parse(res.stdout) as Resolved;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

function collections(out: Resolved): Record<string, Record<string, Record<string, unknown>>> {
  expect(out.ok, JSON.stringify(out)).toBe(true);
  if (out.collections === undefined) throw new Error(`no collections: ${JSON.stringify(out)}`);
  return out.collections;
}

const demoFiles = (): Record<string, Record<string, unknown>> =>
  demo.demoFiles(1, Date.parse(AT)) as Record<string, Record<string, unknown>>;
const idsOf = (file: Record<string, unknown> | undefined): string[] =>
  Object.keys(file ?? {})
    .filter((k) => k !== '$schema')
    .sort();

describe('trip resolve demo --json (C3 acceptance; R4-19, R4-21, C3-07)', () => {
  const args = ['--seed', '1', '--at', AT, 'demo'];

  it('exits 0 with ok and schema 1', async () => {
    const { code, out } = await resolve(...args);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(out.schema).toBe(1);
    expect(code).toBe(0);
  });

  it("holds the demo's two trips keyed by ID", async () => {
    const { out } = await resolve(...args);
    const tripIds = Object.entries(demoFiles())
      .filter(([path]) => path.startsWith('~demo/trips/'))
      .flatMap(([, file]) => idsOf(file))
      .sort();
    expect(tripIds).toHaveLength(2);
    expect(Object.keys(collections(out)['trips'] ?? {}).sort()).toEqual(tripIds);
  });

  it("holds the demo's stops as locations and its users", async () => {
    const { out } = await resolve(...args);
    const c = collections(out);
    expect(Object.keys(c['locations'] ?? {}).sort()).toEqual(
      idsOf(demoFiles()['catalog/locations.json']),
    );
    expect(Object.keys(c['users'] ?? {}).sort()).toEqual(idsOf(demoFiles()['catalog/users.json']));
  });

  it('has a key for every built-in collection (defaults/manifest.json), empty ones included', async () => {
    const { out } = await resolve(...args);
    const builtin = JSON.parse(readFileSync(join(ROOT, 'defaults', 'manifest.json'), 'utf8')) as {
      collections: Record<string, unknown>;
    };
    const c = collections(out);
    expect(Object.keys(c)).toEqual(expect.arrayContaining(Object.keys(builtin.collections)));
    // The demo stores no vocab file, so its collection is present and empty.
    expect(c['vocab']).toEqual({});
  });

  it('prints records without $schema', async () => {
    const { out } = await resolve(...args);
    for (const [name, records] of Object.entries(collections(out))) {
      expect(Object.keys(records), name).not.toContain('$schema');
    }
  });

  it('exits 0 without --json too', async () => {
    const res = await run(['resolve', ...args]);
    expect(res.code).toBe(0);
  });
});

describe('trip resolve <newer-schema fixture> (C3 acceptance; C3-04, design:D77)', () => {
  it('exits 1 with ok false and the newer-schema refusal naming both versions', async () => {
    const { code, out } = await resolve(NEWER);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.refusal?.code).toBe('newer-schema');
    expect(out.refusal?.dataSchema).toBe(2);
    expect(out.refusal?.appSchema).toBe(1);
    expect(typeof out.refusal?.message).toBe('string');
    expect(String(out.refusal?.message)).toMatch(/\b2\b/);
    expect(String(out.refusal?.message)).toMatch(/\b1\b/);
    expect(out.collections).toBeUndefined();
  });

  it('without --json: exits 1 and shows the same refusal message', async () => {
    const { out } = await resolve(NEWER);
    const res = await run(['resolve', NEWER]);
    expect(res.code).toBe(1);
    expect(res.stdout + res.stderr).toContain(String(out.refusal?.message));
  });
});

describe('trip resolve <dir>: mounts and annotations (C3-05, C3-06; design:D15, design:D17)', () => {
  it('deep-merges the overlay annotation onto the catalog record', async () => {
    const { code, out } = await resolve(ANNOTATIONS);
    expect(code).toBe(0);
    expect(collections(out)['roles']?.['example.lamp']).toEqual({
      name: 'Lamp',
      category: 'light',
      tags: ['spare'],
      notes: 'catalog note',
      status: 'keep',
      'x-detail': { size: 's', color: 'blue' },
    });
  });

  it('keeps catalog records with no annotation and adds the overlay additions', async () => {
    const { out } = await resolve(ANNOTATIONS);
    const roles = collections(out)['roles'] ?? {};
    expect(roles['example.cord']).toEqual({ name: 'Cord', category: 'power' });
    expect(roles['example.stove']).toEqual({
      name: 'Stove',
      category: 'cooking',
      status: 'wanted',
    });
  });

  it('--user naming the only overlay gives the same result', async () => {
    const implicit = await resolve(ANNOTATIONS);
    const explicit = await resolve('--user', '~demo', ANNOTATIONS);
    expect(explicit.code).toBe(0);
    expect(explicit.out).toEqual(implicit.out);
  });

  it('--user picks one overlay of several', async () => {
    const a = await resolve('--user', '~demo', TWO_USERS);
    const b = await resolve('--user', '~user', TWO_USERS);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(collections(a.out)['roles']?.['example.lamp']?.['status']).toBe('keep');
    expect(collections(b.out)['roles']?.['example.lamp']?.['status']).toBe('review');
  });

  it('several overlays and no --user: a usage error, exit 2', async () => {
    const { code, out } = await resolve(TWO_USERS);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
    expect(typeof out.error?.message).toBe('string');
  });

  it('several overlays and no --user without --json: exit 2', async () => {
    const res = await run(['resolve', TWO_USERS]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--user');
    expect(res.stderr).not.toMatch(/unknown command/);
  });

  it('a dir with only catalog/ loads the catalog alone', async () => {
    const { code, out } = await resolve(CATALOG_ONLY);
    expect(code).toBe(0);
    expect(Object.keys(collections(out)['roles'] ?? {}).sort()).toEqual([
      'power.bank.large',
      'power.bank.small',
      'shelter.bugnet',
    ]);
  });
});

describe('trip resolve <dir>: load errors (C3-06, C3-07)', () => {
  it('a duplicate ID: exit 1, ok false, a load error with code duplicate-id', async () => {
    const { code, out } = await resolve(DUPLICATE);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.errors).toContainEqual(
      expect.objectContaining({ check: 'load', code: 'duplicate-id' }),
    );
    expect(out.errors?.find((e) => e.code === 'duplicate-id')?.message).toContain(
      '2026-11-harbor-visit',
    );
  });

  it('a duplicate ID without --json: exit 1', async () => {
    const res = await run(['resolve', DUPLICATE]);
    expect(res.code).toBe(1);
  });
});

describe('trip resolve: usage errors exit 2', () => {
  it.each([
    ['no target', []],
    ['an unknown option', ['--nope', 'demo']],
    ['--user with no value', ['demo', '--user']],
    ['a bad --seed', ['--seed', 'seven', 'demo']],
    ['a bad --at', ['--at', 'not-a-date', 'demo']],
    ['a target that is neither demo nor a directory', [join(FIXTURES, 'no-such-dir')]],
  ])('%s', async (_label, args) => {
    const { code, out } = await resolve(...args);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });
});
