/**
 * The push sender's contract, defined once (plan v0.2 C22a; DESIGN-v25 §14.1; design:D112,
 * design:D207; residue R7-08, C22a-01, C22a-02, C22a-05, C22a-09).
 *
 * - `PUSH_SENDER_ROUTES`: every route, its method, its path relative to `senderUrl` (under
 *   `v1/`), the credential kind it is checked against, and whether only `--test-mode` mounts it.
 *   `matchPushRoute` maps a request to a route, or to 404 / 405.
 * - A strict decoder per request and response body: no unknown key at any level, and a refusal
 *   reason never echoes a value (no token, ciphertext or endpoint; CR1).
 * - The one client (C22b-01..03, C22b-24): `pushRouteUrl` joins `senderUrl` and a route,
 *   `callPushSender` checks, sends and decodes one call, and `encodePushMessage` /
 *   `decodePushMessage` are a push's plaintext for the sender and the service worker.
 * - RFC 8291 (aes128gcm) encryption to a subscription's keys, and a VAPID (RFC 8292, ES256 JWT)
 *   header, ported from spike 3's `lib/push.mjs` (proven against FCM) to Web Crypto.
 *
 * Pure, no `node:` imports (`travel-app:P24`): the sender (CLI) and the device (C28) share it.
 */

// ---------- limits ----------

/** A sealed queue item's ciphertext, decoded, at most this many bytes (C22a-01). */
export const PUSH_CIPHERTEXT_MAX_BYTES = 4096;
/** At most this many queue items per subscription (C22a-01). */
export const PUSH_QUEUE_MAX_ITEMS = 1000;
/** One token creates at most this many subscriptions; past it a new one is 413 (SEC-5). */
export const PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN = 32;
/** A request body past this many bytes is 413 (C22a-02). */
export const PUSH_BODY_MAX_BYTES = 65536;
/** A push token: 32 random bytes in unpadded base64url is 43 characters (C22a-05). */
export const PUSH_TOKEN_MIN_LENGTH = 43;
/** The record size every push body declares (RFC 8188 `rs`; one record only). */
export const PUSH_RECORD_SIZE = 4096;
/** What a data-updated or digest push's plaintext is padded to by default (C22a-09). */
export const PUSH_PAD_DEFAULT = 256;

const TOKEN_MAX_LENGTH = 512;
const PAIRING_RE = /^[A-Za-z0-9_-]{1,64}$/;
const OCCURRENCE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PARAM_RE = /^[A-Za-z0-9_-]+$/;
const B64U_RE = /^[A-Za-z0-9_-]*$/;
const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const SHA_RE = /^[0-9a-f]{40}$/;
/** A SHA-256 in unpadded base64url: 43 characters. */
const SUB_RE = /^[A-Za-z0-9_-]{43}$/;

// ---------- routes ----------

export type PushCredentialKind = 'token' | 'operator';
export type PushRouteName =
  | 'subscribe'
  | 'queuePut'
  | 'queueDelete'
  | 'queueReplace'
  | 'notify'
  | 'tokens'
  | 'version'
  | 'testClock';
export interface PushRoute {
  name: PushRouteName;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Relative to the sender's URL; `:name` segments are parameters. */
  path: string;
  credential: PushCredentialKind;
  /** Mounted only with `--test-mode` (C22a-07). */
  testOnly: boolean;
}
export type PushRouteMatch =
  | { ok: true; name: PushRouteName; params: Record<string, string> }
  | { ok: false; status: 404 | 405 };

export const PUSH_SENDER_ROUTES: readonly PushRoute[] = Object.freeze([
  { name: 'subscribe', method: 'POST', path: 'v1/subscribe', credential: 'token', testOnly: false },
  {
    name: 'queuePut',
    method: 'PUT',
    path: 'v1/subscriptions/:sub/queue/:occurrenceId',
    credential: 'token',
    testOnly: false,
  },
  {
    name: 'queueDelete',
    method: 'DELETE',
    path: 'v1/subscriptions/:sub/queue/:occurrenceId',
    credential: 'token',
    testOnly: false,
  },
  {
    name: 'queueReplace',
    method: 'PUT',
    path: 'v1/subscriptions/:sub/queue',
    credential: 'token',
    testOnly: false,
  },
  { name: 'notify', method: 'POST', path: 'v1/notify', credential: 'operator', testOnly: false },
  { name: 'tokens', method: 'POST', path: 'v1/tokens', credential: 'operator', testOnly: false },
  { name: 'version', method: 'GET', path: 'v1/version', credential: 'operator', testOnly: false },
  {
    name: 'testClock',
    method: 'POST',
    path: 'v1/test/clock',
    credential: 'operator',
    testOnly: true,
  },
] as const satisfies readonly PushRoute[]);

/** The route's parameters when `path` fits `pattern`, else null. */
function fit(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split('/');
  const got = path.split('/');
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i] ?? '';
    const g = got[i] ?? '';
    if (w.startsWith(':')) {
      const name = w.slice(1);
      const okSegment = name === 'occurrenceId' ? isOccurrenceId(g) : PARAM_RE.test(g);
      if (!okSegment) return null;
      params[name] = g;
    } else if (w !== g) {
      return null;
    }
  }
  return params;
}

/**
 * The route for `method` and `path` (relative to the sender's URL, no leading slash): 404 when no
 * route has the path (test-only routes count only in test mode), 405 when one has it under
 * another method.
 */
export function matchPushRoute(
  method: string,
  path: string,
  opts: { testMode?: boolean } = {},
): PushRouteMatch {
  let pathKnown = false;
  for (const route of PUSH_SENDER_ROUTES) {
    if (route.testOnly && opts.testMode !== true) continue;
    const params = fit(route.path, path);
    if (params === null) continue;
    if (route.method === method.toUpperCase()) return { ok: true, name: route.name, params };
    pathKnown = true;
  }
  return { ok: false, status: pathKnown ? 405 : 404 };
}

// ---------- decoders ----------

export type PushDecoded<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; /** 413 for a cap, else the caller's 400. */ status?: 413 };

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export interface PushSubscribeRequest {
  subscription: PushSubscription;
  /** Absolute UTC instants at which the sender sends a content-free digest push (C22a-08). */
  digest: string[];
}
export interface PushQueueItemRequest {
  deliverAt: string;
  ciphertext: string;
}
export interface PushQueueReplaceItem extends PushQueueItemRequest {
  occurrenceId: string;
}
export interface PushQueueReplaceRequest {
  items: PushQueueReplaceItem[];
}
export interface PushTokenRequest {
  token: string;
  pairing?: string;
}
export type PushNotifyRequest = Record<string, never>;
export type PushClockRequest = { advanceMs: number } | { nowMs: number };
export interface PushSubscribeResponse {
  sub: string;
}
export interface PushNotifyResponse {
  sent: number;
  coalesced: boolean;
}
export interface PushVersionResponse {
  sha: string | null;
}

type Obj = Record<string, unknown>;
const refuse = <T>(reason: string): PushDecoded<T> => ({ ok: false, reason });
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Null when `v` is an object with every `required` key and nothing outside `allowed`. */
function shapeError(
  v: unknown,
  what: string,
  required: string[],
  optional: string[] = [],
): string | null {
  if (!isObj(v)) return `${what} is not an object`;
  const allowed = new Set([...required, ...optional]);
  for (const k of Object.keys(v)) {
    if (!allowed.has(k)) return `${what} has an unknown key`;
  }
  for (const k of required) {
    if (!(k in v)) return `${what} lacks "${k}"`;
  }
  return null;
}

/** Bytes an unpadded base64url string decodes to, or -1 when it isn't one. */
function b64uBytes(text: string): number {
  if (!B64U_RE.test(text) || text.length % 4 === 1) return -1;
  return Math.floor((text.length * 3) / 4);
}

/** An ISO-8601 UTC instant (`Z`, optional milliseconds) naming a real calendar time. */
export function isUtcInstant(v: unknown): v is string {
  if (typeof v !== 'string' || !UTC_RE.test(v)) return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === v.slice(0, 19);
}

/** An opaque occurrence id: `[A-Za-z0-9_-]{1,128}` (C22a-01). */
export function isOccurrenceId(v: unknown): v is string {
  return typeof v === 'string' && OCCURRENCE_ID_RE.test(v);
}

function itemError(v: Obj, what: string): string | null {
  if (!isUtcInstant(v['deliverAt'])) return `${what}: deliverAt is not an ISO-8601 UTC instant`;
  const ct = v['ciphertext'];
  const bytes = typeof ct === 'string' ? b64uBytes(ct) : -1;
  if (bytes <= 0) return `${what}: ciphertext is not non-empty unpadded base64url`;
  if (bytes > PUSH_CIPHERTEXT_MAX_BYTES) {
    return `${what}: ciphertext is over ${String(PUSH_CIPHERTEXT_MAX_BYTES)} bytes`;
  }
  return null;
}

export function decodeSubscribeRequest(v: unknown): PushDecoded<PushSubscribeRequest> {
  const top = shapeError(v, 'the subscribe body', ['subscription', 'digest']);
  if (top !== null) return refuse(top);
  const body = v as Obj;
  const sub = body['subscription'];
  // The browser's `PushSubscription.toJSON()` carries `expirationTime`; admitted, then dropped.
  const subErr = shapeError(sub, 'subscription', ['endpoint', 'keys'], ['expirationTime']);
  if (subErr !== null) return refuse(subErr);
  const { endpoint, keys, expirationTime } = sub as Obj;
  if (expirationTime !== undefined && expirationTime !== null && !Number.isFinite(expirationTime)) {
    return refuse('subscription.expirationTime is not null or a number');
  }
  if (typeof endpoint !== 'string' || !isHttpUrl(endpoint)) {
    return refuse('subscription.endpoint is not an http(s) URL');
  }
  const keysErr = shapeError(keys, 'subscription.keys', ['p256dh', 'auth']);
  if (keysErr !== null) return refuse(keysErr);
  const { p256dh, auth } = keys as Obj;
  if (typeof p256dh !== 'string' || !isUncompressedPoint(p256dh)) {
    return refuse('subscription.keys.p256dh is not a 65-byte uncompressed (0x04) base64url point');
  }
  if (typeof auth !== 'string' || b64uBytes(auth) !== 16) {
    return refuse('subscription.keys.auth is not a 16-byte base64url secret');
  }
  const digest = body['digest'];
  if (!Array.isArray(digest)) return refuse('digest is not an array');
  if (digest.length > PUSH_QUEUE_MAX_ITEMS) {
    return { ok: false, reason: 'digest has too many instants', status: 413 };
  }
  if (!digest.every(isUtcInstant)) return refuse('a digest instant is not ISO-8601 UTC');
  return {
    ok: true,
    value: { subscription: { endpoint, keys: { p256dh, auth } }, digest: [...digest] },
  };
}

/** 65 bytes of unpadded base64url whose first byte is 0x04 (the curve check is async). */
function isUncompressedPoint(text: string): boolean {
  return b64uBytes(text) === 65 && fromB64u(text, 'p256dh')[0] === 4;
}

function isHttpUrl(text: string): boolean {
  try {
    const u = new URL(text);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function decodeQueueItemRequest(v: unknown): PushDecoded<PushQueueItemRequest> {
  const err = shapeError(v, 'the queue item', ['deliverAt', 'ciphertext']);
  if (err !== null) return refuse(err);
  const o = v as Obj;
  const itemErr = itemError(o, 'the queue item');
  if (itemErr !== null) return refuse(itemErr);
  return {
    ok: true,
    value: { deliverAt: o['deliverAt'] as string, ciphertext: o['ciphertext'] as string },
  };
}

export function decodeQueueReplaceRequest(v: unknown): PushDecoded<PushQueueReplaceRequest> {
  const err = shapeError(v, 'the queue body', ['items']);
  if (err !== null) return refuse(err);
  const items = (v as Obj)['items'];
  if (!Array.isArray(items)) return refuse('items is not an array');
  if (items.length > PUSH_QUEUE_MAX_ITEMS) {
    return {
      ok: false,
      reason: `items is over ${String(PUSH_QUEUE_MAX_ITEMS)} entries`,
      status: 413,
    };
  }
  const seen = new Set<string>();
  const out: PushQueueReplaceItem[] = [];
  for (const [i, item] of items.entries()) {
    const what = `items[${String(i)}]`;
    const shape = shapeError(item, what, ['occurrenceId', 'deliverAt', 'ciphertext']);
    if (shape !== null) return refuse(shape);
    const o = item as Obj;
    const id = o['occurrenceId'];
    if (!isOccurrenceId(id)) return refuse(`${what}: occurrenceId is not [A-Za-z0-9_-]{1,128}`);
    if (seen.has(id)) return refuse(`${what}: occurrenceId repeats an earlier item's`);
    seen.add(id);
    const itemErr = itemError(o, what);
    if (itemErr !== null) return refuse(itemErr);
    out.push({
      occurrenceId: id,
      deliverAt: o['deliverAt'] as string,
      ciphertext: o['ciphertext'] as string,
    });
  }
  return { ok: true, value: { items: out } };
}

export function decodeTokenRequest(v: unknown): PushDecoded<PushTokenRequest> {
  const err = shapeError(v, 'the tokens body', ['token'], ['pairing']);
  if (err !== null) return refuse(err);
  const o = v as Obj;
  const token = o['token'];
  if (
    typeof token !== 'string' ||
    !B64U_RE.test(token) ||
    token.length < PUSH_TOKEN_MIN_LENGTH ||
    token.length > TOKEN_MAX_LENGTH
  ) {
    return refuse(
      `token is not base64url of ${String(PUSH_TOKEN_MIN_LENGTH)}-${String(TOKEN_MAX_LENGTH)} characters`,
    );
  }
  if (!('pairing' in o)) return { ok: true, value: { token } };
  const pairing = o['pairing'];
  if (typeof pairing !== 'string' || !PAIRING_RE.test(pairing)) {
    return refuse('pairing is not [A-Za-z0-9_-]{1,64}');
  }
  return { ok: true, value: { token, pairing } };
}

export function decodeNotifyRequest(v: unknown): PushDecoded<PushNotifyRequest> {
  const err = shapeError(v, 'the notify body', []);
  return err === null ? { ok: true, value: {} } : refuse(err);
}

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

export function decodeClockRequest(v: unknown): PushDecoded<PushClockRequest> {
  if (!isObj(v)) return refuse('the clock body is not an object');
  const keys = Object.keys(v);
  if (keys.length !== 1) return refuse('the clock body takes exactly one of advanceMs, nowMs');
  const [key = ''] = keys;
  if (key !== 'advanceMs' && key !== 'nowMs') return refuse('the clock body has an unknown key');
  const n = v[key];
  if (!isCount(n)) return refuse(`${key} is not a non-negative integer`);
  return { ok: true, value: key === 'advanceMs' ? { advanceMs: n } : { nowMs: n } };
}

export function decodeSubscribeResponse(v: unknown): PushDecoded<PushSubscribeResponse> {
  const err = shapeError(v, 'the subscribe response', ['sub']);
  if (err !== null) return refuse(err);
  const sub = (v as Obj)['sub'];
  if (typeof sub !== 'string' || !SUB_RE.test(sub)) return refuse('sub is not a base64url SHA-256');
  return { ok: true, value: { sub } };
}

export function decodeNotifyResponse(v: unknown): PushDecoded<PushNotifyResponse> {
  const err = shapeError(v, 'the notify response', ['sent', 'coalesced']);
  if (err !== null) return refuse(err);
  const { sent, coalesced } = v as Obj;
  if (!isCount(sent)) return refuse('sent is not a non-negative integer');
  if (typeof coalesced !== 'boolean') return refuse('coalesced is not a boolean');
  return { ok: true, value: { sent, coalesced } };
}

export function decodeVersionResponse(v: unknown): PushDecoded<PushVersionResponse> {
  const err = shapeError(v, 'the version response', ['sha']);
  if (err !== null) return refuse(err);
  const sha = (v as Obj)['sha'];
  if (sha !== null && (typeof sha !== 'string' || !SHA_RE.test(sha))) {
    return refuse('sha is not 40 lowercase hex characters or null');
  }
  return { ok: true, value: { sha } };
}

// ---------- push messages (C22b-03) ----------

/**
 * The kinds of push the sender itself encrypts and sends (data-updated, digest). A sealed queue
 * item's ciphertext is the device's own (C28): the sender stores and sends it unchanged.
 */
export const PUSH_KINDS = Object.freeze(['data-updated', 'digest'] as const);
export type PushKind = (typeof PUSH_KINDS)[number];

/**
 * The one `padTo` of every sealed and dummy ciphertext (C28 calls 3, 5): every queue item is one
 * size, whatever its title. A sealed message's title and body are trimmed so its encoding, plus
 * the delimiter byte, fits; the whole body (21 + 65 + 1024 + 16 bytes) stays far under the
 * 4096-byte cap.
 */
export const SEALED_PAD_TO = 1024;

/** A sealed queue item's plaintext (C28 call 5): one reminder, decrypted only on the device. */
export interface SealedPushMessage {
  kind: 'sealed';
  /** The `DueReminder.id`: the notification tag. Never sent in the clear. */
  id: string;
  title: string;
  body?: string;
  /** The reminder instant, a UTC ISO instant. */
  at: string;
  /** The IANA zone the device computed it in. */
  zone: string;
}

/** A push's plaintext, as the sender (or the device, for its queue) encrypts it. */
export type PushMessage =
  { kind: 'data-updated' } | { kind: 'digest' } | SealedPushMessage | { kind: 'dummy' };

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** The longest code-point prefix of `text` for which `fits(prefix)` holds (`fits('')` assumed). */
function longestPrefix(text: string, fits: (prefix: string) => boolean): string {
  const points = Array.from(text);
  if (fits(text)) return text;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(points.slice(0, mid).join(''))) lo = mid;
    else hi = mid - 1;
  }
  return points.slice(0, lo).join('');
}

function encodeSealed(m: SealedPushMessage): string {
  const text = (title: string, body: string | undefined): string =>
    JSON.stringify({
      kind: 'sealed',
      id: m.id,
      title,
      ...(body === undefined ? {} : { body }),
      at: m.at,
      zone: m.zone,
    });
  const fits = (t: string): boolean => utf8Length(t) <= SEALED_PAD_TO - 1;
  if (fits(text(m.title, m.body))) return text(m.title, m.body);
  // The title first, then what room is left for the body; an emptied body is dropped.
  const title = longestPrefix(m.title, (t) => fits(text(t, undefined)));
  const body = m.body === undefined ? '' : longestPrefix(m.body, (b) => fits(text(title, b)));
  return text(title, body === '' ? undefined : body);
}

/**
 * The exact bytes encrypted: `{"kind":"…"}`, or a sealed message's fields with its title (then
 * body) trimmed, at code-point boundaries, so the encoding is at most `SEALED_PAD_TO − 1` bytes.
 */
export function encodePushMessage(message: PushMessage): string {
  if (message.kind === 'sealed') return encodeSealed(message);
  return JSON.stringify({ kind: message.kind });
}

const SEALED_KEYS: ReadonlySet<string> = new Set(['kind', 'id', 'title', 'body', 'at', 'zone']);

function decodeSealed(v: Obj): SealedPushMessage | null {
  if (!Object.keys(v).every((k) => SEALED_KEYS.has(k))) return null;
  const { id, title, body, at, zone } = v;
  if (typeof id !== 'string' || id === '') return null;
  if (typeof title !== 'string') return null;
  if (body !== undefined && typeof body !== 'string') return null;
  if (!isUtcInstant(at)) return null;
  if (typeof zone !== 'string' || zone === '') return null;
  return { kind: 'sealed', id, title, ...(body === undefined ? {} : { body }), at, zone };
}

/**
 * A push's plaintext as a `PushMessage`, or null for anything else (strict: exactly a kind's
 * keys; a sealed message's `at` a UTC instant).
 */
export function decodePushMessage(text: string): PushMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  const kind = v['kind'];
  if (kind === 'sealed') return decodeSealed(v);
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== 'kind') return null;
  if (kind === 'data-updated') return { kind: 'data-updated' };
  if (kind === 'digest') return { kind: 'digest' };
  if (kind === 'dummy') return { kind: 'dummy' };
  return null;
}

// ---------- the client (C22b-01, C22b-02, C22b-24) ----------

/** The `fetch` the client is given (the CLI's `io.fetch`, the app's or the worker's global). */
export type PushFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What each route's reply decodes to; `null` for the routes answering 204. */
export interface PushRouteReply {
  subscribe: PushSubscribeResponse;
  queuePut: null;
  queueDelete: null;
  queueReplace: null;
  notify: PushNotifyResponse;
  tokens: null;
  version: PushVersionResponse;
  testClock: { nowMs: number };
}

export type PushCallFailureKind = 'unauthorized' | 'refused' | 'unreachable' | 'bad-reply';
/**
 * A call's outcome. `unauthorized`: 401. `refused`: any other 4xx/5xx (with its status), or the
 * request refused by the client before any call (no status: the route, a parameter, the
 * credential or the body failed its check, so nothing was sent). `unreachable`: the fetch threw
 * (no status). `bad-reply`: a success status whose body the route's response decoder refuses.
 * Never carries the credential, the body or the reply's text.
 */
export type PushCallResult<T = unknown> =
  { ok: true; value: T } | { ok: false; kind: PushCallFailureKind; status?: number };

export interface PushCallOptions<N extends PushRouteName = PushRouteName> {
  senderUrl: string;
  /** The push sender token or the operator credential, as the route's kind needs. */
  credential: string;
  route: N;
  /** `:sub` / `:occurrenceId` values; extra keys are ignored. */
  params?: Record<string, string>;
  /** The request body, checked with the route's request decoder; absent for GET / DELETE. */
  body?: unknown;
}

type AnyDecoder = (v: unknown) => PushDecoded<unknown>;

function decodeClockResponse(v: unknown): PushDecoded<{ nowMs: number }> {
  const err = shapeError(v, 'the clock response', ['nowMs']);
  if (err !== null) return refuse(err);
  const nowMs = (v as Obj)['nowMs'];
  if (!isCount(nowMs)) return refuse('nowMs is not a non-negative integer');
  return { ok: true, value: { nowMs } };
}

/** Per route: its request decoder (none: it takes no body) and response decoder (none: 204). */
const CODECS: Readonly<Record<PushRouteName, { request?: AnyDecoder; response?: AnyDecoder }>> =
  Object.freeze({
    subscribe: { request: decodeSubscribeRequest, response: decodeSubscribeResponse },
    queuePut: { request: decodeQueueItemRequest },
    queueDelete: {},
    queueReplace: { request: decodeQueueReplaceRequest },
    notify: { request: decodeNotifyRequest, response: decodeNotifyResponse },
    tokens: { request: decodeTokenRequest },
    version: { response: decodeVersionResponse },
    testClock: { request: decodeClockRequest, response: decodeClockResponse },
  });

const routeNamed = (name: string): PushRoute | undefined =>
  PUSH_SENDER_ROUTES.find((r) => r.name === name);

/**
 * The URL of route `name` under `senderUrl`: the route's path, its `:sub` / `:occurrenceId`
 * filled, resolved against `senderUrl` with a trailing `/` added when it has none (C22b-02; the
 * sender strips no base path, so a `senderUrl` with a path needs a proxy that strips it). Throws,
 * without echoing a value, on a `senderUrl` that is not http(s), an unknown route, or a missing or
 * ill-formed parameter (never percent-encoded into another path).
 */
export function pushRouteUrl(
  senderUrl: string,
  name: string,
  params: Record<string, string> = {},
): string {
  const route = routeNamed(name);
  if (route === undefined) throw new Error('push sender: no such route');
  let base: URL;
  try {
    base = new URL(senderUrl);
  } catch {
    throw new Error('push sender: the sender URL is not a URL');
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw new Error('push sender: the sender URL is not http(s)');
  }
  base.search = '';
  base.hash = '';
  const href = base.href.endsWith('/') ? base.href : `${base.href}/`;
  const path = route.path
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return segment;
      const key = segment.slice(1);
      const value = params[key];
      const ok =
        value !== undefined &&
        (key === 'occurrenceId' ? isOccurrenceId(value) : PARAM_RE.test(value));
      if (!ok) throw new Error(`push sender: the ${key} parameter is missing or ill-formed`);
      return value;
    })
    .join('/');
  return new URL(path, href).href;
}

/** Visible ASCII only: what a `Bearer` header can carry. */
const CREDENTIAL_RE = /^[\x21-\x7e]+$/;

/**
 * Calls one route of the push sender (C22b-01): the request body checked with the route's request
 * decoder before anything is sent, `Authorization: Bearer <credential>`, a JSON body, and the
 * reply decoded with the route's response decoder (`value: null` for a 204 route). Never rejects;
 * see `PushCallResult` for the failure kinds. The one client the CLI and the app share.
 */
export async function callPushSender<N extends PushRouteName>(
  fetch: PushFetch,
  opts: PushCallOptions<N>,
): Promise<PushCallResult<PushRouteReply[N]>> {
  // Refused before any call (C22b-24): no status, nothing sent.
  const notSent: PushCallResult<never> = { ok: false, kind: 'refused' };
  const route = routeNamed(opts.route);
  if (route === undefined) return notSent;
  const codec = CODECS[route.name];
  let url: string;
  try {
    url = pushRouteUrl(opts.senderUrl, route.name, opts.params);
  } catch {
    return notSent;
  }
  if (typeof opts.credential !== 'string' || !CREDENTIAL_RE.test(opts.credential)) return notSent;
  let payload: string | undefined;
  if (codec.request === undefined) {
    if (opts.body !== undefined) return notSent;
  } else {
    const checked = codec.request(opts.body);
    if (!checked.ok) return notSent;
    payload = JSON.stringify(checked.value);
  }
  const headers: Record<string, string> = { authorization: `Bearer ${opts.credential}` };
  if (payload !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(url, {
      method: route.method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      // A redirect would carry the credential elsewhere; the sender never redirects.
      redirect: 'error',
    });
  } catch {
    return { ok: false, kind: 'unreachable' };
  }
  const status = res.status;
  if (status === 401) return { ok: false, kind: 'unauthorized', status };
  if (status < 200 || status > 299) return { ok: false, kind: 'refused', status };
  if (codec.response === undefined) return { ok: true, value: null as PushRouteReply[N] };
  let doc: unknown;
  try {
    doc = JSON.parse(await res.text());
  } catch {
    return { ok: false, kind: 'bad-reply', status };
  }
  const decoded = codec.response(doc);
  if (!decoded.ok) return { ok: false, kind: 'bad-reply', status };
  return { ok: true, value: decoded.value as PushRouteReply[N] };
}

// ---------- Web Crypto helpers ----------

function subtle(): SubtleCrypto {
  const s = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (s === undefined) throw new Error('push crypto: Web Crypto (crypto.subtle) is unavailable');
  return s;
}

const utf8 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(new TextEncoder().encode(text));

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A base64url string's bytes; throws, never echoing the value, when it isn't base64url. */
function fromB64u(text: string, what: string): Uint8Array<ArrayBuffer> {
  if (b64uBytes(text) < 0) throw new Error(`push crypto: ${what} is not unpadded base64url`);
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function toB64u(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const k = await subtle().importKey(
    'raw',
    Uint8Array.from(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await subtle().sign('HMAC', k, Uint8Array.from(data)));
}

/** `pushSubscriptionId(endpoint)`: the subscription's id, base64url SHA-256 of its endpoint. */
export async function pushSubscriptionId(endpoint: string): Promise<string> {
  return toB64u(new Uint8Array(await subtle().digest('SHA-256', utf8(endpoint))));
}

/**
 * Whether `p256dh` is an uncompressed point on P-256 that Web Crypto imports, as
 * `encryptPushMessage` needs. `decodeSubscribeRequest` checks only the length and the 0x04
 * prefix; the sender awaits this before it stores a subscription (COR-1).
 */
export async function isPushPublicKey(p256dh: string): Promise<boolean> {
  if (!isUncompressedPoint(p256dh)) return false;
  try {
    await subtle().importKey(
      'raw',
      fromB64u(p256dh, 'p256dh'),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    return true;
  } catch {
    return false;
  }
}

// ---------- RFC 8291 ----------

/**
 * Encrypts `plaintext` to a subscription's keys (RFC 8291, aes128gcm per RFC 8188): salt (16),
 * `rs` (4, big-endian), key id length (1), the sender's ephemeral public key (65), one record.
 * The record is the plaintext, the last-record delimiter 0x02, then zeros up to `padTo` bytes,
 * so short messages of one kind share one size (C22a-09).
 */
export async function encryptPushMessage(
  keys: { p256dh: string; auth: string },
  plaintext: string | Uint8Array,
  opts: { padTo?: number } = {},
): Promise<Uint8Array> {
  const uaPub = fromB64u(keys.p256dh, 'p256dh');
  const auth = fromB64u(keys.auth, 'auth');
  if (uaPub.length !== 65 || uaPub[0] !== 4) {
    throw new Error('push crypto: p256dh is not an uncompressed P-256 point');
  }
  if (auth.length !== 16) throw new Error('push crypto: auth is not 16 bytes');
  const s = subtle();
  const uaKey = await s.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const as = await s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await s.exportKey('raw', as.publicKey));
  const shared = new Uint8Array(
    await s.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256),
  );
  const authKey = await hmac(auth, shared);
  const keyInput = await hmac(
    authKey,
    concat(utf8('WebPush: info\0'), uaPub, asPub, Uint8Array.of(1)),
  );
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, keyInput);
  const cek = (await hmac(prk, utf8('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16);
  const nonce = (await hmac(prk, utf8('Content-Encoding: nonce\0\x01'))).slice(0, 12);

  const pt = typeof plaintext === 'string' ? utf8(plaintext) : Uint8Array.from(plaintext);
  const padTo = opts.padTo ?? PUSH_PAD_DEFAULT;
  const record = new Uint8Array(Math.max(padTo, pt.length + 1));
  record.set(pt, 0);
  record[pt.length] = 2;
  // The whole body (header 21, key 65, record, tag 16) must pass the queue's own cap (COR-2).
  if (21 + 65 + record.length + 16 > PUSH_CIPHERTEXT_MAX_BYTES) {
    throw new Error('push crypto: the message does not fit one push body');
  }
  const aes = await s.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const sealed = new Uint8Array(
    await s.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, record),
  );
  const head = new Uint8Array(21);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, PUSH_RECORD_SIZE, false);
  head[20] = asPub.length;
  return concat(head, asPub, sealed);
}

// ---------- VAPID ----------

/** PKCS#8 for a P-256 private scalar alone (RFC 5915 ECPrivateKey without the public key). */
function pkcs8FromScalar(d: Uint8Array): Uint8Array<ArrayBuffer> {
  const prefix = Uint8Array.of(
    0x30,
    0x41,
    0x02,
    0x01,
    0x00,
    0x30,
    0x13,
    0x06,
    0x07,
    0x2a,
    0x86,
    0x48,
    0xce,
    0x3d,
    0x02,
    0x01,
    0x06,
    0x08,
    0x2a,
    0x86,
    0x48,
    0xce,
    0x3d,
    0x03,
    0x01,
    0x07,
    0x04,
    0x27,
    0x30,
    0x25,
    0x02,
    0x01,
    0x01,
    0x04,
    0x20,
  );
  return concat(prefix, d);
}

/** The VAPID private key (base64url raw `d`) as an extractable ES256 signing key. */
async function vapidKey(privateKey: string): Promise<CryptoKey> {
  const d = fromB64u(privateKey, 'the VAPID private key');
  if (d.length !== 32) throw new Error('push crypto: the VAPID private key is not 32 bytes');
  return subtle().importKey(
    'pkcs8',
    pkcs8FromScalar(d),
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign'],
  );
}

async function publicPoint(key: CryptoKey): Promise<string> {
  const jwk = await subtle().exportKey('jwk', key);
  if (jwk.x === undefined || jwk.y === undefined) {
    throw new Error('push crypto: the VAPID key has no public point');
  }
  return toB64u(concat(Uint8Array.of(4), fromB64u(jwk.x, 'x'), fromB64u(jwk.y, 'y')));
}

/** `vapidPublicKey(d)`: the uncompressed P-256 public point (base64url) for a private `d`. */
export async function vapidPublicKey(privateKey: string): Promise<string> {
  return publicPoint(await vapidKey(privateKey));
}

/** The VAPID JWT's lifetime: 12 hours, RFC 8292's ceiling would be 24. */
const VAPID_TTL_S = 12 * 3600;

/**
 * The `Authorization` header for a send to `endpoint`: `vapid t=<ES256 JWT>, k=<public key>`,
 * the JWT's `aud` the endpoint's origin, `exp` 12 hours past `nowMs`, `sub` the subject
 * (`mailto:` or `https:`).
 */
export async function vapidAuthorization(opts: {
  endpoint: string;
  privateKey: string;
  subject: string;
  nowMs: number;
}): Promise<string> {
  if (!/^(mailto:|https:)/.test(opts.subject)) {
    throw new Error('push crypto: the VAPID subject is not a mailto: or https: URL');
  }
  const key = await vapidKey(opts.privateKey);
  const part = (o: object): string => toB64u(utf8(JSON.stringify(o)));
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(opts.endpoint).origin,
    exp: Math.floor(opts.nowMs / 1000) + VAPID_TTL_S,
    sub: opts.subject,
  })}`;
  const sig = new Uint8Array(
    await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(data)),
  );
  return `vapid t=${data}.${toB64u(sig)}, k=${await publicPoint(key)}`;
}
