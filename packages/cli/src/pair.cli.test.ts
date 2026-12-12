/**
 * Face A: `trip pair --github`, the CLI end of PAT QR pairing (plan v0.1 C15, deviation D-17;
 * DESIGN §11.4 "PAT handoff"; design:D109; residue R4-29).
 *
 *   trip pair --github [--json]        (the PAT on stdin)
 *
 * It reads the PAT from stdin, never from an argument or the environment (R4-29: out of shell
 * history and process lists), calls GitHub once with it and reads the
 * `github-authentication-token-expiration` response header (Node, where CORS doesn't apply), and
 * prints the `trippat1:` payload as a QR on the terminal. `expires` is the header's date
 * (`YYYY-MM-DD`), or `null` when the header is absent. `--json` prints `{v, expires}` and never
 * the token. Empty stdin and a GitHub 401 exit non-zero with a clear message, never echoing the
 * token.
 *
 * The seam: `run(argv, io)` takes `io.stdin` (reads all of stdin) and `io.fetch` (GitHub), as
 * core's `appendLinesWithRetry` takes `fetch`; `main.ts` passes `process.stdin` and the global
 * `fetch`. The last block spawns the bundled CLI with a preloaded `fetch` stub to prove that
 * wiring through a real process's stdin. Tokens are synthetic (residue R4-11).
 */
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import * as core from '@trip/core';
import * as cli from './index.js';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface Io {
  stdin: () => Promise<string>;
  fetch: Fetch;
}
interface Result {
  code: number;
  stdout: string;
  stderr: string;
}
type Run = (argv: string[], io?: Io) => Promise<Result>;
const run: Run = (argv, io) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv, io) yet');
  return fn(argv, io);
};

const TOKEN = 'not-a-real-token-c15-cli';
const HEADER = 'github-authentication-token-expiration';

interface Call {
  url: string;
  init: RequestInit | undefined;
}

/** A scripted GitHub: answers every call with `status` and `headers`, recording each call. */
function github(
  status: number,
  headers: Record<string, string> = {},
): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: Fetch = (url, init) => {
    calls.push({ url, init });
    const body =
      status === 401
        ? { message: 'Bad credentials', documentation_url: 'https://docs.github.com/rest' }
        : { login: 'example-user' };
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
      }),
    );
  };
  return { fetch, calls };
}

const stdin = (text: string) => () => Promise.resolve(text);

/** The Authorization header a call carried, whatever form `init.headers` took. */
function authorization(call: Call | undefined): string | null {
  return new Headers(call?.init?.headers).get('authorization');
}

describe('trip pair --github: registration and usage', () => {
  it('is a known command: `pair` is not refused as unknown', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.stdout).not.toContain('unknown-command');
    expect(out.code).toBe(0);
  });

  it('lists `trip pair --github [--app <url>] [--json]` in the usage text, as the other commands are', async () => {
    const out = await run(['no-such-command']);
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/trip pair --github \[--app <url>\] \[--json\]/);
  });

  it('`trip pair` without --github is a usage error (exit 2) and calls nothing', async () => {
    const gh = github(200);
    const out = await run(['pair', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(2);
    expect(JSON.parse(out.stdout)).toMatchObject({ error: { code: 'bad-option' } });
    expect(gh.calls).toHaveLength(0);
  });

  it('an unknown option is a usage error (exit 2) and calls nothing', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--nope', '--json'], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(2);
    expect(JSON.parse(out.stdout)).toMatchObject({ error: { code: 'bad-option' } });
    expect(gh.calls).toHaveLength(0);
  });
});

describe('trip pair --github: reads the PAT from stdin only', () => {
  it('sends the stdin token to GitHub, in one call, as the Authorization credential', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    expect(gh.calls).toHaveLength(1);
    expect(new URL(gh.calls[0]?.url ?? '').host).toBe('api.github.com');
    expect(authorization(gh.calls[0])).toMatch(new RegExp(`^(Bearer|token) ${TOKEN}$`));
  });

  it('trims the trailing newline (and surrounding whitespace) a pipe adds', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json'], {
      stdin: stdin(`  ${TOKEN}\n`),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(0);
    expect(authorization(gh.calls[0])).toMatch(new RegExp(`^(Bearer|token) ${TOKEN}$`));
  });

  it('refuses a token given as an argument: exit 2, no GitHub call, the token not echoed', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', TOKEN], { stdin: stdin(''), fetch: gh.fetch });
    expect(out.code).toBe(2);
    expect(gh.calls).toHaveLength(0);
    expect(out.stdout).not.toContain(TOKEN);
    expect(out.stderr).not.toContain(TOKEN);
    expect(out.stderr).not.toMatch(/unknown command/);
  });

  it('refuses a token given as an argument in --json mode, the token not echoed', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json', TOKEN], {
      stdin: stdin(''),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(2);
    expect(gh.calls).toHaveLength(0);
    expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
    expect(JSON.parse(out.stdout)).toMatchObject({ error: { code: 'bad-option' } });
  });

  describe('ignores tokens in the environment', () => {
    const NAMES = ['GITHUB_TOKEN', 'GH_TOKEN', 'TRIP_PAT', 'TRIP_GITHUB_TOKEN'];
    const saved = new Map<string, string | undefined>();
    afterEach(() => {
      for (const [k, v] of saved) {
        if (v === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = v;
      }
      saved.clear();
    });

    it('with empty stdin and tokens set in the environment, fails as empty stdin and calls nothing', async () => {
      for (const k of NAMES) {
        saved.set(k, process.env[k]);
        process.env[k] = TOKEN;
      }
      const gh = github(200);
      const out = await run(['pair', '--github', '--json'], { stdin: stdin(''), fetch: gh.fetch });
      expect(out.code).not.toBe(0);
      expect(gh.calls).toHaveLength(0);
      expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
      const doc = JSON.parse(out.stdout) as { error?: { message?: string } };
      expect(doc.error?.message).toMatch(/stdin/i);
    });
  });
});

describe('trip pair --github: empty stdin', () => {
  it.each([
    ['nothing at all', ''],
    ['only a newline', '\n'],
    ['only whitespace', ' \t \n'],
  ])('%s: non-zero exit, a message naming stdin, and no GitHub call (text mode)', async (_n, s) => {
    const gh = github(200);
    const out = await run(['pair', '--github'], { stdin: stdin(s), fetch: gh.fetch });
    expect(out.code).not.toBe(0);
    expect(out.stderr).toMatch(/stdin/i);
    expect(gh.calls).toHaveLength(0);
  });

  it('in --json mode: non-zero exit and a JSON error naming stdin', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(''), fetch: gh.fetch });
    expect(out.code).not.toBe(0);
    const doc = JSON.parse(out.stdout) as { error?: { message?: string } };
    expect(doc.error?.message).toMatch(/stdin/i);
    expect(gh.calls).toHaveLength(0);
  });
});

describe('trip pair --github: a token outside visible ASCII or over 255 characters (SEC-1)', () => {
  it.each([
    ['a space inside', 'not-a-real token-c15-cli'],
    ['a line feed inside', 'not-a-real\ntoken-c15-cli'],
    ['a control character', 'not-a-real\u0001token-c15-cli'],
    ['a non-ASCII letter', 'not-a-r\u00e9al-token-c15-cli'],
    ['256 characters', 'x'.repeat(256)],
  ])('%s: exit 2, no GitHub call, the token not echoed', async (_n, token) => {
    for (const argv of [
      ['pair', '--github'],
      ['pair', '--github', '--json'],
    ]) {
      const gh = github(200);
      const out = await run(argv, { stdin: stdin(`${token}\n`), fetch: gh.fetch });
      expect(out.code).toBe(2);
      expect(gh.calls).toHaveLength(0);
      expect(`${out.stdout}${out.stderr}`.length).toBeGreaterThan(0);
      expect(out.stdout).not.toContain(token);
      expect(out.stderr).not.toContain(token);
    }
  });
});

describe('trip pair --github: the expiry header', () => {
  it('--json prints {v: 1, expires} with the header date as YYYY-MM-DD', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 12:34:56 UTC' });
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    const doc = JSON.parse(out.stdout) as Record<string, unknown>;
    expect(doc).toMatchObject({ v: 1, expires: '2027-03-01' });
  });

  it('reads the header case-insensitively (as GitHub sends GitHub-Authentication-Token-Expiration)', async () => {
    const gh = github(200, { 'GitHub-Authentication-Token-Expiration': '2027-04-15 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ v: 1, expires: '2027-04-15' });
  });

  it('an absent header gives expires: null (a token with no expiry)', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    const doc = JSON.parse(out.stdout) as Record<string, unknown>;
    expect(doc).toHaveProperty('expires', null);
    expect(doc['v']).toBe(1);
  });
});

describe('trip pair --github --json never carries the token', () => {
  it('has no token field', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).not.toHaveProperty('token');
  });

  it('the token string appears nowhere in stdout or stderr', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    expect(out.stdout).not.toContain(TOKEN);
    expect(out.stderr).not.toContain(TOKEN);
  });

  it('nor the trippat1: payload (which holds the token)', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    expect(`${out.stdout}${out.stderr}`).not.toContain('trippat1:');
  });
});

describe('trip pair --github: text mode prints a QR', () => {
  it('exits 0 and prints a block-character QR on stdout, nothing on stderr', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    expect(out.stdout).toMatch(/[█▀▄]/);
    expect(out.stderr).toBe('');
  });
});

describe('trip pair --github: GitHub refuses the token (401)', () => {
  it('text mode: non-zero exit, a message that says GitHub rejected the token, the token not echoed', async () => {
    const gh = github(401);
    const out = await run(['pair', '--github'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).not.toBe(0);
    expect(out.stderr).toMatch(/401|rejected|invalid|expired|revoked/i);
    expect(out.stdout).not.toContain(TOKEN);
    expect(out.stderr).not.toContain(TOKEN);
  });

  it('text mode: prints no QR', async () => {
    const gh = github(401);
    const out = await run(['pair', '--github'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).not.toBe(0);
    expect(gh.calls).toHaveLength(1);
    expect(out.stdout).not.toMatch(/[█▀▄]/);
  });

  it('--json: non-zero exit, a JSON error with a clear message, the token not echoed', async () => {
    const gh = github(401);
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).not.toBe(0);
    const doc = JSON.parse(out.stdout) as { error?: { message?: string } };
    expect(doc.error?.message).toMatch(/401|rejected|invalid|expired|revoked/i);
    expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
  });

  it('--json: prints no {v, expires} result', async () => {
    const gh = github(401, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--json'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).not.toBe(0);
    expect(gh.calls).toHaveLength(1);
    expect(JSON.parse(out.stdout)).not.toHaveProperty('expires');
  });
});

// ---------- --app: a QR the phone's camera opens (issue #25, spec Part A item 2) ----------

interface LinkApi {
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
  pairLink: (appUrl: string, payload: string) => string;
  pairTextFromLink: (text: string) => string | null;
  decodePairingText: (
    text: string,
  ) =>
    | { ok: true; payload: { v: 1; token: string; expires: string | null } }
    | { ok: false; reason: string };
}

/** Core's pairing-link API; fails with a clear message until core exports it. */
function linkApi(): LinkApi {
  const c = core as unknown as Partial<LinkApi>;
  if (
    typeof c.encodePatPayload !== 'function' ||
    typeof c.pairLink !== 'function' ||
    typeof c.pairTextFromLink !== 'function' ||
    typeof c.decodePairingText !== 'function'
  ) {
    throw new Error('@trip/core does not export pairLink, pairTextFromLink, decodePairingText yet');
  }
  return c as LinkApi;
}

const APP = 'https://example.org/trip/';

/**
 * The dark-module grid of a terminal QR (`█` both halves, `▀` top, `▄` bottom), quiet zone and
 * all; the rows are character rows doubled into module rows.
 */
function terminalGrid(text: string): boolean[][] {
  const lines = text.split('\n').filter((l) => /[█▀▄]/.test(l));
  const rows: boolean[][] = [];
  for (const line of lines) {
    const cells = Array.from(line);
    rows.push(cells.map((ch) => ch === '█' || ch === '▀'));
    rows.push(cells.map((ch) => ch === '█' || ch === '▄'));
  }
  return rows;
}

/** The core module grid with its quiet zone dropped: rows/cols that hold a dark module. */
function trimmed(grid: boolean[][]): string {
  const rowIdx = grid.map((r, i) => (r.some(Boolean) ? i : -1)).filter((i) => i >= 0);
  const width = Math.max(...grid.map((r) => r.length));
  const colIdx = [...Array(width).keys()].filter((c) => grid.some((r) => r[c] === true));
  const [r0, r1] = [Math.min(...rowIdx), Math.max(...rowIdx)];
  const [c0, c1] = [Math.min(...colIdx), Math.max(...colIdx)];
  return grid
    .slice(r0, r1 + 1)
    .map((r) => [...Array(c1 - c0 + 1).keys()].map((k) => (r[c0 + k] ? '1' : '0')).join(''))
    .join('\n');
}

/** Which text (if any) of `candidates` the terminal QR encodes: byte mode at any ECC level. */
function qrText(stdout: string, candidates: readonly string[]): string | null {
  const got = trimmed(terminalGrid(stdout));
  for (const text of candidates) {
    for (const level of ['L', 'M', 'Q', 'H'] as const) {
      const { modules } = QRCode.create([{ data: new TextEncoder().encode(text), mode: 'byte' }], {
        errorCorrectionLevel: level,
      });
      const grid = [...Array(modules.size).keys()].map((r) =>
        [...Array(modules.size).keys()].map((c) => modules.get(r, c) === 1),
      );
      if (trimmed(grid) === got) return text;
    }
  }
  return null;
}

describe('trip pair --github --app <url>: a QR the phone camera opens', () => {
  it('the QR encodes the pairing link whose payload decodes to the token and expiry', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--app', APP], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code, out.stderr).toBe(0);
    const payload = linkApi().encodePatPayload({ token: TOKEN, expires: '2027-03-01' });
    const link = linkApi().pairLink(APP, payload);
    const got = qrText(out.stdout, [link, payload]);
    expect(got, 'the QR is not the pairing link').toBe(link);
    expect(linkApi().pairTextFromLink(got ?? '')).toBe(payload);
    expect(linkApi().decodePairingText(got ?? '')).toEqual({
      ok: true,
      payload: { v: 1, token: TOKEN, expires: '2027-03-01' },
    });
  });

  it('accepts an http app URL on localhost (tests)', async () => {
    const gh = github(200);
    const url = 'http://localhost:5173/';
    const out = await run(['pair', '--github', '--app', url], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code, out.stderr).toBe(0);
    const payload = linkApi().encodePatPayload({ token: TOKEN, expires: null });
    expect(qrText(out.stdout, [linkApi().pairLink(url, payload)])).not.toBeNull();
  });

  it("the closing line says to scan it with the phone's camera, with the expiry note", async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--app', APP], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(0);
    const closing = out.stdout.split('\n').filter((l) => l.trim() !== '' && !/[█▀▄]/.test(l));
    expect(closing.join(' ')).toMatch(/camera/i);
    expect(closing.join(' ')).toMatch(/2027-03-01/);
  });

  it('the text output never prints the token or the link outside the QR', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--app', APP], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(0);
    expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
    expect(`${out.stdout}${out.stderr}`).not.toContain('#/pair/');
  });

  it('lists --app <url> on the pair line of the usage text', async () => {
    const out = await run(['no-such-command']);
    expect(out.stderr).toMatch(/trip pair --github[^\n]*--app <url>/);
  });
});

describe('trip pair --github --app: a bad value is a usage error', () => {
  it.each([
    ['http off localhost', 'http://example.org/trip/'],
    ['not a URL', 'not a url'],
    ['ftp', 'ftp://example.org/trip/'],
  ])('%s: exit 2, bad-option naming --app, no GitHub call', async (_n, url) => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--app', url, '--json'], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(2);
    const doc = JSON.parse(out.stdout) as { error?: { code?: string; message?: string } };
    expect(doc.error?.code).toBe('bad-option');
    expect(doc.error?.message).toMatch(/--app/);
    expect(doc.error?.message).toMatch(/https/);
    expect(gh.calls).toHaveLength(0);
  });

  it('--app with no value: exit 2, bad-option naming --app', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json', '--app'], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(2);
    const doc = JSON.parse(out.stdout) as { error?: { code?: string; message?: string } };
    expect(doc.error?.code).toBe('bad-option');
    expect(doc.error?.message).toMatch(/--app/);
  });

  it('text mode: a bad --app names --app on stderr and prints no QR', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--app', 'http://example.org/'], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/--app/);
    expect(out.stdout).not.toMatch(/[█▀▄]/);
  });

  it('never echoes the other arguments (a PAT given as --app is not printed back)', async () => {
    for (const argv of [
      ['pair', '--github', '--app', TOKEN],
      ['pair', '--github', '--json', '--app', TOKEN],
      ['pair', '--github', '--app', 'github_pat_demo_test_1'],
    ]) {
      const gh = github(200);
      const out = await run(argv, { stdin: stdin(''), fetch: gh.fetch });
      expect(out.code).toBe(2);
      expect(`${out.stdout}${out.stderr}`).toMatch(/--app/);
      expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
      expect(`${out.stdout}${out.stderr}`).not.toContain('github_pat_demo_test_1');
      expect(gh.calls).toHaveLength(0);
    }
  });
});

describe('trip pair --github without --app', () => {
  it("still prints today's trippat1: QR", async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    const { encodePatPayload } = core as unknown as Pick<LinkApi, 'encodePatPayload'>;
    const payload = encodePatPayload({ token: TOKEN, expires: '2027-03-01' });
    expect(qrText(out.stdout, [payload])).toBe(payload);
  });

  it("the closing line names --app as the way to a QR the phone's camera can open", async () => {
    const gh = github(200);
    const out = await run(['pair', '--github'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code).toBe(0);
    const closing = out.stdout.split('\n').filter((l) => l.trim() !== '' && !/[█▀▄]/.test(l));
    expect(closing.join(' ')).toMatch(/--app/);
    expect(closing.join(' ')).toMatch(/camera/i);
  });
});

describe('trip pair --github --app --json never carries the token or a link', () => {
  it('prints {v: 1, expires} only', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await run(['pair', '--github', '--app', APP, '--json'], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code, out.stderr).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ v: 1, expires: '2027-03-01' });
  });

  it('neither the token, the payload nor a pairing link appears in stdout or stderr', async () => {
    const gh = github(200);
    const out = await run(['pair', '--github', '--json', '--app', APP], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code, out.stderr).toBe(0);
    const all = `${out.stdout}${out.stderr}`;
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain('trippat1');
    expect(all).not.toContain('#/pair/');
    expect(all).not.toContain(encodeURIComponent(TOKEN));
  });
});

// ---------- a real process: stdin and fetch wired by main.ts ----------

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(ROOT, 'packages', 'cli', 'scripts', 'bundle.mjs');

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

let outDir = '';
let outfile = '';
let stub = '';
let callLog = '';
let bundled: SpawnSyncReturns<string> | undefined;

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), 'trip-c15-pair-'));
  dirs.push(outDir);
  outfile = join(outDir, 'trip.mjs');
  callLog = join(outDir, 'calls.log');
  stub = join(outDir, 'stub-fetch.mjs');
  // Replaces the global fetch before the CLI loads: logs each URL and answers as GitHub would.
  writeFileSync(
    stub,
    `import { appendFileSync } from 'node:fs';\n` +
      `globalThis.fetch = async (url) => {\n` +
      `  appendFileSync(${JSON.stringify(callLog)}, String(url) + '\\n');\n` +
      `  return new Response('{}', { status: 200, headers: { '${HEADER}': '2027-03-01 00:00:00 UTC' } });\n` +
      `};\n`,
  );
  bundled = spawnSync(process.execPath, [SCRIPT, '--outfile', outfile], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}, 150_000);

function runProcess(args: string[], input: string): Result {
  expect(bundled?.status, `${bundled?.stdout ?? ''}${bundled?.stderr ?? ''}`).toBe(0);
  const res = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(stub).href, outfile, ...args],
    { cwd: outDir, encoding: 'utf8', input, timeout: 60_000 },
  );
  return { code: res.status ?? -1, stdout: res.stdout, stderr: res.stderr };
}

describe('trip pair --github as a process (main.ts wiring)', () => {
  it('reads the token piped on stdin and prints {v, expires} without it', () => {
    rmSync(callLog, { force: true });
    const out = runProcess(['pair', '--github', '--json'], `${TOKEN}\n`);
    expect(out.code, out.stderr).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ v: 1, expires: '2027-03-01' });
    expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
    expect(readFileSync(callLog, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('with nothing piped on stdin, exits non-zero naming stdin and calls GitHub not at all', () => {
    rmSync(callLog, { force: true });
    const out = runProcess(['pair', '--github'], '');
    expect(out.code).not.toBe(0);
    expect(out.stderr).toMatch(/stdin/i);
    expect(existsSync(callLog)).toBe(false);
  });
});
