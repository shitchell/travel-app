/**
 * The host allowlist and the CSP built from it (DESIGN §10; design:D87; C16-R4, C16-R5). Each
 * entry carries the outside-sends key that covers it (C16-R6), so the list check can name a
 * host's source.
 */
import { createHash } from 'node:crypto';
import type { DeployConfig } from './config.js';
import { DeployConfigError } from './config.js';

/** A plugin package's static descriptor, as the build reads it (DESIGN §10.1). */
export interface PluginDescriptor {
  package: string;
  meta: { hosts?: readonly string[]; manifest?: unknown };
}

/** One allowed origin (or `'self'`) and the outside-sends key it comes from. */
export interface AllowlistEntry {
  origin: string;
  key: string;
}

/** The `github` source adapter's host, allowed under any config (C16-R3). */
export const GITHUB_API_ORIGIN = 'https://api.github.com';

/**
 * A host or URL the allowlist takes: an optional http(s)/ws(s) scheme, a host of
 * `[A-Za-z0-9.-]` only, an optional port, an optional path. So no wildcard and no CSP
 * metacharacter (`;`, `,`, a quote, a space) reaches the policy (C16 review SEC-1).
 */
const HOST_OR_URL = /^(?:(?:https?|wss?):\/\/)?[A-Za-z0-9.-]*[A-Za-z0-9](?::\d+)?(?:\/\S*)?$/;
/** An origin as the CSP writes it. */
const ORIGIN = /^(?:https?|wss?):\/\/[a-z0-9.-]+(?::\d+)?$/;

/**
 * A host or URL's origin: a given scheme and port are kept, a path dropped, bare hosts https.
 * Throws a `DeployConfigError` naming the value (and `key`, where given) when the host isn't
 * `[A-Za-z0-9.-]` plus an optional port, so a wildcard or a CSP metacharacter fails the build.
 */
export function toOrigin(hostOrUrl: string, key?: string): string {
  const refuse = (): never => {
    throw new DeployConfigError(
      `${key ?? 'allowlist'}: ${JSON.stringify(hostOrUrl)} is not a host or http(s)/ws(s) URL ` +
        'whose host is [A-Za-z0-9.-] (with an optional :port)',
    );
  };
  if (!HOST_OR_URL.test(hostOrUrl)) return refuse();
  let url: URL;
  try {
    url = new URL(hostOrUrl.includes('://') ? hostOrUrl : 'https://' + hostOrUrl);
  } catch {
    return refuse();
  }
  const origin = `${url.protocol}//${url.host}`;
  return ORIGIN.test(origin) ? origin : refuse();
}

/**
 * The allowlist for a config and the plugins built in, sorted and de-duplicated. Throws a
 * `DeployConfigError` for a host `toOrigin` refuses, from any source, and for a
 * `config.plugins[].package` that isn't one of `plugins` (v0.1 builds in only its own plugins and
 * doesn't load an external package's `meta`; C16 review SF3).
 */
export function buildAllowlist(
  config: DeployConfig,
  plugins: readonly PluginDescriptor[],
): AllowlistEntry[] {
  const known = new Set(plugins.map((p) => p.package));
  for (const plugin of config.plugins ?? []) {
    if (!known.has(plugin.package)) {
      throw new DeployConfigError(
        `plugins: ${JSON.stringify(plugin.package)} is not a built-in plugin package ` +
          `(known: ${[...known].join(', ') || 'none'}); loading an external package is out of scope`,
      );
    }
  }
  const raw: AllowlistEntry[] = [
    { origin: "'self'", key: 'self' },
    { origin: GITHUB_API_ORIGIN, key: 'source' },
  ];
  const add = (value: string | undefined, key: string): void => {
    if (value !== undefined) raw.push({ origin: toOrigin(value, key), key });
  };
  add(config.seeders.photon, 'seeders.photon');
  add(config.seeders.nominatim, 'seeders.nominatim');
  add(config.seeders.openMeteo, 'seeders.openMeteo');
  add(config.tiles, 'tiles');
  add(config.relay?.url, 'relay.url');
  add(config.push?.senderUrl, 'push.senderUrl');
  for (const host of config.extraHosts ?? []) add(host, 'extraHosts');
  for (const plugin of plugins) for (const host of plugin.meta.hosts ?? []) add(host, 'plugins');
  for (const plugin of config.plugins ?? [])
    for (const host of plugin.hosts ?? []) add(host, 'plugins');

  const seen = new Map<string, AllowlistEntry>();
  for (const entry of raw) seen.set(`${entry.origin} ${entry.key}`, entry);
  return [...seen.values()].sort((a, b) =>
    a.origin === b.origin ? (a.key < b.key ? -1 : 1) : a.origin < b.origin ? -1 : 1,
  );
}

/** Sorted, de-duplicated origins, `'self'` first. */
function sources(origins: readonly string[]): string[] {
  const set = new Set(origins);
  set.delete("'self'");
  return ["'self'", ...[...set].sort()];
}

/** The CSP for an allowlist, naming the inline boot script by its base64 sha256 (DESIGN §10). */
export function buildCsp(allowlist: readonly AllowlistEntry[], bootScriptHash: string): string {
  const tiles = allowlist.filter((e) => e.key === 'tiles').map((e) => e.origin);
  return [
    "default-src 'self'",
    `script-src 'self' 'sha256-${bootScriptHash}'`,
    "style-src 'self'",
    "worker-src 'self' blob:",
    ["img-src 'self' data: blob:", ...sources(tiles).slice(1)].join(' '),
    ['connect-src', ...sources(allowlist.map((e) => e.origin))].join(' '),
  ].join('; ');
}

/**
 * The one inline script `index.html` carries (C16-R5): when a module script fails to load, it
 * replaces `#app`'s content with a plain message pointing at `#/safe`. It only listens for that
 * load error, so a normal boot never meets it. No host and no config value. A pairing link's
 * `#/pair/<payload>` is stripped to `#/pair` first (review SEC-2): the app's own intake never ran,
 * and the safe-mode link would otherwise leave the payload in Back.
 */
export const BOOT_SCRIPT =
  "addEventListener('error',function(e){var s=e.target,a=document.getElementById('app');" +
  "if(!a||!s||s.tagName!=='SCRIPT'||s.type!=='module')return;" +
  "if(location.hash.indexOf('#/pair/')===0)" +
  "history.replaceState(null,'',location.pathname+location.search+'#/pair');" +
  "var l=document.createElement('a');l.href='#/safe';l.textContent='Open safe mode';" +
  'l.onclick=function(){location.hash=l.hash;location.reload();return false};' +
  "a.replaceChildren('The app failed to load. ',l)},true);";

/** A script's base64 sha256, the form a CSP `'sha256-…'` source takes. */
export function hashBootScript(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}
