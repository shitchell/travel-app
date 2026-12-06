// KEY=VALUE files and the kit's settings, shared by the kit's node parts. Never evaluates a file:
// blank lines and # comments are skipped, an `export ` prefix is dropped, and one pair of matching
// quotes around a value is stripped. Nothing else is interpreted.
//
//   node env.mjs shell          the resolved settings, as NUL-separated KEY, VALUE pairs (no secrets)
//   node env.mjs has-password   exit 0 when the relay password can be found, 1 when not
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// parseEnvFile(path, only?) -> Map of KEY to value; with `only`, keeps that key alone.
export function parseEnvFile(path, only) {
  const out = new Map();
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trimStart();
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (only && key !== only) continue;
    let value = line.slice(eq + 1).trim();
    const q = value[0];
    if (value.length >= 2 && (q === '"' || q === "'") && value.endsWith(q)) {
      value = value.slice(1, -1);
    }
    out.set(key, value);
  }
  return out;
}

function mainCheckout() {
  try {
    const common = execFileSync(
      'git',
      ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    return dirname(common);
  } catch {
    return join(here, '..', '..', '..');
  }
}

export function configPath(env = process.env) {
  return (
    env.PHONE_CHECK_CONFIG ||
    join(mainCheckout(), '..', 'travel-data', 'docs', 'spikes', 'phone-check.env')
  );
}

// resolveConfig() -> the settings: environment, then the config file, then the default.
export function resolveConfig(env = process.env) {
  const file = configPath(env);
  const fileThere = existsSync(file);
  const fromFile = parseEnvFile(file);
  const get = (k, fallback) => {
    if (env[k] !== undefined && env[k] !== '') return env[k];
    if (fromFile.has(k) && fromFile.get(k) !== '') return fromFile.get(k);
    return fallback;
  };
  const home = env.HOME || homedir();
  const dir = get(
    'PHONE_CHECK_DIR',
    join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'trip-phone-check'),
  );
  const sdkAdb = env.ANDROID_HOME ? join(env.ANDROID_HOME, 'platform-tools', 'adb') : '';
  const noRelay = get('PHONE_CHECK_NO_RELAY', '') === '1' ? '1' : '';
  return {
    PHONE_CHECK_CONFIG: file,
    PHONE_CHECK_DIR: dir,
    RELAY_URL: get('RELAY_URL', ''),
    TRIP_MQTT_USER: get('TRIP_MQTT_USER', 'trip'),
    TRIP_ENV_FILE: get('TRIP_ENV_FILE', join(home, '.env')),
    PHONE_CHECK_FEED_URL: get('PHONE_CHECK_FEED_URL', ''),
    PHONE_CHECK_SANDBOX_REPO: get('PHONE_CHECK_SANDBOX_REPO', ''),
    PHONE_CHECK_TOKEN_BASE: get('PHONE_CHECK_TOKEN_BASE', 'spike/1-github-roundtrip'),
    PHONE_CHECK_TOKEN_WAIT_S: get('PHONE_CHECK_TOKEN_WAIT_S', '300'),
    PHONE_CHECK_RESULTS: get(
      'PHONE_CHECK_RESULTS',
      join(fileThere ? dirname(file) : dir, 'phone-check-results.md'),
    ),
    PHONE_CHECK_PORT: get('PHONE_CHECK_PORT', '8095'),
    PHONE_SERIAL: get('PHONE_SERIAL', ''),
    ADB: get('ADB', sdkAdb && existsSync(sdkAdb) ? sdkAdb : 'adb'),
    PHONE_CHECK_TICK_S: get('PHONE_CHECK_TICK_S', '10'),
    PHONE_CHECK_DOZE_MAX_MIN: get('PHONE_CHECK_DOZE_MAX_MIN', '75'),
    PHONE_CHECK_DOZE_POLL_S: get('PHONE_CHECK_DOZE_POLL_S', '60'),
    PHONE_CHECK_NO_RELAY: noRelay,
    PHONE_CHECK_NO_NPM: noRelay || get('PHONE_CHECK_NO_NPM', '') === '1' ? '1' : '',
  };
}

// readPassword() -> the relay password (environment, else the one key from TRIP_ENV_FILE), or ''.
export function readPassword(env = process.env) {
  if (env.TRIP_MQTT_PASSWORD) return env.TRIP_MQTT_PASSWORD;
  const file = resolveConfig(env).TRIP_ENV_FILE;
  return parseEnvFile(file, 'TRIP_MQTT_PASSWORD').get('TRIP_MQTT_PASSWORD') || '';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'shell') {
    for (const [k, v] of Object.entries(resolveConfig())) process.stdout.write(`${k}\0${v}\0`);
  } else if (cmd === 'has-password') {
    process.exit(readPassword() ? 0 : 1);
  } else {
    process.stderr.write('usage: env.mjs shell | has-password\n');
    process.exit(2);
  }
}
