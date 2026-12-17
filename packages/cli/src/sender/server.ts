/**
 * `trip reminders serve`'s server: the push sender (plan v0.2 C22a; DESIGN-v25 §14.1;
 * design:D112, design:D207; residue R7-08, R7P-03, C22a-01..11).
 *
 * `startSender(opts) → {url, close()}` serves the routes `@trip/core`'s `PUSH_SENDER_ROUTES`
 * defines, over `node:http`, with core's decoders judging every body. One delivery loop sends
 * due sealed items and digest instants and the coalesced data-updated push; it wakes through the
 * injected clock, so `--test-mode` only swaps the clock for a manual one (and admits loopback
 * `http:` endpoints, and mounts `POST v1/test/clock`). Sends go through the injected `fetch`.
 *
 * Every state change and every loop run is serialised, then `store.json` is saved and the clock
 * re-armed for the earliest due instant. No log line or message carries a token, the operator
 * credential, the VAPID key, a full endpoint URL or ciphertext (CR1): the log names the `sub`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import {
  PUSH_BODY_MAX_BYTES,
  PUSH_QUEUE_MAX_ITEMS,
  PUSH_SENDER_ROUTES,
  PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN,
  decodeClockRequest,
  decodeNotifyRequest,
  decodeQueueItemRequest,
  decodeQueueReplaceRequest,
  decodeSubscribeRequest,
  decodeTokenRequest,
  encodePushMessage,
  encryptPushMessage,
  isPushPublicKey,
  matchPushRoute,
  pushSubscriptionId,
  vapidAuthorization,
  vapidPublicKey,
} from '@trip/core';
import type { PushDecoded, PushRouteName } from '@trip/core';
import { manualClock, realClock } from './clock.js';
import type { ManualClock, SenderClock } from './clock.js';
import { appSha } from './sha.js';
import { appendLog, openStateDir, saveStore } from './store.js';
import type { LogLine, QueueItem, Retry, Store, SubscriptionRecord } from './store.js';

/** The environment variables the sender reads its secrets from (C22a-03). */
export const SENDER_ENV = {
  vapidPrivateKey: 'TRIP_VAPID_PRIVATE_KEY',
  vapidSubject: 'TRIP_VAPID_SUBJECT',
  operatorSha256: 'TRIP_SENDER_OPERATOR_SHA256',
} as const;

export type SenderFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface SenderOptions {
  stateDir: string;
  port: number;
  /** Default `127.0.0.1`. */
  host?: string;
  /** The app origins CORS admits (`--origin`). */
  origins?: string[];
  /** The data-updated coalescing window, minutes (default 15). */
  coalesceMinutes?: number;
  testMode?: boolean;
  /** Where the secrets are read from (the process's environment for the command). */
  env: Record<string, string | undefined>;
  /** Sends to push services go through this (default the global `fetch`). */
  fetch?: SenderFetch;
  /** Default: the real clock, or with `testMode` a manual one starting at the real time. */
  clock?: SenderClock;
  /** Default: the build's sha (`sha.ts`). Read once, at start (C22a-10). */
  appSha?: () => string | null;
}

export interface RunningSender {
  /** `http://<host>:<port>/`. */
  url: string;
  close: () => Promise<void>;
}

/** The sender can't start: a missing or malformed secret, or an unreadable state dir. */
export class SenderConfigError extends Error {}

const TTL_SEALED = 3600;
const TTL_DIGEST = 3600;
const TTL_DATA_UPDATED = 600;
const RETRY_WINDOW_MS = 24 * 3600_000;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 3600_000;
const SEND_TIMEOUT_MS = 30_000;
/** A body this far past the cap is cut off rather than drained. */
const DRAIN_LIMIT = PUSH_BODY_MAX_BYTES * 16;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** IPv4 ranges no push service lives in: [first octet, second-octet floor, ceiling]. */
const INTERNAL_V4: readonly (readonly [number, number, number])[] = [
  [0, 0, 255], // "this network", 0.0.0.0 among it
  [10, 0, 255], // RFC 1918
  [127, 0, 255], // loopback
  [169, 254, 254], // link-local
  [172, 16, 31], // RFC 1918
  [192, 168, 168], // RFC 1918
];
const CORS_METHODS = 'GET, POST, PUT, DELETE, OPTIONS';
const CORS_HEADERS = 'authorization, content-type';
/** Only parses a request's path; never contacted. */
const PATH_BASE = 'http://localhost';

const sha256hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Constant-time equality of two hex digests. */
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

interface Secrets {
  vapidPrivateKey: string;
  vapidSubject: string;
  operatorHash: string;
}

/** The secrets from `env`, or a refusal naming the variable and never its value. */
async function readSecrets(env: Record<string, string | undefined>): Promise<Secrets> {
  const get = (name: string): string => {
    const value = env[name];
    if (value === undefined || value === '') {
      throw new SenderConfigError(`${name} is not set in the push sender's environment`);
    }
    return value;
  };
  const vapidPrivateKey = get(SENDER_ENV.vapidPrivateKey);
  const vapidSubject = get(SENDER_ENV.vapidSubject);
  const operatorHash = get(SENDER_ENV.operatorSha256).toLowerCase();
  try {
    await vapidPublicKey(vapidPrivateKey);
  } catch {
    throw new SenderConfigError(
      `${SENDER_ENV.vapidPrivateKey} is not a base64url P-256 private key (32 bytes)`,
    );
  }
  if (!/^(mailto:|https:)/.test(vapidSubject)) {
    throw new SenderConfigError(`${SENDER_ENV.vapidSubject} is not a mailto: or https: URL`);
  }
  if (!/^[0-9a-f]{64}$/.test(operatorHash)) {
    throw new SenderConfigError(`${SENDER_ENV.operatorSha256} is not a hex SHA-256`);
  }
  return { vapidPrivateKey, vapidSubject, operatorHash };
}

/** The base64url ciphertext's bytes. */
const fromB64u = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'base64url'));

/** When a pending item or digest instant is next due, epoch ms. */
const dueMs = (instant: string, retry: Retry): number => retry.nextAttemptMs ?? Date.parse(instant);

/** The wait before attempt `attempts + 1`: one minute, doubling, at most an hour. */
const backoffMs = (attempts: number): number =>
  Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);

type Outcome = 'sent' | 'gone' | 'retry' | 'dropped';

/** What a push service's answer means for the item (C22a-08). */
function outcomeOf(status: number | 'network-error'): Outcome {
  if (status === 'network-error' || status === 429 || status >= 500) return 'retry';
  if (status === 404 || status === 410) return 'gone';
  if (status >= 200 && status < 300) return 'sent';
  return 'dropped';
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const json = (status: number, body: unknown): Reply => ({ status, body });
const refused = (decoded: { reason: string; status?: 413 }): Reply =>
  json(decoded.status ?? 400, { error: decoded.reason });
const isReply = (v: unknown): v is Reply =>
  typeof v === 'object' && v !== null && 'status' in v && typeof v.status === 'number';
const decoded = <T>(d: PushDecoded<T>): T | Reply => (d.ok ? d.value : refused(d));

function internalV4(host: string): boolean {
  const [a = -1, b = -1] = host.split('.').map(Number);
  return INTERNAL_V4.some(([first, lo, hi]) => a === first && b >= lo && b <= hi);
}

/** The 16 bytes of an IPv6 literal (no brackets), `::` expanded and a dotted tail folded in. */
function v6Bytes(host: string): number[] {
  let text = host;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (dotted !== undefined) {
    const [a = 0, b = 0, c = 0, d = 0] = dotted.split('.').map(Number);
    text = `${text.slice(0, -dotted.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const groups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((g) => parseInt(g, 16));
  const h = groups(head);
  const t = tail === undefined ? [] : groups(tail);
  const all = [...h, ...Array<number>(8 - h.length - t.length).fill(0), ...t];
  return all.flatMap((g) => [g >> 8, g & 0xff]);
}

/**
 * Whether `hostname` (as `URL` gives it) is a literal internal address or `localhost`: loopback,
 * RFC 1918, fc00::/7, link-local (169.254/16, fe80::/10), unspecified, or an IPv4-mapped one of
 * those (SEC-4). Names are not resolved: a public name pointing inward is not caught here.
 */
function internalHost(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return internalV4(host);
  if (isIP(host) !== 6) return false;
  const b = v6Bytes(host);
  const [b0 = 0, b1 = 0] = b;
  if (b.slice(0, 15).every((x) => x === 0) && (b[15] === 0 || b[15] === 1)) return true;
  if ((b0 & 0xfe) === 0xfc) return true;
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return true;
  const mapped = b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff;
  return mapped && internalV4(b.slice(12).join('.'));
}

/**
 * Whether the endpoint's scheme and host are admitted: `https:` to a host that is not a literal
 * internal address (SEC-4), or loopback `http:` in test mode (C22a-07).
 */
function endpointAdmitted(endpoint: string, testMode: boolean): boolean {
  const url = new URL(endpoint);
  if (url.protocol === 'https:') return testMode || !internalHost(url.hostname);
  return testMode && url.protocol === 'http:' && LOOPBACK.has(url.hostname);
}

/** Requests whose body was cut off unread: answered, then their connection closed (COR-5). */
const cutOff = new WeakSet<IncomingMessage>();

/**
 * Reads the whole body; `tooBig` when it passed the cap (the rest is drained, then dropped). Past
 * `DRAIN_LIMIT` it settles at once as too big and stops reading (`cutOff`): the caller answers 413
 * and closes the connection (COR-5).
 */
function readBody(req: IncomingMessage): Promise<{ text: string; tooBig: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size <= PUSH_BODY_MAX_BYTES) chunks.push(chunk);
      else if (size > DRAIN_LIMIT) {
        req.off('data', onData);
        req.pause();
        cutOff.add(req);
        resolve({ text: '', tooBig: true });
      }
    };
    req.on('data', onData);
    req.on('end', () => {
      resolve({
        text: Buffer.concat(chunks).toString('utf8'),
        tooBig: size > PUSH_BODY_MAX_BYTES,
      });
    });
    req.on('error', reject);
  });
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** `http://<host>:<port>/`, the host bracketed when it is IPv6. */
function senderUrl(host: string, port: number): string {
  const url = new URL(PATH_BASE);
  url.hostname = host.includes(':') ? `[${host}]` : host;
  url.port = String(port);
  return url.href;
}

export async function startSender(opts: SenderOptions): Promise<RunningSender> {
  const secrets = await readSecrets(opts.env);
  const testMode = opts.testMode === true;
  const host = opts.host ?? '127.0.0.1';
  const origins = new Set(opts.origins ?? []);
  const windowMs = (opts.coalesceMinutes ?? 15) * 60_000;
  const send: SenderFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const sha = (opts.appSha ?? appSha)();
  const clock: SenderClock = opts.clock ?? (testMode ? manualClock() : realClock());
  const manual: ManualClock | undefined = 'set' in clock ? (clock as ManualClock) : undefined;
  if (testMode && manual === undefined) {
    throw new SenderConfigError('test mode needs a settable clock');
  }
  const stateDir = opts.stateDir;
  let store: Store;
  try {
    store = openStateDir(stateDir);
  } catch (err) {
    throw new SenderConfigError((err as Error).message);
  }

  // ---------- serialisation ----------

  let chain: Promise<unknown> = Promise.resolve();
  let closed = false;
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(fn);
    chain = next.catch(() => undefined);
    return next;
  }

  // ---------- sending ----------

  const log = (line: Omit<LogLine, 'at'>): void => {
    appendLog(stateDir, { at: new Date(clock.now()).toISOString(), ...line });
  };

  async function push(
    rec: SubscriptionRecord,
    body: Uint8Array,
    ttl: number,
  ): Promise<number | 'network-error'> {
    try {
      // VAPID's `exp` is checked by the real push service against real time, so it comes from
      // `Date.now()`, not the (possibly advanced) sender clock.
      const authorization = await vapidAuthorization({
        endpoint: rec.endpoint,
        privateKey: secrets.vapidPrivateKey,
        subject: secrets.vapidSubject,
        nowMs: Date.now(),
      });
      const res = await send(rec.endpoint, {
        method: 'POST',
        headers: {
          TTL: String(ttl),
          Urgency: 'high',
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          Authorization: authorization,
        },
        body: Uint8Array.from(body),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        // A 3xx is the push service's answer, logged and never followed (SEC-1).
        redirect: 'manual',
      });
      await res.arrayBuffer().catch(() => undefined);
      return res.status;
    } catch {
      return 'network-error';
    }
  }

  /**
   * The encrypted `{kind}` push for `rec`, or undefined when its keys can't be encrypted to: that
   * is logged as `encrypt-error` and only this push is skipped (COR-1).
   */
  async function message(
    kind: 'data-updated' | 'digest',
    sub: string,
    rec: SubscriptionRecord,
  ): Promise<Uint8Array | undefined> {
    try {
      return await encryptPushMessage(rec.keys, encodePushMessage({ kind }));
    } catch {
      log({ kind, sub, status: 'encrypt-error' });
      return undefined;
    }
  }

  /** The data-updated push to every subscription; how many push services accepted it. */
  async function sendDataUpdated(): Promise<number> {
    let accepted = 0;
    for (const [sub, rec] of [...store.subs]) {
      const body = await message('data-updated', sub, rec);
      if (body === undefined) continue;
      const status = await push(rec, body, TTL_DATA_UPDATED);
      log({ kind: 'data-updated', sub, status });
      const outcome = outcomeOf(status);
      if (outcome === 'sent') accepted += 1;
      if (outcome === 'gone' && store.subs.get(sub) === rec) store.subs.delete(sub);
    }
    return accepted;
  }

  /**
   * After a send: a gone subscription is deleted; a retryable failure is rescheduled with
   * backoff unless that passes 24 h after the item's time; anything else removes the item.
   */
  function settle(
    sub: string,
    rec: SubscriptionRecord,
    outcome: Outcome,
    retry: Retry,
    instant: string,
    remove: () => void,
  ): void {
    if (outcome === 'gone') {
      if (store.subs.get(sub) === rec) store.subs.delete(sub);
      return;
    }
    if (outcome === 'retry') {
      retry.attempts += 1;
      const next = clock.now() + backoffMs(retry.attempts);
      if (next <= Date.parse(instant) + RETRY_WINDOW_MS) {
        retry.nextAttemptMs = next;
        return;
      }
    }
    remove();
  }

  /** Sends everything due now; the caller saves and re-arms. */
  async function runDue(): Promise<void> {
    const now = clock.now();
    const n = store.notify;
    if (n.trailing && n.windowStartMs !== null && now >= n.windowStartMs + windowMs) {
      n.windowStartMs = now;
      n.trailing = false;
      await sendDataUpdated();
    }
    for (const [sub, rec] of [...store.subs]) {
      for (const [occurrenceId, item] of [...rec.queue]) {
        if (store.subs.get(sub) !== rec) break;
        if (dueMs(item.deliverAt, item) > now) continue;
        const status = await push(rec, fromB64u(item.ciphertext), TTL_SEALED);
        log({ kind: 'sealed', sub, occurrenceId, status });
        settle(sub, rec, outcomeOf(status), item, item.deliverAt, () => {
          if (rec.queue.get(occurrenceId) === item) rec.queue.delete(occurrenceId);
        });
      }
      for (const entry of [...rec.digest]) {
        if (store.subs.get(sub) !== rec) break;
        if (dueMs(entry.at, entry) > now) continue;
        const drop = (): void => {
          rec.digest = rec.digest.filter((d) => d !== entry);
        };
        const body = await message('digest', sub, rec);
        if (body === undefined) {
          drop();
          continue;
        }
        const status = await push(rec, body, TTL_DIGEST);
        log({ kind: 'digest', sub, status });
        settle(sub, rec, outcomeOf(status), entry, entry.at, drop);
      }
    }
  }

  /** The earliest instant anything is due, or undefined. */
  function nextDue(): number | undefined {
    let next = Infinity;
    const n = store.notify;
    if (n.trailing && n.windowStartMs !== null) next = n.windowStartMs + windowMs;
    for (const rec of store.subs.values()) {
      for (const item of rec.queue.values()) next = Math.min(next, dueMs(item.deliverAt, item));
      for (const entry of rec.digest) next = Math.min(next, dueMs(entry.at, entry));
    }
    return Number.isFinite(next) ? next : undefined;
  }

  /** Saves the store and arms the clock for the earliest due instant. */
  function commit(): void {
    saveStore(stateDir, store);
    if (closed) return;
    const next = nextDue();
    if (next === undefined) clock.stop();
    else clock.wakeAt(next, wake);
  }

  function wake(): void {
    void serial(async () => {
      if (closed) return;
      await runDue();
      commit();
    });
  }

  /** Test mode: moves the clock to `target`, stepping through each due instant on the way. */
  async function advanceTo(clockToSet: ManualClock, target: number): Promise<void> {
    for (let guard = 0; guard < 100_000; guard++) {
      const next = nextDue();
      if (next === undefined || next > target) break;
      clockToSet.set(Math.max(clock.now(), next));
      await runDue();
    }
    clockToSet.set(target);
    await runDue();
  }

  // ---------- routes ----------

  /** The token's hash when `bearer` is a live push sender token. */
  function tokenHashOf(bearer: string): string | undefined {
    const hash = sha256hex(bearer);
    let found: string | undefined;
    for (const live of store.tokens.values()) if (sameHash(live, hash)) found = live;
    return found;
  }

  /** The subscription when `tokenHash` created it; else undefined (a 404, C22a-01). */
  function ownSub(sub: string | undefined, tokenHash: string): SubscriptionRecord | undefined {
    const rec = sub === undefined ? undefined : store.subs.get(sub);
    return rec !== undefined && sameHash(rec.tokenHash, tokenHash) ? rec : undefined;
  }

  const noSub: Reply = json(404, { error: 'no such subscription' });

  async function route(
    name: PushRouteName,
    params: Record<string, string>,
    body: unknown,
    tokenHash: string,
  ): Promise<Reply> {
    switch (name) {
      case 'subscribe': {
        const req = decoded(decodeSubscribeRequest(body));
        if (isReply(req)) return req;
        const { endpoint, keys } = req.subscription;
        if (!endpointAdmitted(endpoint, testMode)) {
          return json(400, { error: 'subscription.endpoint must be an https: URL' });
        }
        if (!(await isPushPublicKey(keys.p256dh))) {
          return json(400, { error: 'subscription.keys.p256dh is not a point on P-256' });
        }
        const sub = await pushSubscriptionId(endpoint);
        const existing = store.subs.get(sub);
        // Another token's subscription is not this token's to replace (SEC-3; C22a-01).
        if (existing !== undefined && !sameHash(existing.tokenHash, tokenHash)) return noSub;
        const old = existing;
        if (old === undefined) {
          let mine = 0;
          for (const rec of store.subs.values()) if (sameHash(rec.tokenHash, tokenHash)) mine += 1;
          if (mine >= PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN) {
            return json(413, {
              error: `a token holds at most ${String(PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN)} subscriptions`,
            });
          }
        }
        store.subs.set(sub, {
          tokenHash,
          endpoint,
          keys,
          digest: req.digest.map((at) => ({ at, attempts: 0 })),
          queue: old?.queue ?? new Map<string, QueueItem>(),
        });
        return json(200, { sub });
      }
      case 'queuePut': {
        const rec = ownSub(params['sub'], tokenHash);
        if (rec === undefined) return noSub;
        const req = decoded(decodeQueueItemRequest(body));
        if (isReply(req)) return req;
        const id = params['occurrenceId'] ?? '';
        if (!rec.queue.has(id) && rec.queue.size >= PUSH_QUEUE_MAX_ITEMS) {
          return json(413, { error: `the queue holds ${String(PUSH_QUEUE_MAX_ITEMS)} items` });
        }
        rec.queue.set(id, { deliverAt: req.deliverAt, ciphertext: req.ciphertext, attempts: 0 });
        return { status: 204 };
      }
      case 'queueDelete': {
        const rec = ownSub(params['sub'], tokenHash);
        if (rec === undefined) return noSub;
        rec.queue.delete(params['occurrenceId'] ?? '');
        return { status: 204 };
      }
      case 'queueReplace': {
        const rec = ownSub(params['sub'], tokenHash);
        if (rec === undefined) return noSub;
        const req = decoded(decodeQueueReplaceRequest(body));
        if (isReply(req)) return req;
        rec.queue = new Map(
          req.items.map(({ occurrenceId, deliverAt, ciphertext }): [string, QueueItem] => [
            occurrenceId,
            { deliverAt, ciphertext, attempts: 0 },
          ]),
        );
        return { status: 204 };
      }
      case 'notify': {
        const req = decoded(decodeNotifyRequest(body));
        if (isReply(req)) return req;
        const now = clock.now();
        const n = store.notify;
        if (n.windowStartMs === null || now >= n.windowStartMs + windowMs) {
          n.windowStartMs = now;
          n.trailing = false;
          return json(200, { sent: await sendDataUpdated(), coalesced: false });
        }
        n.trailing = true;
        return json(200, { sent: 0, coalesced: true });
      }
      case 'tokens': {
        const req = decoded(decodeTokenRequest(body));
        if (isReply(req)) return req;
        const slot = req.pairing ?? 'default';
        const hash = sha256hex(req.token);
        const old = store.tokens.get(slot);
        if (old !== undefined && !sameHash(old, hash)) {
          for (const [sub, rec] of [...store.subs]) {
            if (sameHash(rec.tokenHash, old)) store.subs.delete(sub);
          }
        }
        store.tokens.set(slot, hash);
        return { status: 204 };
      }
      case 'version':
        return json(200, { sha });
      case 'testClock': {
        if (manual === undefined) return json(404, { error: 'not found' });
        const req = decoded(decodeClockRequest(body));
        if (isReply(req)) return req;
        const target = 'advanceMs' in req ? clock.now() + req.advanceMs : req.nowMs;
        await advanceTo(manual, target);
        return json(200, { nowMs: clock.now() });
      }
    }
  }

  const unauthorized: Reply = {
    status: 401,
    headers: { 'WWW-Authenticate': 'Bearer' },
    body: { error: 'unauthorized' },
  };

  async function handle(req: IncomingMessage): Promise<Reply> {
    const method = (req.method ?? 'GET').toUpperCase();
    const path = new URL(req.url ?? '/', PATH_BASE).pathname.replace(/^\/+/, '');
    const { text, tooBig } = await readBody(req);
    const match = matchPushRoute(method, path, { testMode });
    if (!match.ok) {
      return json(match.status, { error: match.status === 404 ? 'not found' : 'wrong method' });
    }
    const kind = PUSH_SENDER_ROUTES.find((r) => r.name === match.name)?.credential;
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (bearer === undefined) return unauthorized;
    return serial(async () => {
      let tokenHash = '';
      if (kind === 'operator') {
        if (!sameHash(sha256hex(bearer), secrets.operatorHash)) return unauthorized;
      } else {
        const found = tokenHashOf(bearer);
        if (found === undefined) return unauthorized;
        tokenHash = found;
      }
      if (tooBig) {
        return json(413, { error: `the body is over ${String(PUSH_BODY_MAX_BYTES)} bytes` });
      }
      let body: unknown;
      if (method !== 'GET' && method !== 'DELETE') {
        const parsed = parseJson(text);
        if (!parsed.ok) return json(400, { error: 'the body is not JSON' });
        body = parsed.value;
      }
      const reply = await route(match.name, match.params, body, tokenHash);
      if (!closed) commit();
      return reply;
    });
  }

  function respond(
    res: ServerResponse,
    origin: string | undefined,
    reply: Reply,
    req?: IncomingMessage,
  ): void {
    if (req !== undefined && cutOff.has(req)) {
      res.setHeader('Connection', 'close');
      res.once('finish', () => {
        req.destroy();
      });
    }
    if (origin !== undefined && origins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Cache-Control', 'no-store');
    for (const [k, v] of Object.entries(reply.headers ?? {})) res.setHeader(k, v);
    res.statusCode = reply.status;
    if (reply.body === undefined) {
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(`${JSON.stringify(reply.body)}\n`);
  }

  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    if ((req.method ?? '').toUpperCase() === 'OPTIONS') {
      req.resume();
      if (origin === undefined || !origins.has(origin)) {
        respond(res, undefined, { status: 403 });
        return;
      }
      respond(res, origin, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': CORS_METHODS,
          'Access-Control-Allow-Headers': CORS_HEADERS,
          'Access-Control-Max-Age': '600',
        },
      });
      return;
    }
    handle(req).then(
      (reply) => {
        respond(res, origin, reply, req);
      },
      () => {
        respond(res, origin, json(500, { error: 'internal error' }), req);
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const port = addr !== null && typeof addr === 'object' ? addr.port : opts.port;

  // Saves the (possibly new) store and arms the loop: anything already due after downtime goes out.
  await serial(() => {
    commit();
    return Promise.resolve();
  });

  return {
    url: senderUrl(host, port),
    close: async () => {
      closed = true;
      clock.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      await chain;
    },
  };
}
