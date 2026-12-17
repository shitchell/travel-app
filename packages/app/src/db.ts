/**
 * The app's IndexedDB (residue C11-01): one database `trip`, version 1, four stores, shared by the
 * page and the service worker.
 *
 * - `kv` (out-of-line keys): `device`, `lastUlid`, `lastHlc`, `source`, `token`, `persisted`,
 *   `authFailed`, `tokenExpires` (the paired payload's `expires`), `lastSync` (the last flush that
 *   delivered ops, C15), `joinCode` (the decoded join code taken at pairing, C20 B-5),
 *   `relayAcked` (op ids the relay acked, C20 B-4);
 * - `bundle` (key `current`): `{bundle, etag, version, fetchedAt, source?}`, the held bundle;
 * - `outbox` (key path `op.id`): `{op, delivered, deliveredAt?}`;
 * - `files` (key path `path`): `{path, content, sha}`, this device's op files as the last PUT
 *   left them.
 *
 * Every call opens the database, runs one transaction and closes it, so no connection outlives
 * its work (a cleared origin is never written back by a connection left open).
 */
import type { Bundle, JoinCode } from '@trip/core';
import type { OutboxRecord } from './outbox-plan.js';

export const DB_NAME = 'trip';
export const DB_VERSION = 1;

export type StoreName = 'kv' | 'bundle' | 'outbox' | 'files';

/** The last good bundle (`bundle` store, key `current`). */
export interface StoredBundle {
  bundle: Bundle;
  /** The response's ETag, sent back as `If-None-Match`. */
  etag: string | null;
  version: string;
  fetchedAt: string;
  /** Where it came from (C20 H14); absent = git (stored before C20). */
  source?: 'git' | 'mqtt';
}

/** This device's op file as the last PUT left it (`files` store). */
export interface StoredFile {
  path: string;
  content: string;
  sha: string;
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function openDb(): Promise<IDBDatabase> {
  const open = indexedDB.open(DB_NAME, DB_VERSION);
  open.onupgradeneeded = () => {
    const db = open.result;
    db.createObjectStore('kv');
    db.createObjectStore('bundle');
    db.createObjectStore('outbox', { keyPath: 'op.id' });
    db.createObjectStore('files', { keyPath: 'path' });
  };
  return request(open);
}

/**
 * Runs `body` in one transaction over `stores` and resolves with its result once the transaction
 * has committed; a throw from `body` aborts it.
 */
export async function inTx<T>(
  stores: StoreName[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openDb();
  try {
    const tx = db.transaction(stores, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => {
        resolve();
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('IndexedDB transaction failed'));
      };
      tx.onabort = () => {
        reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      };
    });
    let result: T;
    try {
      result = await body(tx);
    } catch (err) {
      tx.abort();
      await done.catch(() => undefined);
      throw err;
    }
    await done;
    return result;
  } finally {
    db.close();
  }
}

export function getKv(key: string): Promise<unknown> {
  return inTx(['kv'], 'readonly', (tx) => request(tx.objectStore('kv').get(key)));
}

export async function setKv(key: string, value: unknown): Promise<void> {
  await inTx(['kv'], 'readwrite', (tx) => request(tx.objectStore('kv').put(value, key)));
}

/** The `kv` key of the join code taken at pairing (C20 B-5; H15: IndexedDB, never web storage). */
export const JOIN_CODE_KEY = 'joinCode';

/** Stores the decoded join code taken at pairing; the live layer reads it with `readJoinCode`. */
export async function storeJoinCode(code: JoinCode): Promise<void> {
  await setKv(JOIN_CODE_KEY, code);
}

/** The join code taken at pairing, or null when there is none (or the record isn't an object). */
export async function readJoinCode(): Promise<JoinCode | null> {
  const value = await getKv(JOIN_CODE_KEY);
  return typeof value === 'object' && value !== null ? (value as JoinCode) : null;
}

export async function getStoredBundle(): Promise<StoredBundle | undefined> {
  const value: unknown = await inTx(['bundle'], 'readonly', (tx) =>
    request(tx.objectStore('bundle').get('current')),
  );
  return value as StoredBundle | undefined;
}

const byId = (a: OutboxRecord, b: OutboxRecord): number =>
  a.op.id < b.op.id ? -1 : a.op.id > b.op.id ? 1 : 0;

/** Every outbox record, in op id order (inside `tx` when given). */
export async function outboxRecords(tx?: IDBTransaction): Promise<OutboxRecord[]> {
  const read = (t: IDBTransaction): Promise<unknown[]> => request(t.objectStore('outbox').getAll());
  const all = tx === undefined ? await inTx(['outbox'], 'readonly', read) : await read(tx);
  return (all as OutboxRecord[]).sort(byId);
}

export async function storedFiles(): Promise<StoredFile[]> {
  const all = await inTx(['files'], 'readonly', (tx) => request(tx.objectStore('files').getAll()));
  return all as StoredFile[];
}
