/**
 * The host allowlist (DESIGN §10; design:D87; C16-R4, C16-R6), moved from the app's deploy step
 * so the join code's runtime host check shares it (plan v0.2 C19; spec H6). Each entry carries
 * the outside-sends key that covers it, so the list check can name a host's source. Pure, no
 * `node:` imports (`travel-app:P24`); the app's deploy step wraps these into its
 * `DeployConfigError`, and keeps the CSP and the boot-script hash.
 */

/** The parts of a deployment config (`schema/deploy-config.json`) the allowlist reads. */
export interface AllowlistConfig {
  relay?: { url: string; topicRoot?: string };
  push?: { senderUrl?: string; vapidPublicKey?: string };
  seeders: { photon?: string; nominatim?: string; openMeteo?: string };
  tiles?: string;
  extraHosts?: string[];
  plugins?: { package: string; hosts?: string[] }[];
}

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

/** A host the allowlist refuses: a wildcard, a CSP metacharacter, an unknown plugin package. */
export class AllowlistError extends Error {
  override name = 'AllowlistError';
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
 * Throws an `AllowlistError` naming the value (and `key`, where given) when the host isn't
 * `[A-Za-z0-9.-]` plus an optional port, so a wildcard or a CSP metacharacter fails the build.
 */
export function toOrigin(hostOrUrl: string, key?: string): string {
  const refuse = (): never => {
    throw new AllowlistError(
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
 * The allowlist for a config and the plugins built in, sorted and de-duplicated. Throws an
 * `AllowlistError` for a host `toOrigin` refuses, from any source, and for a
 * `config.plugins[].package` that isn't one of `plugins` (v0.1 builds in only its own plugins and
 * doesn't load an external package's `meta`; C16 review SF3).
 */
export function buildAllowlist(
  config: AllowlistConfig,
  plugins: readonly PluginDescriptor[],
): AllowlistEntry[] {
  const known = new Set(plugins.map((p) => p.package));
  for (const plugin of config.plugins ?? []) {
    if (!known.has(plugin.package)) {
      throw new AllowlistError(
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

/**
 * Which URL schemes an allowlisted origin's scheme admits, as the CSP matches them (CSP3
 * "scheme-part match"): `http` admits the secure upgrades too, a secure scheme never admits a
 * plain one.
 */
const ADMITS: Record<string, readonly string[]> = {
  'http:': ['http:', 'https:', 'ws:', 'wss:'],
  'https:': ['https:', 'wss:'],
  'ws:': ['ws:', 'wss:', 'http:', 'https:'],
  'wss:': ['wss:', 'https:'],
};

/**
 * Whether the allowlist admits `url` as the CSP would: an entry with the same host, a scheme that
 * admits the URL's, and the same port (an entry without a port admits only the URL scheme's
 * default port). `'self'` admits nothing here: an override names an outside host.
 */
export function allowlistAdmits(allowlist: readonly AllowlistEntry[], url: URL): boolean {
  return allowlist.some((entry) => {
    if (entry.origin === "'self'") return false;
    let allowed: URL;
    try {
      allowed = new URL(entry.origin);
    } catch {
      return false;
    }
    return (
      allowed.hostname === url.hostname &&
      allowed.port === url.port &&
      (ADMITS[allowed.protocol] ?? []).includes(url.protocol)
    );
  });
}

/** §10's message for a host outside the allowlist, `host` being `host[:port]` (H9). */
export function hostNotAllowed(host: string): string {
  return `this deployment doesn't allow host ${host}; ask its operator to add it to extraHosts`;
}
