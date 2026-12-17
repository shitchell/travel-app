/**
 * `trip pair [--config-dir <dir>] [--schema-dir <dir>] [--json]`: makes a join code (plan v0.2 C19; DESIGN §12.4;
 * design:D116; spec H7, H10; `join.ts`): a fresh room and key, the relay from the config dir,
 * checked against the allowlist, kept in `<config dir>/pairing.json` (0600). Text prints it as a
 * terminal QR; when the terminal is known to be narrower than the QR (modules + 8 columns), the
 * QR goes to `<config dir>/join-code.svg` (0600) and its path is printed. `--json` prints
 * `{v: 1, joinCode}`. `--schema-dir` is where the deploy-config schema is read from (as
 * `trip validate`'s: a bundled `trip.mjs` away from the repo can't find `schema/` beside itself).
 *
 * `trip pair --github [--app <url>] [--json]`: the CLI end of PAT QR pairing (plan v0.1 C15,
 * deviation D-17; DESIGN §11.4 "PAT handoff"; design:D102, design:D109).
 *
 * It reads the PAT from stdin only, never an argument or the environment, so it stays out of shell
 * history and process lists (residue R4-29). It calls GitHub once (`GET /user`) to read the
 * `github-authentication-token-expiration` header, which browsers can't read, and prints core's
 * `trippat1:` payload as a terminal QR (byte mode, ECC L); with `--app <url>` the QR is core's
 * pairing link to that app instead, which the phone's camera opens (issue #25). `--json` prints
 * `{v, expires}` and never the token or the link. No message carries the token.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { connect as mqttConnect } from 'mqtt';
import QRCode from 'qrcode';
import {
  PAIR_LINK_APP_RULE,
  PAT_TOKEN_RULE,
  encodePatPayload,
  isPairLinkAppUrl,
  isPatExpiryDate,
  isPatToken,
  encodeJoinCode,
  pairLink,
} from '@trip/core';
import type { MqttConnect } from '@trip/core';
import { configDirFor } from './device.js';
import { processGit, type GitRunner } from './git.js';
import { makeJoinCode, writePairing, writePrivateFile } from './join.js';
import { UsageError } from './options.js';

export { processGit, type GitResult, type GitRunner } from './git.js';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * What the CLI reads from the outside: all of stdin, GitHub, the terminal's width, and (C20's
 * `trip push` / `trip pull`) git and the relay's MQTT `connect`.
 */
export interface PairIo {
  stdin: () => Promise<string>;
  fetch: Fetch;
  /** The terminal's width in columns; absent when unknown (stdout isn't a TTY). */
  columns?: number;
  /** git; absent = no git in this run. */
  git?: GitRunner;
  /** mqtt.js's `connect`; absent = no relay in this run. */
  mqttConnect?: MqttConnect;
}

/** The io `main.ts` passes: the process's stdin and the global `fetch`. */
export const processIo: PairIo = {
  stdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString('utf8');
  },
  fetch: (url, init) => fetch(url, init),
  git: processGit,
  mqttConnect,
};

/** No stdin and no network: what `run` uses when it is given no io. */
export const noIo: PairIo = {
  stdin: () => Promise.resolve(''),
  fetch: () => Promise.reject(new Error('no network in this run')),
};

const USER_URL = 'https://api.github.com/user';
const EXPIRY_HEADER = 'github-authentication-token-expiration';

export interface PairOptions {
  /** `--github`: the PAT QR; otherwise the join code. */
  github?: boolean;
  /** The app URL the QR's pairing link opens; absent for the bare `trippat1:` QR. */
  appUrl?: string;
  /** `--config-dir` (join code only); else `configDirFor`'s default. */
  configDir?: string;
  /** `--schema-dir` (join code only); else `DEFAULT_SCHEMA_DIR`. */
  schemaDir?: string;
}

/** Checks `trip pair`'s arguments; any argument that isn't a known flag could be the token. */
export function parsePairOptions(args: readonly string[]): PairOptions {
  let github = false;
  const opts: PairOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--github') {
      github = true;
      continue;
    }
    if (arg === '--config-dir' || arg === '--schema-dir') {
      // Never echo the value either.
      const value = args[i + 1];
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      if (arg === '--config-dir') opts.configDir = value;
      else opts.schemaDir = value;
      i++;
      continue;
    }
    if (arg === '--app') {
      // Never echo the value: a mistaken argument may be the PAT.
      const value = args[i + 1];
      if (value === undefined) {
        throw new UsageError('bad-option', `--app needs a value: ${PAIR_LINK_APP_RULE}`);
      }
      if (!isPairLinkAppUrl(value)) {
        throw new UsageError('bad-option', `--app is refused: ${PAIR_LINK_APP_RULE}`);
      }
      opts.appUrl = value;
      i++;
      continue;
    }
    // Name an option that looks like one; never echo anything else, which may be the PAT.
    if (/^--[a-z][a-z-]*$/.test(arg)) throw new UsageError('bad-option', `unknown option ${arg}`);
    throw new UsageError(
      'bad-option',
      'pair takes no arguments besides its flags; pipe the PAT on stdin (pair --github)',
    );
  }
  if (!github && opts.appUrl !== undefined) {
    throw new UsageError('bad-option', '--app goes with --github');
  }
  if (github && opts.configDir !== undefined) {
    throw new UsageError('bad-option', '--config-dir goes with the join code, not --github');
  }
  if (github && opts.schemaDir !== undefined) {
    throw new UsageError('bad-option', '--schema-dir goes with the join code, not --github');
  }
  if (github) opts.github = true;
  return opts;
}

interface PairFailure {
  ok: false;
  code: 'github-rejected' | 'github-error';
  message: string;
}
type PairOutcome = { ok: true; token: string; expires: string | null } | PairFailure;

/**
 * The expiry date from GitHub's header (`2027-03-01 00:00:00 UTC`, or with an offset): the date as
 * written, in the header's own zone; `null` when the header is absent; `undefined` if malformed.
 */
export function expiryFromHeader(value: string | null): string | null | undefined {
  if (value === null) return null;
  const date = /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/.exec(value.trim())?.[1];
  return date !== undefined && isPatExpiryDate(date) ? date : undefined;
}

async function askGithub(token: string, fetchFn: Fetch): Promise<PairOutcome> {
  const redact = (text: string): string => text.split(token).join('<token>');
  let res: Response;
  try {
    res = await fetchFn(USER_URL, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { ok: false, code: 'github-error', message: `could not reach GitHub: ${redact(why)}` };
  }
  if (res.status === 401) {
    return {
      ok: false,
      code: 'github-rejected',
      message: 'GitHub rejected the token (401): it is invalid, expired or revoked',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      code: 'github-error',
      message: `GitHub answered ${String(res.status)} to GET /user; the token was not checked`,
    };
  }
  const expires = expiryFromHeader(res.headers.get(EXPIRY_HEADER));
  if (expires === undefined) {
    return {
      ok: false,
      code: 'github-error',
      message: `GitHub's ${EXPIRY_HEADER} header is not a date`,
    };
  }
  return { ok: true, token, expires };
}

/** `text` as QR segments: byte mode (DESIGN §12.4). */
const qrSegments = (text: string): QRCode.QRCodeSegment[] => [
  { data: new TextEncoder().encode(text), mode: 'byte' },
];

/** The quiet zone, in modules: the standard 4, so a terminal QR is modules + 8 columns. */
const QUIET = 4;

/** The module count (one side) of `text`'s QR, byte mode, ECC L. */
export function qrModules(text: string): number {
  return QRCode.create(qrSegments(text), { errorCorrectionLevel: 'L' }).modules.size;
}

/**
 * `text` as a QR (byte mode, ECC L) in Unicode block characters, two modules per character cell
 * (`▀` top dark, `▄` bottom dark, `█` both), dark modules as block, with a four-module quiet zone
 * (so modules + 8 columns, DESIGN §12.4).
 */
export function terminalQr(text: string): string {
  const { modules } = QRCode.create(qrSegments(text), { errorCorrectionLevel: 'L' });
  const span = modules.size + 2 * QUIET;
  const dark = (row: number, col: number): boolean => {
    const r = row - QUIET;
    const c = col - QUIET;
    return r >= 0 && c >= 0 && r < modules.size && c < modules.size && modules.get(r, c) === 1;
  };
  const lines: string[] = [];
  for (let row = 0; row < span; row += 2) {
    let line = '';
    for (let col = 0; col < span; col++) {
      const top = dark(row, col);
      const bottom = dark(row + 1, col);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return `${lines.join('\n')}\n`;
}

export interface PairResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** The join code's QR, when the terminal is too narrow for it (spec H10). */
export const JOIN_CODE_SVG = 'join-code.svg';

/** Bare `trip pair`: makes, keeps and prints a join code (see the header; spec H7, H10). */
async function pairJoinCode(json: boolean, io: PairIo, opts: PairOptions): Promise<PairResult> {
  const dir = configDirFor(opts.configDir);
  const made = await makeJoinCode(dir, io.fetch, opts.schemaDir);
  if (!made.ok) {
    if (json) {
      const error = { code: made.code, message: made.message };
      return { code: 1, stdout: `${JSON.stringify({ error })}\n`, stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `trip: ${made.message}\n` };
  }
  writePairing(dir, made.code);
  const joinCode = encodeJoinCode(made.code);
  const svg = join(dir, JOIN_CODE_SVG);
  // An SVG left by an earlier pairing shows a rotated room and key: never keep it.
  rmSync(svg, { force: true });
  if (json) {
    return { code: 0, stdout: `${JSON.stringify({ v: 1, joinCode })}\n`, stderr: '' };
  }
  const needed = qrModules(joinCode) + 2 * QUIET;
  const scan =
    "Scan it with the app's pairing screen on your own device: the code holds the room key.\n" +
    'trip pair --json prints the code to paste instead.\n';
  if (io.columns !== undefined && io.columns < needed) {
    const text = await QRCode.toString(qrSegments(joinCode), {
      type: 'svg',
      errorCorrectionLevel: 'L',
      margin: QUIET,
    });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writePrivateFile(svg, text);
    return {
      code: 0,
      stdout:
        `The terminal is ${String(io.columns)} columns, too narrow for the QR ` +
        `(${String(needed)}); it is in ${svg}\n${scan}`,
      stderr: '',
    };
  }
  return { code: 0, stdout: `${terminalQr(joinCode)}\n${scan}`, stderr: '' };
}

/** Runs `trip pair` with `args` already checked by {@link parsePairOptions}. */
export async function pair(json: boolean, io: PairIo, opts: PairOptions = {}): Promise<PairResult> {
  if (opts.github !== true) return pairJoinCode(json, io, opts);
  const token = (await io.stdin()).trim();
  if (token === '') {
    throw new UsageError('bad-input', 'no PAT on stdin: pipe the token in (trip pair --github)');
  }
  // SEC-1: refused before any call, so no header carries it; the message never holds it.
  if (!isPatToken(token))
    throw new UsageError('bad-input', `the PAT on stdin is refused: ${PAT_TOKEN_RULE}`);
  const out = await askGithub(token, io.fetch);
  if (!out.ok) {
    if (json) {
      const error = { code: out.code, message: out.message };
      return { code: 1, stdout: `${JSON.stringify({ error })}\n`, stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `trip: ${out.message}\n` };
  }
  if (json) {
    return { code: 0, stdout: `${JSON.stringify({ v: 1, expires: out.expires })}\n`, stderr: '' };
  }
  const payload = encodePatPayload({ token: out.token, expires: out.expires });
  const note = out.expires === null ? 'no expiry' : `expires ${out.expires}`;
  if (opts.appUrl !== undefined) {
    return {
      code: 0,
      stdout:
        `${terminalQr(pairLink(opts.appUrl, payload))}\n` +
        `Scan this with the phone's camera: it opens the app with the token filled in (token ${note}).\n`,
      stderr: '',
    };
  }
  return {
    code: 0,
    stdout:
      `${terminalQr(payload)}\nScan this with the app's pairing screen (token ${note}).\n` +
      `Add --app <app url> for a QR the phone's camera can open.\n`,
    stderr: '',
  };
}
