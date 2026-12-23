/**
 * C16 · the per-config build (DESIGN §10 "One build per config", §10.1, §10.2; design:D87,
 * design:D89, design:D90, design:D94; L0 rulings C16-R1, C16-R5, C16-R6, C16-R8; residue R4-13,
 * R6-04).
 *
 * The build reads `TRIP_CONFIG`, the path of an assembled `config.json`; unset means the empty
 * config (C16-R1). Each build writes, next to the app:
 *   - `config.json`: the config as parsed (`parseDeployConfig`, schema defaults applied);
 *   - `index.html` with one `<meta http-equiv="Content-Security-Policy">` equal to `buildCsp(...)`
 *     for that config and the built-in plugins, ahead of every script, and exactly one inline
 *     script, `BOOT_SCRIPT`, whose sha256 is the one the CSP names;
 *   - `manifest.webmanifest` equal to `packages/app/goldens/deploy/<config>.manifest.json`;
 *   - `version.json` `{version, describe, sha, builtAt}` for HEAD.
 * A CSP host the outside-sends list doesn't name fails the build, naming the host. The list is
 * `defaults/outside-sends.json`; `TRIP_OUTSIDE_SENDS=<path>` points the build at another list
 * (the seam this file's bite uses, so the repo's list is never edited).
 *
 * Builds are slow, so every build runs once, in `beforeAll`, and its output is copied aside. The
 * production builds run last with the empty config, and the test build runs unset, as the web
 * server's own `build:test` does, so the other specs find `dist/` and `dist-test/` as they expect.
 * The gate scripts' own checks (`scripts/gates/csp-goldens --check/--scan`) are run on the copies
 * here, so the gates are shown passing on real output without another build; their bites are
 * tests/scripts/csp-goldens.bats.
 */
import { execFile } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { bridgeMarker } from './support/drive.js';
import { ROOT } from './support/spawn.js';

type Deploy = typeof import('../../packages/app/src/deploy/index.js');

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

const APP = join(ROOT, 'packages', 'app');
const GOLDENS = join(APP, 'goldens', 'deploy');
const EXAMPLE_CONFIG = join(ROOT, 'tests', 'fixtures', 'deploy', 'example-config.json');
const UNLISTED = 'https://unlisted.example.net';
const SEMVER_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The environment minus every inherited GIT_* variable (a hook's GIT_DIR must not leak in). */
function cleanEnv(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  delete env['TRIP_CONFIG'];
  delete env['TRIP_OUTSIDE_SENDS'];
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  return env;
}

function run(
  cmd: string,
  args: string[],
  extra: Record<string, string | undefined> = {},
  timeoutMs = 300_000,
): Promise<Run> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { cwd: ROOT, env: cleanEnv(extra), timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

async function git(...args: string[]): Promise<string> {
  const r = await run('git', args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const unescapeAttr = (s: string): string =>
  s
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function attrs(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out.set((m[1] ?? '').toLowerCase(), unescapeAttr(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

/** The CSP `<meta>` tags' contents, and the offset of each in the page. */
function cspMetas(html: string): { content: string; at: number }[] {
  return [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((m) => ({ a: attrs(m[0]), at: m.index }))
    .filter(({ a }) => (a.get('http-equiv') ?? '').toLowerCase() === 'content-security-policy')
    .map(({ a, at }) => ({ content: a.get('content') ?? '', at }));
}

/** Every `<script>` without a `src`: its text, exactly as emitted. */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((m) => !attrs(`<x ${m[1] ?? ''}>`).has('src'))
    .map((m) => m[2] ?? '');
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8')) as unknown;

let deploy: Deploy;
let builtins: { package: string; meta: { hosts?: readonly string[] } }[];
let scratch: string;
let emptyConfigFile: string;
const out: Record<'example' | 'empty' | 'test', { run: Run; dir: string }> = {
  example: { run: { code: -1, stdout: '', stderr: '' }, dir: '' },
  empty: { run: { code: -1, stdout: '', stderr: '' }, dir: '' },
  test: { run: { code: -1, stdout: '', stderr: '' }, dir: '' },
};
let unlistedBuild: Run;
let invalidBuild: Run;
let builtFrom = 0;
let builtTo = 0;

/** Builds `script` with the given environment and copies `outDir` aside under `name`. */
async function buildAndKeep(
  name: keyof typeof out,
  script: 'build' | 'build:test',
  env: Record<string, string | undefined>,
): Promise<void> {
  const outDir = join(APP, script === 'build' ? 'dist' : 'dist-test');
  const r = await run('pnpm', ['--filter', '@trip/app', 'run', script], env);
  const dir = join(scratch, name);
  if (r.code === 0 && existsSync(outDir)) cpSync(outDir, dir, { recursive: true });
  out[name] = { run: r, dir };
}

test.describe('the per-config build (TRIP_CONFIG)', () => {
  test.describe.configure({ timeout: 900_000 });

  test.beforeAll(async () => {
    // Five app builds: the hook keeps Playwright's 30 s default unless raised here, and under load
    // the builds alone take longer.
    test.setTimeout(900_000);
    scratch = mkdtempSync(join(tmpdir(), 'trip-deploy-build-'));
    emptyConfigFile = join(scratch, 'empty-config.json');
    writeFileSync(emptyConfigFile, '{}\n');

    builtFrom = Date.now();
    await buildAndKeep('example', 'build', { TRIP_CONFIG: EXAMPLE_CONFIG });

    // A config with one extra host, and a copy of the list whose `extraHosts` key is removed.
    const unlistedConfig = join(scratch, 'unlisted-config.json');
    writeFileSync(unlistedConfig, JSON.stringify({ extraHosts: [UNLISTED] }));
    const list = readJson(join(ROOT, 'defaults', 'outside-sends.json')) as {
      hosts: string[];
    }[];
    const trimmed = list.map((e) => ({ ...e, hosts: e.hosts.filter((h) => h !== 'extraHosts') }));
    const trimmedList = join(scratch, 'outside-sends.json');
    writeFileSync(trimmedList, JSON.stringify(trimmed, null, 2));
    unlistedBuild = await run('pnpm', ['--filter', '@trip/app', 'run', 'build'], {
      TRIP_CONFIG: unlistedConfig,
      TRIP_OUTSIDE_SENDS: trimmedList,
    });

    const invalidConfig = join(scratch, 'invalid-config.json');
    writeFileSync(invalidConfig, JSON.stringify({ v: 1, bogusKey: true }));
    invalidBuild = await run('pnpm', ['--filter', '@trip/app', 'run', 'build'], {
      TRIP_CONFIG: invalidConfig,
    });

    // Last: the empty config, so dist/ and dist-test/ are left as the other specs expect.
    await buildAndKeep('empty', 'build', { TRIP_CONFIG: emptyConfigFile });
    await buildAndKeep('test', 'build:test', { TRIP_CONFIG: undefined });
    builtTo = Date.now();

    deploy = (await import(pathToFileURL(join(APP, 'src', 'deploy', 'index.ts')).href)) as Deploy;
    const corePlugins = (await import(
      pathToFileURL(join(ROOT, 'packages', 'core-plugins', 'dist', 'index.js')).href
    )) as { meta: { hosts?: readonly string[] } };
    builtins = [{ package: '@trip/core-plugins', meta: corePlugins.meta }];
  });

  test.afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  const cases = [
    { name: 'example', golden: 'example', raw: () => readJson(EXAMPLE_CONFIG) },
    { name: 'empty', golden: 'empty', raw: () => ({}) },
    { name: 'test', golden: 'empty', raw: () => ({}) },
  ] as const;

  for (const c of cases) {
    const label =
      c.name === 'test'
        ? 'build:test with TRIP_CONFIG unset (the empty config)'
        : `build with TRIP_CONFIG = the ${c.name} config`;

    test(`${label}: exits 0`, () => {
      expect(out[c.name].run.code, out[c.name].run.stderr).toBe(0);
    });

    test(`${label}: config.json is the parsed config`, () => {
      const served = readJson(join(out[c.name].dir, 'config.json'));
      expect(served).toEqual(JSON.parse(JSON.stringify(deploy.parseDeployConfig(c.raw()))));
    });

    test(`${label}: index.html carries one CSP <meta>, ahead of every script, equal to buildCsp for the config`, () => {
      const html = readFileSync(join(out[c.name].dir, 'index.html'), 'utf8');
      const metas = cspMetas(html);
      expect(metas).toHaveLength(1);
      const firstScript = html.search(/<script\b/i);
      expect(firstScript).toBeGreaterThan(-1);
      expect(metas[0]?.at ?? Infinity).toBeLessThan(firstScript);
      const expected = deploy.buildCsp(
        deploy.buildAllowlist(deploy.parseDeployConfig(c.raw()), builtins),
        deploy.hashBootScript(deploy.BOOT_SCRIPT),
      );
      expect(metas[0]?.content).toBe(expected);
    });

    test(`${label}: the CSP, hash placeholdered, equals the ${c.golden} golden`, () => {
      const html = readFileSync(join(out[c.name].dir, 'index.html'), 'utf8');
      const csp = cspMetas(html)[0]?.content ?? '';
      const normalised = csp.replace(/'sha256-[^']+'/g, "'sha256-<boot-script>'");
      const golden = readFileSync(join(GOLDENS, `${c.golden}.csp.txt`), 'utf8');
      expect(normalised.split('; ').join('\n') + '\n').toBe(golden);
    });

    test(`${label}: exactly one inline script, the boot script, whose sha256 the CSP names`, () => {
      const html = readFileSync(join(out[c.name].dir, 'index.html'), 'utf8');
      const inline = inlineScripts(html);
      expect(inline).toEqual([deploy.BOOT_SCRIPT]);
      const csp = cspMetas(html)[0]?.content ?? '';
      const named = [...csp.matchAll(/'sha256-([^']+)'/g)].map((m) => m[1]);
      expect(named).toEqual([deploy.hashBootScript(inline[0] ?? '')]);
    });

    test(`${label}: manifest.webmanifest equals the ${c.golden} golden, and index.html links it`, () => {
      const manifest = readJson(join(out[c.name].dir, 'manifest.webmanifest'));
      const golden = readJson(join(GOLDENS, `${c.golden}.manifest.json`));
      expect(JSON.stringify(manifest, null, 2)).toBe(JSON.stringify(golden, null, 2));
      const html = readFileSync(join(out[c.name].dir, 'index.html'), 'utf8');
      const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => attrs(m[0]));
      expect(
        links.some(
          (a) => a.get('rel') === 'manifest' && a.get('href')?.endsWith('manifest.webmanifest'),
        ),
      ).toBe(true);
    });

    test(`${label}: index.html links the manifest's 192 px icon as rel="icon", by a relative path to a file the build has (chunk 30: no /favicon.ico 404)`, () => {
      const manifest = readJson(join(out[c.name].dir, 'manifest.webmanifest')) as {
        icons?: { src: string; sizes: string }[];
      };
      const icon = manifest.icons?.find((i) => i.sizes.split(/\s+/).includes('192x192'));
      expect(icon).toBeDefined();
      const html = readFileSync(join(out[c.name].dir, 'index.html'), 'utf8');
      const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => attrs(m[0]));
      const icons = links.filter((a) => (a.get('rel') ?? '').split(/\s+/).includes('icon'));
      expect(icons).toHaveLength(1);
      const href = icons[0]?.get('href') ?? '';
      // Relative, like the manifest link: a deployment may sit under a sub-path (DEPLOY.md).
      expect(href.startsWith('/')).toBe(false);
      expect(href.replace(/^\.\//, '')).toBe(icon?.src);
      expect(existsSync(join(out[c.name].dir, href))).toBe(true);
    });

    test(`${label}: version.json is {version, describe, sha, builtAt} for HEAD`, async () => {
      const v = readJson(join(out[c.name].dir, 'version.json')) as Record<string, unknown>;
      expect(Object.keys(v).sort()).toEqual(['builtAt', 'describe', 'sha', 'version']);
      expect(v['sha']).toBe(await git('rev-parse', 'HEAD'));
      expect(v['describe']).toBe(await git('describe', '--tags', '--always'));
      const tags = (await git('tag', '--merged', 'HEAD'))
        .split('\n')
        .filter((t) => SEMVER_TAG.test(t));
      if (tags.length === 0) {
        expect(v['version']).toBeNull();
      } else {
        const key = (t: string): number =>
          t
            .slice(1)
            .split('.')
            .reduce((acc, n) => acc * 1_000_000 + Number(n), 0);
        const newest = [...tags].sort((a, b) => key(a) - key(b)).at(-1);
        expect(v['version']).toBe(newest);
      }
      expect(typeof v['builtAt']).toBe('string');
      const at = String(v['builtAt']);
      expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
      expect(Date.parse(at)).toBeGreaterThanOrEqual(builtFrom - 1000);
      expect(Date.parse(at)).toBeLessThanOrEqual(builtTo + 1000);
    });
  }

  // The test build's other __TRIP_TEST__ branches (face B's sw messages, the /gh source mock) are
  // listed in packages/app/vite.config.ts (R6-04); this checks the bridge, the one with a marker.
  test('the production builds carry no bridge marker; the test build does', () => {
    const marker = bridgeMarker();
    const grep = (dir: string): string[] => {
      const found: string[] = [];
      const walk = (d: string): void => {
        for (const entry of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, entry.name);
          if (entry.isDirectory()) walk(p);
          else if (readFileSync(p).includes(marker)) found.push(p);
        }
      };
      walk(dir);
      return found;
    };
    expect(grep(out.example.dir)).toEqual([]);
    expect(grep(out.empty.dir)).toEqual([]);
    expect(grep(out.test.dir).length).toBeGreaterThan(0);
  });

  test('a CSP host the outside-sends list does not name fails the build, naming the host', () => {
    expect(unlistedBuild.code).not.toBe(0);
    expect(unlistedBuild.stdout + unlistedBuild.stderr).toContain(UNLISTED);
  });

  test('an invalid TRIP_CONFIG fails the build, naming the bad key', () => {
    expect(invalidBuild.code).not.toBe(0);
    expect(invalidBuild.stdout + invalidBuild.stderr).toContain('bogusKey');
  });

  test('scripts/gates/csp-goldens --check passes on the real empty and example builds', async () => {
    const empty = await run('scripts/gates/csp-goldens', ['--check', 'empty', out.empty.dir]);
    expect(empty.code, empty.stderr).toBe(0);
    const example = await run('scripts/gates/csp-goldens', ['--check', 'example', out.example.dir]);
    expect(example.code, example.stderr).toBe(0);
  });

  test('scripts/gates/csp-goldens --scan passes on the real empty-config production build', async () => {
    const scan = await run('scripts/gates/csp-goldens', ['--scan', out.empty.dir]);
    expect(scan.code, scan.stderr).toBe(0);
  });
});
