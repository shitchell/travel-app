/**
 * The live layer's e2e support (plan v0.2 C20 part B; spec H13-H15; DESIGN §12.3, §12.5):
 *
 * - `buildRelayApp(broker)`: a test build of the app whose `config.json` names the test broker's
 *   websockets listener as its relay, so the CSP's `connect-src` and the runtime allowlist admit
 *   `ws://127.0.0.1:<port>` (the shared `dist-test/` has the empty config and admits no relay).
 *   It runs `vite build --mode test` directly, never `build:test`: that runs `gen-tokens.mjs`,
 *   which writes the shared `src/tokens.css`. The build goes to a temp dir (`TRIP_OUT_DIR`).
 * - `makeJoinCode(broker)`: a synthetic `trip1:` join code with a fresh room and key and a relay
 *   block for the broker (core `encodeJoinCode`).
 * - `standIn(broker, code)`: a Node `MqttTransport` in the same room (a stand-in phone or CLI),
 *   over the broker's plain MQTT listener; `rawClient(broker)`: an mqtt.js client that publishes
 *   bytes as given (unsealed garbage, or an empty retained payload to clear a topic).
 * - face B reads C20 adds (`state.transport()`, `state.bundle()`), read through the bridge; they
 *   throw a clear error while the bridge lacks them.
 * - bundles for the "which bundle wins" cases: a higher-watermark one (the fixture plus one op
 *   line, folded and built on an in-memory mock) and a tie (B1 with the trip renamed and its
 *   `version` recomputed).
 *
 * Synthetic data only: the demo fixture, a synthetic relay user and password, random rooms.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import * as core from '@trip/core';
import { startMosquitto, type Mosquitto } from '../../support/mosquitto.js';
import { BUNDLE_PATH, foldAndBuild, readDataDir, seedFiles, type MockRepo } from './fold-build.js';
import { USER, TRIP, TRIP_NAME } from './app.js';
import { ROOT } from './spawn.js';

export { startMosquitto, type Mosquitto };

/** The Web Lock one browsing context holds while it owns the MQTT connection (H13). */
export const TRANSPORT_LOCK = 'trip-mqtt';

/** A synthetic relay login (the test broker allows anonymous access and ignores it). */
const RELAY_USER = 'synthetic-relay-user';
const RELAY_PASS = 'synthetic-relay-pass';

// ---------- the per-config build ----------

export interface RelayBuild {
  /** The build's output dir (serve it with `startApp({dir})`). */
  dir: string;
  /** The assembled `config.json` the build read. */
  config: Record<string, unknown>;
  /** Every built JS file (relative to `dir`) that carries mqtt.js (`mqttjs_`, its client-id prefix). */
  mqttChunks: string[];
  /** The entry chunks `index.html` loads (relative to `dir`). */
  entryChunks: string[];
  remove(): void;
}

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.js'))
    .map((f) => f.split('\\').join('/'));
}

/**
 * Builds the app in test mode with `config.json` = `{v: 1, relay: {url: broker.wsUrl}}` into a
 * temp dir. Throws with vite's output when the build fails.
 */
export async function buildRelayApp(broker: Mosquitto): Promise<RelayBuild> {
  const scratch = mkdtempSync(join(tmpdir(), 'trip-relay-app-'));
  const config = { v: 1, relay: { url: broker.wsUrl } };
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
      `buildRelayApp: vite build exited ${String(res.code)}:\n${res.out.slice(-3000)}`,
    );
  }
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const entryChunks = [...html.matchAll(/<script[^>]*\ssrc="\.?\/?([^"]+\.js)"/g)].map(
    (m) => m[1] ?? '',
  );
  const mqttChunks = jsFiles(dir).filter((f) =>
    readFileSync(join(dir, f), 'utf8').includes('mqttjs_'),
  );
  return {
    dir,
    config,
    mqttChunks,
    entryChunks,
    remove: () => {
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}

// ---------- join codes ----------

export interface MadeJoinCode {
  /** The `trip1:` text a user pastes. */
  text: string;
  code: core.JoinCode & { relay: core.JoinCodeRelay };
  topics: { bundle: string; ops: string; ack: string };
}

/** A join code for a fresh random room and key, with a relay block for the broker's websockets. */
export function makeJoinCode(broker: Mosquitto): MadeJoinCode {
  const code = {
    v: 1 as const,
    relay: { url: broker.wsUrl, user: RELAY_USER, pass: RELAY_PASS },
    room: randomBytes(16).toString('base64url'),
    key: randomBytes(32).toString('base64url'),
  };
  return { text: core.encodeJoinCode(code), code, topics: core.roomTopics(code) };
}

/** Pastes `text` in the pairing screen's paste field ("Token or code") and presses "Connect". */
export async function pasteJoinCode(page: Page, baseUrl: string, text: string): Promise<void> {
  await page.goto(new URL('#/pair', baseUrl).href);
  await page.getByRole('textbox', { name: 'Token or code' }).fill(text);
  await page.getByRole('button', { name: 'Connect' }).click();
}

// ---------- Node clients ----------

type MqttModule = { connect: core.MqttConnect };
/** mqtt.js as the CLI resolves it (pinned 5.16.1; not a root dependency). */
export const mqtt = createRequire(join(ROOT, 'packages', 'cli', 'package.json'))(
  'mqtt',
) as MqttModule & {
  connect: (url: string, opts?: object) => RawClient;
};

export interface RawClient {
  on(event: string, cb: (...args: unknown[]) => void): unknown;
  publish(
    topic: string,
    payload: Uint8Array | string,
    opts: { qos: 0 | 1; retain?: boolean },
    cb: (err?: Error) => void,
  ): unknown;
  end(force?: boolean, opts?: object, cb?: () => void): unknown;
}

/** A plain mqtt.js client on the broker's MQTT listener, connected. */
export async function rawClient(broker: Mosquitto): Promise<RawClient> {
  const client = mqtt.connect(broker.mqttUrl, {
    clientId: `e2e-raw-${randomBytes(4).toString('hex')}`,
  });
  await new Promise<void>((resolve, reject) => {
    client.on('connect', () => {
      resolve();
    });
    client.on('error', (err) => {
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
  return client;
}

export function rawPublish(
  client: RawClient,
  topic: string,
  payload: Uint8Array | string,
  retain = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    client.publish(topic, payload, { qos: 1, retain }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/** A Node `MqttTransport` in the code's room (its own device, so its own client id). */
export async function standIn(broker: Mosquitto, made: MadeJoinCode): Promise<core.MqttTransport> {
  const device = `01JE2E${randomBytes(10).toString('hex').toUpperCase().slice(0, 20)}`;
  const t = new core.MqttTransport({ connect: mqtt.connect, device });
  await t.connect(made.code.room, {
    key: made.code.key,
    creds: { ...made.code.relay, url: broker.mqttUrl },
  });
  return t;
}

// ---------- face B reads C20 adds ----------

export interface TransportView {
  lock: 'held' | 'waiting' | 'none';
  connected: boolean;
}
export interface HeldBundleView {
  source: 'git' | 'mqtt';
  version: string;
  generation: number;
  watermark: Record<string, number>;
}

interface LiveBridge {
  __trip?: {
    state?: {
      transport?: () => Promise<TransportView>;
      bundle?: () => Promise<HeldBundleView | null>;
      diagnostics?: () => Promise<Record<string, unknown>>;
    };
  };
}

/** Face B `state.transport()` (H14); throws while the bridge doesn't have it. */
export function transportState(page: Page): Promise<TransportView> {
  return page.evaluate(async () => {
    const fn = (window as unknown as LiveBridge).__trip?.state?.transport;
    if (typeof fn !== 'function') throw new Error('the bridge has no state.transport() (C20)');
    return fn();
  });
}

/** Face B `state.bundle()` (H14); throws while the bridge doesn't have it. */
export function heldBundle(page: Page): Promise<HeldBundleView | null> {
  return page.evaluate(async () => {
    const fn = (window as unknown as LiveBridge).__trip?.state?.bundle;
    if (typeof fn !== 'function') throw new Error('the bridge has no state.bundle() (C20)');
    return fn();
  });
}

export function diagnostics(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(async () => {
    const fn = (window as unknown as LiveBridge).__trip?.state?.diagnostics;
    if (typeof fn !== 'function') throw new Error('the bridge has no state.diagnostics()');
    return fn();
  });
}

/** Who holds and who waits for the transport lock, any client of the origin (`navigator.locks`). */
export function transportLock(page: Page): Promise<{ held: number; waiting: number }> {
  return page.evaluate(async (name) => {
    const q = await navigator.locks.query();
    const n = (list: LockInfo[] | undefined): number =>
      (list ?? []).filter((l) => l.name === name).length;
    return { held: n(q.held), waiting: n(q.pending) };
  }, TRANSPORT_LOCK);
}

/** Makes the page report itself visible and fires `visibilitychange` (H13's steal trigger). */
export function becomeVisible(page: Page): Promise<void> {
  return page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** Every value in IndexedDB `trip`/`kv` and every localStorage entry, as JSON text. */
export function storedText(page: Page): Promise<{ kv: string; local: string }> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('trip');
      open.onsuccess = () => {
        resolve(open.result);
      };
      open.onerror = () => {
        reject(open.error ?? new Error('indexedDB.open failed'));
      };
    });
    const kv = await new Promise<unknown[]>((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const keys = tx.objectStore('kv').getAllKeys();
      const values = tx.objectStore('kv').getAll();
      tx.oncomplete = () => {
        resolve([keys.result, values.result]);
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('kv read failed'));
      };
    });
    db.close();
    const local: Record<string, string | null> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null) local[k] = localStorage.getItem(k);
    }
    return { kv: JSON.stringify(kv), local: JSON.stringify(local) };
  });
}

// ---------- bundles ----------

export type BundleObject = Record<string, unknown> & {
  version: string;
  files: Record<string, unknown>;
};

/** A `MockRepo` in memory: branch → path → text. */
export function memoryRepo(): MockRepo {
  const branches = new Map<string, Map<string, string>>();
  return {
    seed(branch, path, content) {
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
      let b = branches.get(branch);
      if (b === undefined) branches.set(branch, (b = new Map<string, string>()));
      b.set(path, text);
      return Promise.resolve(createHash('sha1').update(text).digest('hex'));
    },
    file(branch, path) {
      const text = branches.get(branch)?.get(path);
      return text === undefined
        ? undefined
        : { text, sha: createHash('sha1').update(text).digest('hex') };
    },
  };
}

/** A synthetic op from a device that isn't the app's (the format of the fixture's op lines). */
export const EXTRA_OP_DEVICE = '01JC000000000000000000E2E0';
export const EXTRA_OP = {
  v: 1,
  id: '01JB0000000000000000000E21',
  dev: EXTRA_OP_DEVICE,
  actor: USER,
  hlc: `2026-10-02T10:00:00.000Z/0000/${EXTRA_OP_DEVICE}`,
  target: {
    collection: 'state/ticks',
    key: { trip: TRIP, item: { type: 'task', id: 'task-e2e-relay' } },
  },
  field: 'done',
  op: 'set',
  value: true,
};

/**
 * A bundle with a higher watermark than the fixture's own: the fixture plus one op line, folded
 * and built (`trip apply-ops`, `trip build`) on an in-memory mock. Returns its exact bytes.
 */
export async function higherWatermarkBundle(): Promise<string> {
  const mock = memoryRepo();
  const files = {
    ...readDataDir(),
    [`${USER}/ops/${EXTRA_OP_DEVICE}/2026-10.jsonl`]: `${JSON.stringify(EXTRA_OP)}\n`,
  };
  const paths = await seedFiles(mock, 'main', files);
  const res = await foldAndBuild({ mock, paths });
  return res.bundleText;
}

/** The trip's name in the tie bundle (visible on screen when it is the one held). */
export const TIE_TRIP_NAME = 'Harbor visit (relayed)';

/** B1 with the trip renamed and `version` recomputed: same generation and watermark, new version. */
export function tieBundle(b1: BundleObject): BundleObject {
  const files = JSON.parse(
    JSON.stringify(b1.files).split(JSON.stringify(TRIP_NAME)).join(JSON.stringify(TIE_TRIP_NAME)),
  ) as Record<string, unknown>;
  const tie = { ...b1, files };
  tie.version = core.bundleVersion(tie as unknown as Parameters<typeof core.bundleVersion>[0]);
  return tie;
}

export { BUNDLE_PATH };
