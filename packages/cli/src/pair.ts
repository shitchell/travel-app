/**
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
import QRCode from 'qrcode';
import {
  PAIR_LINK_APP_RULE,
  PAT_TOKEN_RULE,
  encodePatPayload,
  isPairLinkAppUrl,
  isPatExpiryDate,
  isPatToken,
  pairLink,
} from '@trip/core';
import { UsageError } from './options.js';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What `trip pair` reads from the outside: all of stdin, and GitHub. */
export interface PairIo {
  stdin: () => Promise<string>;
  fetch: Fetch;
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
};

/** No stdin and no network: what `run` uses when it is given no io. */
export const noIo: PairIo = {
  stdin: () => Promise.resolve(''),
  fetch: () => Promise.reject(new Error('no network in this run')),
};

const USER_URL = 'https://api.github.com/user';
const EXPIRY_HEADER = 'github-authentication-token-expiration';

export interface PairOptions {
  /** The app URL the QR's pairing link opens; absent for the bare `trippat1:` QR. */
  appUrl?: string;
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
      'pair takes no arguments besides its flags; pipe the PAT on stdin',
    );
  }
  if (!github) throw new UsageError('bad-option', 'pair needs --github (the only pairing source)');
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

/**
 * `text` as a QR (byte mode, ECC L) in Unicode block characters, two modules per character cell
 * (`▀` top dark, `▄` bottom dark, `█` both), dark modules as block, with a two-module quiet zone.
 */
export function terminalQr(text: string): string {
  const { modules } = QRCode.create([{ data: new TextEncoder().encode(text), mode: 'byte' }], {
    errorCorrectionLevel: 'L',
  });
  const quiet = 2;
  const span = modules.size + 2 * quiet;
  const dark = (row: number, col: number): boolean => {
    const r = row - quiet;
    const c = col - quiet;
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

/** Runs `trip pair --github` with `args` already checked by {@link parsePairOptions}. */
export async function pair(json: boolean, io: PairIo, opts: PairOptions = {}): Promise<PairResult> {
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
