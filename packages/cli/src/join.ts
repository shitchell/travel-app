/**
 * Bare `trip pair`'s join code (plan v0.2 C19; DESIGN §12.4, §10 "Overrides may only name
 * allowlisted hosts", §10.1 "Runtime precedence", §11.4; design:D116, design:D117, design:D87;
 * residue R7-10, R7P-08; spec H7, H9, H10).
 *
 * The config dir (`configDirFor`) holds what it reads and writes:
 *
 * - `config.json`: the deployment config, checked against `schema/deploy-config.json` with the
 *   schema's public defaults applied, as the app's deploy step reads it; absent = `{}`. Its
 *   `relay.url` and `relay.topicRoot` go into the code, and the allowlist is built from it.
 * - `relay-credentials.json` (0600): `{user, pass, url?}`, the relay account, never argv
 *   (R4-29's reasoning); `url` is a per-user relay overriding `config.relay.url`, allowed only on
 *   the allowlist. No relay block without a url and both credentials.
 * - `pairing.json` (0600, written): the join code's object, which C20's `trip push`/`pull` read.
 *
 * Each run makes a fresh room and key (re-pairing rotates both, §12.4). The code's hosts are
 * checked against the allowlist before anything is written or printed. No message carries the
 * relay pass or the key.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AllowlistError,
  buildAllowlist,
  checkJoinCodeHosts,
  createAjv,
  decodeJoinCode,
  JOIN_CODE_PREFIX,
  encodeJoinCode,
  roomTopics,
} from '@trip/core';
import type { AllowlistConfig, JoinCode, JoinCodeRelay, PluginDescriptor } from '@trip/core';
import { meta as corePluginsMeta } from '@trip/core-plugins';
import { DEFAULT_SCHEMA_DIR } from './validate.js';

export const CONFIG_FILE = 'config.json';
export const CREDENTIALS_FILE = 'relay-credentials.json';
export const PAIRING_FILE = 'pairing.json';

/** The plugins built into every deployment, as the allowlist reads them (as the app's build). */
const BUILTIN_PLUGINS: readonly PluginDescriptor[] = [
  { package: '@trip/core-plugins', meta: corePluginsMeta },
];

export interface JoinFailure {
  ok: false;
  code: 'host-not-allowed' | 'bad-config';
  message: string;
}
export type JoinOutcome = { ok: true; code: JoinCode } | JoinFailure;

interface SchemaNode {
  default?: unknown;
  properties?: Record<string, SchemaNode>;
}

const bad = (message: string): JoinFailure => ({ ok: false, code: 'bad-config', message });

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The schema's `default` for each property of `node` that has one. */
function defaultsOf(node: SchemaNode | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node?.properties ?? {})) {
    if (child.default !== undefined) out[key] = child.default;
  }
  return out;
}

/** A file's JSON, `undefined` when it doesn't exist; a failure names the file, never its content. */
function readJson(path: string): { ok: true; doc: unknown } | JoinFailure {
  if (!existsSync(path)) return { ok: true, doc: undefined };
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return bad(`${path} can't be read`);
  }
  try {
    return { ok: true, doc: JSON.parse(text) as unknown };
  } catch {
    return bad(`${path} is not JSON`);
  }
}

/**
 * `<dir>/config.json` checked against the deploy-config schema, with its public defaults
 * (seeders, tiles) applied as the app's `parseDeployConfig` does; absent = `{}`.
 */
function readConfig(
  dir: string,
  schemaDir: string,
): { ok: true; config: AllowlistConfig } | JoinFailure {
  const path = join(dir, CONFIG_FILE);
  const read = readJson(path);
  if (!read.ok) return read;
  const raw = read.doc ?? {};
  if (!isObject(raw)) return bad(`${path} must be a JSON object`);
  let schema: SchemaNode;
  try {
    schema = JSON.parse(readFileSync(join(schemaDir, 'deploy-config.json'), 'utf8')) as SchemaNode;
  } catch {
    return bad(`the deploy-config schema can't be read from ${schemaDir}`);
  }
  const validate = createAjv().compile(schema);
  if (!validate(raw)) {
    const problems = (validate.errors ?? []).map((e) => {
      const extra: unknown = e.params['additionalProperty'];
      const at = `${e.instancePath}${typeof extra === 'string' ? `/${extra}` : ''}` || '/';
      return `${at}: ${e.message ?? e.keyword}`;
    });
    return bad(`${path} is invalid: ${problems.join('; ')}`);
  }
  const seeders = {
    ...defaultsOf(schema.properties?.['seeders']),
    ...(isObject(raw['seeders']) ? raw['seeders'] : {}),
  };
  return { ok: true, config: { ...defaultsOf(schema), ...raw, seeders } };
}

interface Credentials {
  user?: string;
  pass?: string;
  url?: string;
}

/**
 * `<dir>/relay-credentials.json`, absent = `{}`; a bad one names the file and the key only. One
 * readable by group or others is refused unread, as ssh refuses such a key: it holds the relay
 * pass (H10: a 0600 file).
 */
function readCredentials(dir: string): { ok: true; creds: Credentials } | JoinFailure {
  const path = join(dir, CREDENTIALS_FILE);
  if (existsSync(path) && process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
    return bad(
      `${path} is readable by other users: it holds the relay pass; run chmod 600 ${path} and retry`,
    );
  }
  const read = readJson(path);
  if (!read.ok) return read;
  if (read.doc === undefined) return { ok: true, creds: {} };
  if (!isObject(read.doc)) return bad(`${path} must be a JSON object {user, pass, url?}`);
  const creds: Credentials = {};
  for (const key of Object.keys(read.doc)) {
    const value = read.doc[key];
    if (key !== 'user' && key !== 'pass' && key !== 'url') {
      return bad(`${path} has an unknown key ${JSON.stringify(key)}`);
    }
    if (typeof value !== 'string' || value === '') {
      return bad(`${path}: ${key} must be a non-empty string`);
    }
    creds[key] = value;
  }
  return { ok: true, creds };
}

/** `n` random bytes from Web Crypto, in unpadded base64url. */
function randomBase64url(n: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString('base64url');
}

/**
 * A fresh join code from the config dir: a new room (16 bytes) and key (32 bytes), the relay
 * block when a url and both credentials exist, no push block (C22b's). Refused with §10's message
 * when the relay host isn't on the allowlist built from `config.json`.
 */
export function makeJoinCode(dir: string, schemaDir = DEFAULT_SCHEMA_DIR): JoinOutcome {
  const config = readConfig(dir, schemaDir);
  if (!config.ok) return config;
  const creds = readCredentials(dir);
  if (!creds.ok) return creds;

  const url = creds.creds.url ?? config.config.relay?.url;
  const topicRoot = config.config.relay?.topicRoot;
  let relay: JoinCodeRelay | undefined;
  if (url !== undefined && creds.creds.user !== undefined && creds.creds.pass !== undefined) {
    relay = {
      url,
      ...(topicRoot === undefined ? {} : { topicRoot }),
      user: creds.creds.user,
      pass: creds.creds.pass,
    };
  }

  let allowlist;
  try {
    allowlist = buildAllowlist(config.config, BUILTIN_PLUGINS);
  } catch (err) {
    if (err instanceof AllowlistError) return bad(`${join(dir, CONFIG_FILE)}: ${err.message}`);
    throw err;
  }
  if (relay !== undefined) {
    const hosts = checkJoinCodeHosts({ relay }, allowlist);
    if (!hosts.ok) return { ok: false, code: 'host-not-allowed', message: hosts.reason };
  }

  const code: JoinCode = {
    v: 1,
    ...(relay === undefined ? {} : { relay }),
    room: randomBase64url(16),
    key: randomBase64url(32),
  };
  // The core decoder is the shape's one judge: a relay url or topic root it would refuse on the
  // phone is refused here. Its reasons never carry the pass or the key.
  const checked = decodeJoinCode(encodeJoinCode(code), { allowlist });
  if (!checked.ok) return bad(`the join code made from ${dir} is refused: ${checked.reason}`);
  return { ok: true, code: checked.code };
}

/**
 * Writes `text` to `path` as a new file created 0600: an exclusive temp file in the same dir,
 * then renamed over `path`. An older file at `path`, whatever its mode, never holds the new
 * content (Node's `mode` applies only when a file is created).
 */
export function writePrivateFile(path: string, text: string): void {
  const temp = join(dirname(path), `.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw err;
  }
  closeSync(fd);
  try {
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** Writes `<dir>/pairing.json`, created 0600 (the dir 0700 when created), even over an older file. */
export function writePairing(dir: string, code: JoinCode): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, PAIRING_FILE);
  writePrivateFile(path, `${JSON.stringify(code)}\n`);
  return path;
}

export interface PairingFailure {
  ok: false;
  code: 'not-paired' | 'no-relay' | 'host-not-allowed' | 'bad-config';
  message: string;
}
export interface LoadedPairing {
  ok: true;
  code: JoinCode;
  /** The relay block the transport connects with; its topic root falls back to the config's. */
  relay: JoinCodeRelay;
  topics: { bundle: string; ops: string; ack: string };
}

/**
 * `<dir>/pairing.json`, as `trip push` and `trip pull` read it (plan v0.2 C20; spec H10): refused
 * unread when group or others can read it (it holds the room key and relay pass), re-checked with
 * the core decoder against the allowlist `config.json` builds now (a pairing whose relay host the
 * deployment no longer allows is refused with §10's message), and with a relay block. The topics
 * come from `roomTopics(code, config.relay.topicRoot)`. No message carries the key or the pass.
 */
export function loadPairing(
  dir: string,
  schemaDir = DEFAULT_SCHEMA_DIR,
): LoadedPairing | PairingFailure {
  const path = join(dir, PAIRING_FILE);
  if (!existsSync(path)) {
    return {
      ok: false,
      code: 'not-paired',
      message: `${path} doesn't exist: run trip pair first`,
    };
  }
  if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
    return bad(
      `${path} is readable by other users: it holds the room key and relay pass; run chmod 600 ${path} and retry`,
    );
  }
  const config = readConfig(dir, schemaDir);
  if (!config.ok) return config;
  const read = readJson(path);
  if (!read.ok) return read;
  let allowlist;
  try {
    allowlist = buildAllowlist(config.config, BUILTIN_PLUGINS);
  } catch (err) {
    if (err instanceof AllowlistError) return bad(`${join(dir, CONFIG_FILE)}: ${err.message}`);
    throw err;
  }
  // The core decoder is the one judge of the shape, as when trip pair made the code.
  const checked = decodeJoinCode(`${JOIN_CODE_PREFIX}${JSON.stringify(read.doc)}`, { allowlist });
  if (!checked.ok) {
    const host = /doesn't allow host/.test(checked.reason);
    return {
      ok: false,
      code: host ? 'host-not-allowed' : 'bad-config',
      message: host ? checked.reason : `${path} is refused: ${checked.reason}`,
    };
  }
  const code = checked.code;
  if (code.relay === undefined) {
    return {
      ok: false,
      code: 'no-relay',
      message: `${path} has no relay: the deployment configures none; re-pair after adding one`,
    };
  }
  const topicRoot = code.relay.topicRoot ?? config.config.relay?.topicRoot;
  const relay: JoinCodeRelay = {
    ...code.relay,
    ...(topicRoot === undefined ? {} : { topicRoot }),
  };
  return { ok: true, code, relay, topics: roomTopics(code, config.config.relay?.topicRoot) };
}
