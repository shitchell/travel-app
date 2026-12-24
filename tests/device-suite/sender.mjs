/**
 * The device part's push sender (plan v0.2 C22c device part; spec C22c-09, 11, 13, 17; residue
 * R7P-03): the real `trip reminders serve` on the host, reached from the emulator over `adb
 * reverse`, with a VAPID key pair generated for the run (`scripts/test-device`) and an operator
 * credential made by `trip reminders operator-init` in a temp config dir, where `trip pair` then
 * writes the `pairing.json` the install-and-pair command reads.
 *
 * - `pushBuildConfig(vapidPublicKey)`: the suite's test build's `config.json` (the fixture's repo as
 *   `source`, the local sender as `push`). As a script: `node sender.mjs build-config <file>`
 *   writes it, the public key from `TRIP_VAPID_PUBLIC_KEY`.
 * - `vapidFromEnv()`: the run's pair from `TRIP_VAPID_PRIVATE_KEY` / `TRIP_VAPID_PUBLIC_KEY` (the
 *   private key reaches the suite only through the environment, C22c-09).
 * - `startLocalSender(...)`: operator-init, `config.json` with the push block, the sender spawned
 *   and awaited (`listening`), a host-side check that `localhost` reaches it (C22c-11's IPv6 vs
 *   127.0.0.1 note), `trip pair`, and a synthetic PAT file (0600). `stop()` / `stopSync()` kill
 *   the sender and remove the config dir, the state dir and the PAT with it (C22c-17); a process
 *   exit runs `stopSync` for every sender not yet stopped, one still starting included.
 * - `dataUpdatedLines(text)`, `endpointHosts(text)`: the delivery log's data-updated lines and the
 *   store's subscription endpoint hosts (hosts only: an endpoint is a capability).
 * - `sealedLines(text)`, `storedQueue(text, sub)`: the delivery log's sealed lines and one
 *   subscription's stored sealed queue (occurrence ids and delivery times, never the ciphertext),
 *   for the sealed-doze item (chunk 49, plan-v0.2 C28 device part).
 *
 * Nothing here prints or returns a secret: the operator credential stays in a closure, `trip
 * pair`'s output (the join code) is never kept, and errors carry exit codes and the sender's own
 * stderr, which never holds a secret (C22a-11).
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SENDER_PORT = 8732;
/** `localhost`, as the app's origin: the join code's senderUrl must match the config's (C22b-29). */
export const SENDER_URL = `http://localhost:${String(SENDER_PORT)}`;
/** A synthetic token: the GitHub mock takes any, and the pairing screen wants this prefix. */
export const DEVICE_PAT = 'github_pat_demo_device_c22c';
const TRIP_BIN = join(ROOT, 'packages', 'cli', 'bin', 'trip.js');
const VAPID_SUBJECT = 'mailto:device-suite@example.org';

/** The test build's `config.json`: the fixture repo offered at pairing, the local sender. */
export function pushBuildConfig(vapidPublicKey, { senderUrl = SENDER_URL } = {}) {
  if (typeof vapidPublicKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(vapidPublicKey)) {
    throw new Error('the VAPID public key is not base64url');
  }
  return {
    v: 1,
    source: { kind: 'github', repo: 'demo-owner/demo-data', branch: 'bundle' },
    push: { senderUrl, vapidPublicKey },
  };
}

/** The run's VAPID pair from the environment; a message names the variable, never a value. */
export function vapidFromEnv(env = process.env) {
  const privateKey = env['TRIP_VAPID_PRIVATE_KEY'] ?? '';
  const publicKey = env['TRIP_VAPID_PUBLIC_KEY'] ?? '';
  for (const [name, value] of [
    ['TRIP_VAPID_PRIVATE_KEY', privateKey],
    ['TRIP_VAPID_PUBLIC_KEY', publicKey],
  ]) {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error(
        `${name} is unset or not base64url (run the suite through scripts/test-device)`,
      );
    }
  }
  return { privateKey, publicKey };
}

/** The delivery log's `data-updated` lines (`{at, kind, sub, status}`), in order. */
export function dataUpdatedLines(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (line.trim() === '') continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec?.kind === 'data-updated') {
      out.push({ at: rec.at, kind: rec.kind, sub: rec.sub, status: rec.status });
    }
  }
  return out;
}

/** The delivery log's `sealed` lines (`{at, sub, occurrenceId, status}`), in order. */
export function sealedLines(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (line.trim() === '') continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec?.kind === 'sealed') {
      out.push({ at: rec.at, sub: rec.sub, occurrenceId: rec.occurrenceId, status: rec.status });
    }
  }
  return out;
}

/**
 * The stored sealed queue of subscription `sub` (the sender's id for it) as
 * `[{occurrenceId, deliverAt}]`, or null when the store holds no such subscription.
 */
export function storedQueue(text, sub) {
  if (String(text).trim() === '') return null;
  const doc = JSON.parse(text);
  const subs = Array.isArray(doc?.subs) ? doc.subs : [];
  const rec = subs.find((s) => s?.sub === sub);
  if (rec === undefined) return null;
  const queue = Array.isArray(rec.queue) ? rec.queue : [];
  return queue.map((i) => ({ occurrenceId: i.occurrenceId, deliverAt: i.deliverAt }));
}

/** The hosts of the store's subscription endpoints (never the endpoints), one per subscription. */
export function endpointHosts(text) {
  if (String(text).trim() === '') return [];
  const doc = JSON.parse(text);
  const subs = Array.isArray(doc?.subs) ? doc.subs : [];
  return subs.map((s) => {
    try {
      return new URL(String(s.endpoint)).host;
    } catch {
      return '(not a URL)';
    }
  });
}

/**
 * Every started sender's `stopSync` until it has run: a plain process exit (a signal handler's
 * `process.exit` included) kills each sender and removes its dirs, even one still starting, whose
 * caller has nothing to stop yet (C22c-COR-07).
 */
const live = new Set();
process.on('exit', () => {
  for (const stop of [...live]) stop();
});

/** Env for a `trip` child: the parent's, without the run's VAPID private key unless `extra` adds it. */
function childEnv(extra = {}) {
  const env = { ...process.env };
  delete env['TRIP_VAPID_PRIVATE_KEY'];
  return { ...env, ...extra };
}

function runTrip(trip, args) {
  const res = spawnSync(process.execPath, [trip, ...args], {
    env: childEnv(),
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/**
 * Starts the sender and pairs against it (see the header). `trip` names another `trip` bin
 * (tests); `port` another port. Resolves `{url, configDir, stateDir, patFile, localhost, notify,
 * deliveryLog, storeText, stop, stopSync}`.
 */
export async function startLocalSender({
  vapid,
  origin,
  port = SENDER_PORT,
  senderUrl = `http://localhost:${String(port)}`,
  trip = TRIP_BIN,
  pat = DEVICE_PAT,
  readyTimeoutMs = 20_000,
}) {
  const configDir = mkdtempSync(join(tmpdir(), 'trip-device-config-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'trip-device-sender-'));
  chmodSync(configDir, 0o700);
  chmodSync(stateDir, 0o700);
  const patFile = join(configDir, 'test-pat');
  let child;
  let exited = false;

  const stopSync = () => {
    live.delete(stopSync);
    if (child !== undefined && !exited) {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
    }
    rmSync(configDir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  };
  live.add(stopSync);
  const stop = async () => {
    if (child !== undefined && !exited) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      const timer = new Promise((resolve) => setTimeout(() => resolve('timeout'), 5_000));
      if ((await Promise.race([gone, timer])) === 'timeout') child.kill('SIGKILL');
    }
    stopSync();
    return { stopped: true, dirsRemoved: !existsSync(configDir) && !existsSync(stateDir) };
  };

  try {
    const init = runTrip(trip, ['reminders', 'operator-init', '--json', '--config-dir', configDir]);
    if (init.code !== 0)
      throw new Error(
        `trip reminders operator-init exited ${String(init.code)}: ${init.stderr.trim()}`,
      );
    const { sha256 } = JSON.parse(init.stdout);
    const operator = JSON.parse(readFileSync(join(configDir, 'push-operator.json'), 'utf8')).token;

    writeFileSync(
      join(configDir, 'config.json'),
      `${JSON.stringify({ push: { senderUrl, vapidPublicKey: vapid.publicKey } }, null, 2)}\n`,
      { mode: 0o600 },
    );

    child = spawn(
      process.execPath,
      [
        trip,
        'reminders',
        'serve',
        '--state-dir',
        stateDir,
        '--port',
        String(port),
        '--host',
        '127.0.0.1',
        '--origin',
        origin,
      ],
      {
        env: childEnv({
          TRIP_VAPID_PRIVATE_KEY: vapid.privateKey,
          TRIP_VAPID_SUBJECT: VAPID_SUBJECT,
          TRIP_SENDER_OPERATOR_SHA256: sha256,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (c) => {
      stderr = `${stderr}${String(c)}`.slice(-2000);
    });
    child.on('exit', () => {
      exited = true;
    });
    await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => {
        reject(
          new Error(
            `the sender didn't print "listening" within ${String(readyTimeoutMs)} ms: ${stderr.trim()}`,
          ),
        );
      }, readyTimeoutMs);
      child.stdout.on('data', (c) => {
        out += String(c);
        if (/^listening /m.test(out)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`the sender exited ${String(code)} before listening: ${stderr.trim()}`));
      });
    });

    // The sender binds 127.0.0.1; `localhost` may resolve to ::1 first. Node's fetch falls back
    // across families (autoSelectFamily); `trip pair` below relies on the same, so check it here
    // and say so plainly if it doesn't.
    const localhost = await fetch(new URL('v1/version', `${senderUrl}/`), {
      headers: { authorization: `Bearer ${operator}` },
      signal: AbortSignal.timeout(5_000),
    })
      .then((r) => `answered ${String(r.status)}`)
      .catch((err) => `failed: ${String(err?.cause?.code ?? err?.message ?? err)}`);
    if (!localhost.startsWith('answered')) {
      throw new Error(
        `${senderUrl} doesn't reach the sender bound to 127.0.0.1 from the host (${localhost}); localhost must reach 127.0.0.1 here`,
      );
    }

    const paired = runTrip(trip, ['pair', '--config-dir', configDir, '--json']);
    if (paired.code !== 0)
      throw new Error(`trip pair exited ${String(paired.code)}: ${paired.stderr.trim()}`);
    if (!existsSync(join(configDir, 'pairing.json')))
      throw new Error('trip pair wrote no pairing.json');

    writeFileSync(patFile, `${pat}\n`, { mode: 0o600 });
    chmodSync(patFile, 0o600);

    return {
      url: senderUrl,
      configDir,
      stateDir,
      patFile,
      localhost,
      /** POSTs notify through core's `callPushSender` with the operator credential. */
      async notify() {
        const core = await import(
          pathToFileURL(join(ROOT, 'packages', 'core', 'dist', 'index.js')).href
        );
        return core.callPushSender(fetch, {
          route: 'notify',
          senderUrl,
          credential: operator,
          body: {},
        });
      },
      deliveryLog: () => {
        const f = join(stateDir, 'delivery-log.jsonl');
        return existsSync(f) ? readFileSync(f, 'utf8') : '';
      },
      storeText: () => {
        const f = join(stateDir, 'store.json');
        return existsSync(f) ? readFileSync(f, 'utf8') : '';
      },
      stop,
      stopSync,
    };
  } catch (err) {
    stopSync();
    throw err;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd !== 'build-config' || file === undefined) {
    process.stderr.write(
      'usage: sender.mjs build-config <file> (TRIP_VAPID_PUBLIC_KEY in the environment)\n',
    );
    process.exit(2);
  }
  try {
    const config = pushBuildConfig(process.env['TRIP_VAPID_PUBLIC_KEY']);
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`sender.mjs: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
