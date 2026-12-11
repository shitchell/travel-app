/**
 * C16 · the CSP and manifest goldens (BUILD §5.6; `.ai/gates.md` `csp-goldens`; residue R4-30;
 * L0 rulings C16-R5, C16-R7). Two pairs, under `packages/app/goldens/deploy/`: the empty config
 * (`empty.*`) and DESIGN §10.1's example-values config (`example.*`, from
 * `tests/fixtures/deploy/example-config.json`), both with the built-in plugins only.
 *
 * - `<name>.csp.txt`: the CSP, one directive per line (the build joins them with `; `), with the
 *   boot script's hash written as the placeholder `<boot-script>`. The hash itself is checked by
 *   the boot-script test below, never frozen in the golden.
 * - `<name>.manifest.json`: the web manifest, compared as JSON with key order kept.
 *
 * The expected files were written by hand from DESIGN §10 and §10.1, never generated.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { meta as corePluginsMeta } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import {
  BOOT_SCRIPT,
  buildAllowlist,
  buildCsp,
  buildManifest,
  hashBootScript,
  parseDeployConfig,
} from './index.js';
import type { PluginDescriptor } from './index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const GOLDENS = join(HERE, '..', '..', 'goldens', 'deploy');
const BUILTINS: PluginDescriptor[] = [{ package: '@trip/core-plugins', meta: corePluginsMeta }];
const PLACEHOLDER = '<boot-script>';

const CONFIGS: Record<string, unknown> = {
  empty: {},
  example: JSON.parse(
    readFileSync(join(ROOT, 'tests/fixtures/deploy/example-config.json'), 'utf8'),
  ) as unknown,
};

const golden = (file: string): string => readFileSync(join(GOLDENS, file), 'utf8');

describe.each(Object.keys(CONFIGS))('the %s config', (name) => {
  const config = parseDeployConfig(CONFIGS[name]);

  it('builds the CSP golden, the boot-script hash as a placeholder', () => {
    const hash = hashBootScript(BOOT_SCRIPT);
    const csp = buildCsp(buildAllowlist(config, BUILTINS), hash);
    const normalised = csp.split(`'sha256-${hash}'`).join(`'sha256-${PLACEHOLDER}'`);
    expect(normalised.split('; ').join('\n') + '\n').toBe(golden(`${name}.csp.txt`));
  });

  it('builds the manifest golden', () => {
    const expected = JSON.parse(golden(`${name}.manifest.json`)) as unknown;
    expect(JSON.stringify(buildManifest(config), null, 2)).toBe(JSON.stringify(expected, null, 2));
  });
});

describe('the CSP golden boot-script hash', () => {
  it('names exactly the sha256 of the boot script the build emits', () => {
    const hash = hashBootScript(BOOT_SCRIPT);
    const csp = buildCsp(buildAllowlist(parseDeployConfig({}), BUILTINS), hash);
    const named = [...csp.matchAll(/'sha256-([^']+)'/g)].map((m) => m[1]);
    expect(named).toEqual([hash]);
    expect(hash).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });
});
