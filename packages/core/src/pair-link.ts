/**
 * The pairing link (issue #25; design:D102, design:D109): `<app url>#/pair/` +
 * `encodeURIComponent(<trippat1: payload>)`, a link the phone's camera can open, and one reader for
 * whatever the pairing screen is handed: a `trippat1:` code, a pairing link (one level only) or a
 * raw GitHub token (`github_pat_…`, `ghp_…`; expiry unknown). The fragment never reaches a server.
 * No message or refusal reason carries the token, the payload or the input.
 */
import { decodePatPayload, isPatToken, PAT_PAYLOAD_PREFIX } from './pat-payload.js';
import type { PatPayloadDecoded } from './pat-payload.js';

/** The app route a pairing link opens; the payload follows it. */
export const PAIR_LINK_FRAGMENT = '#/pair/';

/** Which app URLs a pairing link may point at; never quotes the URL. */
export const PAIR_LINK_APP_RULE = 'the app URL must be https:, or http: on localhost or 127.0.0.1';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

function appUrl(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url;
  return null;
}

/** Whether `text` is an app URL a pairing link may point at ({@link PAIR_LINK_APP_RULE}). */
export function isPairLinkAppUrl(text: string): boolean {
  return appUrl(text) !== null;
}

/** The pairing link for `payload` at `appUrlText` (its own fragment dropped); throws on a bad URL. */
export function pairLink(appUrlText: string, payload: string): string {
  const url = appUrl(appUrlText);
  if (url === null) throw new Error(`not a pairing link app URL: ${PAIR_LINK_APP_RULE}`);
  url.hash = '';
  return `${url.href}${PAIR_LINK_FRAGMENT}${encodeURIComponent(payload)}`;
}

/** The `http(s)` URL in `text` whose fragment starts `#/pair/`, or null. */
function pairUrl(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return url.hash.startsWith(PAIR_LINK_FRAGMENT) ? url : null;
}

/** The decoded text after `#/pair/` in a pairing link; null for anything else or an empty rest. */
export function pairTextFromLink(text: string): string | null {
  const url = pairUrl(text);
  if (url === null) return null;
  let rest: string;
  try {
    rest = decodeURIComponent(url.hash.slice(PAIR_LINK_FRAGMENT.length));
  } catch {
    return null;
  }
  return rest === '' ? null : rest;
}

const RAW_PAT_PREFIX = /^(github_pat_|ghp_)/;
const NOT_PAIRING_TEXT = 'not a GitHub token, pairing code or pairing link';

/** A `trippat1:` code or a raw PAT; never a link. */
function decodeCodeOrToken(text: string): PatPayloadDecoded {
  if (text.startsWith(PAT_PAYLOAD_PREFIX)) return decodePatPayload(text);
  if (RAW_PAT_PREFIX.test(text) && isPatToken(text)) {
    return { ok: true, payload: { v: 1, token: text, expires: null } };
  }
  return { ok: false, reason: NOT_PAIRING_TEXT };
}

/** Reads a pasted, scanned or linked pairing text: a code, a pairing link or a raw GitHub token. */
export function decodePairingText(text: string): PatPayloadDecoded {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, reason: 'no pairing text: it is empty' };
  if (pairUrl(trimmed) !== null) {
    const inner = pairTextFromLink(trimmed);
    if (inner === null) {
      return { ok: false, reason: 'the pairing link holds no readable pairing code' };
    }
    const got = decodeCodeOrToken(inner);
    return got.ok
      ? got
      : { ok: false, reason: `the pairing link does not hold a pairing code: ${got.reason}` };
  }
  return decodeCodeOrToken(trimmed);
}
