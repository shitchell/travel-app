/**
 * C16 · the deployment config (DESIGN §10.1; L0 rulings C16-R1, C16-R3): validation against
 * `schema/deploy-config.json` and the schema's public defaults. `{}` is the empty config: every
 * block optional, `v` defaults to 1, and only `seeders` and `tiles` get defaults.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { DeployConfigError, parseDeployConfig } from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const EXAMPLE = readJson('tests/fixtures/deploy/example-config.json');

/** DESIGN §10.1's example values for the two defaulted blocks (C16-R3). */
const PUBLIC_DEFAULTS = {
  seeders: {
    photon: 'https://photon.komoot.io',
    nominatim: 'https://nominatim.openstreetmap.org',
    openMeteo: 'https://climate-api.open-meteo.com',
  },
  tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
};

describe('schema/deploy-config.json', () => {
  it('is a 2020-12 schema the example-values fixture validates against', () => {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const validate = ajv.compile(readJson('schema/deploy-config.json') as object);
    expect(validate(EXAMPLE), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({}), JSON.stringify(validate.errors)).toBe(true);
  });
});

describe('parseDeployConfig', () => {
  it('accepts the example-values config and keeps its values', () => {
    const config = parseDeployConfig(EXAMPLE);
    expect(config).toMatchObject(EXAMPLE as object);
  });

  it('gives the empty config v 1 plus the seeders and tiles public defaults, and nothing else', () => {
    expect(parseDeployConfig({})).toEqual({ v: 1, ...PUBLIC_DEFAULTS });
  });

  it('keeps the other seeder defaults when one seeder is overridden', () => {
    const config = parseDeployConfig({ seeders: { photon: 'https://photon.example.net' } });
    expect(config.seeders).toEqual({
      ...PUBLIC_DEFAULTS.seeders,
      photon: 'https://photon.example.net',
    });
    expect(config.tiles).toBe(PUBLIC_DEFAULTS.tiles);
  });

  it('does not mutate its input', () => {
    const raw = {};
    parseDeployConfig(raw);
    expect(raw).toEqual({});
  });

  it('refuses a wrongly typed key with a DeployConfigError naming its path', () => {
    let caught: unknown;
    try {
      parseDeployConfig({ relay: { url: 42 } });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DeployConfigError);
    expect((caught as Error).message).toMatch(/relay/);
    expect((caught as Error).message).toMatch(/url/);
  });

  it('refuses a source of an unknown kind', () => {
    expect(() =>
      parseDeployConfig({ source: { kind: 'ftp', repo: 'someone/travel-data', branch: 'bundle' } }),
    ).toThrow(/source/);
  });

  it('refuses extraHosts that is not a list', () => {
    expect(() => parseDeployConfig({ extraHosts: 'maps.example.net' })).toThrow(/extraHosts/);
  });

  it('refuses an unknown top-level key, naming it', () => {
    expect(() => parseDeployConfig({ relayy: { url: 'wss://relay.example.org' } })).toThrow(
      /relayy/,
    );
  });

  it('refuses a config that is not an object', () => {
    expect(() => parseDeployConfig([])).toThrow(DeployConfigError);
    expect(() => parseDeployConfig(null)).toThrow(DeployConfigError);
  });
});
