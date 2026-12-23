/**
 * Face A, C23a S7 (residue C23b-05): `trip settings set view.<name>.<param> <v>` (spec
 * `.ai/reports/43-settings-pages-spec.md` S7).
 *
 * The CLI's field registry takes the data-independent `view|scorer.<name>.<param>` pattern, so the
 * op the set writes is one the outbox and the fold accept. The typed check stays in
 * `validateSettingsChange` against the param-extended registry: a value of the wrong type, or a
 * param the View doesn't declare, is refused (exit 1, a `problems` entry) and nothing is written.
 * The setup mirrors `settings.cli.test.ts` ("a catalog View's param is a registered key").
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { demoFiles } from './demo.js';
import * as cli from './index.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const AT = '2026-11-01T00:00:00Z';
const DEV = '01JC000000000000000000CC01';
const OP_FILE = `~demo/ops/${DEV}/2026-11.jsonl`;
const DEMO = demoFiles(1, Date.parse(AT));
const VIEWS = {
  'catalog/views.json': {
    $schema: 'urn:trip:schema:views',
    near: { source: 'loadout', where: 'true', params: { max_km: 2.5 } },
  },
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c23a-'));
  dirs.push(dir);
  return dir;
}

function dataDir(extra: Record<string, unknown> = VIEWS): string {
  const dir = tempDir();
  for (const [path, value] of Object.entries({ ...DEMO, ...extra })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${JSON.stringify(value, null, 2)}\n`);
  }
  return dir;
}

function configDir(): string {
  const dir = tempDir();
  writeFileSync(
    join(dir, 'device.json'),
    `${JSON.stringify({ device: DEV, lastId: null, lastHlc: null })}\n`,
  );
  return dir;
}

interface Out {
  ok?: boolean;
  value?: unknown;
  layer?: unknown;
  op?: Record<string, unknown>;
  problems?: { code?: unknown; key?: unknown; message?: unknown }[];
  denial?: { code?: unknown; message?: unknown };
}

async function settings(...args: string[]): Promise<{ code: number; out: Out }> {
  const res = await run(['settings', '--json', ...args]);
  try {
    return { code: res.code, out: JSON.parse(res.stdout) as Out };
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
}

const set = (dir: string, key: string, value: string) =>
  settings('set', '--at', AT, '--config-dir', configDir(), key, value, dir);

describe('trip settings set view.<name>.<param> (S7)', () => {
  it('succeeds when the View declares the param: exit 0, one set op on settings/user', async () => {
    const dir = dataDir();
    const res = await set(dir, 'view.near.max_km', '5');
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.ok).toBe(true);
    expect(res.out.op).toMatchObject({
      target: { collection: 'settings', key: { file: 'user' } },
      field: 'view.near.max_km',
      op: 'set',
      value: 5,
    });
    const lines = readFileSync(join(dir, OP_FILE), 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
  });

  it('the fold applies it: after apply-ops, get reads it from the user layer', async () => {
    const dir = dataDir();
    expect((await set(dir, 'view.near.max_km', '5')).code).toBe(0);
    const apply = await run(['apply-ops', '--json', '--write', '--at', AT, dir]);
    expect(apply.code, apply.stdout).toBe(0);
    const got = await settings('get', 'view.near.max_km', dir);
    expect(got.code, JSON.stringify(got.out)).toBe(0);
    expect(got.out).toMatchObject({ value: 5, layer: 'user' });
  });

  it('a value of the wrong type is refused wrong-type; nothing written', async () => {
    const dir = dataDir();
    const res = await set(dir, 'view.near.max_km', '"far"');
    expect(res.code).toBe(1);
    expect(res.out.problems).toEqual([
      expect.objectContaining({ code: 'wrong-type', key: 'view.near.max_km' }),
    ]);
    expect(existsSync(join(dir, OP_FILE))).toBe(false);
  });

  it('a param the View does not declare is refused unknown-key; nothing written', async () => {
    const dir = dataDir();
    const res = await set(dir, 'view.near.no_such_param', '5');
    expect(res.code).toBe(1);
    expect(res.out.problems).toEqual([
      expect.objectContaining({ code: 'unknown-key', key: 'view.near.no_such_param' }),
    ]);
    expect(existsSync(join(dir, OP_FILE))).toBe(false);
  });

  it('a View that does not exist is refused unknown-key; nothing written', async () => {
    const dir = dataDir();
    const res = await set(dir, 'view.gone.max_km', '5');
    expect(res.code).toBe(1);
    expect(res.out.problems).toEqual([
      expect.objectContaining({ code: 'unknown-key', key: 'view.gone.max_km' }),
    ]);
    expect(existsSync(join(dir, OP_FILE))).toBe(false);
  });
});
