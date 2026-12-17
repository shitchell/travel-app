/**
 * Face A: `trip reminders serve`, the push sender (plan v0.2 C22a; DESIGN-v25 §14.1; residue
 * R7-08, R7P-03, C22a-01..11).
 *
 *   trip reminders serve --state-dir <dir> --port <n> [--host 127.0.0.1] [--origin <url>]...
 *                        [--coalesce-minutes 15] [--test-mode]
 *     env: TRIP_VAPID_PRIVATE_KEY, TRIP_VAPID_SUBJECT, TRIP_SENDER_OPERATOR_SHA256
 *   trip reminders keygen --json          -> {privateKey, publicKey}
 *   trip reminders operator-init --json --config-dir <dir>
 *                                         -> writes push-operator.json {token} 0600, prints its hash
 *
 * In-process through the exported `startSender({stateDir, port, host?, origins?,
 * coalesceMinutes?, testMode?, env}) -> {url, close()}`, with a fresh VAPID key pair and operator
 * credential per run (R7P-03) and every subscription aimed at a recording fake push service
 * (`tests/support/push-endpoint.ts`). Assertions are on HTTP responses, `store.json` and
 * `delivery-log.jsonl` in the state dir (C22a-04), and the fake's recorded requests. The sha
 * route is also checked through the real bundle, spawned (C22a-10, C22a-11).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '@trip/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { freePort } from '../../../tests/support/mosquitto.js';
import { startPushEndpoint, type PushEndpoint } from '../../../tests/support/push-endpoint.js';
import * as cli from './index.js';
import { resolveAppSha } from './sender/sha.js';

type Obj = Record<string, unknown>;
interface Sender {
  url: string;
  close: () => Promise<void>;
}
interface SenderOpts {
  stateDir: string;
  port: number;
  host?: string;
  origins?: string[];
  coalesceMinutes?: number;
  testMode?: boolean;
  env: Record<string, string | undefined>;
  /** Default: the build's sha (C22a-10); read once, at start (COR-4). */
  appSha?: () => string | null;
}
type RunCli = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const run: RunCli = (argv) => cli.run(argv);

function exportedCli(name: string): unknown {
  const value = (cli as unknown as Obj)[name];
  if (value === undefined) throw new Error(`@trip/cli does not export ${name} yet`);
  return value;
}
function exportedCore(name: string): unknown {
  const value = (core as unknown as Obj)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
}
const startSender = (opts: SenderOpts): Promise<Sender> =>
  (exportedCli('startSender') as (o: SenderOpts) => Promise<Sender>)(opts);

// ---------- per-run secrets (R7P-03) ----------

const b64u = (n: number): string => crypto.randomBytes(n).toString('base64url');
const sha256hex = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const sha256b64u = (s: string): string => crypto.createHash('sha256').update(s).digest('base64url');

function vapidPair(): { d: string; pub: string; publicKey: crypto.KeyObject } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const d = privateKey.export({ format: 'jwk' }).d ?? '';
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64url');
  return { d, pub, publicKey };
}
const VAPID = vapidPair();
const SUBJECT = 'mailto:sender@example.org';
const OPERATOR = b64u(32);
const ENV = {
  TRIP_VAPID_PRIVATE_KEY: VAPID.d,
  TRIP_VAPID_SUBJECT: SUBJECT,
  TRIP_SENDER_OPERATOR_SHA256: sha256hex(OPERATOR),
};
const ORIGIN = 'https://app.example.org';
const MIN = 60_000;
const HOUR = 60 * MIN;

// ---------- temp dirs, the fake, the sender ----------

const dirs: string[] = [];
function tempDir(prefix = 'trip-c22a-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
const open: Sender[] = [];
let fake: PushEndpoint;

beforeAll(async () => {
  fake = await startPushEndpoint();
});
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
});
afterAll(async () => {
  await fake.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Running {
  sender: Sender;
  base: string;
  stateDir: string;
}
async function sender(opts: Partial<SenderOpts> = {}): Promise<Running> {
  const stateDir = opts.stateDir ?? join(tempDir(), 'state');
  const s = await startSender({
    stateDir,
    port: await freePort(),
    origins: [ORIGIN],
    coalesceMinutes: 15,
    testMode: true,
    env: ENV,
    ...opts,
  });
  open.push(s);
  return { sender: s, base: s.url.replace(/\/$/, ''), stateDir };
}

// ---------- HTTP ----------

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: Obj | undefined;
}
function http(
  base: string,
  method: string,
  path: string,
  opts: { cred?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const url = new URL(`${base}/${path}`);
  const payload = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  const headers: Record<string, string> = { ...opts.headers };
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

const registerToken = async (r: Running, token: string, pairing?: string): Promise<Reply> => {
  const res = await http(r.base, 'POST', 'v1/tokens', {
    cred: OPERATOR,
    body: pairing === undefined ? { token } : { token, pairing },
  });
  expect(res.status, res.text).toBeGreaterThanOrEqual(200);
  expect(res.status, res.text).toBeLessThan(300);
  return res;
};

interface Device {
  ua: crypto.ECDH;
  auth: Buffer;
  keys: { p256dh: string; auth: string };
  name: string;
  endpoint: string;
  sub: string;
}
function device(name: string): Omit<Device, 'sub'> {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ua,
    auth,
    keys: { p256dh: ua.getPublicKey('base64url'), auth: auth.toString('base64url') },
    name,
    endpoint: fake.endpoint(name),
  };
}
let deviceSeq = 0;
async function subscribe(r: Running, token: string, digest: string[] = []): Promise<Device> {
  deviceSeq += 1;
  const d = device(`dev-${String(deviceSeq)}-${b64u(4)}`);
  const res = await http(r.base, 'POST', 'v1/subscribe', {
    cred: token,
    body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest },
  });
  expect(res.status, res.text).toBe(200);
  const sub = res.json?.['sub'];
  expect(typeof sub).toBe('string');
  return { ...d, sub: sub as string };
}
const queuePut = (
  r: Running,
  token: string,
  sub: string,
  occ: string,
  deliverAt: string,
  ciphertext: string,
): Promise<Reply> =>
  http(r.base, 'PUT', `v1/subscriptions/${sub}/queue/${occ}`, {
    cred: token,
    body: { deliverAt, ciphertext },
  });
const advance = async (r: Running, ms: number): Promise<void> => {
  const res = await http(r.base, 'POST', 'v1/test/clock', {
    cred: OPERATOR,
    body: { advanceMs: ms },
  });
  expect(res.status, res.text).toBeGreaterThanOrEqual(200);
  expect(res.status, res.text).toBeLessThan(300);
};
const notify = (r: Running): Promise<Reply> =>
  http(r.base, 'POST', 'v1/notify', { cred: OPERATOR, body: {} });

// ---------- state files ----------

interface LogLine {
  at: string;
  kind: string;
  sub: string;
  occurrenceId?: string;
  status: number | string;
}
function deliveryLog(stateDir: string): LogLine[] {
  const path = join(stateDir, 'delivery-log.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as LogLine);
}
const storeText = (stateDir: string): string => readFileSync(join(stateDir, 'store.json'), 'utf8');

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ---------- the push bodies ----------

const hmac = (k: Buffer, d: Buffer): Buffer => crypto.createHmac('sha256', k).update(d).digest();
function decrypt(body: Buffer, ua: crypto.ECDH, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLength = body[20] ?? 0;
  const asPub = body.subarray(21, 21 + idLength);
  const ct = body.subarray(21 + idLength);
  const info = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    ua.getPublicKey(),
    asPub,
    Buffer.from([1]),
  ]);
  const prk = hmac(salt, hmac(hmac(auth, ua.computeSecret(asPub)), info));
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const dec = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  dec.setAuthTag(ct.subarray(ct.length - 16));
  const rec = Buffer.concat([dec.update(ct.subarray(0, ct.length - 16)), dec.final()]);
  let end = rec.length - 1;
  while (end >= 0 && rec[end] === 0) end--;
  if (rec[end] !== 2) throw new Error('no last-record delimiter');
  return rec.subarray(0, end).toString();
}

/** Checks a send's VAPID `Authorization` against the run's public key and the fake's origin. */
function expectVapid(header: string | string[] | undefined): void {
  expect(typeof header).toBe('string');
  const m = /^vapid t=([^,\s]+), k=([A-Za-z0-9_-]+)$/.exec(String(header));
  expect(m).not.toBeNull();
  const [h = '', p = '', s = ''] = (m?.[1] ?? '').split('.');
  expect(m?.[2]).toBe(VAPID.pub);
  expect(
    crypto.verify(
      'sha256',
      Buffer.from(`${h}.${p}`),
      { key: VAPID.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s, 'base64url'),
    ),
  ).toBe(true);
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as Obj;
  expect(claims['aud']).toBe(fake.url);
  expect(claims['sub']).toBe(SUBJECT);
}

const inAnHour = (): string => new Date(Date.now() + HOUR).toISOString();
const FAR_FUTURE = '2099-01-01T00:00:00Z';
const fresh = async (opts: Partial<SenderOpts> = {}): Promise<{ r: Running; token: string }> => {
  const r = await sender(opts);
  const token = b64u(32);
  await registerToken(r, token);
  return { r, token };
};

// =====================================================================================
// Authentication (C22a-02)
// =====================================================================================

describe('every call authenticated: 401 with WWW-Authenticate: Bearer (C22a-02)', () => {
  const expect401 = (res: Reply): void => {
    expect(res.status, res.text).toBe(401);
    expect(String(res.headers['www-authenticate'])).toMatch(/^Bearer/);
  };

  it('a missing credential is refused on a device route and on operator routes', async () => {
    const r = await sender();
    expect401(await http(r.base, 'POST', 'v1/subscribe', { body: {} }));
    expect401(await http(r.base, 'POST', 'v1/notify', { body: {} }));
    expect401(await http(r.base, 'GET', 'v1/version'));
  });

  it('an unknown push sender token is refused', async () => {
    const r = await sender();
    const d = device('unknown-token');
    expect401(
      await http(r.base, 'POST', 'v1/subscribe', {
        cred: b64u(32),
        body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [] },
      }),
    );
  });

  it('an unknown operator credential is refused', async () => {
    const r = await sender();
    expect401(await http(r.base, 'GET', 'v1/version', { cred: b64u(32) }));
  });

  it('a token registered then re-registered: the old (revoked) token is refused, the new admitted', async () => {
    const { r, token: oldToken } = await fresh();
    const newToken = b64u(32);
    await subscribe(r, oldToken);
    await registerToken(r, newToken);
    const d = device('after-rotation');
    const body = { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [] };
    expect401(await http(r.base, 'POST', 'v1/subscribe', { cred: oldToken, body }));
    expect((await http(r.base, 'POST', 'v1/subscribe', { cred: newToken, body })).status).toBe(200);
  });

  it('wrong kind: the operator credential on each device route is refused', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    expect401(
      await http(r.base, 'POST', 'v1/subscribe', {
        cred: OPERATOR,
        body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [] },
      }),
    );
    expect401(await queuePut(r, OPERATOR, d.sub, 'occ-1', FAR_FUTURE, b64u(64)));
    expect401(
      await http(r.base, 'DELETE', `v1/subscriptions/${d.sub}/queue/occ-1`, { cred: OPERATOR }),
    );
    expect401(
      await http(r.base, 'PUT', `v1/subscriptions/${d.sub}/queue`, {
        cred: OPERATOR,
        body: { items: [] },
      }),
    );
  });

  it('wrong kind: a push sender token on each operator route is refused', async () => {
    const { r, token } = await fresh();
    expect401(await http(r.base, 'POST', 'v1/notify', { cred: token, body: {} }));
    expect401(await http(r.base, 'POST', 'v1/tokens', { cred: token, body: { token: b64u(32) } }));
    expect401(await http(r.base, 'GET', 'v1/version', { cred: token }));
    expect401(await http(r.base, 'POST', 'v1/test/clock', { cred: token, body: { advanceMs: 1 } }));
  });
});

// =====================================================================================
// CORS (C22a-02)
// =====================================================================================

describe('CORS for the listed app origins (C22a-02, C22a-03)', () => {
  const preflight = (r: Running, origin: string): Promise<Reply> =>
    http(r.base, 'OPTIONS', 'v1/subscribe', {
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    });

  it('the preflight from a listed origin: 204 with CORS headers, no credential needed', async () => {
    const r = await sender();
    const res = await preflight(r, ORIGIN);
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(String(res.headers['access-control-allow-methods'])).toMatch(/POST/);
    const allowed = String(res.headers['access-control-allow-headers']).toLowerCase();
    expect(allowed).toMatch(/authorization/);
    expect(allowed).toMatch(/content-type/);
  });

  it('the preflight for the queue routes admits PUT and DELETE', async () => {
    const r = await sender();
    const res = await http(r.base, 'OPTIONS', 'v1/subscriptions/abc/queue/occ-1', {
      headers: { origin: ORIGIN, 'access-control-request-method': 'DELETE' },
    });
    expect(res.status).toBe(204);
    const methods = String(res.headers['access-control-allow-methods']);
    expect(methods).toMatch(/PUT/);
    expect(methods).toMatch(/DELETE/);
  });

  it('the preflight from an unlisted origin: 403 without CORS headers', async () => {
    const r = await sender();
    const res = await preflight(r, 'https://elsewhere.example.org');
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-methods']).toBeUndefined();
  });

  it('an actual call from a listed origin carries Access-Control-Allow-Origin', async () => {
    const { r, token } = await fresh();
    const d = device('cors-call');
    const res = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      headers: { origin: ORIGIN },
      body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [] },
    });
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
  });
});

// =====================================================================================
// Status codes (C22a-02)
// =====================================================================================

describe('one status per cause (C22a-02)', () => {
  it('400 for a body the core decoder refuses, or not JSON', async () => {
    const { r, token } = await fresh();
    const d = device('bad-body');
    const res = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [], extra: 1 },
    });
    expect(res.status).toBe(400);
    const notJson = await http(r.base, 'POST', 'v1/notify', { cred: OPERATOR, raw: '{not json' });
    expect(notJson.status).toBe(400);
  });

  it('404 for an unknown route, 405 for a known route with the wrong method', async () => {
    const r = await sender();
    expect((await http(r.base, 'GET', 'v1/nothing-here', { cred: OPERATOR })).status).toBe(404);
    expect((await http(r.base, 'GET', 'v1/notify', { cred: OPERATOR })).status).toBe(405);
  });

  it('413 for a body over 64 KiB', async () => {
    const r = await sender();
    const res = await http(r.base, 'POST', 'v1/notify', {
      cred: OPERATOR,
      raw: `{"x":"${'a'.repeat(70_000)}"}`,
    });
    expect(res.status).toBe(413);
  });

  it('413 for a queue past 1000 items; replacing an id at the cap is not growth', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    const items = Array.from({ length: 800 }, (_, i) => ({
      occurrenceId: `o${String(i)}`,
      deliverAt: FAR_FUTURE,
      ciphertext: 'AA',
    }));
    const rep = await http(r.base, 'PUT', `v1/subscriptions/${d.sub}/queue`, {
      cred: token,
      body: { items },
    });
    expect(rep.status, rep.text).toBeLessThan(300);
    for (let i = 800; i < 1000; i++) {
      const put = await queuePut(r, token, d.sub, `o${String(i)}`, FAR_FUTURE, 'AA');
      expect(put.status).toBeLessThan(300);
    }
    expect((await queuePut(r, token, d.sub, 'o1000', FAR_FUTURE, 'AA')).status).toBe(413);
    expect((await queuePut(r, token, d.sub, 'o5', FAR_FUTURE, 'AB')).status).toBeLessThan(300);
  });
});

// =====================================================================================
// Subscribe and the endpoint rule (C22a-01, C22a-07)
// =====================================================================================

describe('subscribe (C22a-01, C22a-07)', () => {
  it('returns {sub} = base64url SHA-256 of the endpoint, stored in store.json', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    expect(d.sub).toBe(sha256b64u(d.endpoint));
    expect(storeText(r.stateDir)).toContain(d.sub);
  });

  it('the state dir is 0700 and store.json 0600', async () => {
    const { r, token } = await fresh();
    await subscribe(r, token);
    expect(statSync(r.stateDir).mode & 0o777).toBe(0o700);
    expect(statSync(join(r.stateDir, 'store.json')).mode & 0o777).toBe(0o600);
  });

  it('refuses an http: endpoint on a non-loopback host, even in test mode', async () => {
    const { r, token } = await fresh();
    const d = device('plain-http');
    const res = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: {
        subscription: { endpoint: 'http://push.example.org/send/x', keys: d.keys },
        digest: [],
      },
    });
    expect(res.status).toBe(400);
  });

  it('without test mode refuses an http: loopback endpoint and admits https:', async () => {
    const { r, token } = await fresh({ testMode: false });
    const d = device('no-test-mode');
    const loop = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [] },
    });
    expect(loop.status).toBe(400);
    const https = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: {
        subscription: { endpoint: 'https://push.example.org/send/y', keys: d.keys },
        digest: [],
      },
    });
    expect(https.status).toBe(200);
  });
});

// =====================================================================================
// The queue (C22a-01, C22a-04)
// =====================================================================================

describe('queue put / replace / delete, reflected in store.json (C22a-01, C22a-04)', () => {
  it('put stores the item, delete removes it', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    const put = await queuePut(r, token, d.sub, 'occ-put-1', FAR_FUTURE, b64u(64));
    expect(put.status).toBeLessThan(300);
    expect(storeText(r.stateDir)).toContain('occ-put-1');
    const del = await http(r.base, 'DELETE', `v1/subscriptions/${d.sub}/queue/occ-put-1`, {
      cred: token,
    });
    expect(del.status).toBeLessThan(300);
    expect(storeText(r.stateDir)).not.toContain('occ-put-1');
  });

  it('put on an existing id replaces it (the new ciphertext only)', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    const a = b64u(48);
    const b = b64u(48);
    await queuePut(r, token, d.sub, 'occ-same', FAR_FUTURE, a);
    await queuePut(r, token, d.sub, 'occ-same', FAR_FUTURE, b);
    const text = storeText(r.stateDir);
    expect(text).toContain(b);
    expect(text).not.toContain(a);
  });

  it('whole replace drops every old item and stores the new ones', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await queuePut(r, token, d.sub, 'occ-old-1', FAR_FUTURE, b64u(32));
    await queuePut(r, token, d.sub, 'occ-old-2', FAR_FUTURE, b64u(32));
    const res = await http(r.base, 'PUT', `v1/subscriptions/${d.sub}/queue`, {
      cred: token,
      body: { items: [{ occurrenceId: 'occ-new-1', deliverAt: FAR_FUTURE, ciphertext: b64u(32) }] },
    });
    expect(res.status).toBeLessThan(300);
    const text = storeText(r.stateDir);
    expect(text).toContain('occ-new-1');
    expect(text).not.toContain('occ-old-1');
    expect(text).not.toContain('occ-old-2');
  });

  it('a sub created under another token is 404 on every queue route, its items untouched', async () => {
    const r = await sender();
    const tokenA = b64u(32);
    const tokenB = b64u(32);
    await registerToken(r, tokenA, 'a');
    await registerToken(r, tokenB, 'b');
    const d = await subscribe(r, tokenA);
    await queuePut(r, tokenA, d.sub, 'occ-mine', FAR_FUTURE, b64u(32));
    expect((await queuePut(r, tokenB, d.sub, 'occ-theirs', FAR_FUTURE, b64u(32))).status).toBe(404);
    const del = await http(r.base, 'DELETE', `v1/subscriptions/${d.sub}/queue/occ-mine`, {
      cred: tokenB,
    });
    expect(del.status).toBe(404);
    const rep = await http(r.base, 'PUT', `v1/subscriptions/${d.sub}/queue`, {
      cred: tokenB,
      body: { items: [] },
    });
    expect(rep.status).toBe(404);
    const text = storeText(r.stateDir);
    expect(text).toContain('occ-mine');
    expect(text).not.toContain('occ-theirs');
  });

  it('an unknown sub is 404', async () => {
    const { r, token } = await fresh();
    const res = await queuePut(r, token, sha256b64u('nowhere'), 'occ-1', FAR_FUTURE, b64u(32));
    expect(res.status).toBe(404);
  });
});

// =====================================================================================
// Token rotation (C22a-05)
// =====================================================================================

describe('token registration rotates per pairing slot (C22a-05)', () => {
  it('re-registration deletes the old token’s subscriptions and queue; nothing is sent to them', async () => {
    const { r, token: oldToken } = await fresh();
    const d = await subscribe(r, oldToken);
    await queuePut(r, oldToken, d.sub, 'occ-rotated', inAnHour(), b64u(32));
    await registerToken(r, b64u(32));
    const text = storeText(r.stateDir);
    expect(text).not.toContain(d.sub);
    expect(text).not.toContain('occ-rotated');
    expect(text).not.toContain(oldToken);
    await notify(r);
    await advance(r, 2 * HOUR);
    expect(fake.to(d.name)).toHaveLength(0);
  });

  it('the store keeps only the token’s SHA-256, never the token', async () => {
    const { r, token } = await fresh();
    await subscribe(r, token);
    expect(storeText(r.stateDir)).not.toContain(token);
  });

  it('rotating one pairing slot leaves another slot’s token live', async () => {
    const r = await sender();
    const a = b64u(32);
    await registerToken(r, a, 'a');
    await registerToken(r, b64u(32), 'b');
    await registerToken(r, b64u(32), 'b');
    const d = await subscribe(r, a);
    expect(d.sub).toBe(sha256b64u(d.endpoint));
  });
});

// =====================================================================================
// Notify and coalescing (C22a-06, C22a-08, C22a-09)
// =====================================================================================

describe('notify: data-updated, coalesced to one per N minutes (C22a-06)', () => {
  const dataUpdated = (r: Running): LogLine[] =>
    deliveryLog(r.stateDir).filter((l) => l.kind === 'data-updated');

  it('two notifies within N minutes → one send in the delivery log', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    const first = await notify(r);
    const second = await notify(r);
    expect(first.status).toBe(200);
    expect(first.json?.['coalesced']).toBe(false);
    expect(second.json?.['coalesced']).toBe(true);
    await waitFor(() => deliveryLog(r.stateDir).length > 0);
    const lines = dataUpdated(r);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.sub).toBe(d.sub);
    expect(fake.to(d.name)).toHaveLength(1);
  });

  it('the trailing send fires at the window’s end, and only one per window', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await notify(r);
    await notify(r);
    await notify(r);
    await waitFor(() => fake.to(d.name).length > 0);
    await advance(r, 14 * MIN);
    expect(dataUpdated(r)).toHaveLength(1);
    await advance(r, 2 * MIN);
    expect(dataUpdated(r)).toHaveLength(2);
    await advance(r, 30 * MIN);
    expect(dataUpdated(r)).toHaveLength(2);
    expect(fake.to(d.name)).toHaveLength(2);
  });

  it('a notify after the window has passed sends at once again', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await notify(r);
    await waitFor(() => fake.to(d.name).length > 0);
    await advance(r, 16 * MIN);
    const res = await notify(r);
    expect(res.json?.['coalesced']).toBe(false);
    await waitFor(() => fake.to(d.name).length > 1);
    expect(fake.to(d.name)).toHaveLength(2);
  });

  it('--coalesce-minutes sets N', async () => {
    const { r, token } = await fresh({ coalesceMinutes: 2 });
    const d = await subscribe(r, token);
    await notify(r);
    await notify(r);
    await waitFor(() => fake.to(d.name).length > 0);
    await advance(r, 2 * MIN + 1000);
    expect(fake.to(d.name)).toHaveLength(2);
  });

  it('reaches every subscription under every live token', async () => {
    const r = await sender();
    const a = b64u(32);
    const b = b64u(32);
    await registerToken(r, a, 'a');
    await registerToken(r, b, 'b');
    const all = [await subscribe(r, a), await subscribe(r, a), await subscribe(r, b)];
    await notify(r);
    await waitFor(() => all.every((d) => fake.to(d.name).length > 0));
    for (const d of all) expect(fake.to(d.name), d.name).toHaveLength(1);
  });

  it('the push: Urgency high, TTL 600, aes128gcm, VAPID, an encrypted {"kind":"data-updated"}', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await notify(r);
    await waitFor(() => fake.to(d.name).length > 0);
    const push = fake.to(d.name)[0];
    expect(push?.method).toBe('POST');
    expect(push?.headers['urgency']).toBe('high');
    expect(push?.headers['ttl']).toBe('600');
    expect(push?.headers['content-encoding']).toBe('aes128gcm');
    expectVapid(push?.headers['authorization']);
    expect(JSON.parse(decrypt(push?.body ?? Buffer.alloc(0), d.ua, d.auth))).toEqual({
      kind: 'data-updated',
    });
  });
});

// =====================================================================================
// The delivery loop, test clock (C22a-07, C22a-08)
// =====================================================================================

describe('the delivery loop on the test clock (C22a-07, C22a-08)', () => {
  it('a stored item is delivered once the clock passes its time, without real time passing', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    const ct = crypto.randomBytes(120);
    const started = Date.now();
    await queuePut(r, token, d.sub, 'occ-due', inAnHour(), ct.toString('base64url'));
    await advance(r, 30 * MIN);
    expect(fake.to(d.name)).toHaveLength(0);
    expect(deliveryLog(r.stateDir)).toHaveLength(0);
    await advance(r, 31 * MIN);
    expect(Date.now() - started).toBeLessThan(10_000);
    const lines = deliveryLog(r.stateDir);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      kind: 'sealed',
      sub: d.sub,
      occurrenceId: 'occ-due',
      status: 201,
    });
    expect(Number.isNaN(Date.parse(lines[0]?.at ?? ''))).toBe(false);
    expect(fake.to(d.name)[0]?.body.equals(ct)).toBe(true);
    expect(storeText(r.stateDir)).not.toContain('occ-due');
  });

  it('a sealed send: Urgency high, TTL 3600, aes128gcm, VAPID for the endpoint’s origin', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await queuePut(r, token, d.sub, 'occ-hdr', inAnHour(), b64u(100));
    await advance(r, 2 * HOUR);
    const push = fake.to(d.name)[0];
    expect(push?.headers['urgency']).toBe('high');
    expect(push?.headers['ttl']).toBe('3600');
    expect(push?.headers['content-encoding']).toBe('aes128gcm');
    expectVapid(push?.headers['authorization']);
  });

  it('a deleted item is never sent', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await queuePut(r, token, d.sub, 'occ-gone', inAnHour(), b64u(100));
    await http(r.base, 'DELETE', `v1/subscriptions/${d.sub}/queue/occ-gone`, { cred: token });
    await advance(r, 2 * HOUR);
    expect(fake.to(d.name)).toHaveLength(0);
  });

  it('digest instants are delivered by the loop: an encrypted {"kind":"digest"} at each', async () => {
    const { r, token } = await fresh();
    const now = Date.now();
    const digest = [new Date(now + HOUR).toISOString(), new Date(now + 3 * HOUR).toISOString()];
    const d = await subscribe(r, token, digest);
    await advance(r, 90 * MIN);
    const digests = (): LogLine[] => deliveryLog(r.stateDir).filter((l) => l.kind === 'digest');
    expect(digests()).toHaveLength(1);
    expect(digests()[0]).toMatchObject({ kind: 'digest', sub: d.sub, status: 201 });
    const push = fake.to(d.name)[0];
    expect(push?.headers['urgency']).toBe('high');
    expect(push?.headers['ttl']).toBe('3600');
    expect(JSON.parse(decrypt(push?.body ?? Buffer.alloc(0), d.ua, d.auth))).toEqual({
      kind: 'digest',
    });
    await advance(r, 2 * HOUR);
    expect(digests()).toHaveLength(2);
  });

  it('a push-service 410 deletes the subscription', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await queuePut(r, token, d.sub, 'occ-410', inAnHour(), b64u(64));
    fake.respond(d.name, 410);
    await notify(r);
    await waitFor(() => deliveryLog(r.stateDir).length > 0);
    expect(deliveryLog(r.stateDir)[0]).toMatchObject({
      kind: 'data-updated',
      sub: d.sub,
      status: 410,
    });
    const text = storeText(r.stateDir);
    expect(text).not.toContain(d.sub);
    expect(text).not.toContain('occ-410');
    await advance(r, 2 * HOUR);
    expect(fake.to(d.name)).toHaveLength(1);
  });

  it('a 5xx is retried and logged per attempt; a later success delivers once', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await queuePut(r, token, d.sub, 'occ-retry', inAnHour(), b64u(64));
    fake.respond(d.name, 503);
    await advance(r, 61 * MIN);
    const failed = deliveryLog(r.stateDir).filter((l) => l.status === 503);
    expect(failed.length).toBeGreaterThanOrEqual(1);
    fake.respond(d.name, 201);
    await advance(r, 2 * HOUR);
    const ok = deliveryLog(r.stateDir).filter(
      (l) => l.occurrenceId === 'occ-retry' && l.status === 201,
    );
    expect(ok).toHaveLength(1);
    expect(storeText(r.stateDir)).not.toContain('occ-retry');
  });

  it('retries stop 24 h past the item’s time, and the item is dropped', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token);
    await queuePut(r, token, d.sub, 'occ-drop', inAnHour(), b64u(64));
    fake.respond(d.name, 500);
    await advance(r, 26 * HOUR);
    expect(storeText(r.stateDir)).not.toContain('occ-drop');
    fake.respond(d.name, 201);
    const before = fake.to(d.name).length;
    expect(before).toBeGreaterThanOrEqual(1);
    await advance(r, 6 * HOUR);
    expect(fake.to(d.name)).toHaveLength(before);
  });

  it('the test-clock route is absent without --test-mode', async () => {
    const r = await sender({ testMode: false });
    const res = await http(r.base, 'POST', 'v1/test/clock', {
      cred: OPERATOR,
      body: { advanceMs: 1 },
    });
    expect(res.status).toBe(404);
  });
});

// =====================================================================================
// The sha route, in process (C22a-10)
// =====================================================================================

const HEAD = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();

describe('GET v1/version (C22a-10)', () => {
  it('returns {sha}: the full 40-hex sha of this checkout', async () => {
    const r = await sender();
    const res = await http(r.base, 'GET', 'v1/version', { cred: OPERATOR });
    expect(res.status).toBe(200);
    expect(HEAD).toMatch(/^[0-9a-f]{40}$/);
    expect(res.json).toEqual({ sha: HEAD });
  });
});

// =====================================================================================
// Configuration: secrets from the environment (C22a-03)
// =====================================================================================

describe('secrets come from the environment; start is refused without them (C22a-03)', () => {
  for (const name of Object.keys(ENV) as (keyof typeof ENV)[]) {
    it(`startSender refuses without ${name}, naming it and no value`, async () => {
      const env: Record<string, string | undefined> = { ...ENV };
      Reflect.deleteProperty(env, name);
      const err = await startSender({
        stateDir: join(tempDir(), 'state'),
        port: await freePort(),
        testMode: true,
        env,
      }).then(
        (s) => {
          open.push(s);
          return undefined;
        },
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).toContain(name);
      for (const v of [VAPID.d, ENV.TRIP_SENDER_OPERATOR_SHA256]) {
        expect(message).not.toContain(v);
      }
    });
  }

  it('trip reminders serve with no secrets in the environment exits non-zero naming the variable', async () => {
    const saved: Record<string, string | undefined> = {};
    for (const k of Object.keys(ENV)) {
      saved[k] = process.env[k];
      Reflect.deleteProperty(process.env, k);
    }
    try {
      const res = await run([
        'reminders',
        'serve',
        '--json',
        '--state-dir',
        join(tempDir(), 'state'),
        '--port',
        String(await freePort()),
      ]);
      expect(res.code).not.toBe(0);
      expect(res.stdout + res.stderr).toContain('TRIP_VAPID_PRIVATE_KEY');
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    }
  });
});

describe('trip reminders keygen (C22a-03)', () => {
  it('prints {privateKey, publicKey}: a 32-byte d and its uncompressed P-256 point, base64url', async () => {
    const res = await run(['reminders', 'keygen', '--json']);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const out = JSON.parse(res.stdout) as { privateKey: string; publicKey: string };
    expect(Object.keys(out).sort()).toEqual(['privateKey', 'publicKey']);
    expect(out.privateKey).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(out.privateKey, 'base64url')).toHaveLength(32);
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(out.privateKey, 'base64url'));
    expect(out.publicKey).toBe(ecdh.getPublicKey('base64url'));
    const derive = exportedCore('vapidPublicKey') as (d: string) => Promise<string>;
    expect(await derive(out.privateKey)).toBe(out.publicKey);
  });

  it('two runs give two different keys', async () => {
    const a = JSON.parse((await run(['reminders', 'keygen', '--json'])).stdout) as Obj;
    const b = JSON.parse((await run(['reminders', 'keygen', '--json'])).stdout) as Obj;
    expect(a['privateKey']).not.toBe(b['privateKey']);
  });
});

describe('trip reminders operator-init and push-operator.json (C22a-03)', () => {
  const tokenIn = (dir: string): string =>
    (JSON.parse(readFileSync(join(dir, 'push-operator.json'), 'utf8')) as { token: string }).token;

  it('writes push-operator.json {token} at 0600 and prints its SHA-256, never the token', async () => {
    const dir = tempDir();
    const res = await run(['reminders', 'operator-init', '--json', '--config-dir', dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const path = join(dir, 'push-operator.json');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const doc = JSON.parse(readFileSync(path, 'utf8')) as Obj;
    expect(Object.keys(doc)).toEqual(['token']);
    const token = tokenIn(dir);
    expect(Buffer.from(token, 'base64url').length).toBeGreaterThanOrEqual(32);
    expect(res.stdout).toContain(sha256hex(token));
    expect(res.stdout + res.stderr).not.toContain(token);
  });

  it('refuses to overwrite an existing push-operator.json', async () => {
    const dir = tempDir();
    expect((await run(['reminders', 'operator-init', '--json', '--config-dir', dir])).code).toBe(0);
    const path = join(dir, 'push-operator.json');
    const before = readFileSync(path, 'utf8');
    const again = await run(['reminders', 'operator-init', '--json', '--config-dir', dir]);
    expect(again.code).not.toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('readPushOperator reads the token, and refuses a group/other-readable file unread', async () => {
    const dir = tempDir();
    await run(['reminders', 'operator-init', '--json', '--config-dir', dir]);
    type Read = { ok: true; token: string } | { ok: false; reason: string };
    const read = exportedCli('readPushOperator') as (d: string) => Read;
    const token = tokenIn(dir);
    expect(read(dir)).toEqual({ ok: true, token });
    chmodSync(join(dir, 'push-operator.json'), 0o644);
    const refused = read(dir);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).not.toContain(token);
  });

  it('a credential made by operator-init is admitted by a sender given its hash', async () => {
    const dir = tempDir();
    await run(['reminders', 'operator-init', '--json', '--config-dir', dir]);
    const token = tokenIn(dir);
    const r = await sender({ env: { ...ENV, TRIP_SENDER_OPERATOR_SHA256: sha256hex(token) } });
    expect((await http(r.base, 'GET', 'v1/version', { cred: token })).status).toBe(200);
    expect((await http(r.base, 'GET', 'v1/version', { cred: OPERATOR })).status).toBe(401);
  });
});

// =====================================================================================
// Log hygiene (C22a-11)
// =====================================================================================

describe('no secret in the delivery log (C22a-04, C22a-11)', () => {
  it('a run’s delivery log carries no token, credential, key, endpoint URL or ciphertext', async () => {
    const { r, token } = await fresh();
    const d = await subscribe(r, token, [inAnHour()]);
    const ct = b64u(200);
    await queuePut(r, token, d.sub, 'occ-hyg', inAnHour(), ct);
    await notify(r);
    await advance(r, 2 * HOUR);
    const text = readFileSync(join(r.stateDir, 'delivery-log.jsonl'), 'utf8');
    expect(deliveryLog(r.stateDir).length).toBeGreaterThanOrEqual(3);
    for (const secret of [token, OPERATOR, VAPID.d, d.endpoint, ct, d.keys.auth, d.keys.p256dh]) {
      expect(text).not.toContain(secret);
    }
    const allowed = ['at', 'kind', 'sub', 'occurrenceId', 'status'];
    for (const line of deliveryLog(r.stateDir)) {
      for (const key of Object.keys(line)) expect(allowed).toContain(key);
    }
  });
});

// =====================================================================================
// The real bundle, spawned (C22a-10, C22a-11)
// =====================================================================================

describe('node trip.mjs reminders serve: the build’s sha, readiness, shutdown (C22a-10, C22a-11)', () => {
  let outfile = '';
  let built: ReturnType<typeof spawnSync> | undefined;

  beforeAll(() => {
    outfile = join(tempDir('trip-c22a-bundle-'), 'trip.mjs');
    built = spawnSync(
      process.execPath,
      [join(ROOT, 'packages', 'cli', 'scripts', 'bundle.mjs'), '--outfile', outfile],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );
  }, 150_000);

  interface Spawned {
    child: ChildProcess;
    out: () => string;
    exited: Promise<number | null>;
  }
  async function spawnServe(port: number): Promise<Spawned> {
    expect(built?.status, String(built?.stderr ?? '')).toBe(0);
    let out = '';
    const args = [
      outfile,
      'reminders',
      'serve',
      '--state-dir',
      join(tempDir(), 'state'),
      '--port',
      String(port),
      '--test-mode',
      '--origin',
      ORIGIN,
    ];
    const child = spawn(process.execPath, args, {
      cwd: tmpdir(),
      env: { PATH: process.env['PATH'] ?? '', ...ENV },
    });
    child.stdout.on('data', (c: Buffer) => {
      out += c.toString();
    });
    child.stderr.on('data', (c: Buffer) => {
      out += c.toString();
    });
    const exited = new Promise<number | null>((resolve) => {
      child.on('exit', (code) => {
        resolve(code);
      });
    });
    await waitFor(() => out.includes('listening'), 15_000);
    return { child, out: () => out, exited };
  }

  it('prints listening <url>; GET v1/version with the operator credential returns git rev-parse HEAD; SIGTERM exits 0', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${String(port)}`;
    const { child, out, exited } = await spawnServe(port);
    try {
      expect(out()).toContain(`listening ${base}`);
      const res = await http(base, 'GET', 'v1/version', { cred: OPERATOR });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ sha: HEAD });
    } finally {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);
  }, 60_000);

  it('stdout and stderr carry no token, credential, key or endpoint over a run', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${String(port)}`;
    const { child, out, exited } = await spawnServe(port);
    const token = b64u(32);
    const d = device('bundle-hygiene');
    try {
      await http(base, 'POST', 'v1/tokens', { cred: OPERATOR, body: { token } });
      await http(base, 'POST', 'v1/subscribe', {
        cred: token,
        body: { subscription: { endpoint: d.endpoint, keys: d.keys }, digest: [] },
      });
      await http(base, 'POST', 'v1/notify', { cred: OPERATOR, body: {} });
      await http(base, 'GET', 'v1/version', { cred: b64u(32) });
      await waitFor(() => fake.to(d.name).length > 0);
      expect(fake.to(d.name)).toHaveLength(1);
    } finally {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);
    for (const secret of [token, OPERATOR, VAPID.d, d.endpoint]) {
      expect(out()).not.toContain(secret);
    }
  }, 60_000);
});

// =====================================================================================
// Review fixes, round 1 (COR-1..5, SEC-1..5)
// =====================================================================================

/** 0x04 then 64 bytes that are not a point on P-256. */
const OFF_CURVE = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');

describe('a p256dh off the curve (COR-1, SEC-2)', () => {
  it('subscribe refuses it with 400 and stores nothing', async () => {
    const { r, token } = await fresh();
    const d = device('off-curve');
    const res = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: {
        subscription: { endpoint: d.endpoint, keys: { ...d.keys, p256dh: OFF_CURVE } },
        digest: [],
      },
    });
    expect(res.status, res.text).toBe(400);
    expect(storeText(r.stateDir)).not.toContain(sha256b64u(d.endpoint));
  });

  /** A store holding a bad-key subscription first, as one written before the check could. */
  async function withBadSub(digestAt: string): Promise<{
    r: Running;
    token: string;
    good: Device;
    badSub: string;
  }> {
    const first = await fresh();
    const good = await subscribe(first.r, first.token);
    await first.r.sender.close();
    open.splice(open.indexOf(first.r.sender), 1);
    const path = join(first.r.stateDir, 'store.json');
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { subs: Obj[] };
    const goodRec = doc.subs[0] ?? {};
    const badEndpoint = fake.endpoint('bad-key');
    const badSub = sha256b64u(badEndpoint);
    doc.subs.unshift({
      ...goodRec,
      sub: badSub,
      endpoint: badEndpoint,
      keys: { p256dh: OFF_CURVE, auth: b64u(16) },
      digest: [{ at: digestAt, attempts: 0 }],
      queue: [],
    });
    writeFileSync(path, JSON.stringify(doc), { mode: 0o600 });
    const r = await sender({ stateDir: first.r.stateDir });
    return { r, token: first.token, good, badSub };
  }

  it('notify still reaches every other subscription and answers 200', async () => {
    const { r, good, badSub } = await withBadSub(FAR_FUTURE);
    const res = await notify(r);
    expect(res.status, res.text).toBe(200);
    expect(res.json?.['sent']).toBe(1);
    expect(fake.to(good.name)).toHaveLength(1);
    const bad = deliveryLog(r.stateDir).filter((l) => l.sub === badSub);
    expect(bad).toHaveLength(1);
    expect(bad[0]?.status).toBe('encrypt-error');
  });

  it('the delivery loop skips the bad push, delivers later ones, and re-arms', async () => {
    const { r, token, good, badSub } = await withBadSub(inAnHour());
    const ct = crypto.randomBytes(64);
    const later = new Date(Date.now() + 2 * HOUR).toISOString();
    await queuePut(r, token, good.sub, 'occ-after-bad', later, ct.toString('base64url'));
    await advance(r, 3 * HOUR);
    expect(fake.to(good.name).some((p) => p.body.equals(ct))).toBe(true);
    const text = storeText(r.stateDir);
    expect(text).not.toContain('occ-after-bad');
    expect(JSON.stringify((JSON.parse(text) as { subs: Obj[] }).subs[0]?.['digest'])).toBe('[]');
    expect(deliveryLog(r.stateDir).find((l) => l.sub === badSub)?.status).toBe('encrypt-error');
    const ct2 = crypto.randomBytes(64);
    const again = new Date(Date.now() + 5 * HOUR).toISOString();
    await queuePut(r, token, good.sub, 'occ-next', again, ct2.toString('base64url'));
    await advance(r, 3 * HOUR);
    expect(fake.to(good.name).some((p) => p.body.equals(ct2))).toBe(true);
  });
});

describe('sends never follow a redirect (SEC-1)', () => {
  it('a 307 from the push service is logged as a failure and not followed', async () => {
    const target = fake.endpoint('redirect-target');
    const redirector = createServer((req, res) => {
      req.resume();
      res.statusCode = 307;
      res.setHeader('Location', target);
      res.end();
    });
    await new Promise<void>((resolve) => {
      redirector.listen(0, '127.0.0.1', resolve);
    });
    try {
      const addr = redirector.address();
      const port = addr !== null && typeof addr === 'object' ? addr.port : 0;
      const { r, token } = await fresh();
      const d = device('redirected');
      const endpoint = `http://127.0.0.1:${String(port)}/push/redirected`;
      const sub = await http(r.base, 'POST', 'v1/subscribe', {
        cred: token,
        body: { subscription: { endpoint, keys: d.keys }, digest: [] },
      });
      expect(sub.status, sub.text).toBe(200);
      const res = await notify(r);
      expect(res.status).toBe(200);
      expect(res.json?.['sent']).toBe(0);
      expect(fake.to('redirect-target')).toHaveLength(0);
      expect(deliveryLog(r.stateDir).map((l) => l.status)).toEqual([307]);
    } finally {
      redirector.closeAllConnections();
      await new Promise<void>((resolve) => {
        redirector.close(() => {
          resolve();
        });
      });
    }
  });
});

describe('subscribe never takes over another token’s subscription (SEC-3)', () => {
  it('the same endpoint under another token is 404, the first token’s record unchanged', async () => {
    const r = await sender();
    const tokenA = b64u(32);
    const tokenB = b64u(32);
    await registerToken(r, tokenA, 'a');
    await registerToken(r, tokenB, 'b');
    const d = await subscribe(r, tokenA);
    await queuePut(r, tokenA, d.sub, 'occ-a', FAR_FUTURE, b64u(32));
    const before = storeText(r.stateDir);
    const other = device('takeover');
    const res = await http(r.base, 'POST', 'v1/subscribe', {
      cred: tokenB,
      body: { subscription: { endpoint: d.endpoint, keys: other.keys }, digest: [] },
    });
    expect(res.status, res.text).toBe(404);
    expect(storeText(r.stateDir)).toBe(before);
    expect((await queuePut(r, tokenA, d.sub, 'occ-a2', FAR_FUTURE, b64u(32))).status).toBe(204);
  });
});

describe('outside test mode, https: endpoints on internal literal hosts are refused (SEC-4)', () => {
  /** An https: endpoint on `host` (a URL-style hostname, IPv6 bracketed). */
  const httpsAt = (host: string): string =>
    Object.assign(new URL('https://push.example.org/push/x'), { hostname: host }).href;
  const refusedHosts = [
    '127.0.0.1',
    '127.8.9.10',
    'localhost',
    'app.localhost',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.10',
    '169.254.169.254',
    '0.0.0.0',
    '[::1]',
    '[::]',
    '[fd00::1]',
    '[fc00::1]',
    '[fe80::1]',
    '[::ffff:127.0.0.1]',
    '[::ffff:10.1.2.3]',
  ];
  it('refuses loopback, private, link-local, unspecified and localhost hosts with 400', async () => {
    const { r, token } = await fresh({ testMode: false });
    const d = device('ssrf');
    for (const host of refusedHosts) {
      const res = await http(r.base, 'POST', 'v1/subscribe', {
        cred: token,
        body: { subscription: { endpoint: httpsAt(host), keys: d.keys }, digest: [] },
      });
      expect(res.status, host).toBe(400);
    }
  });
  it('admits public hosts, including the neighbours of the private ranges', async () => {
    const { r, token } = await fresh({ testMode: false });
    for (const host of ['push.example.org', '172.32.0.1', '192.169.0.1', '[2001:db8::1]']) {
      const d = device(`public-${host}`);
      const res = await http(r.base, 'POST', 'v1/subscribe', {
        cred: token,
        body: { subscription: { endpoint: httpsAt(host), keys: d.keys }, digest: [] },
      });
      expect(res.status, host).toBe(200);
    }
  });
});

describe('a per-token subscription cap (SEC-5)', () => {
  it('the 33rd new subscription is 413; re-subscribing an existing endpoint stays allowed', async () => {
    const { r, token } = await fresh();
    const cap = exportedCore('PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN') as number;
    expect(cap).toBe(32);
    const subs: Device[] = [];
    for (let i = 0; i < cap; i++) subs.push(await subscribe(r, token));
    const extra = device('over-cap');
    const over = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: { subscription: { endpoint: extra.endpoint, keys: extra.keys }, digest: [] },
    });
    expect(over.status, over.text).toBe(413);
    expect(storeText(r.stateDir)).not.toContain(sha256b64u(extra.endpoint));
    const first = subs[0];
    const again = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: { subscription: { endpoint: first?.endpoint, keys: first?.keys }, digest: [] },
    });
    expect(again.status, again.text).toBe(200);
    const tokenB = b64u(32);
    await registerToken(r, tokenB, 'other');
    await subscribe(r, tokenB);
  });
});

describe('subscribe takes the browser’s PushSubscription.toJSON() (COR-3)', () => {
  it('admits expirationTime null and drops it from the store', async () => {
    const { r, token } = await fresh();
    const d = device('to-json');
    const res = await http(r.base, 'POST', 'v1/subscribe', {
      cred: token,
      body: {
        subscription: { endpoint: d.endpoint, expirationTime: null, keys: d.keys },
        digest: [],
      },
    });
    expect(res.status, res.text).toBe(200);
    expect(storeText(r.stateDir)).not.toContain('expirationTime');
  });
});

describe('the sha is read once, at start (COR-4)', () => {
  it('resolveAppSha: a defined sha wins; a bundle defined as null is null without git; unbundled falls back to git', () => {
    const sha = 'a'.repeat(40);
    let gitCalls = 0;
    const git = (): string => {
      gitCalls += 1;
      return 'b'.repeat(40);
    };
    expect(resolveAppSha(sha, git)).toBe(sha);
    expect(resolveAppSha(null, git)).toBeNull();
    expect(gitCalls).toBe(0);
    expect(resolveAppSha(undefined, git)).toBe('b'.repeat(40));
    expect(gitCalls).toBe(1);
  });

  it('startSender reads the sha before any request, and version reports that one value', async () => {
    let calls = 0;
    const r = await sender({
      appSha: () => {
        calls += 1;
        return calls === 1 ? 'c'.repeat(40) : 'd'.repeat(40);
      },
    });
    expect(calls).toBe(1);
    for (let i = 0; i < 2; i++) {
      const res = await http(r.base, 'GET', 'v1/version', { cred: OPERATOR });
      expect(res.json).toEqual({ sha: 'c'.repeat(40) });
    }
    expect(calls).toBe(1);
  });
});

describe('a request far past the body cap (COR-5)', () => {
  it('gets its 413, and the server keeps serving', async () => {
    const r = await sender();
    const res = await http(r.base, 'POST', 'v1/notify', {
      cred: OPERATOR,
      raw: `{"x":"${'a'.repeat(2 * 1024 * 1024)}"}`,
    });
    expect(res.status).toBe(413);
    const after = await http(r.base, 'GET', 'v1/version', { cred: OPERATOR });
    expect(after.status).toBe(200);
  }, 20_000);
});
