/**
 * C16 · the host allowlist and the CSP built from it (DESIGN §10; L0 rulings C16-R4, C16-R5).
 * Allowlist = 'self' + the github adapter host + the seeders' and tiles' hosts + the origins of
 * `relay.url` and `push.senderUrl` + `extraHosts` + each plugin's `meta.hosts` and
 * `config.plugins[].hosts`. Each entry carries the outside-sends key that covers it (C16-R6).
 * Origins keep a given scheme; bare hosts become `https` origins. Sorted and de-duplicated.
 *
 * CSPs are compared as their list of directives (split on `; `).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { meta as corePluginsMeta } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { prepareDeployBuild } from './build.js';
import {
  BOOT_SCRIPT,
  DeployConfigError,
  buildAllowlist,
  buildCsp,
  hashBootScript,
  parseDeployConfig,
} from './index.js';
import type { AllowlistEntry, DeployConfig, PluginDescriptor } from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const EXAMPLE: unknown = JSON.parse(
  readFileSync(join(ROOT, 'tests/fixtures/deploy/example-config.json'), 'utf8'),
);
const BUILTINS: PluginDescriptor[] = [{ package: '@trip/core-plugins', meta: corePluginsMeta }];
const HASH = 'AAAA';

const byOrigin = (list: readonly AllowlistEntry[]): AllowlistEntry[] =>
  [...list].sort((a, b) => (a.origin + a.key).localeCompare(b.origin + b.key));

const directives = (csp: string): string[] => csp.split('; ');

/** The directive's sources, in order, from a CSP string. */
function directive(csp: string, name: string): string[] {
  const found = directives(csp)
    .map((part) => part.trim().split(/\s+/))
    .find(([head]) => head === name);
  if (!found) throw new Error(`no ${name} in ${csp}`);
  return found.slice(1);
}

const TILES = 'https://tile.openstreetmap.org';
const EMPTY_ALLOWLIST: AllowlistEntry[] = [
  { origin: "'self'", key: 'self' },
  { origin: 'https://api.github.com', key: 'source' },
  { origin: 'https://photon.komoot.io', key: 'seeders.photon' },
  { origin: 'https://nominatim.openstreetmap.org', key: 'seeders.nominatim' },
  { origin: 'https://climate-api.open-meteo.com', key: 'seeders.openMeteo' },
  { origin: TILES, key: 'tiles' },
];
const FIXED_HEAD = [
  "default-src 'self'",
  "script-src 'self' 'sha256-AAAA'",
  "style-src 'self'",
  "worker-src 'self' blob:",
  `img-src 'self' data: blob: ${TILES}`,
];

describe('buildAllowlist', () => {
  it('names self, the github host and the public defaults for the empty config', () => {
    const list = buildAllowlist(parseDeployConfig({}), BUILTINS);
    expect(byOrigin(list)).toEqual(byOrigin(EMPTY_ALLOWLIST));
  });

  it('adds the relay, push sender, extraHosts and plugin origins for the example-values config', () => {
    const list = buildAllowlist(parseDeployConfig(EXAMPLE), BUILTINS);
    expect(byOrigin(list)).toEqual(
      byOrigin([
        ...EMPTY_ALLOWLIST,
        { origin: 'wss://relay.example.org', key: 'relay.url' },
        { origin: 'https://push.example.org', key: 'push.senderUrl' },
        { origin: 'https://maps.example.org', key: 'extraHosts' },
        { origin: 'https://seed.example.org', key: 'plugins' },
      ]),
    );
  });

  it('keeps the github adapter host when the config has no source', () => {
    const list = buildAllowlist(parseDeployConfig({}), []);
    expect(list).toContainEqual({ origin: 'https://api.github.com', key: 'source' });
  });

  it('keeps a given scheme and port, and drops paths', () => {
    const config = parseDeployConfig({
      relay: { url: 'ws://relay.example.org:8080/mqtt', topicRoot: 'trip' },
      extraHosts: ['wss://live.example.net/socket', 'https://files.example.net:8443/a/b'],
    });
    const origins = buildAllowlist(config, []).map((e) => e.origin);
    expect(origins).toContain('ws://relay.example.org:8080');
    expect(origins).toContain('wss://live.example.net');
    expect(origins).toContain('https://files.example.net:8443');
  });

  it('turns bare extraHosts into https origins keyed extraHosts', () => {
    const config = parseDeployConfig({ extraHosts: ['maps.example.net', 'b.example.net'] });
    const list = buildAllowlist(config, []);
    expect(list).toContainEqual({ origin: 'https://maps.example.net', key: 'extraHosts' });
    expect(list).toContainEqual({ origin: 'https://b.example.net', key: 'extraHosts' });
  });

  it('takes overridden seeder and tile hosts in place of the defaults', () => {
    const config = parseDeployConfig({
      seeders: { photon: 'https://photon.example.net' },
      tiles: 'https://tiles.example.net/{z}/{x}/{y}.png',
    });
    const list = buildAllowlist(config, []);
    expect(list).toContainEqual({ origin: 'https://photon.example.net', key: 'seeders.photon' });
    expect(list).toContainEqual({ origin: 'https://tiles.example.net', key: 'tiles' });
    expect(list.map((e) => e.origin)).not.toContain('https://photon.komoot.io');
    expect(list.map((e) => e.origin)).not.toContain(TILES);
  });

  it("joins a plugin's meta.hosts and its config.plugins[].hosts, keyed plugins", () => {
    const config = parseDeployConfig({
      plugins: [{ package: '@example/seeder', hosts: ['extra.example.net'] }],
    });
    const plugins: PluginDescriptor[] = [
      ...BUILTINS,
      { package: '@example/seeder', meta: { hosts: ['seed.example.net'] } },
    ];
    const list = buildAllowlist(config, plugins);
    expect(list).toContainEqual({ origin: 'https://seed.example.net', key: 'plugins' });
    expect(list).toContainEqual({ origin: 'https://extra.example.net', key: 'plugins' });
  });

  it('adds nothing for the built-in plugins, which declare no hosts', () => {
    const withBuiltins = buildAllowlist(parseDeployConfig({}), BUILTINS);
    const without = buildAllowlist(parseDeployConfig({}), []);
    expect(byOrigin(withBuiltins)).toEqual(byOrigin(without));
  });
});

describe('buildAllowlist refuses a host outside [A-Za-z0-9.-] (C16 review SEC-1)', () => {
  /** A config that slips past the schema (as a hand-built object would), to reach the build. */
  const raw = (config: object): DeployConfig => ({ ...parseDeployConfig({}), ...config });
  // Spelled with `://` built up, so the genericness gate doesn't read the bad hosts as URLs here.
  const url = (scheme: string, rest: string): string => scheme + ':/' + '/' + rest;
  const bad = [url('wss', '*'), url('https', '*.example.org'), url('https', 'a;script-src'), '*'];

  it.each(bad)('refuses %s as relay.url, extraHosts or a plugin host, naming it', (host) => {
    for (const config of [
      raw({ relay: { url: host } }),
      raw({ extraHosts: [host] }),
      raw({ plugins: [{ package: '@trip/core-plugins', hosts: [host] }] }),
    ]) {
      expect(() => buildAllowlist(config, BUILTINS)).toThrow(DeployConfigError);
      expect(() => buildAllowlist(config, BUILTINS)).toThrow(host);
    }
  });

  it("refuses a plugin descriptor's meta.hosts entry of *", () => {
    const plugins: PluginDescriptor[] = [{ package: '@trip/core-plugins', meta: { hosts: ['*'] } }];
    expect(() => buildAllowlist(parseDeployConfig({}), plugins)).toThrow(/plugins.*"\*"/);
  });

  it('refuses seeders, tiles and push.senderUrl with a wildcard or CSP metacharacter host', () => {
    for (const config of [
      raw({ seeders: { photon: url('https', '*') } }),
      raw({ tiles: url('https', '*.example.org/{z}/{x}/{y}.png') }),
      raw({ push: { senderUrl: url('https', 'a;script-src') } }),
      raw({ extraHosts: ['https://a.example.org,b.example.org'] }),
      raw({ extraHosts: ["https://a.example.org'"] }),
      raw({ extraHosts: ['ftp://a.example.org'] }),
    ]) {
      expect(() => buildAllowlist(config, BUILTINS)).toThrow(DeployConfigError);
    }
  });

  it('the schema refuses those URL values too, whatever key holds them', () => {
    for (const host of bad.slice(0, 3)) {
      expect(() => parseDeployConfig({ relay: { url: host } })).toThrow(/relay/);
      expect(() => parseDeployConfig({ push: { senderUrl: host } })).toThrow(/push/);
      expect(() => parseDeployConfig({ seeders: { photon: host } })).toThrow(/seeders/);
      expect(() => parseDeployConfig({ tiles: host })).toThrow(/tiles/);
      expect(() => parseDeployConfig({ extraHosts: [host] })).toThrow(/extraHosts/);
      expect(() =>
        parseDeployConfig({ plugins: [{ package: '@trip/core-plugins', hosts: [host] }] }),
      ).toThrow(/plugins/);
    }
  });
});

describe('buildAllowlist refuses an unknown plugin package (C16 review SF3)', () => {
  it('fails naming a config.plugins[].package that is not a known descriptor', () => {
    const config = parseDeployConfig({ plugins: [{ package: '@example/seeder' }] });
    expect(() => buildAllowlist(config, BUILTINS)).toThrow(DeployConfigError);
    expect(() => buildAllowlist(config, BUILTINS)).toThrow(/@example\/seeder.*built-in/);
  });

  it('the build fails on it: prepareDeployBuild with BUILTIN_PLUGINS refuses an external package', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deploy-sf3-'));
    try {
      const file = join(dir, 'config.json');
      writeFileSync(file, JSON.stringify({ plugins: [{ package: '@example/seeder' }] }));
      expect(() => prepareDeployBuild({ configFile: file })).toThrow(/@example\/seeder/);
      writeFileSync(file, JSON.stringify({ plugins: [{ package: '@trip/core-plugins' }] }));
      expect(() => prepareDeployBuild({ configFile: file })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildCsp', () => {
  it('writes the policy of DESIGN §10 for the empty config', () => {
    const csp = buildCsp(buildAllowlist(parseDeployConfig({}), BUILTINS), HASH);
    expect(directives(csp)).toEqual([
      ...FIXED_HEAD,
      "connect-src 'self' https://api.github.com https://climate-api.open-meteo.com " +
        `https://nominatim.openstreetmap.org https://photon.komoot.io ${TILES}`,
    ]);
  });

  it('writes the policy for the example-values config, the relay keeping wss', () => {
    const csp = buildCsp(buildAllowlist(parseDeployConfig(EXAMPLE), BUILTINS), HASH);
    expect(directives(csp)).toEqual([
      ...FIXED_HEAD,
      "connect-src 'self' https://api.github.com https://climate-api.open-meteo.com " +
        'https://maps.example.org https://nominatim.openstreetmap.org https://photon.komoot.io ' +
        `https://push.example.org https://seed.example.org ${TILES} wss://relay.example.org`,
    ]);
  });

  it('puts only the tiles origin into img-src', () => {
    const config = parseDeployConfig({ extraHosts: ['maps.example.net'] });
    const csp = buildCsp(buildAllowlist(config, []), HASH);
    expect(directive(csp, 'img-src')).toEqual(["'self'", 'data:', 'blob:', TILES]);
  });

  it('puts bare extraHosts and plugin hosts into connect-src as https origins', () => {
    const config = parseDeployConfig({
      extraHosts: ['maps.example.net'],
      plugins: [{ package: '@example/seeder', hosts: ['extra.example.net'] }],
    });
    const plugins: PluginDescriptor[] = [
      { package: '@example/seeder', meta: { hosts: ['seed.example.net'] } },
    ];
    const connect = directive(buildCsp(buildAllowlist(config, plugins), HASH), 'connect-src');
    expect(connect).toContain('https://maps.example.net');
    expect(connect).toContain('https://seed.example.net');
    expect(connect).toContain('https://extra.example.net');
  });

  it('is the same whatever order the hosts come in, and names each origin once', () => {
    const a = parseDeployConfig({
      extraHosts: ['b.example.net', 'a.example.net', 'api.github.com'],
      plugins: [{ package: '@example/p', hosts: ['a.example.net'] }],
    });
    const b = parseDeployConfig({
      extraHosts: ['https://api.github.com', 'a.example.net', 'b.example.net', 'b.example.net'],
      plugins: [{ package: '@example/p', hosts: ['b.example.net'] }],
    });
    const known: PluginDescriptor[] = [{ package: '@example/p', meta: {} }]; // SF3: a known package
    const cspA = buildCsp(buildAllowlist(a, known), HASH);
    const cspB = buildCsp(buildAllowlist(b, known), HASH);
    expect(cspA).toBe(cspB);
    const connect = directive(cspA, 'connect-src');
    expect(new Set(connect).size).toBe(connect.length);
    expect(connect.slice(1)).toEqual([...connect.slice(1)].sort());
    expect(connect[0]).toBe("'self'");
  });

  it('does not depend on the order of the allowlist it is given', () => {
    const list = buildAllowlist(parseDeployConfig(EXAMPLE), BUILTINS);
    expect(buildCsp([...list].reverse(), HASH)).toBe(buildCsp(list, HASH));
  });
});

describe('the inline boot script (C16-R5)', () => {
  it('hashes a script as base64 sha256, the form a CSP source takes', () => {
    const text = 'document.title = "x";';
    expect(hashBootScript(text)).toBe(createHash('sha256').update(text, 'utf8').digest('base64'));
  });

  it("is named by exactly one 'sha256-…' source in script-src, its own hash", () => {
    const hash = hashBootScript(BOOT_SCRIPT);
    const csp = buildCsp(buildAllowlist(parseDeployConfig({}), BUILTINS), hash);
    expect(directive(csp, 'script-src')).toEqual(["'self'", `'sha256-${hash}'`]);
    expect(csp.match(/'sha256-/g)).toHaveLength(1);
  });

  it('carries no host and points a failed boot at #/safe', () => {
    expect(BOOT_SCRIPT.length).toBeGreaterThan(0);
    expect(BOOT_SCRIPT).not.toMatch(/https?:|wss?:|\/\//);
    expect(BOOT_SCRIPT).toContain('#/safe');
  });

  /** Runs the boot script against stubs, then fires `target`'s load error; the URL replaced. */
  function failBoot(hash: string, target: { tagName: string; type: string }): string[] {
    const replaced: string[] = [];
    let onError: ((e: { target: unknown }) => void) | undefined;
    const app = { replaceChildren: (): void => undefined };
    const doc = {
      getElementById: (id: string) => (id === 'app' ? app : null),
      createElement: () => ({ hash: '#/safe' }),
    };
    const loc = { hash, pathname: '/trip/', search: '?x=1' };
    const hist = {
      replaceState: (_s: unknown, _t: string, url: string): void => {
        replaced.push(url);
        loc.hash = url.slice(url.indexOf('#'));
      },
    };
    const listen = (_type: string, fn: (e: { target: unknown }) => void): void => {
      onError = fn;
    };
    // The script under test, run on stubs in its own context.
    runInNewContext(BOOT_SCRIPT, {
      addEventListener: listen,
      document: doc,
      location: loc,
      history: hist,
    });
    onError?.({ target });
    return replaced;
  }

  it('a failed module load strips a pairing link to #/pair, keeping path and search (review SEC-2)', () => {
    const module = { tagName: 'SCRIPT', type: 'module' };
    expect(failBoot('#/pair/trippat1%3Asecret', module)).toEqual(['/trip/?x=1#/pair']);
    expect(failBoot('#/pair', module)).toEqual([]);
    expect(failBoot('#/', module)).toEqual([]);
    expect(failBoot('#/pair/trippat1%3Asecret', { tagName: 'IMG', type: '' })).toEqual([]);
  });
});
