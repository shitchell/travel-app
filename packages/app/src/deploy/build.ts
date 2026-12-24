/**
 * The per-config build's file-reading side (DESIGN §10 "One build per config", §10.1, §10.2;
 * design:D87, design:D89, design:D90, design:D94, design:D213; C16-R1, C16-R5, C16-R6, C16-R8).
 *
 * `prepareDeployBuild` reads `TRIP_CONFIG`'s file (unset or empty: the empty config) and the
 * outside-sends list, validates both and checks the list covers the allowlist, all before vite
 * bundles anything, so a bad config or an unlisted host fails the build in its first second.
 * `deployPlugin` then writes what the config decides into the build: the CSP `<meta>` and the
 * one inline boot script, `config.json`, `manifest.webmanifest`, `version.json` and the checked
 * `outside-sends.json` (chunk 50). The
 * production and the test build both go through it (residue R6-04).
 *
 * Node-side, used by `vite.config.ts` and the deploy gates; never by the browser bundle.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAjv } from '@trip/core';
import { meta as corePluginsMeta } from '@trip/core-plugins';
import type { Plugin } from 'vite';
import type { AllowlistEntry, PluginDescriptor } from './allowlist.js';
import { BOOT_SCRIPT, buildAllowlist, buildCsp, hashBootScript } from './allowlist.js';
import type { DeployConfig } from './config.js';
import { DeployConfigError, parseDeployConfig } from './config.js';
import type { WebManifest } from './manifest.js';
import { buildManifest } from './manifest.js';
import type { OutsideSendsEntry } from './outside-sends.js';
import { assertOutsideSends } from './outside-sends.js';
import { buildVersionInfo, readGitFacts } from './version.js';

/** The repository root, from this file (`packages/app/src/deploy/`). */
export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The outside-sends list the build checks by default (DESIGN §10.2). */
export const DEFAULT_OUTSIDE_SENDS = resolve(REPO_ROOT, 'defaults', 'outside-sends.json');

const OUTSIDE_SENDS_SCHEMA = resolve(REPO_ROOT, 'schema', 'outside-sends.json');

/** The plugins built into every deployment, as the allowlist reads them. */
export const BUILTIN_PLUGINS: readonly PluginDescriptor[] = [
  { package: '@trip/core-plugins', meta: corePluginsMeta },
];

/** Reads and parses a JSON file, naming the file on any failure. */
function readJsonFile(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw new DeployConfigError(`${file}: cannot read: ${(e as Error).message}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new DeployConfigError(`${file}: not JSON: ${(e as Error).message}`);
  }
}

/** A config file's parsed config; no file is the empty config `{}` (C16-R1, C16-R3). */
export function readDeployConfigFile(file: string | undefined): DeployConfig {
  if (file === undefined) return parseDeployConfig({});
  try {
    return parseDeployConfig(readJsonFile(file));
  } catch (e) {
    const message = (e as Error).message;
    throw new DeployConfigError(message.startsWith(file) ? message : `${file}: ${message}`);
  }
}

let validateList: ReturnType<ReturnType<typeof createAjv>['compile']> | undefined;

/** An outside-sends list, validated against `schema/outside-sends.json` (C16-R6). */
export function readOutsideSendsList(file: string): OutsideSendsEntry[] {
  const list = readJsonFile(file);
  validateList ??= createAjv().compile(readJsonFile(OUTSIDE_SENDS_SCHEMA) as object);
  if (!validateList(list)) {
    const problems = (validateList.errors ?? []).map(
      (e) => `${e.instancePath || '/'}: ${e.message ?? e.keyword}`,
    );
    throw new DeployConfigError(`${file}: invalid outside-sends list: ${problems.join('; ')}`);
  }
  return list as OutsideSendsEntry[];
}

/** An environment path: unset or empty is undefined; a relative one resolves against `base`. */
export function envPath(value: string | undefined, base: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  return isAbsolute(value) ? value : resolve(base, value);
}

export interface DeployBuild {
  config: DeployConfig;
  allowlist: AllowlistEntry[];
  csp: string;
  manifest: WebManifest;
  /** The validated outside-sends list the build checked, emitted as `outside-sends.json` (C29). */
  outsideSends: OutsideSendsEntry[];
}

/**
 * Everything the build writes that the config decides, after validating the config and checking
 * the outside-sends list covers its allowlist. Throws naming the bad key, file or host.
 */
export function prepareDeployBuild(options: {
  configFile: string | undefined;
  listFile?: string | undefined;
}): DeployBuild {
  const config = readDeployConfigFile(options.configFile);
  const allowlist = buildAllowlist(config, BUILTIN_PLUGINS);
  const outsideSends = readOutsideSendsList(options.listFile ?? DEFAULT_OUTSIDE_SENDS);
  assertOutsideSends(allowlist, outsideSends);
  return {
    config,
    allowlist,
    csp: buildCsp(allowlist, hashBootScript(BOOT_SCRIPT)),
    manifest: buildManifest(config),
    outsideSends,
  };
}

/**
 * Writes a prepared build's outputs into vite's build: the CSP `<meta>` first in `<head>`, then
 * the boot script (ahead of every other script, so it sees a module script's load error), the
 * manifest and icon links, and the three JSON files. Build only: the dev server runs without a CSP.
 */
export function deployPlugin(build: DeployBuild, gitCwd: string): Plugin {
  const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
  return {
    name: 'trip-deploy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: build.csp },
          injectTo: 'head-prepend',
        },
        { tag: 'script', children: BOOT_SCRIPT, injectTo: 'head-prepend' },
        { tag: 'link', attrs: { rel: 'manifest', href: 'manifest.webmanifest' }, injectTo: 'head' },
        // Chunk 30: the manifest's 192 px icon as the page icon, by the same relative path (a
        // deployment may sit under a sub-path), so a browser asks for no `/favicon.ico`.
        ...build.manifest.icons
          .filter((i) => i.sizes.split(/\s+/).includes('192x192'))
          .slice(0, 1)
          .map((i) => ({
            tag: 'link',
            attrs: { rel: 'icon', type: i.type, sizes: i.sizes, href: i.src },
            injectTo: 'head' as const,
          })),
      ],
    },
    generateBundle() {
      const version = buildVersionInfo(readGitFacts(gitCwd), new Date());
      this.emitFile({ type: 'asset', fileName: 'config.json', source: json(build.config) });
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: json(build.manifest),
      });
      this.emitFile({ type: 'asset', fileName: 'version.json', source: json(version) });
      // Chunk 50 (C29): the list the build checked, unchanged, for the "how we use your data"
      // page (DESIGN §10.2: generated from the build, never hand-written).
      this.emitFile({
        type: 'asset',
        fileName: 'outside-sends.json',
        source: json(build.outsideSends),
      });
    },
  };
}
