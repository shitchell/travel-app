/**
 * Face B/C support for the sealed queue and the content-free digest (chunk 49, plan-v0.2 C28;
 * DESIGN-v25 §14.1; residue R7P-04, D2-32), on top of `push-app.ts` (the push build, the sender
 * in test mode, the stubbed `PushManager`) and `reminders-data.ts` (C27's reminder fixtures):
 *
 * - `startPushDataApp(dir, files)`: `serveApp` with a per-config (push) build, the mock seeded
 *   with `files` and a first bundle, as `startDataApp` does for the shared test build.
 * - `keyedSubscription(endpoint)`: `fakeSubscription` that also keeps the user agent's P-256
 *   private key, so a test can read what was encrypted to it.
 * - `decryptPush(body, key)`: RFC 8291 (aes128gcm, RFC 8188, one record) decryption with that
 *   key: what the browser does before the service worker sees a push's data.
 * - `advanceTogether(page, sender, ms)`: the lockstep clock: the page's world clock
 *   (`world.advance`, page and service worker) and the sender's test clock (`v1/test/clock`)
 *   moved to the same instant, so the sender's delivery loop runs over the span the page lives.
 * - `storedSub(sender, endpoint)`, `deliveryLog(stateDir)`: the sender's `store.json` record for
 *   one subscription and its parsed `delivery-log.jsonl` (the Playwright copy of
 *   `tests/support/push-sender-cli.ts`'s, which imports vitest).
 *
 * Synthetic data only.
 */
import { createDecipheriv, createECDH, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { DEMO, type DemoApp } from '../../../packages/trip-drive/src/demo-app.js';
import {
  foldAndBuild,
  seedFiles,
  type FoldBuildResult,
} from '../../../packages/trip-drive/src/fold-build.js';
import { serveApp } from '../../../packages/trip-drive/src/serve-app.js';
import type { FakeSubscription, TestSender } from './push-app.js';

// ---------- the app ----------

/** `startDataApp`, but serving the build at `dir` (a push build) instead of `dist-test/`. */
export async function startPushDataApp(
  dir: string,
  files: Record<string, string>,
): Promise<DemoApp> {
  const served = await serveApp({ dir, owner: DEMO.owner, repo: DEMO.repo });
  try {
    const mainPaths = new Set(await seedFiles(served.mock, 'main', files));
    const app: DemoApp & { lastFold?: FoldBuildResult } = {
      url: served.url,
      mock: served.mock,
      puts: () => served.puts(),
      requests: () => served.requests(),
      served: () => served.served(),
      close: () => served.close(),
      mainPaths,
      async fold() {
        for (const put of served.puts()) if (put.branch === 'main') mainPaths.add(put.path);
        const res = await foldAndBuild({ mock: served.mock, paths: mainPaths });
        for (const path of res.changed) mainPaths.add(path);
        app.lastFold = res;
        return res;
      },
    };
    await app.fold();
    return app;
  } catch (err) {
    await served.close();
    throw err;
  }
}

// ---------- the subscription and RFC 8291 ----------

export interface KeyedSubscription {
  sub: FakeSubscription;
  /** The user agent's P-256 private scalar, base64url. */
  privateKey: string;
}

/** A subscription on `endpoint` with a real P-256 key pair (private half kept) and auth secret. */
export function keyedSubscription(endpoint: string): KeyedSubscription {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  return {
    sub: {
      endpoint,
      p256dh: ua.getPublicKey('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
    privateKey: ua.getPrivateKey('base64url'),
  };
}

/**
 * Decrypts an `aes128gcm` push body (RFC 8291 over RFC 8188: salt 16, rs 4, idlen 1, the
 * sender's public key, one record) with the subscription's private key and auth secret; returns
 * the plaintext without its padding and delimiter. Throws on anything else.
 */
export function decryptPush(body: Uint8Array, key: KeyedSubscription): string {
  const buf = Buffer.from(body);
  if (buf.length < 21) throw new Error('decryptPush: shorter than the aes128gcm header');
  const salt = buf.subarray(0, 16);
  const rs = buf.readUInt32BE(16);
  const idlen = buf[20] ?? 0;
  const asPublic = buf.subarray(21, 21 + idlen);
  const record = buf.subarray(21 + idlen);
  if (idlen !== 65) throw new Error(`decryptPush: key id of ${String(idlen)} bytes, not 65`);
  if (record.length > rs) throw new Error('decryptPush: more than one record');
  const ua = createECDH('prime256v1');
  ua.setPrivateKey(Buffer.from(key.privateKey, 'base64url'));
  const uaPublic = ua.getPublicKey();
  const shared = ua.computeSecret(asPublic);
  const auth = Buffer.from(key.sub.auth, 'base64url');
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, auth, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12),
  );
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([
    decipher.update(record.subarray(0, record.length - 16)),
    decipher.final(),
  ]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  if (padded[end] !== 2) throw new Error('decryptPush: no last-record delimiter');
  return padded.subarray(0, end).toString('utf8');
}

// ---------- the lockstep clock ----------

/** Calls `window.__trip.<path>(...args)` in the page and returns its result. */
export function bridge<T = unknown>(page: Page, path: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown> | undefined)?.[part];
      }
      if (typeof target !== 'function') throw new Error(`__trip.${p} is not a function`);
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

/** The page's (frozen) clock, epoch ms. */
export const pageNow = (page: Page): Promise<number> => page.evaluate(() => Date.now());

/**
 * Advances the page's world clock (`world.advance`, page and service worker) by `ms`, then sets
 * the sender's test clock to the same instant (running its delivery loop over the span);
 * resolves with that instant.
 */
export async function advanceTogether(page: Page, sender: TestSender, ms: number): Promise<number> {
  await bridge(page, 'world.advance', ms);
  const now = await pageNow(page);
  const senderNow = await sender.clock({ nowMs: now });
  if (senderNow !== now) {
    throw new Error(
      `advanceTogether: the sender is at ${String(senderNow)}, the page at ${String(now)}`,
    );
  }
  return now;
}

// ---------- the sender's state ----------

export interface StoredItem {
  occurrenceId: string;
  deliverAt: string;
  ciphertext: string;
}
export interface StoredSub {
  sub: string;
  endpoint: string;
  digest: { at: string }[];
  queue: StoredItem[];
}

/** The sender's record of the subscription on `endpoint`, or undefined. */
export function storedSub(sender: TestSender, endpoint: string): StoredSub | undefined {
  const text = sender.storeText();
  if (text === '') return undefined;
  const doc = JSON.parse(text) as { subs?: StoredSub[] };
  return (doc.subs ?? []).find((s) => s.endpoint === endpoint);
}

/** The sender's subscription id: base64url SHA-256 of the endpoint (C22a-01). */
export const subIdOf = (endpoint: string): string =>
  createHash('sha256').update(endpoint).digest('base64url');

export interface LogLine {
  at: string;
  kind: string;
  sub: string;
  occurrenceId?: string;
  status: number | string;
}

/** The sender's `delivery-log.jsonl`, parsed ([] before its first send). */
export function deliveryLog(stateDir: string): LogLine[] {
  const path = join(stateDir, 'delivery-log.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as LogLine);
}
