/**
 * A throwaway local Mosquitto for the tests (plan v0.2 C20; spec H11; DESIGN §12.1, §12.3).
 *
 *   const broker = await startMosquitto();   // { mqttUrl, wsUrl, port, wsPort, dir, stop() }
 *   ...
 *   await broker.stop();
 *
 * Each call writes its own `mosquitto.conf` in a fresh temp dir (an MQTT listener and a
 * websockets listener, both on 127.0.0.1 and on free ports, anonymous access, persistence in
 * the temp dir), copies the broker binary byte-identical into that dir and spawns the copy with
 * `-c` (spec H11a: the distribution's path-attached AppArmor profile confines the packaged binary
 * to /etc/mosquitto, so it can't read a temp config; spike 4's "Setup note" ran a copy the same
 * way; no host AppArmor change), and resolves once both ports accept connections. `stop()`
 * kills the process by PID and removes the dir. A missing `mosquitto` binary throws: a skip is
 * never a pass (BUILD 5.4), so CI installs it (`.github/workflows/ci.yml`'s apt line, D2-23).
 *
 * Importable from the CLI vitest project and from Playwright (no vitest import here).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/** `mosquitto` on `PATH` (what `command -v mosquitto` finds), else undefined. */
function onPath(): string | undefined {
  for (const d of (process.env['PATH'] ?? '').split(delimiter)) {
    if (d === '') continue;
    const candidate = join(d, 'mosquitto');
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return undefined;
}

/**
 * The broker binary the helper copies (H11a): `MOSQUITTO_BIN`, else `command -v mosquitto`, else
 * `/usr/sbin/mosquitto` (where Ubuntu's `mosquitto` package puts it).
 */
export const MOSQUITTO_BIN = process.env['MOSQUITTO_BIN'] ?? onPath() ?? '/usr/sbin/mosquitto';

export interface Mosquitto {
  /** `mqtt://127.0.0.1:<port>`. */
  mqttUrl: string;
  /** `ws://127.0.0.1:<wsPort>`: the websockets listener (the browser's, and the CLI's relay URL). */
  wsUrl: string;
  port: number;
  wsPort: number;
  /** The broker's temp dir: its config, persistence, log and binary copy. */
  dir: string;
  /** The copy of the broker binary that runs (inside `dir`; H11a). */
  bin: string;
  /** The broker's log so far (for failure messages). */
  log: () => string;
  /** Kills the broker and removes its dir. */
  stop: () => Promise<void>;
}

/** A free TCP port on 127.0.0.1: bind port 0, read it, close. */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') {
        server.close();
        reject(new Error('freePort: no port'));
        return;
      }
      server.close(() => {
        resolve(addr.port);
      });
    });
  });
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Starts a broker from a copy of `opts.bin` (default `MOSQUITTO_BIN`); throws when that binary is
 * missing or the broker doesn't listen within `opts.timeoutMs`.
 */
export async function startMosquitto(
  opts: { bin?: string; timeoutMs?: number } = {},
): Promise<Mosquitto> {
  const bin = opts.bin ?? MOSQUITTO_BIN;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  try {
    accessSync(bin, constants.X_OK);
  } catch {
    throw new Error(
      `startMosquitto: ${bin} is missing or not executable; install mosquitto ` +
        '(apt-get install mosquitto). A missing broker fails the test, it never skips it.',
    );
  }
  const dir = mkdtempSync(join(tmpdir(), 'trip-mosquitto-'));
  const port = await freePort();
  let wsPort = await freePort();
  while (wsPort === port) wsPort = await freePort();
  const copy = join(dir, 'mosquitto');
  copyFileSync(bin, copy);
  chmodSync(copy, 0o755);
  const conf = join(dir, 'mosquitto.conf');
  writeFileSync(
    conf,
    [
      `listener ${String(port)} 127.0.0.1`,
      'protocol mqtt',
      `listener ${String(wsPort)} 127.0.0.1`,
      'protocol websockets',
      'allow_anonymous true',
      'persistence true',
      `persistence_location ${dir}/`,
      'autosave_interval 60',
      'max_queued_messages 10000',
      'persistent_client_expiration 14d',
      '',
    ].join('\n'),
  );

  let log = '';
  const child: ChildProcess = spawn(copy, ['-c', conf], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d: Buffer) => (log += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (log += d.toString()));
  const state: { exited?: number | null } = {};
  child.on('exit', (code) => {
    state.exited = code;
  });
  const running = (): boolean => !('exited' in state);

  const stop = async (): Promise<void> => {
    if (running() && child.pid !== undefined) {
      const gone = new Promise<void>((resolve) => {
        child.once('exit', () => {
          resolve();
        });
      });
      child.kill('SIGTERM');
      await Promise.race([gone, sleep(3000)]);
      if (running()) child.kill('SIGKILL');
    }
    rmSync(dir, { recursive: true, force: true });
  };

  const deadline = Date.now() + timeoutMs;
  while (!((await portOpen(port)) && (await portOpen(wsPort)))) {
    if (!running() || Date.now() > deadline) {
      await stop();
      // The copy runs outside the packaged binary's AppArmor profile (H11a); if a profile still
      // confines it, the log says `Unable to open config file`.
      const hint = /Unable to open config file/.test(log)
        ? ` (an AppArmor profile still confines ${copy}; it refuses ${conf})`
        : '';
      throw new Error(
        `startMosquitto: the broker didn't listen on ${String(port)}/${String(wsPort)} ` +
          `(exit ${String(state.exited)})${hint}: ${log}`,
      );
    }
    await sleep(50);
  }
  return {
    mqttUrl: `mqtt://127.0.0.1:${String(port)}`,
    wsUrl: `ws://127.0.0.1:${String(wsPort)}`,
    port,
    wsPort,
    dir,
    bin: copy,
    log: () => log,
    stop,
  };
}
