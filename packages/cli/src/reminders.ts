/**
 * `trip reminders`: the push sender and its two deployment helpers (plan v0.2 C22a;
 * DESIGN-v25 §14.1; residue C22a-03, C22a-07, C22a-11).
 *
 *   trip reminders serve --state-dir <dir> --port <n> [--host 127.0.0.1] [--origin <url>]...
 *                        [--coalesce-minutes 15] [--test-mode]
 *     env: TRIP_VAPID_PRIVATE_KEY, TRIP_VAPID_SUBJECT, TRIP_SENDER_OPERATOR_SHA256
 *   trip reminders keygen [--json]                       -> {privateKey, publicKey}
 *   trip reminders operator-init [--json] [--config-dir <dir>]
 *
 * `serve` prints `listening <url>` once bound (written straight away: `run` buffers its output),
 * then serves until SIGTERM or SIGINT, and exits 0. The server is `sender/server.ts`.
 */
import { generateKeyPairSync } from 'node:crypto';
import { configDirFor } from './device.js';
import { UsageError, parseFlags } from './options.js';
import type { Fetch } from './pair.js';
import { initPushOperator } from './push-operator.js';
import { SENDER_ENV, SenderConfigError, startSender } from './sender/server.js';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RemindersIo {
  fetch: Fetch;
  /** The environment the secrets come from. */
  env: Record<string, string | undefined>;
  /** Writes a line as it happens (`listening <url>`). */
  write: (text: string) => void;
  /** Resolves when the server should stop (SIGTERM / SIGINT). */
  untilStopped: () => Promise<void>;
}

export const processRemindersIo = (fetch: Fetch): RemindersIo => ({
  fetch,
  env: process.env,
  write: (text) => {
    process.stdout.write(text);
  },
  untilStopped: () =>
    new Promise<void>((resolve) => {
      const stop = (): void => {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
        resolve();
      };
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
    }),
});

const SUBCOMMANDS = ['serve', 'keygen', 'operator-init'] as const;
type Sub = (typeof SUBCOMMANDS)[number];

/** `--json`: the document on success, `{error: {code, message}}` on a refusal (exit 1). */
function out(json: boolean, ok: boolean, doc: object, text: string): Result {
  const code = ok ? 0 : 1;
  if (json) {
    return { code, stdout: `${JSON.stringify(ok ? doc : { error: doc }, null, 2)}\n`, stderr: '' };
  }
  return ok ? { code, stdout: text, stderr: '' } : { code, stdout: '', stderr: text };
}

function intFlag(value: string | undefined, flag: string, min: number, max: number): number {
  if (value === undefined) throw new UsageError('bad-option', `reminders serve needs ${flag}`);
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) {
    throw new UsageError('bad-option', `${flag} must be an integer ${String(min)}-${String(max)}`);
  }
  return n;
}

/** Whether `text` is exactly an origin (scheme, host and optional port, no path). */
function isOrigin(text: string): boolean {
  try {
    return new URL(text).origin === text;
  } catch {
    return false;
  }
}

async function serve(json: boolean, rest: string[], io: RemindersIo): Promise<Result> {
  const p = parseFlags(rest, {
    '--state-dir': 'value',
    '--port': 'value',
    '--host': 'value',
    '--origin': 'list',
    '--coalesce-minutes': 'value',
    '--test-mode': 'bool',
  });
  if (p.positionals.length > 0) {
    throw new UsageError('bad-option', `unexpected argument ${String(p.positionals[0])}`);
  }
  const stateDir = p.values.get('--state-dir');
  if (stateDir === undefined)
    throw new UsageError('bad-option', 'reminders serve needs --state-dir');
  const port = intFlag(p.values.get('--port'), '--port', 0, 65535);
  const coalesce = p.values.get('--coalesce-minutes');
  const origins = p.lists.get('--origin') ?? [];
  for (const origin of origins) {
    if (!isOrigin(origin))
      throw new UsageError(
        'bad-option',
        `--origin must be an origin (scheme, host and optional port, no path), not ${origin}`,
      );
  }
  let sender;
  try {
    sender = await startSender({
      stateDir,
      port,
      host: p.values.get('--host') ?? '127.0.0.1',
      origins,
      coalesceMinutes:
        coalesce === undefined ? 15 : intFlag(coalesce, '--coalesce-minutes', 1, 1440),
      testMode: p.flags.has('--test-mode'),
      env: io.env,
      fetch: io.fetch,
    });
  } catch (err) {
    if (err instanceof SenderConfigError) {
      return out(
        json,
        false,
        { code: 'bad-config', message: err.message },
        `trip: ${err.message}\n`,
      );
    }
    throw err;
  }
  io.write(`listening ${sender.url.replace(/\/$/, '')}\n`);
  await io.untilStopped();
  await sender.close();
  return { code: 0, stdout: '', stderr: '' };
}

/** A fresh VAPID key pair: the raw P-256 `d` and the uncompressed public point, base64url. */
function keygen(json: boolean, rest: string[]): Result {
  const p = parseFlags(rest, {});
  if (p.positionals.length > 0) {
    throw new UsageError('bad-option', `unexpected argument ${String(p.positionals[0])}`);
  }
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
    format: 'jwk',
  });
  const b = (s: string | undefined): Buffer => Buffer.from(s ?? '', 'base64url');
  const privateKey = b(jwk.d).toString('base64url');
  const publicKey = Buffer.concat([Buffer.of(4), b(jwk.x), b(jwk.y)]).toString('base64url');
  return out(
    json,
    true,
    { privateKey, publicKey },
    `${SENDER_ENV.vapidPrivateKey}=${privateKey}\npublic key (the join code's vapidPublicKey): ${publicKey}\n`,
  );
}

function operatorInit(json: boolean, rest: string[]): Result {
  const p = parseFlags(rest, { '--config-dir': 'value' });
  if (p.positionals.length > 0) {
    throw new UsageError('bad-option', `unexpected argument ${String(p.positionals[0])}`);
  }
  const res = initPushOperator(configDirFor(p.values.get('--config-dir')));
  if (!res.ok)
    return out(json, false, { code: res.code, message: res.message }, `trip: ${res.message}\n`);
  return out(
    json,
    true,
    { path: res.path, sha256: res.sha256 },
    `wrote ${res.path}\n${SENDER_ENV.operatorSha256}=${res.sha256}\n`,
  );
}

export async function reminders(json: boolean, rest: string[], io: RemindersIo): Promise<Result> {
  const [sub, ...args] = rest;
  if (!(SUBCOMMANDS as readonly (string | undefined)[]).includes(sub)) {
    throw new UsageError(
      'bad-option',
      sub === undefined
        ? 'reminders needs a subcommand: serve, keygen or operator-init'
        : `unknown reminders subcommand ${sub}`,
    );
  }
  switch (sub as Sub) {
    case 'serve':
      return serve(json, args, io);
    case 'keygen':
      return keygen(json, args);
    case 'operator-init':
      return operatorInit(json, args);
  }
}
