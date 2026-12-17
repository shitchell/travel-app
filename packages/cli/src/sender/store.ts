/**
 * The push sender's state on disk (plan v0.2 C22a; DESIGN-v25 §14.1; residue C22a-04, C22a-05,
 * C22a-11).
 *
 * `<state dir>` (0700) holds:
 *
 * - `store.json` (0600, written by temp file and rename): token hashes by pairing slot, the
 *   subscriptions (each with the hash of the token that created it, its digest instants and its
 *   sealed queue), and the notify coalescing state. Never a token: only its SHA-256.
 * - `delivery-log.jsonl` (0600): one line per send attempt, `{at, kind, sub, occurrenceId?,
 *   status}`; never a token, credential, key, endpoint URL or ciphertext.
 *
 * In memory the collections are `Map`s, so an occurrence id or pairing such as `__proto__` is
 * only a key.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivateFile } from '../join.js';

export const STORE_FILE = 'store.json';
export const LOG_FILE = 'delivery-log.jsonl';

/** A pending send's retry state: how many attempts failed, and when the next one is due. */
export interface Retry {
  attempts: number;
  /** Epoch ms of the next attempt; absent = the item's own time. */
  nextAttemptMs?: number;
}
export interface QueueItem extends Retry {
  deliverAt: string;
  ciphertext: string;
}
export interface DigestItem extends Retry {
  at: string;
}
export interface SubscriptionRecord {
  /** Hex SHA-256 of the token that created it: only that token reaches it (C22a-01). */
  tokenHash: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  digest: DigestItem[];
  queue: Map<string, QueueItem>;
}
export interface NotifyState {
  /** Epoch ms the current coalescing window opened (its first send), or null. */
  windowStartMs: number | null;
  /** A notify came inside the window: one send is owed at its end (C22a-06). */
  trailing: boolean;
}
export interface Store {
  /** Pairing slot → hex SHA-256 of its live token (C22a-05). */
  tokens: Map<string, string>;
  /** `sub` (base64url SHA-256 of the endpoint) → subscription. */
  subs: Map<string, SubscriptionRecord>;
  notify: NotifyState;
}

export interface LogLine {
  at: string;
  kind: 'sealed' | 'digest' | 'data-updated';
  sub: string;
  occurrenceId?: string;
  status: number | 'network-error' | 'encrypt-error';
}

export const emptyStore = (): Store => ({
  tokens: new Map(),
  subs: new Map(),
  notify: { windowStartMs: null, trailing: false },
});

interface StoreFile {
  v: 1;
  tokens: [string, string][];
  subs: (Omit<SubscriptionRecord, 'queue'> & {
    sub: string;
    queue: (QueueItem & { occurrenceId: string })[];
  })[];
  notify: NotifyState;
}

function toFile(store: Store): StoreFile {
  return {
    v: 1,
    tokens: [...store.tokens],
    subs: [...store.subs].map(([sub, rec]) => ({
      sub,
      tokenHash: rec.tokenHash,
      endpoint: rec.endpoint,
      keys: rec.keys,
      digest: rec.digest,
      queue: [...rec.queue].map(([occurrenceId, item]) => ({ occurrenceId, ...item })),
    })),
    notify: store.notify,
  };
}

function fromFile(doc: StoreFile): Store {
  const store = emptyStore();
  for (const [slot, hash] of doc.tokens) store.tokens.set(slot, hash);
  for (const { sub, queue, ...rec } of doc.subs) {
    store.subs.set(sub, {
      ...rec,
      queue: new Map(queue.map(({ occurrenceId, ...item }) => [occurrenceId, item])),
    });
  }
  store.notify = { ...doc.notify };
  return store;
}

/** A store file that can't be read back; the sender refuses to start on it, naming the file. */
export class StoreError extends Error {}

/** Makes `dir` (0700) and reads its `store.json`, or an empty store when there is none. */
export function openStateDir(dir: string): Store {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = join(dir, STORE_FILE);
  if (!existsSync(path)) return emptyStore();
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new StoreError(`${path} is not JSON`);
  }
  const ok =
    typeof doc === 'object' &&
    doc !== null &&
    (doc as { v?: unknown }).v === 1 &&
    Array.isArray((doc as { tokens?: unknown }).tokens) &&
    Array.isArray((doc as { subs?: unknown }).subs) &&
    typeof (doc as { notify?: unknown }).notify === 'object';
  if (!ok) throw new StoreError(`${path} is not a push sender store (v 1)`);
  return fromFile(doc as StoreFile);
}

export function saveStore(dir: string, store: Store): void {
  writePrivateFile(join(dir, STORE_FILE), `${JSON.stringify(toFile(store), null, 1)}\n`);
}

export function appendLog(dir: string, line: LogLine): void {
  appendFileSync(join(dir, LOG_FILE), `${JSON.stringify(line)}\n`, { mode: 0o600 });
}
