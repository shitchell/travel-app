/**
 * The deployment's `config.json`, read by the page at start (DESIGN §10.1; design:D90,
 * design:D187; C16-R10). Fetched relative to the page; a missing, unreadable, non-JSON or invalid
 * file is the empty config, and the app boots as usual.
 *
 * Browser-side, so no Ajv: the strict CSP allows no code generation, and the build already
 * validated the file it wrote against `schema/deploy-config.json`. This is a small hand check of
 * what the browser reads (`source` and `push`), refusing the whole file on anything unexpected.
 */

import { buildAllowlist } from '@trip/core';
import type { AllowlistConfig, AllowlistEntry } from '@trip/core';
import { meta as corePluginsMeta } from '@trip/core-plugins';

/** What the page uses of the config: the data repo and bundle branch offered at pairing. */
export interface RuntimeConfig {
  source?: { kind: 'github'; repo: string; branch: string };
  /** The operator's push sender (DESIGN §14.1; residue C22b-11). */
  push?: { senderUrl: string; vapidPublicKey?: string };
}

/** The config's top-level keys (`schema/deploy-config.json`); any other key refuses the file. */
const KEYS = new Set([
  'v',
  'relay',
  'push',
  'source',
  'seeders',
  'tiles',
  'extraHosts',
  'plugins',
  'app',
]);
/** `schema/deploy-config.json`'s `source.repo` pattern. */
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** `schema/deploy-config.json`'s `push.senderUrl` and `push.vapidPublicKey` patterns. */
const SENDER_URL = /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/\S*)?$/;
const VAPID_KEY = /^[A-Za-z0-9_=-]+$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A raw config's runtime part, or the empty config when it isn't a valid config. */
export function parseRuntimeConfig(raw: unknown): RuntimeConfig {
  if (!isObj(raw)) return {};
  if (Object.keys(raw).some((k) => !KEYS.has(k))) return {};
  if (raw['v'] !== undefined && raw['v'] !== 1) return {};
  const out: RuntimeConfig = {};
  const src = raw['source'];
  if (src !== undefined) {
    if (!isObj(src) || Object.keys(src).some((k) => !['kind', 'repo', 'branch'].includes(k))) {
      return {};
    }
    const { kind, repo, branch } = src;
    if (kind !== 'github' || typeof repo !== 'string' || !REPO.test(repo)) return {};
    if (typeof branch !== 'string' || branch === '') return {};
    out.source = { kind, repo, branch };
  }
  const push = raw['push'];
  if (push !== undefined) {
    if (
      !isObj(push) ||
      Object.keys(push).some((k) => !['senderUrl', 'vapidPublicKey'].includes(k))
    ) {
      return {};
    }
    const { senderUrl, vapidPublicKey } = push;
    if (senderUrl !== undefined && (typeof senderUrl !== 'string' || !SENDER_URL.test(senderUrl))) {
      return {};
    }
    if (
      vapidPublicKey !== undefined &&
      (typeof vapidPublicKey !== 'string' || !VAPID_KEY.test(vapidPublicKey))
    ) {
      return {};
    }
    // A push block naming no sender is valid config but nothing the page can call.
    if (senderUrl !== undefined) {
      out.push = vapidPublicKey === undefined ? { senderUrl } : { senderUrl, vapidPublicKey };
    }
  }
  return out;
}

/** The plugins built into the page, as the runtime allowlist reads them (the build's list). */
const PAGE_PLUGINS = [{ package: '@trip/core-plugins', meta: corePluginsMeta }] as const;

/** The empty config's allowlist: `'self'` and the GitHub API only. */
export const EMPTY_ALLOWLIST: readonly AllowlistEntry[] = buildAllowlist({ seeders: {} }, []);

const strOrUndef = (v: unknown): v is string | undefined =>
  v === undefined || typeof v === 'string';
const strArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

/** A raw config's host fields as core's `AllowlistConfig`, or null when any is malformed. */
function allowlistConfigOf(raw: Obj): AllowlistConfig | null {
  const out: AllowlistConfig = { seeders: {} };
  const { relay, push, seeders, tiles, extraHosts, plugins } = raw;
  if (relay !== undefined) {
    if (!isObj(relay) || typeof relay['url'] !== 'string') return null;
    if (!strOrUndef(relay['topicRoot'])) return null;
    out.relay = { url: relay['url'] };
    if (relay['topicRoot'] !== undefined) out.relay.topicRoot = relay['topicRoot'];
  }
  if (push !== undefined) {
    if (!isObj(push) || !strOrUndef(push['senderUrl'])) return null;
    if (push['senderUrl'] !== undefined) out.push = { senderUrl: push['senderUrl'] };
  }
  if (seeders !== undefined) {
    if (!isObj(seeders)) return null;
    for (const k of ['photon', 'nominatim', 'openMeteo'] as const) {
      const v = seeders[k];
      if (!strOrUndef(v)) return null;
      if (v !== undefined) out.seeders[k] = v;
    }
  }
  if (tiles !== undefined) {
    if (typeof tiles !== 'string') return null;
    out.tiles = tiles;
  }
  if (extraHosts !== undefined) {
    if (!strArray(extraHosts)) return null;
    out.extraHosts = extraHosts;
  }
  if (plugins !== undefined) {
    if (!Array.isArray(plugins)) return null;
    out.plugins = [];
    for (const p of plugins as unknown[]) {
      if (!isObj(p) || typeof p['package'] !== 'string') return null;
      const hosts = p['hosts'];
      if (hosts !== undefined && !strArray(hosts)) return null;
      out.plugins.push(
        hosts === undefined ? { package: p['package'] } : { package: p['package'], hosts },
      );
    }
  }
  return out;
}

/**
 * The runtime allowlist (spec H16; design:D114): core `buildAllowlist` over a raw config and the
 * page's built-in plugins, as the build computed it for the CSP. Any problem (not a config, a
 * malformed host field, a host `buildAllowlist` refuses) is the empty config's list.
 */
export function runtimeAllowlist(raw: unknown): readonly AllowlistEntry[] {
  if (!isObj(raw)) return EMPTY_ALLOWLIST;
  if (Object.keys(raw).some((k) => !KEYS.has(k))) return EMPTY_ALLOWLIST;
  if (raw['v'] !== undefined && raw['v'] !== 1) return EMPTY_ALLOWLIST;
  const config = allowlistConfigOf(raw);
  if (config === null) return EMPTY_ALLOWLIST;
  try {
    return buildAllowlist(config, PAGE_PLUGINS);
  } catch {
    return EMPTY_ALLOWLIST;
  }
}

/**
 * What the page reads from one fetch of `config.json`: the runtime part, the allowlist and the
 * config's relay topic root (a join code's own `relay.topicRoot` wins over it; B-5).
 */
export interface LoadedConfig {
  config: RuntimeConfig;
  allowlist: readonly AllowlistEntry[];
  topicRoot?: string;
}

/** A raw config read: its runtime part, allowlist and relay topic root. */
export function loadedConfigOf(raw: unknown): LoadedConfig {
  const config = parseRuntimeConfig(raw);
  const allowlist = runtimeAllowlist(raw);
  const relay = isObj(raw) && allowlist !== EMPTY_ALLOWLIST ? raw['relay'] : undefined;
  const topicRoot = isObj(relay) ? relay['topicRoot'] : undefined;
  return typeof topicRoot === 'string' ? { config, allowlist, topicRoot } : { config, allowlist };
}

/** Fetches `./config.json` once; any failure is the empty config. Never rejects. */
export async function loadConfig(
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<LoadedConfig> {
  try {
    const res = await fetchFn('./config.json', { cache: 'no-cache' });
    if (!res.ok) return loadedConfigOf(undefined);
    return loadedConfigOf(JSON.parse(await res.text()) as unknown);
  } catch {
    return loadedConfigOf(undefined);
  }
}

/** Fetches `./config.json`; any failure is the empty config. Never rejects. */
export async function loadRuntimeConfig(
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<RuntimeConfig> {
  return (await loadConfig(fetchFn)).config;
}

/** The pairing form's prefill from a config's `source` (C15's `prefill`), if it has one. */
export function prefillOf(
  config: RuntimeConfig,
): { repo: string; bundleBranch: string } | undefined {
  return config.source === undefined
    ? undefined
    : { repo: config.source.repo, bundleBranch: config.source.branch };
}
