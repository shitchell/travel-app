/**
 * A local push sender for the CLI-tier tests of its clients (plan v0.2 C22b; residue R7P-03,
 * C22b-19..22). The same setup as `packages/cli/src/reminders.cli.test.ts` (C22a): an in-process
 * `startSender` in test mode, a fresh VAPID pair and operator credential per run passed through
 * the deployment's variable names, every subscription aimed at the recording fake
 * (`push-endpoint.ts`), and assertions on HTTP replies, `store.json` and `delivery-log.jsonl`.
 *
 *   const s = await startTestSender(fake);          // { base, stateDir, close }
 *   await registerToken(s.base, token);             // POST v1/tokens with OPERATOR
 *   const d = await subscribeDevice(s.base, fake, token);   // { endpoint, keys, sub }
 *   deliveryLog(s.stateDir)                         // the parsed delivery-log.jsonl
 *   writeOperatorFile(configDir)                    // push-operator.json {token: OPERATOR}, 0600
 */
import crypto from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import * as cli from '../../packages/cli/src/index.js';
import { freePort } from './mosquitto.js';
import type { PushEndpoint } from './push-endpoint.js';

export type Obj = Record<string, unknown>;

export const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const sha256hex = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
/** The sender's subscription id: base64url SHA-256 of the endpoint (C22a-01). */
export const subIdOf = (endpoint: string): string =>
  crypto.createHash('sha256').update(endpoint).digest('base64url');

function vapidPair(): { d: string; pub: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const d = privateKey.export({ format: 'jwk' }).d ?? '';
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64url');
  return { d, pub };
}
/** This run's VAPID pair: `pub` is what `config.json`'s `push.vapidPublicKey` names. */
export const VAPID = vapidPair();
/** This run's operator credential; the sender holds only its SHA-256. */
export const OPERATOR = b64u(32);
export const SENDER_ENV = {
  TRIP_VAPID_PRIVATE_KEY: VAPID.d,
  TRIP_VAPID_SUBJECT: 'mailto:sender@example.org',
  TRIP_SENDER_OPERATOR_SHA256: sha256hex(OPERATOR),
};
export const APP_ORIGIN = 'https://app.example.org';

export interface TestSender {
  /** `http://127.0.0.1:<port>`, no trailing slash: what `push.senderUrl` names. */
  base: string;
  stateDir: string;
  close: () => Promise<void>;
}

interface StartSender {
  (opts: {
    stateDir: string;
    port: number;
    origins?: string[];
    coalesceMinutes?: number;
    testMode?: boolean;
    env: Record<string, string | undefined>;
  }): Promise<{ url: string; close: () => Promise<void> }>;
}

/** A sender in test mode on a free loopback port with a fresh state dir. */
export async function startTestSender(stateDir?: string): Promise<TestSender> {
  const dir = stateDir ?? join(mkdtempSync(join(tmpdir(), 'trip-c22b-sender-')), 'state');
  const start = (cli as unknown as { startSender: StartSender }).startSender;
  const s = await start({
    stateDir: dir,
    port: await freePort(),
    origins: [APP_ORIGIN],
    coalesceMinutes: 15,
    testMode: true,
    env: SENDER_ENV,
  });
  return { base: s.url.replace(/\/$/, ''), stateDir: dir, close: s.close };
}

/** A loopback URL nothing listens on: the "sender unreachable" case. */
export async function deadUrl(): Promise<string> {
  return `http://127.0.0.1:${String(await freePort())}`;
}

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: Obj | undefined;
}

/** A raw HTTP call to the sender (`path` relative to `base`, or a full URL). */
export function http(
  base: string,
  method: string,
  path: string,
  opts: { cred?: string; body?: unknown } = {},
): Promise<Reply> {
  const url = /^https?:/.test(path) ? new URL(path) : new URL(`${base}/${path}`);
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const headers: Record<string, string> = {};
  if (opts.cred !== undefined) headers['authorization'] = `Bearer ${opts.cred}`;
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: Obj | undefined;
        try {
          json = JSON.parse(text) as Obj;
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Registers `token` in `pairing`'s slot (default `default`) with the operator credential. */
export async function registerToken(base: string, token: string, pairing?: string): Promise<void> {
  const res = await http(base, 'POST', 'v1/tokens', {
    cred: OPERATOR,
    body: pairing === undefined ? { token } : { token, pairing },
  });
  expect(res.status, res.text).toBeGreaterThanOrEqual(200);
  expect(res.status, res.text).toBeLessThan(300);
}

/** A browser-like `subscription.toJSON()` on the fake: a real P-256 point and a 16-byte secret. */
export function subscriptionJson(
  fake: PushEndpoint,
  name: string,
): {
  endpoint: string;
  expirationTime: null;
  keys: { p256dh: string; auth: string };
} {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return {
    endpoint: fake.endpoint(name),
    expirationTime: null,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: b64u(16) },
  };
}

let seq = 0;
export interface Device {
  name: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  sub: string;
}
/** The raw subscribe call (not through any client under test); `status` is what it got. */
export async function trySubscribe(
  base: string,
  fake: PushEndpoint,
  token: string,
): Promise<{ status: number; device: Device }> {
  seq += 1;
  const name = `c22b-${String(seq)}-${b64u(4)}`;
  const s = subscriptionJson(fake, name);
  const res = await http(base, 'POST', 'v1/subscribe', {
    cred: token,
    body: { subscription: { endpoint: s.endpoint, keys: s.keys }, digest: [] },
  });
  return {
    status: res.status,
    device: { name, endpoint: s.endpoint, keys: s.keys, sub: subIdOf(s.endpoint) },
  };
}
/** Subscribes a fresh fake device under `token`, expecting 200. */
export async function subscribeDevice(
  base: string,
  fake: PushEndpoint,
  token: string,
): Promise<Device> {
  const { status, device } = await trySubscribe(base, fake, token);
  expect(status).toBe(200);
  return device;
}

export interface LogLine {
  at: string;
  kind: string;
  sub: string;
  occurrenceId?: string;
  status: number | string;
}
export function deliveryLog(stateDir: string): LogLine[] {
  const path = join(stateDir, 'delivery-log.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as LogLine);
}
export const storeText = (stateDir: string): string =>
  existsSync(join(stateDir, 'store.json'))
    ? readFileSync(join(stateDir, 'store.json'), 'utf8')
    : '';

/** `<dir>/push-operator.json` = `{token}` (0600), as `trip reminders operator-init` writes it. */
export function writeOperatorFile(dir: string, token: string = OPERATOR): void {
  writeFileSync(join(dir, 'push-operator.json'), `${JSON.stringify({ token })}\n`, {
    mode: 0o600,
  });
}

export async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
