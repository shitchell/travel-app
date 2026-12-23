/**
 * The host allowlist and the CSP built from it (DESIGN §10; design:D87; C16-R4, C16-R5). The
 * allowlist itself is core's (`@trip/core`, C19: the join code's host check shares it); this
 * module keeps the build's `DeployConfigError`, the CSP and the boot-script hash (`node:crypto`).
 */
import { createHash } from 'node:crypto';
import {
  AllowlistError,
  buildAllowlist as coreBuildAllowlist,
  toOrigin as coreToOrigin,
} from '@trip/core';
import type { AllowlistEntry, PluginDescriptor } from '@trip/core';
import type { DeployConfig } from './config.js';
import { DeployConfigError } from './config.js';

export { GITHUB_API_ORIGIN } from '@trip/core';
export type { AllowlistEntry, PluginDescriptor } from '@trip/core';

/** Runs a core allowlist call, turning its `AllowlistError` into the build's `DeployConfigError`. */
function asDeployError<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof AllowlistError) throw new DeployConfigError(err.message, { cause: err });
    throw err;
  }
}

/**
 * A host or URL's origin (core's `toOrigin`, moved there in C19): a given scheme and port are
 * kept, a path dropped, bare hosts https. Throws a `DeployConfigError` naming the value.
 */
export function toOrigin(hostOrUrl: string, key?: string): string {
  return asDeployError(() => coreToOrigin(hostOrUrl, key));
}

/**
 * The allowlist for a config and the plugins built in (core's `buildAllowlist`, moved there in
 * C19, so the join code's runtime host check shares it). Throws a `DeployConfigError` where core
 * refuses a host or an unknown plugin package.
 */
export function buildAllowlist(
  config: DeployConfig,
  plugins: readonly PluginDescriptor[],
): AllowlistEntry[] {
  return asDeployError(() => coreBuildAllowlist(config, plugins));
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
 * The one inline script `index.html` carries (C16-R5), in two parts.
 *
 * First, the no-flash theme (chunk 44 S7): it reads the theme cache the app writes,
 * `localStorage['trip.theme.v1']` = `{v: 1, mode, light: {<var>: value}, dark: {…}}`, picks the
 * stored mode (`matchMedia` for `auto`) and sets each entry on `<html>` through
 * `style.setProperty`, only a `--name` var and a string value with none of `;{}` (the cache is
 * read before any validation code runs); then `data-mode`, `color-scheme` and the
 * `trip:theme-boot` performance mark (`{mode, surface}`). Anything wrong (no cache, bad JSON, the
 * wrong `v`, storage blocked) does nothing; it never throws. On a `#/safe` route it does nothing
 * (review SC-1): safe mode shows the defaults, so a damaged theme can't follow it there.
 *
 * Then, when a module script fails to load, it replaces `#app`'s content with a plain message
 * pointing at `#/safe`. It only listens for that load error, so a normal boot never meets it. No
 * host and no config value. A pairing link's `#/pair/<payload>` is stripped to `#/pair` first
 * (review SEC-2): the app's own intake never ran, and the safe-mode link would otherwise leave the
 * payload in Back.
 */
export const BOOT_SCRIPT =
  "try{var s=location.hash,t=s==='#/safe'||s.indexOf('#/safe/')===0?null:" +
  "JSON.parse(localStorage.getItem('trip.theme.v1')),m,d,h,k,v,c=null;" +
  "if(t&&t.v===1){m=t.mode;if(m!=='light'&&m!=='dark')" +
  "m=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';" +
  "d=t[m];if(d&&typeof d==='object'){h=document.documentElement;" +
  'for(k in d)if(Object.prototype.hasOwnProperty.call(d,k)){v=d[k];' +
  "if(/^--[A-Za-z0-9_-]+$/.test(k)&&typeof v==='string'&&!/[;{}]/.test(v)){" +
  "h.style.setProperty(k,v);if(k==='--color-surface')c=v}}" +
  "h.setAttribute('data-mode',m);h.style.colorScheme=m;" +
  "if(window.performance&&performance.mark)performance.mark('trip:theme-boot',{detail:{mode:m,surface:c}})}}" +
  '}catch(e){}' +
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
