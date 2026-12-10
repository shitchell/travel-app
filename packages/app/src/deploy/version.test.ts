/**
 * C16 · `dist/version.json` (DESIGN §10 "version.json"; VERSIONING "Mechanics"; L0 ruling
 * C16-R8): `{version, describe, sha, builtAt}`. `version` is the newest `vX.Y.Z` tag reachable
 * from HEAD, by semver order, as the tag names it (with its `v`), or `null`; other tags are
 * ignored. `describe` is `git describe --tags --always`, `sha` the full HEAD sha, `builtAt` ISO
 * 8601 UTC. The git calls sit behind `readGitFacts(cwd)`, so `buildVersionInfo` is pure.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildVersionInfo, readGitFacts } from './index.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const NOW = new Date('2026-03-04T05:06:07.890Z');

describe('buildVersionInfo', () => {
  it('returns the four fields, builtAt as ISO 8601 UTC', () => {
    expect(
      buildVersionInfo({ tags: ['v0.1.0'], describe: 'v0.1.0-3-g0123456', sha: SHA }, NOW),
    ).toEqual({
      version: 'v0.1.0',
      describe: 'v0.1.0-3-g0123456',
      sha: SHA,
      builtAt: '2026-03-04T05:06:07.890Z',
    });
  });

  it('gives version null when there are no tags (before the first tag)', () => {
    const info = buildVersionInfo({ tags: [], describe: '0123456', sha: SHA }, NOW);
    expect(info.version).toBeNull();
    expect(info.describe).toBe('0123456');
  });

  it('picks the newest by semver, not by string order', () => {
    const tags = ['v0.2.0', 'v0.10.0', 'v0.9.3'];
    expect(buildVersionInfo({ tags, describe: 'x', sha: SHA }, NOW).version).toBe('v0.10.0');
  });

  it('orders major over minor over patch', () => {
    const tags = ['v0.99.99', 'v1.0.0', 'v0.100.0', 'v1.0.1', 'v0.1.2'];
    expect(buildVersionInfo({ tags, describe: 'x', sha: SHA }, NOW).version).toBe('v1.0.1');
  });

  it('ignores tags that are not exactly vX.Y.Z', () => {
    const tags = ['latest', 'v1.0', '9.9.9', 'v2.0.0-rc.1', 'v3.0.0.1', 'release-v4.0.0', 'v0.3.0'];
    expect(buildVersionInfo({ tags, describe: 'x', sha: SHA }, NOW).version).toBe('v0.3.0');
  });

  it('gives null when every tag is non-semver', () => {
    const tags = ['latest', 'nightly', 'v1'];
    expect(buildVersionInfo({ tags, describe: 'nightly', sha: SHA }, NOW).version).toBeNull();
  });
});

describe('readGitFacts (a throwaway repo)', () => {
  let repo = '';
  // No inherited GIT_* variable may reach these git calls: under a git hook (lefthook's
  // pre-commit runs this suite) GIT_DIR and GIT_INDEX_FILE point at the real repository, and
  // `git init`/`commit` here would then write to it (it once committed onto `main` and set
  // core.bare there). The guard in beforeAll checks the throwaway repo is its own top level.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  const env = {
    ...inherited,
    GIT_PASSTHROUGH: 'true',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.org',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.org',
  };
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      env,
      encoding: 'utf8',
    }).trim();
  const commit = (name: string): void => {
    writeFileSync(join(repo, name), name);
    git('add', '--', name);
    git('commit', '-q', '-m', name);
  };
  const saved = { ...process.env };

  beforeAll(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'trip-version-')));
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('GIT_')) Reflect.deleteProperty(process.env, key);
    }
    Object.assign(process.env, env);
    git('init', '-q', '-b', 'main');
    const top = git('rev-parse', '--show-toplevel');
    if (top !== repo) throw new Error(`refusing to commit: git resolves ${repo} to ${top}`);
    commit('a');
  });

  afterAll(() => {
    process.env = saved;
    rmSync(repo, { recursive: true, force: true });
  });

  it('reads an untagged repo: no tags, describe the short sha, the full sha', () => {
    const facts = readGitFacts(repo);
    expect(facts.tags).toEqual([]);
    expect(facts.sha).toBe(git('rev-parse', 'HEAD'));
    expect(facts.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(facts.describe).toBe(git('rev-parse', '--short', 'HEAD'));
    expect(buildVersionInfo(facts, NOW).version).toBeNull();
  });

  it('reads only tags reachable from HEAD, and describe as git gives it', () => {
    git('tag', 'v0.2.0');
    commit('b');
    git('tag', 'v0.10.0');
    git('tag', 'latest');
    git('checkout', '-q', '-b', 'side');
    commit('c');
    git('tag', 'v9.9.9');
    git('checkout', '-q', 'main');
    commit('d');

    const facts = readGitFacts(repo);
    expect([...facts.tags].sort()).toEqual(['latest', 'v0.10.0', 'v0.2.0']);
    expect(facts.describe).toBe(git('describe', '--tags', '--always'));
    expect(facts.sha).toBe(git('rev-parse', 'HEAD'));
    expect(buildVersionInfo(facts, NOW).version).toBe('v0.10.0');
  });
});
