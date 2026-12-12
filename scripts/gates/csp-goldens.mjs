// The csp-goldens gate's body (usage and exit codes: the header of ./csp-goldens). The empty
// config's allowlist comes from packages/app/src/deploy/, loaded through vite's module runner.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GOLDENS = join(ROOT, 'packages', 'app', 'goldens', 'deploy');
const CONFIGS = {
  empty: null,
  example: join(ROOT, 'tests', 'fixtures', 'deploy', 'example-config.json'),
};
const PLACEHOLDER = "'sha256-<boot-script>'";

/**
 * URLs the empty-config build carries that the app never requests (C16-R9). Each is matched
 * exactly (a trailing `#` dropped), never by host or pattern.
 */
const NON_NETWORK_URLS = new Set([
  // XML namespace URIs (preact's DOM renderer).
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
  // Ajv's meta-schema ids: names of schemas Ajv carries in the bundle, never fetched.
  'http://json-schema.org/schema',
  'http://json-schema.org/draft-07/schema',
  'https://raw.githubusercontent.com/ajv-validator/ajv/master/lib/refs/data.json',
  // Workbox's console warning text, a link for a reader of the console.
  'https://bit.ly/wb-precache',
  // The first-run guide's "Create a GitHub token" link (chunk 25, R5): a page the user opens in a
  // new tab, never fetched by the app.
  'https://github.com/settings/personal-access-tokens/new',
]);

// A URL: scheme (any case), host (with a port), then the rest up to a delimiter; or a
// protocol-relative `//host` in a string or attribute context (right after a quote, a backtick,
// `(` or `=`) whose host has a dot, so a `// comment` or an escaped regex source isn't one.
const URL_RE = /(?:\b(https?|wss?):|(?<=["'`(=]))\/\/([A-Za-z0-9.-]*(?::\d+)?)([^\s"'`<>)\\;,]*)/gi;

function usage(message) {
  console.error(`csp-goldens: ${message}`);
  console.error('usage: csp-goldens [--check <empty|example> <dist> | --scan <dist>]');
  process.exit(2);
}

const unescapeAttr = (s) =>
  s
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function attrs(tag) {
  const out = new Map();
  for (const m of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out.set(m[1].toLowerCase(), unescapeAttr(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('base64');

/** The findings of --check for one dist against the <name> goldens. */
function check(name, dist) {
  const findings = [];
  const index = join(dist, 'index.html');
  if (!existsSync(index)) return [`${index}: missing`];
  const html = readFileSync(index, 'utf8');

  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((m) => attrs(m[0]))
    .filter((a) => (a.get('http-equiv') ?? '').toLowerCase() === 'content-security-policy');
  const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((m) => !attrs(`<x ${m[1]}>`).has('src'))
    .map((m) => m[2]);
  if (inline.length !== 1) {
    findings.push(`index.html: expected exactly one inline script, found ${inline.length}`);
  }

  if (metas.length !== 1) {
    findings.push(`index.html: expected one Content-Security-Policy <meta>, found ${metas.length}`);
  } else {
    const csp = metas[0].get('content') ?? '';
    const lines = csp.replace(/'sha256-[^']+'/g, PLACEHOLDER).split('; ');
    const golden = readFileSync(join(GOLDENS, `${name}.csp.txt`), 'utf8')
      .trimEnd()
      .split('\n');
    if (lines.join('\n') !== golden.join('\n')) {
      findings.push(`index.html: the CSP differs from goldens/deploy/${name}.csp.txt:`);
      for (const l of golden) if (!lines.includes(l)) findings.push(`  - ${l}`);
      for (const l of lines) if (!golden.includes(l)) findings.push(`  + ${l}`);
    }
    const named = [...csp.matchAll(/'sha256-([^']+)'/g)].map((m) => m[1]);
    if (inline.length === 1) {
      const actual = sha256(inline[0]);
      if (named.length !== 1 || named[0] !== actual) {
        findings.push(
          `index.html: the CSP names sha256 ${JSON.stringify(named)}, but the inline script's sha256 is ${actual}`,
        );
      }
    }
  }

  const manifestFile = join(dist, 'manifest.webmanifest');
  if (!existsSync(manifestFile)) {
    findings.push(`manifest.webmanifest: missing`);
  } else {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    } catch (e) {
      findings.push(`manifest.webmanifest: not JSON: ${e.message}`);
    }
    const golden = JSON.parse(readFileSync(join(GOLDENS, `${name}.manifest.json`), 'utf8'));
    if (manifest !== undefined && JSON.stringify(manifest) !== JSON.stringify(golden)) {
      findings.push(`manifest.webmanifest: differs from goldens/deploy/${name}.manifest.json`);
    }
  }
  return findings;
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(p);
    else yield p;
  }
}

/** The findings of --scan: every URL host outside the empty config's allowlist. */
async function scan(dist) {
  if (!existsSync(dist) || !statSync(dist).isDirectory()) return [`${dist}: no such directory`];
  const { runnerImport } = await import('vite');
  const deploy = join(ROOT, 'packages', 'app', 'src', 'deploy');
  const build = (await runnerImport(join(deploy, 'build.ts'))).module;
  const allowlist = (await runnerImport(join(deploy, 'allowlist.ts'))).module.buildAllowlist(
    build.readDeployConfigFile(undefined),
    build.BUILTIN_PLUGINS,
  );
  const hosts = new Set(
    allowlist.filter((e) => e.origin.includes('://')).map((e) => new URL(e.origin).host),
  );
  const findings = [];
  for (const file of files(dist)) {
    const text = readFileSync(file, 'latin1');
    const seen = new Set();
    for (const m of text.matchAll(URL_RE)) {
      const host = m[2].toLowerCase();
      if (m[1] === undefined && !/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(host)) continue;
      const scheme = m[1] === undefined ? '' : `${m[1].toLowerCase()}:`;
      const url = `${scheme}//${m[2]}${m[3]}`.replace(/#$/, '');
      if (host === '' || hosts.has(host) || NON_NETWORK_URLS.has(url) || seen.has(host)) continue;
      seen.add(host);
      findings.push(`${relative(dist, file)}: names ${host} (${url}), not an empty-config host`);
    }
  }
  return findings;
}

/** Builds the app (production) for `config` into `out`; throws with the build's output. */
function buildInto(config, out) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  delete env.TRIP_OUTSIDE_SENDS;
  env.TRIP_CONFIG = config ?? '';
  execFileSync(
    'pnpm',
    ['--filter', '@trip/app', 'run', 'build', '--outDir', out, '--emptyOutDir'],
    { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] },
  );
}

function report(label, findings) {
  for (const f of findings) console.error(`csp-goldens: ${label}: ${f}`);
  return findings.length;
}

const args = process.argv.slice(2);
let count = 0;
if (args[0] === '--check') {
  if (args.length !== 3 || !Object.hasOwn(CONFIGS, args[1]))
    usage('--check <empty|example> <dist>');
  count = report(args[2], check(args[1], resolve(args[2])));
} else if (args[0] === '--scan') {
  if (args.length !== 2) usage('--scan <dist>');
  count = report(args[1], await scan(resolve(args[1])));
} else if (args.length > 0) {
  usage(`unknown argument: ${args[0]}`);
} else {
  const scratch = mkdtempSync(join(tmpdir(), 'csp-goldens-'));
  try {
    const deps = ['core', 'core-plugins'].map((p) => join(ROOT, 'packages', p, 'dist', 'index.js'));
    if (!deps.every((d) => existsSync(d))) {
      execFileSync('pnpm', ['--filter', '@trip/app^...', 'run', 'build'], {
        cwd: ROOT,
        stdio: ['ignore', 'ignore', 'inherit'],
      });
    }
    for (const name of Object.keys(CONFIGS)) {
      const out = join(scratch, name);
      try {
        buildInto(CONFIGS[name], out);
      } catch {
        count += report(name, ['the build failed']);
        continue;
      }
      count += report(`${name} build`, check(name, out));
      if (name === 'empty') count += report('empty build', await scan(out));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
if (count > 0) process.exit(1);
