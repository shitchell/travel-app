/**
 * The host allowlist and the CSP built from it (DESIGN §10; design:D87; C16-R4, C16-R5). Each
 * entry carries the outside-sends key that covers it (C16-R6), so the list check can name a
 * host's source.
 */
import { createHash } from 'node:crypto';
import type { DeployConfig } from './config.js';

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

/** A host or URL's origin: a given scheme and port are kept, a path dropped, bare hosts https. */
export function toOrigin(hostOrUrl: string): string {
  const url = new URL(hostOrUrl.includes('://') ? hostOrUrl : 'https://' + hostOrUrl);
  return `${url.protocol}//${url.host}`;
}

/** The allowlist for a config and the plugins built in, sorted and de-duplicated. */
export function buildAllowlist(
  config: DeployConfig,
  plugins: readonly PluginDescriptor[],
): AllowlistEntry[] {
  const raw: AllowlistEntry[] = [
    { origin: "'self'", key: 'self' },
    { origin: GITHUB_API_ORIGIN, key: 'source' },
  ];
  const add = (value: string | undefined, key: string): void => {
    if (value !== undefined) raw.push({ origin: toOrigin(value), key });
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
 * load error, so a normal boot never meets it. No host and no config value.
 */
export const BOOT_SCRIPT =
  "addEventListener('error',function(e){var s=e.target,a=document.getElementById('app');" +
  "if(!a||!s||s.tagName!=='SCRIPT'||s.type!=='module')return;" +
  "var l=document.createElement('a');l.href='#/safe';l.textContent='Open safe mode';" +
  'l.onclick=function(){location.hash=l.hash;location.reload();return false};' +
  "a.replaceChildren('The app failed to load. ',l)},true);";

/** A script's base64 sha256, the form a CSP `'sha256-…'` source takes. */
export function hashBootScript(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}
