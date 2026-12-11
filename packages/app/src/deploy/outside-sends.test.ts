/**
 * C16 · the outside-sends list and its check against the allowlist (DESIGN §10, §10.2;
 * design:D213; L0 ruling C16-R6; residue R-04, R-12). `defaults/outside-sends.json`, validated by
 * `schema/outside-sends.json`, has one entry per DESIGN §10.2 table row, `{id, party, hosts, when,
 * reads, status}`, plus the coverage keys `extraHosts` and `plugins` each on an entry of its own
 * (status `named-limit`). Every allowlist entry's key must be named by some entry's `hosts`, else
 * the build fails naming the host and its key. R-04's four bite cases, one per host source, each
 * remove the covering key from a copy of the list.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  assertOutsideSends,
  buildAllowlist,
  checkOutsideSends,
  parseDeployConfig,
} from './index.js';
import type { AllowlistEntry, OutsideSendsEntry, PluginDescriptor } from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const LIST = readJson('defaults/outside-sends.json') as OutsideSendsEntry[];
const EXAMPLE = readJson('tests/fixtures/deploy/example-config.json');

/** A copy of the list with `key` removed from every entry's `hosts`. */
const without = (key: string): OutsideSendsEntry[] =>
  LIST.map((entry) => ({ ...entry, hosts: entry.hosts.filter((h) => h !== key) }));

/** The built-in package the example config's plugins entry names, hostless (C16 review SF3). */
const BUILTIN: PluginDescriptor[] = [{ package: '@trip/core-plugins', meta: {} }];

const PLUGIN: PluginDescriptor = {
  package: '@example/seeder',
  meta: { hosts: ['seed.example.net'] },
};

describe('defaults/outside-sends.json', () => {
  it('validates against schema/outside-sends.json', () => {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const validate = ajv.compile(readJson('schema/outside-sends.json') as object);
    expect(validate(LIST), JSON.stringify(validate.errors)).toBe(true);
  });

  it('is refused by its schema when an entry lacks hosts or has an unknown status', () => {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const validate = ajv.compile(readJson('schema/outside-sends.json') as object);
    const first = LIST[0];
    if (!first) throw new Error('the list is empty');
    const noHosts: Partial<OutsideSendsEntry> = { ...first };
    delete noHosts.hosts;
    expect(validate([noHosts])).toBe(false);
    expect(validate([{ ...first, status: 'trusted' }])).toBe(false);
  });

  it('has a row for each of DESIGN §10.2 table parties, with unique ids', () => {
    expect(LIST.length).toBeGreaterThanOrEqual(11);
    const ids = LIST.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of LIST) {
      expect(['named-limit', 'opt-in', 'browser']).toContain(entry.status);
    }
  });

  it('names every config key and schema default the allowlist can draw on', () => {
    const named = new Set(LIST.flatMap((e) => e.hosts));
    for (const key of [
      'self',
      'source',
      'relay.url',
      'push.senderUrl',
      'seeders.photon',
      'seeders.nominatim',
      'seeders.openMeteo',
      'tiles',
      'extraHosts',
      'plugins',
    ]) {
      expect(named, key).toContain(key);
    }
  });

  it('carries extraHosts and plugins each on an entry of its own, as named limits', () => {
    const extra = LIST.filter((e) => e.hosts.includes('extraHosts'));
    const plugins = LIST.filter((e) => e.hosts.includes('plugins'));
    expect(extra).toHaveLength(1);
    expect(plugins).toHaveLength(1);
    expect(extra[0]?.id).not.toBe(plugins[0]?.id);
    expect(extra[0]?.status).toBe('named-limit');
    expect(plugins[0]?.status).toBe('named-limit');
  });
});

describe('checkOutsideSends', () => {
  it('passes the real list for the empty config', () => {
    const allowlist = buildAllowlist(parseDeployConfig({}), []);
    expect(checkOutsideSends(allowlist, LIST)).toEqual([]);
  });

  it('passes the real list for the example-values config', () => {
    const allowlist = buildAllowlist(parseDeployConfig(EXAMPLE), BUILTIN);
    expect(checkOutsideSends(allowlist, LIST)).toEqual([]);
  });

  it('passes the real list for a config with extraHosts and a plugin host', () => {
    const config = parseDeployConfig({
      extraHosts: ['maps.example.net'],
      plugins: [{ package: '@example/seeder', hosts: ['extra.example.net'] }],
    });
    expect(checkOutsideSends(buildAllowlist(config, [PLUGIN]), LIST)).toEqual([]);
  });

  it('bite (a config key): fails naming the relay host when no entry names relay.url', () => {
    const allowlist = buildAllowlist(parseDeployConfig(EXAMPLE), BUILTIN);
    const problems = checkOutsideSends(allowlist, without('relay.url'));
    expect(problems.map((p) => p.origin)).toEqual(['wss://relay.example.org']);
    expect(problems[0]?.key).toBe('relay.url');
    expect(problems[0]?.message).toContain('relay.example.org');
    expect(problems[0]?.message).toContain('relay.url');
  });

  it("bite (the source adapter's host): fails naming the github host when no entry names source", () => {
    const allowlist = buildAllowlist(parseDeployConfig({}), []);
    const problems = checkOutsideSends(allowlist, without('source'));
    expect(problems.map((p) => p.origin)).toEqual(['https://api.github.com']);
    expect(problems[0]?.message).toContain('api.github.com');
    expect(problems[0]?.message).toContain('source');
  });

  it('bite (extraHosts): fails naming the extra host when no entry names extraHosts', () => {
    const config = parseDeployConfig({ extraHosts: ['maps.example.net'] });
    const problems = checkOutsideSends(buildAllowlist(config, []), without('extraHosts'));
    expect(problems.map((p) => p.origin)).toEqual(['https://maps.example.net']);
    expect(problems[0]?.message).toContain('maps.example.net');
    expect(problems[0]?.message).toContain('extraHosts');
  });

  it("bite (a plugin host): fails naming a plugin's meta host when no entry names plugins", () => {
    const problems = checkOutsideSends(
      buildAllowlist(parseDeployConfig({}), [PLUGIN]),
      without('plugins'),
    );
    expect(problems.map((p) => p.origin)).toEqual(['https://seed.example.net']);
    expect(problems[0]?.message).toContain('seed.example.net');
    expect(problems[0]?.message).toContain('plugins');
  });

  it('bite (a plugin host): fails for a config.plugins[].hosts host too', () => {
    const config = parseDeployConfig({
      plugins: [{ package: '@example/seeder', hosts: ['extra.example.net'] }],
    });
    // The package must be a known descriptor (C16 review SF3); this one declares no hosts.
    const plugins = [{ package: '@example/seeder', meta: {} }];
    const problems = checkOutsideSends(buildAllowlist(config, plugins), without('plugins'));
    expect(problems.map((p) => p.origin)).toEqual(['https://extra.example.net']);
  });

  it('fails a host whose key the list does not name at all (a hardcoded host)', () => {
    const allowlist: AllowlistEntry[] = [
      ...buildAllowlist(parseDeployConfig({}), []),
      { origin: 'https://stray.example.net', key: 'hardcoded' },
    ];
    const problems = checkOutsideSends(allowlist, LIST);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.origin).toBe('https://stray.example.net');
    expect(problems[0]?.message).toContain('stray.example.net');
  });

  it('reports every uncovered host, not just the first', () => {
    const config = parseDeployConfig({ extraHosts: ['maps.example.net'] });
    const list = without('extraHosts').map((e) => ({
      ...e,
      hosts: e.hosts.filter((h) => h !== 'tiles'),
    }));
    const origins = checkOutsideSends(buildAllowlist(config, []), list).map((p) => p.origin);
    expect(origins.sort()).toEqual(['https://maps.example.net', 'https://tile.openstreetmap.org']);
  });
});

describe('assertOutsideSends', () => {
  it('returns quietly when every host is covered', () => {
    expect(() => {
      assertOutsideSends(buildAllowlist(parseDeployConfig(EXAMPLE), BUILTIN), LIST);
    }).not.toThrow();
  });

  it('throws, naming the host, when one is not covered (what fails the build)', () => {
    expect(() => {
      assertOutsideSends(
        buildAllowlist(parseDeployConfig(EXAMPLE), BUILTIN),
        without('push.senderUrl'),
      );
    }).toThrow(/push\.example\.org/);
  });
});
