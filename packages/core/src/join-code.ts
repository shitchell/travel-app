/**
 * The join code (plan v0.2 C19; DESIGN §12.4, §10 "Overrides may only name allowlisted hosts";
 * design:D116, design:D117, design:D87; residue R7-10): `trip1:` + raw JSON of `{v: 1, relay?:
 * {url, topicRoot?, user, pass}, room, key, source?, push?: {senderUrl, vapidPublicKey, token}}`.
 *
 * - `room`: 16 random bytes, base64url (22 characters; MQTT-safe, a topic level).
 * - `key`: the AES-256 room key, 32 bytes, base64url (43 characters).
 * - Decoding is strict, like the PAT payload's: exactly `v: 1`, no unknown key at any level, and
 *   a reason never carries the key, the relay pass or the push token (CR1). A new shape is
 *   `trip2:`.
 * - A relay or push sender host must be on the deployment's allowlist (`checkJoinCodeHosts`),
 *   rejected with §10's message otherwise.
 *
 * Pure, no `node:` imports (`travel-app:P24`): the CLI's `trip pair` and the app's scanner share it.
 */
import { allowlistAdmits, hostNotAllowed } from './allowlist.js';
import type { AllowlistEntry } from './allowlist.js';

/** The join code's prefix; its digit is the code version (H8). */
export const JOIN_CODE_PREFIX = 'trip1:';
/** The topic root when neither the join code nor the config names one (DESIGN §12.1's `trip/#`). */
export const DEFAULT_TOPIC_ROOT = 'trip';

export interface JoinCodeRelay {
  url: string;
  topicRoot?: string;
  user: string;
  pass: string;
}
export interface JoinCodeSource {
  kind: 'github';
  repo: string;
  branch: string;
}
export interface JoinCodePush {
  senderUrl: string;
  vapidPublicKey: string;
  token: string;
}
export interface JoinCode {
  v: 1;
  relay?: JoinCodeRelay;
  room: string;
  key: string;
  source?: JoinCodeSource;
  push?: JoinCodePush;
}

export type JoinCodeDecoded = { ok: true; code: JoinCode } | { ok: false; reason: string };
export type JoinCodeHostCheck = { ok: true } | { ok: false; reason: string };

/** A room: 16 bytes in unpadded base64url (22 characters, the last one carrying 2 bits). */
const ROOM_RE = /^[A-Za-z0-9_-]{21}[AQgw]$/;
/** A key: 32 bytes in unpadded base64url (43 characters, the last one carrying 4 bits). */
const KEY_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const RELAY_URL_RE = /^(wss?|https?):\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/\S*)?$/;
const SENDER_URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/\S*)?$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VAPID_RE = /^[A-Za-z0-9_=-]+$/;
/** A topic root: one or more MQTT levels of visible ASCII, no wildcard, no empty level. */
const TOPIC_ROOT_RE = /^[\x21-\x7e]+$/;
const isTopicRoot = (root: string): boolean =>
  TOPIC_ROOT_RE.test(root) && !/[+#]/.test(root) && root.split('/').every((l) => l !== '');

class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason);
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Refuses any key of `doc` outside `allowed`, naming the key (never a value). */
function onlyKeys(doc: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(doc)) {
    if (!allowed.includes(key)) refuse(`${where} has an unknown key ${JSON.stringify(key)}`);
  }
}

/** A required non-empty string field; the reason names the field only. */
function text(doc: Record<string, unknown>, key: string, where: string): string {
  const value = doc[key];
  if (typeof value !== 'string' || value.length === 0) {
    return refuse(`${where}.${key} must be a non-empty string`);
  }
  return value;
}

function relayOf(value: unknown): JoinCodeRelay {
  if (!isObject(value)) return refuse('relay must be an object');
  onlyKeys(value, ['url', 'topicRoot', 'user', 'pass'], 'relay');
  const url = text(value, 'url', 'relay');
  if (!RELAY_URL_RE.test(url)) refuse('relay.url must be a ws(s) or http(s) URL');
  let topicRoot: string | undefined;
  if (Object.hasOwn(value, 'topicRoot')) {
    topicRoot = text(value, 'topicRoot', 'relay');
    if (!isTopicRoot(topicRoot)) {
      refuse('relay.topicRoot must be MQTT topic levels with no wildcard');
    }
  }
  const user = text(value, 'user', 'relay');
  const pass = text(value, 'pass', 'relay');
  return canonicalRelay({ url, ...(topicRoot === undefined ? {} : { topicRoot }), user, pass });
}

/** A relay block in DESIGN §12.4's key order: url, topicRoot?, user, pass. */
function canonicalRelay(r: JoinCodeRelay): JoinCodeRelay {
  return {
    url: r.url,
    ...(r.topicRoot === undefined ? {} : { topicRoot: r.topicRoot }),
    user: r.user,
    pass: r.pass,
  };
}

/**
 * A code in DESIGN §12.4's key order at every level (v, relay?, room, key, source?, push?), so
 * the encoding is canonical: `encodeJoinCode(decodeJoinCode(x).code) === x` for any `x` the
 * encoder made, whatever key order the object it was handed had.
 */
function canonicalCode(code: JoinCode): JoinCode {
  const { relay, source, push } = code;
  return {
    v: code.v,
    ...(relay === undefined ? {} : { relay: canonicalRelay(relay) }),
    room: code.room,
    key: code.key,
    ...(source === undefined
      ? {}
      : { source: { kind: source.kind, repo: source.repo, branch: source.branch } }),
    ...(push === undefined
      ? {}
      : {
          push: {
            senderUrl: push.senderUrl,
            vapidPublicKey: push.vapidPublicKey,
            token: push.token,
          },
        }),
  };
}

function sourceOf(value: unknown): JoinCodeSource {
  if (!isObject(value)) return refuse('source must be an object');
  onlyKeys(value, ['kind', 'repo', 'branch'], 'source');
  if (value['kind'] !== 'github') refuse('source.kind must be "github"');
  const repo = text(value, 'repo', 'source');
  if (!REPO_RE.test(repo)) refuse('source.repo must be <owner>/<name>');
  return { kind: 'github', repo, branch: text(value, 'branch', 'source') };
}

function pushOf(value: unknown): JoinCodePush {
  if (!isObject(value)) return refuse('push must be an object');
  onlyKeys(value, ['senderUrl', 'vapidPublicKey', 'token'], 'push');
  const senderUrl = text(value, 'senderUrl', 'push');
  if (!SENDER_URL_RE.test(senderUrl)) refuse('push.senderUrl must be an http(s) URL');
  const vapidPublicKey = text(value, 'vapidPublicKey', 'push');
  if (!VAPID_RE.test(vapidPublicKey)) refuse('push.vapidPublicKey must be base64url');
  return { senderUrl, vapidPublicKey, token: text(value, 'token', 'push') };
}

function codeOf(body: unknown): JoinCode {
  if (!isObject(body)) return refuse('the code after the prefix is not a JSON object');
  onlyKeys(body, ['v', 'relay', 'room', 'key', 'source', 'push'], 'the code');
  if (body['v'] !== 1) refuse('unsupported join code version: v must be the number 1');
  const room = body['room'];
  if (typeof room !== 'string' || !ROOM_RE.test(room)) {
    refuse('room must be 16 bytes in base64url (22 characters)');
  }
  const key = body['key'];
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    refuse('key must be 32 bytes in base64url (43 characters)');
  }
  const relay = Object.hasOwn(body, 'relay') ? relayOf(body['relay']) : undefined;
  const source = Object.hasOwn(body, 'source') ? sourceOf(body['source']) : undefined;
  const push = Object.hasOwn(body, 'push') ? pushOf(body['push']) : undefined;
  return canonicalCode({
    v: 1,
    ...(relay === undefined ? {} : { relay }),
    room: room as string,
    key: key as string,
    ...(source === undefined ? {} : { source }),
    ...(push === undefined ? {} : { push }),
  });
}

/**
 * The QR text for a join code: the prefix and the raw JSON (DESIGN §12.4), keys in §12.4's
 * order at every level whatever order `code` has, so decode then encode is byte-identical.
 */
export function encodeJoinCode(code: JoinCode): string {
  return `${JOIN_CODE_PREFIX}${JSON.stringify(canonicalCode(code))}`;
}

/**
 * Reads a scanned or pasted join code; refuses anything but an exact v1 code. With an
 * `allowlist`, a well-formed code whose relay or push sender host it doesn't admit is refused
 * with §10's message (`checkJoinCodeHosts`).
 */
export function decodeJoinCode(
  text: string,
  opts: { allowlist?: readonly AllowlistEntry[] } = {},
): JoinCodeDecoded {
  if (!text.startsWith(JOIN_CODE_PREFIX)) {
    return { ok: false, reason: `not a join code: it must start with ${JOIN_CODE_PREFIX}` };
  }
  let body: unknown;
  try {
    body = JSON.parse(text.slice(JOIN_CODE_PREFIX.length));
  } catch {
    return { ok: false, reason: 'the code after the prefix is not JSON' };
  }
  let code: JoinCode;
  try {
    code = codeOf(body);
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, reason: err.message };
    throw err;
  }
  if (opts.allowlist !== undefined) {
    const hosts = checkJoinCodeHosts(code, opts.allowlist);
    if (!hosts.ok) return hosts;
  }
  return { ok: true, code };
}

/**
 * Whether the allowlist admits the code's relay URL and push sender URL, matched as the CSP
 * would (DESIGN §10, §12.4; R7-10). The first host it doesn't admit is named in §10's message,
 * as `host[:port]`. A URL that doesn't parse, or carries userinfo (`user:pass@`), is refused
 * naming the field (`relay.url`, `push.senderUrl`), never its value: the CLI reaches this with
 * an unchecked URL from a credentials file (H1: a reason never carries a pass).
 */
export function checkJoinCodeHosts(
  code: Pick<JoinCode, 'relay' | 'push'>,
  allowlist: readonly AllowlistEntry[],
): JoinCodeHostCheck {
  const fields: [string, string | undefined][] = [
    ['relay.url', code.relay?.url],
    ['push.senderUrl', code.push?.senderUrl],
  ];
  for (const [field, raw] of fields) {
    if (raw === undefined) continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { ok: false, reason: `${field} is not a URL` };
    }
    if (url.username !== '' || url.password !== '') {
      return { ok: false, reason: `${field} must not carry a user or password (user:pass@)` };
    }
    if (!allowlistAdmits(allowlist, url)) return { ok: false, reason: hostNotAllowed(url.host) };
  }
  return { ok: true };
}

/** The room's topics: `<topicRoot>/<room>/{bundle,ops,ack}` (DESIGN §12.3; H2). */
export function roomTopics(
  code: Pick<JoinCode, 'relay' | 'room'>,
  configTopicRoot?: string,
): { bundle: string; ops: string; ack: string } {
  const root = code.relay?.topicRoot ?? configTopicRoot ?? DEFAULT_TOPIC_ROOT;
  const base = `${root}/${code.room}`;
  return { bundle: `${base}/bundle`, ops: `${base}/ops`, ack: `${base}/ack` };
}
