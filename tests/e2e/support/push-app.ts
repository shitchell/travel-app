/**
 * Face C support for the Doorbell (plan v0.2 C22b; DESIGN-v25 §14.1; residue R7P-03, C22b-17,
 * C22b-18), after `relay-app.ts`:
 *
 * - `buildPushApp({senderUrl, vapidPublicKey})`: a test build of the app whose `config.json` has
 *   `push: {senderUrl, vapidPublicKey}`, so the CSP's `connect-src` and the runtime allowlist admit
 *   the local sender. The sender's port is fixed before the build (`freePort`), since the build
 *   bakes its URL in. `vite build --mode test` into a temp `TRIP_OUT_DIR`, never `build:test`.
 * - `startTestSender({port, origin, vapid})`: C22a's real sender in process (`startSender`), test
 *   mode, CORS for the app's origin, a fresh operator credential and state dir, with the
 *   deployment's variable names (R7P-03). `registerToken` is `trip pair`'s registration, done by
 *   the test; `storeText` reads the sender's `store.json`.
 * - `makePushJoinCode`: a synthetic `trip1:` join code with a push block (no relay).
 * - `pushStub`: an init script replacing `PushManager.prototype.subscribe` / `getSubscription` in
 *   the page with a subscription on the recording fake's endpoint, carrying a real P-256 `p256dh`
 *   and a 16-byte `auth`, so nothing reaches a vendor push service. It records each `subscribe`
 *   call's options in `window.__pushStub.calls`.
 *
 * Synthetic data only: random rooms, keys and tokens, loopback hosts.
 */
import { execFile } from 'node:child_process';
import { createHash, createECDH, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import * as core from '@trip/core';
import { startSender } from '../../../packages/cli/src/sender/server.js';
import { ROOT } from './spawn.js';

export { freePort } from '../../support/mosquitto.js';
export { startPushEndpoint, type PushEndpoint } from '../../support/push-endpoint.js';

const b64u = (n: number): string => randomBytes(n).toString('base64url');

// ---------- the per-config build ----------

export interface PushBuild {
  dir: string;
  config: Record<string, unknown>;
  remove(): void;
}

/** Builds the app in test mode with `config.json` = `{v: 1, push: {senderUrl, vapidPublicKey}}`. */
export async function buildPushApp(push: {
  senderUrl: string;
  vapidPublicKey: string;
}): Promise<PushBuild> {
  const scratch = mkdtempSync(join(tmpdir(), 'trip-push-app-'));
  const config = { v: 1, push };
  const configFile = join(scratch, 'config.json');
  writeFileSync(configFile, JSON.stringify(config, null, 2));
  const dir = join(scratch, 'dist');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('GIT_')) env[k] = v;
  }
  delete env['TRIP_OUTSIDE_SENDS'];
  env['TRIP_CONFIG'] = configFile;
  env['TRIP_OUT_DIR'] = dir;
  const res = await new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      'pnpm',
      // `--bypass-lock`: each build writes its own temp `TRIP_OUT_DIR`, but Vite's per-project
      // build lock would refuse a second concurrent `vite build --mode test` (the push, sealed
      // queue and relay specs build in parallel workers).
      ['--filter', '@trip/app', 'exec', 'vite', 'build', '--mode', 'test', '--bypass-lock'],
      { cwd: ROOT, env, timeout: 240_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({ code, out: `${stdout}${stderr}` });
      },
    );
  });
  if (res.code !== 0) {
    rmSync(scratch, { recursive: true, force: true });
    throw new Error(
      `buildPushApp: vite build exited ${String(res.code)}:\n${res.out.slice(-3000)}`,
    );
  }
  return {
    dir,
    config,
    remove: () => {
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}

// ---------- the sender ----------

export interface Vapid {
  /** The private scalar (JWK `d`), as `TRIP_VAPID_PRIVATE_KEY`. */
  d: string;
  /** The 65-byte uncompressed public point, base64url (the app's `applicationServerKey`). */
  pub: string;
}

/** A fresh VAPID key pair for one run (R7P-03). */
export function vapidPair(): Vapid {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    d: privateKey.export({ format: 'jwk' }).d ?? '',
    pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64url'),
  };
}

export interface TestSender {
  /** `http://127.0.0.1:<port>/`. */
  url: string;
  stateDir: string;
  /** Registers `token` in slot `default` with the operator credential (`trip pair`'s call). */
  registerToken(token: string): Promise<void>;
  /** The sender's `store.json`, or '' before it has written one. */
  storeText(): string;
  /**
   * Test mode's clock (`POST v1/test/clock`, operator credential; C22a's seam, D2-32): moves the
   * sender's clock to `nowMs` or by `advanceMs`, running its delivery loop through every instant
   * due on the way; resolves with the sender's new `nowMs` (chunk 49, C28).
   */
  clock(body: { nowMs: number } | { advanceMs: number }): Promise<number>;
  close(): Promise<void>;
}

export async function startTestSender(opts: {
  port: number;
  origin: string;
  vapid: Vapid;
}): Promise<TestSender> {
  const stateDir = mkdtempSync(join(tmpdir(), 'trip-push-sender-'));
  const operator = b64u(32);
  const running = await startSender({
    stateDir,
    port: opts.port,
    host: '127.0.0.1',
    origins: [opts.origin],
    testMode: true,
    env: {
      TRIP_VAPID_PRIVATE_KEY: opts.vapid.d,
      TRIP_VAPID_SUBJECT: 'mailto:sender@example.org',
      TRIP_SENDER_OPERATOR_SHA256: createHash('sha256').update(operator).digest('hex'),
    },
  });
  const storeFile = join(stateDir, 'store.json');
  return {
    url: running.url,
    stateDir,
    async registerToken(token) {
      const res = await fetch(new URL('v1/tokens', running.url), {
        method: 'POST',
        headers: { authorization: `Bearer ${operator}`, 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`registerToken: the sender answered ${String(res.status)}`);
      }
    },
    storeText: () => (existsSync(storeFile) ? readFileSync(storeFile, 'utf8') : ''),
    async clock(body) {
      const res = await fetch(new URL('v1/test/clock', running.url), {
        method: 'POST',
        headers: { authorization: `Bearer ${operator}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status !== 200) {
        throw new Error(`clock: the sender answered ${String(res.status)}`);
      }
      return ((await res.json()) as { nowMs: number }).nowMs;
    },
    close: async () => {
      await running.close();
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

// ---------- join codes ----------

export interface PushJoinCode {
  text: string;
  token: string;
}

/** A join code for a fresh room and key with a push block naming the sender and a new token. */
export function makePushJoinCode(push: {
  senderUrl: string;
  vapidPublicKey: string;
}): PushJoinCode {
  const token = b64u(32);
  const code = {
    v: 1 as const,
    room: b64u(16),
    key: b64u(32),
    push: { senderUrl: push.senderUrl, vapidPublicKey: push.vapidPublicKey, token },
  };
  return { text: core.encodeJoinCode(code), token };
}

/** Pastes `text` in the pairing screen's paste field ("Token or code") and presses "Connect". */
export async function pasteJoinCode(page: Page, baseUrl: string, text: string): Promise<void> {
  await page.goto(new URL('#/pair', baseUrl).href);
  await page.getByRole('textbox', { name: 'Token or code' }).fill(text);
  await page.getByRole('button', { name: 'Connect' }).click();
}

// ---------- the stubbed subscription ----------

export interface FakeSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** A subscription on `endpoint` with a real P-256 point and a 16-byte auth secret. */
export function fakeSubscription(endpoint: string): FakeSubscription {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  return { endpoint, p256dh: ua.getPublicKey('base64url'), auth: b64u(16) };
}

export interface StubCall {
  userVisibleOnly: unknown;
  /** The `applicationServerKey` as base64url (a string passed through, a buffer encoded). */
  key: string | null;
}

/**
 * The init script (pass with `sub` as its argument): `PushManager.prototype.subscribe` resolves a
 * subscription on `sub.endpoint`; `getSubscription` resolves the last one (null before any).
 * Runs in the page and, through `serviceWorker.evaluate`, in the worker (`self` is either).
 */
export function pushStub(sub: FakeSubscription): void {
  const toB64u = (buf: ArrayBuffer): string =>
    btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const fromB64u = (s: string): ArrayBuffer => {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer;
  };
  const g = globalThis as unknown as {
    __pushStub?: { calls: StubCall[] };
    PushManager: { prototype: Record<string, unknown> };
  };
  const calls: StubCall[] = [];
  g.__pushStub = { calls };
  let current: unknown = null;
  g.PushManager.prototype['subscribe'] = function subscribe(opts?: {
    userVisibleOnly?: unknown;
    applicationServerKey?: unknown;
  }): Promise<unknown> {
    const k = opts?.applicationServerKey;
    const key =
      typeof k === 'string'
        ? k
        : k instanceof ArrayBuffer
          ? toB64u(k)
          : ArrayBuffer.isView(k)
            ? toB64u(k.buffer.slice(k.byteOffset, k.byteOffset + k.byteLength) as ArrayBuffer)
            : null;
    calls.push({ userVisibleOnly: opts?.userVisibleOnly, key });
    const keyBuf = key === null ? null : fromB64u(key);
    const made = {
      endpoint: sub.endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: keyBuf },
      getKey: (name: string) =>
        name === 'p256dh' ? fromB64u(sub.p256dh) : name === 'auth' ? fromB64u(sub.auth) : null,
      toJSON: () => ({
        endpoint: sub.endpoint,
        expirationTime: null,
        keys: { p256dh: sub.p256dh, auth: sub.auth },
      }),
      unsubscribe: () => {
        current = null;
        return Promise.resolve(true);
      },
    };
    current = made;
    return Promise.resolve(made);
  };
  g.PushManager.prototype['getSubscription'] = function getSubscription(): Promise<unknown> {
    return Promise.resolve(current);
  };
}

/**
 * `pushStub` in the context's service worker(s), subscribed once with `applicationServerKey`
 * (chunk 49, C28): an init script reaches pages only, so without this the worker's
 * `pushManager.getSubscription()` is the browser's (null), and a worker-side sync (an old-zone
 * sealed push, call 9) has no subscription to sync. Re-run it after anything restarts the worker.
 */
export async function stubWorkerPush(
  context: BrowserContext,
  sub: FakeSubscription,
  applicationServerKey: string,
): Promise<void> {
  const workers = context.serviceWorkers();
  if (workers.length === 0) throw new Error('stubWorkerPush: no service worker is running');
  for (const w of workers) {
    await w.evaluate(pushStub, sub);
    await w.evaluate(async (key) => {
      const reg = (globalThis as unknown as { registration: ServiceWorkerRegistration })
        .registration;
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }, applicationServerKey);
  }
}

/** The page's recorded `subscribe` calls. */
export function stubCalls(page: Page): Promise<StubCall[]> {
  return page.evaluate(
    () => (globalThis as unknown as { __pushStub?: { calls: StubCall[] } }).__pushStub?.calls ?? [],
  );
}
