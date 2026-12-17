/**
 * Git isolation (plan v0.2 C20; spec H19). A git hook (lefthook's pre-commit runs `vitest
 * related`) exports `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`; once those reached the relay
 * test helpers, their commits and pushes ran against the source repo itself. Here a decoy repo in
 * a temp dir stands in for it: with those variables pointing at the decoy, the test-support
 * helpers and the CLI's git runner do their work in their own temp repos and leave the decoy's
 * refs, HEAD, index and objects untouched. The decoy is the only repository the env names.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bareWithMain,
  cleanTemp,
  cloneOf,
  commitBundle,
  git,
  isolateGit,
  pushFromAnotherClone,
  testGitEnv,
} from '../../../tests/support/relay.js';
import { gitEnv, processGit } from './git.js';

const HOOK_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'] as const;

/** git with a clean env of the test's own (used only to make and read the decoy). */
function decoyGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: testGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function listTree(dir: string, root = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...listTree(full, root));
    else out.push(relative(root, full));
  }
  return out.sort();
}

/** Everything a stray commit, push, add or checkout would change in the decoy. */
function snapshot(decoy: string): Record<string, unknown> {
  const gitDir = join(decoy, '.git');
  const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');
  return {
    head: readFileSync(join(gitDir, 'HEAD'), 'utf8'),
    refs: decoyGit(decoy, 'for-each-ref', '--format=%(refname) %(objectname)'),
    index: sha(join(gitDir, 'index')),
    config: readFileSync(join(gitDir, 'config'), 'utf8'),
    objects: listTree(join(gitDir, 'objects')),
    work: listTree(decoy).filter((p) => !p.startsWith('.git')),
  };
}

let decoy: string;
let saved: (readonly [string, string | undefined])[];
let restoreGit: () => void;

beforeEach(() => {
  decoy = mkdtempSync(join(tmpdir(), 'trip-c20-decoy-'));
  decoyGit(decoy, 'init', '-q', '-b', 'main');
  writeFileSync(join(decoy, 'decoy.txt'), 'the decoy\n');
  decoyGit(decoy, 'add', '--', 'decoy.txt');
  decoyGit(decoy, 'commit', '-q', '--no-verify', '-m', 'chore: the decoy');
  saved = HOOK_VARS.map((k) => [k, process.env[k]] as const);
  // What a git hook exports, pointed at the decoy.
  process.env['GIT_DIR'] = join(decoy, '.git');
  process.env['GIT_WORK_TREE'] = decoy;
  process.env['GIT_INDEX_FILE'] = join(decoy, '.git', 'index');
  restoreGit = isolateGit();
});

afterEach(() => {
  restoreGit();
  for (const [k, v] of saved) {
    if (v === undefined) Reflect.deleteProperty(process.env, k);
    else process.env[k] = v;
  }
  cleanTemp();
  rmSync(decoy, { recursive: true, force: true });
});

describe('git isolation (H19)', () => {
  it('gitEnv drops every GIT_* variable but the two config pickers', () => {
    const env = gitEnv({
      GIT_DIR: '/x',
      GIT_WORK_TREE: '/x',
      GIT_INDEX_FILE: '/x',
      GIT_OBJECT_DIRECTORY: '/x',
      GIT_ALTERNATE_OBJECT_DIRECTORIES: '/x',
      GIT_COMMON_DIR: '/x',
      GIT_PREFIX: 'x/',
      GIT_CONFIG_GLOBAL: '/cfg',
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: '/bin',
    });
    expect(env).toEqual({ GIT_CONFIG_GLOBAL: '/cfg', GIT_CONFIG_NOSYSTEM: '1', PATH: '/bin' });
  });

  it('the relay helpers commit and push only to their own temp repos; the decoy named by GIT_DIR is untouched', () => {
    const before = snapshot(decoy);
    const bare = bareWithMain({ 'a.txt': 'a\n' });
    const data = cloneOf(bare);
    const other = pushFromAnotherClone(bare, { 'b.txt': 'b\n' }, 'docs: another writer');
    commitBundle(bare, '{"bundle":1}\n');
    // The work happened where it should (not vacuous).
    expect(git(bare, 'rev-parse', 'main')).toBe(other);
    expect(git(bare, 'log', '--format=%s', 'main').split('\n')).toEqual([
      'docs: another writer',
      'chore: seed the data repo',
    ]);
    expect(git(bare, 'show', 'bundle:bundle.json')).toBe('{"bundle":1}');
    expect(git(data, 'log', '--format=%s').split('\n')).toEqual(['chore: seed the data repo']);
    expect(snapshot(decoy)).toEqual(before);
  });

  it('the CLI git runner (processIo) adds, commits and pushes in its cwd; the decoy is untouched', async () => {
    const before = snapshot(decoy);
    const bare = bareWithMain({ 'a.txt': 'a\n' });
    const data = cloneOf(bare);
    writeFileSync(join(data, 'c.txt'), 'c\n');
    for (const args of [
      ['add', '--', 'c.txt'],
      ['commit', '-q', '-m', 'chore: from the cli runner'],
      ['push', '-q', 'origin', 'HEAD:main'],
    ]) {
      const res = await processGit(data, args);
      expect(res.code, res.stderr).toBe(0);
    }
    expect(git(bare, 'log', '-1', '--format=%s', 'main')).toBe('chore: from the cli runner');
    expect(snapshot(decoy)).toEqual(before);
  });

  it('a helper push whose origin is outside the test temp dirs throws before pushing', () => {
    const outside = mkdtempSync(join(tmpdir(), 'trip-c20-outside-'));
    try {
      const bare = join(outside, 'origin.git');
      decoyGit(outside, 'init', '-q', '--bare', '-b', 'main', bare);
      const seed = join(outside, 'seed');
      decoyGit(outside, 'clone', '-q', bare, seed);
      writeFileSync(join(seed, 'x.txt'), 'x\n');
      decoyGit(seed, 'add', '--', 'x.txt');
      decoyGit(seed, 'commit', '-q', '--no-verify', '-m', 'chore: outside');
      decoyGit(seed, 'push', '-q', '--no-verify', 'origin', 'HEAD:main');
      const head = decoyGit(bare, 'rev-parse', 'main');
      expect(() => pushFromAnotherClone(bare, { 'y.txt': 'y\n' }, 'chore: stray')).toThrow(
        /refusing to push/,
      );
      expect(decoyGit(bare, 'rev-parse', 'main')).toBe(head);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('a helper git run outside the test temp dirs throws unrun', () => {
    expect(() => git(decoy, 'status')).toThrow(/outside the test's temp dirs/);
  });

  it("the CLI git runner refuses to run inside the CLI's own source repo (this checkout)", async () => {
    const own = fileURLToPath(new URL('.', import.meta.url));
    const res = await processGit(own, ['status', '--porcelain']);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("the trip CLI's own source repository");
  });
});
