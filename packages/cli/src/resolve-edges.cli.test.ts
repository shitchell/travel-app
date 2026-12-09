/**
 * Face A: the loader edge rules the CLI owns (residue C3-09): `--user` naming no overlay is a
 * usage error; `trip validate` reports a newer-schema refusal as a `load` error; a `.json` file
 * outside `catalog/` and every `~<user>/` overlay is `unregistered-file`.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');

interface Finding {
  check: string;
  file: string;
  path: string;
  message: string;
  code?: string;
}

async function json(argv: string[]): Promise<{ code: number; out: Record<string, unknown> }> {
  const res = await run([...argv, '--json']);
  return { code: res.code, out: JSON.parse(res.stdout) as Record<string, unknown> };
}

describe('--user naming no overlay (C3-09)', () => {
  it('trip resolve: exit 2, bad-input, naming the user', async () => {
    const { code, out } = await json([
      'resolve',
      '--user',
      '~nobody',
      join(FIXTURES, 'loader', 'two-users'),
    ]);
    expect(code).toBe(2);
    const error = out['error'] as { code?: unknown; message?: unknown };
    expect(error.code).toBe('bad-input');
    expect(String(error.message)).toContain('~nobody');
  });
});

describe('trip validate on a newer-schema target (C3-09)', () => {
  it('exit 1, one load error with code newer-schema carrying the refusal message', async () => {
    const target = join(FIXTURES, 'newer-schema');
    // The fixture holds a trip missing `start`, invalid under v1: the refusal comes first.
    const refused = await json(['resolve', target]);
    expect(refused.code).toBe(1);
    expect(refused.out['refusal']).toEqual(expect.objectContaining({ code: 'newer-schema' }));
    const { code, out } = await json(['validate', target]);
    expect(code).toBe(1);
    const errors = out['errors'] as Finding[];
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual(
      expect.objectContaining({
        check: 'load',
        code: 'newer-schema',
        file: 'travel.json',
        path: '/schema',
        message: (refused.out['refusal'] as { message: string }).message,
      }),
    );
  });
});

/** A data dir in a fresh temp dir, its files written from `files` (path → text). */
function tempDataDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-resolve-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('IDs naming Object.prototype members (C3-09)', () => {
  it('languages constructor and __proto__ both appear in trip resolve --json', async () => {
    const dir = tempDataDir({
      'catalog/languages.json':
        '{"$schema":"urn:trip:schema:languages","constructor":{"name":"A"},' +
        '"__proto__":{"name":"B"}}\n',
    });
    dirs.push(dir);
    const res = await run(['resolve', dir, '--json']);
    expect(res.code, res.stdout).toBe(0);
    const out = JSON.parse(res.stdout) as { collections: Record<string, Record<string, unknown>> };
    const languages = out.collections['languages'] ?? {};
    expect(Object.keys(languages).sort()).toEqual(['__proto__', 'constructor']);
    expect(Object.getOwnPropertyDescriptor(languages, '__proto__')?.value).toEqual({ name: 'B' });
    expect(languages['constructor']).toEqual({ name: 'A' });
  });
});

describe('a symlink in the data dir (C3-09 (10))', () => {
  it('trip resolve: a load error, code symlink, exit 1', async () => {
    // The link's target lives outside the data dir, so the only problem is the link itself.
    const outside = tempDataDir({
      'roles.json': '{"$schema":"urn:trip:schema:roles","lamp":{}}\n',
    });
    const dir = tempDataDir({});
    dirs.push(outside, dir);
    mkdirSync(join(dir, 'catalog'));
    symlinkSync(join(outside, 'roles.json'), join(dir, 'catalog', 'roles.json'));
    const { code, out } = await json(['resolve', dir]);
    expect(code).toBe(1);
    expect(out['errors']).toEqual([
      expect.objectContaining({ check: 'load', code: 'symlink', file: 'catalog/roles.json' }),
    ]);
  });
});

describe('a top-level .git directory (C3-09)', () => {
  it('is not data: trip resolve skips it', async () => {
    const dir = tempDataDir({
      '.git/stray.json': '{}\n',
      'catalog/languages.json': '{"$schema":"urn:trip:schema:languages","en":{"name":"E"}}\n',
    });
    dirs.push(dir);
    const { code, out } = await json(['resolve', dir]);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out['ok']).toBe(true);
  });
});

describe('a .json file outside catalog/ and the overlays (C3-09)', () => {
  it.each([['resolve'], ['validate']])('trip %s: unregistered-file, exit 1', async (command) => {
    const { code, out } = await json([command, join(FIXTURES, 'loader', 'stray-file')]);
    expect(code).toBe(1);
    expect(out['errors']).toContainEqual(
      expect.objectContaining({ check: 'load', code: 'unregistered-file', file: 'roles.json' }),
    );
  });
});
