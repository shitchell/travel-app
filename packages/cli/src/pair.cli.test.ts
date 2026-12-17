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
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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

  // C19 (H7): bare `trip pair` is no longer a usage error; it makes a join code (tests below).
  it('`trip pair` without --github makes a join code (exit 0) and calls GitHub not at all', async () => {
    const gh = github(200);
    const dir = mkdtempSync(join(tmpdir(), 'trip-c19-bare-'));
    dirs.push(dir);
    const out = await run(['pair', '--config-dir', dir, '--json'], {
      stdin: stdin(TOKEN),
      fetch: gh.fetch,
    });
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ v: 1 });
    expect(out.stdout).not.toContain(TOKEN);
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

// ---------- bare `trip pair`: the join code (plan v0.2 C19; DESIGN §12.4, §10; H7, H9) ----------
//
//   trip pair [--config-dir <dir>] [--json]
//
// Makes a join code (`trip1:` + raw JSON, core's `encodeJoinCode`) with a fresh room and key each
// run. The config dir (`configDirFor`: --config-dir, else $XDG_CONFIG_HOME/trip, else
// ~/.config/trip) holds what it reads and writes:
//
// - `config.json`: the deployment config (same schema as the app's); `relay.url` and the optional
//   `relay.topicRoot` go into the code's relay block, and the allowlist is computed from it.
// - `relay-credentials.json` (0600): `{user, pass}` and optionally `url`, a per-user relay that
//   overrides config's `relay.url` (DESIGN §10.1 "Runtime precedence ... within the host
//   allowlist"); never argv. No relay block without a url and both credentials.
// - `pairing.json` (0600, written): the pairing as the join code's object `{v: 1, relay?, room,
//   key}`, which C20's `trip push`/`trip pull` read.
// - `join-code.svg` (0600, written only when the terminal is too narrow for the QR).
//
// The seam: `io.columns`, the terminal width (`process.stdout.columns` on a TTY, else undefined).
// `--json` prints `{v: 1, joinCode}`. A relay host outside the allowlist is refused with §10's
// message (H9), exit 1, `error.code` `host-not-allowed`, nothing written.

interface JoinIo {
  stdin: () => Promise<string>;
  fetch: Fetch;
  columns?: number;
}
const runJoin = (argv: string[], io: JoinIo): Promise<Result> =>
  (run as unknown as (a: string[], i: JoinIo) => Promise<Result>)(argv, io);

interface JoinApi {
  JOIN_CODE_PREFIX: string;
  encodeJoinCode: (code: Record<string, unknown>) => string;
  decodeJoinCode: (
    text: string,
  ) => { ok: true; code: Record<string, unknown> } | { ok: false; reason: string };
}
function joinApi(): JoinApi {
  const c = core as unknown as Partial<JoinApi>;
  if (typeof c.encodeJoinCode !== 'function' || typeof c.decodeJoinCode !== 'function') {
    throw new Error('@trip/core does not export encodeJoinCode, decodeJoinCode yet');
  }
  return c as JoinApi;
}

const RELAY_URL = 'wss://relay.example.org/mqtt';
const OTHER_RELAY = 'wss://relay.example.net/mqtt';
const RELAY_USER = 'example-user-c19';
const RELAY_PASS = 'not-a-real-relay-pass-c19';
const CREDS = 'relay-credentials.json';
const PAIRING = 'pairing.json';
const SVG = 'join-code.svg';

/** No GitHub and no stdin: bare `trip pair` needs neither. */
function offline(columns?: number): { io: JoinIo; calls: string[] } {
  const calls: string[] = [];
  const io: JoinIo = {
    stdin: () => {
      calls.push('stdin');
      return Promise.resolve('');
    },
    fetch: (url) => {
      calls.push(url);
      return Promise.reject(new Error('no network in this test'));
    },
    ...(columns === undefined ? {} : { columns }),
  };
  return { io, calls };
}

/** A fresh config dir holding `config.json` and the credentials file, when given. */
function configDir(config?: Record<string, unknown>, creds?: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c19-pair-'));
  dirs.push(dir);
  if (config !== undefined) writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  if (creds !== undefined) {
    writeFileSync(join(dir, CREDS), JSON.stringify(creds), { mode: 0o600 });
  }
  return dir;
}

const mode = (path: string): number => statSync(path).mode & 0o777;

async function pairJson(
  dir: string,
): Promise<{ out: Result; doc: { v?: unknown; joinCode?: unknown; error?: unknown } }> {
  const out = await runJoin(['pair', '--config-dir', dir, '--json'], offline().io);
  let doc: { v?: unknown; joinCode?: unknown; error?: unknown };
  try {
    doc = JSON.parse(out.stdout) as typeof doc;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(out.code)}): ${out.stdout}${out.stderr}`);
  }
  return { out, doc };
}

/** The decoded join code of a successful `--json` run. */
async function pairedCode(
  dir: string,
): Promise<{ joinCode: string; code: Record<string, unknown> }> {
  const { out, doc } = await pairJson(dir);
  expect(out.code, out.stdout + out.stderr).toBe(0);
  expect(typeof doc.joinCode).toBe('string');
  const decoded = joinApi().decodeJoinCode(String(doc.joinCode));
  if (!decoded.ok) throw new Error(`the printed join code does not decode: ${decoded.reason}`);
  return { joinCode: String(doc.joinCode), code: decoded.code };
}

describe('trip pair (no --github) --json: the join code (C19, H7)', () => {
  it('prints exactly {v: 1, joinCode} with a trip1: code', async () => {
    const { out, doc } = await pairJson(configDir());
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(Object.keys(doc).sort()).toEqual(['joinCode', 'v']);
    expect(doc.v).toBe(1);
    expect(String(doc.joinCode).startsWith('trip1:')).toBe(true);
  });

  it('the printed code decodes, and re-encoding the decoded code gives the same string (the plan acceptance)', async () => {
    const { joinCode, code } = await pairedCode(configDir());
    expect(joinApi().encodeJoinCode(code)).toBe(joinCode);
  });

  it('two runs give a different room and a different key (re-pairing rotates both)', async () => {
    const dir = configDir();
    const a = (await pairedCode(dir)).code;
    const b = (await pairedCode(dir)).code;
    expect(a['room']).not.toBe(b['room']);
    expect(a['key']).not.toBe(b['key']);
  });

  it('reads neither stdin nor the network', async () => {
    const { io, calls } = offline();
    const out = await runJoin(['pair', '--config-dir', configDir(), '--json'], io);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(calls).toEqual([]);
  });

  it('with config.json relay.url and topicRoot plus the credentials file, the code carries the relay block', async () => {
    const dir = configDir(
      { relay: { url: RELAY_URL, topicRoot: 'example-root' } },
      { user: RELAY_USER, pass: RELAY_PASS },
    );
    const { code } = await pairedCode(dir);
    expect(code['relay']).toEqual({
      url: RELAY_URL,
      topicRoot: 'example-root',
      user: RELAY_USER,
      pass: RELAY_PASS,
    });
  });

  it('with config.json relay.url (no topicRoot) and the credentials file, the relay block has no topicRoot', async () => {
    const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER, pass: RELAY_PASS });
    const { code } = await pairedCode(dir);
    expect(code['relay']).toEqual({ url: RELAY_URL, user: RELAY_USER, pass: RELAY_PASS });
  });

  it('with config.json relay.url but no credentials file: no relay block', async () => {
    const { code } = await pairedCode(configDir({ relay: { url: RELAY_URL } }));
    expect(code).not.toHaveProperty('relay');
  });

  it('with the credentials file but no relay url anywhere (no config.json): no relay block', async () => {
    const { code } = await pairedCode(configDir(undefined, { user: RELAY_USER, pass: RELAY_PASS }));
    expect(code).not.toHaveProperty('relay');
  });

  it('with a credentials file missing pass: no relay block', async () => {
    const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER });
    const { code } = await pairedCode(dir);
    expect(code).not.toHaveProperty('relay');
  });

  // C22b replaced "never carries a push block" with its opposite (residue C22b-07, C22b-21).
  it('with config.json push set, the code carries push {senderUrl, vapidPublicKey, token}, the token registered first with the operator credential', async () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const vapidPublicKey = publicKey
      .export({ format: 'der', type: 'spki' })
      .subarray(-65)
      .toString('base64url');
    const operator = randomBytes(32).toString('base64url');
    const dir = configDir(
      {
        relay: { url: RELAY_URL },
        push: { senderUrl: 'https://push.example.org', vapidPublicKey },
      },
      { user: RELAY_USER, pass: RELAY_PASS },
    );
    writeFileSync(join(dir, 'push-operator.json'), JSON.stringify({ token: operator }), {
      mode: 0o600,
    });
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const io: JoinIo = {
      stdin: () => Promise.resolve(''),
      fetch: (url, init) => {
        calls.push({ url, init });
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    };
    const out = await runJoin(['pair', '--config-dir', dir, '--json'], io);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    const decoded = joinApi().decodeJoinCode(
      String((JSON.parse(out.stdout) as { joinCode?: unknown }).joinCode),
    );
    if (!decoded.ok) throw new Error(decoded.reason);
    const push = decoded.code['push'] as Record<string, unknown> | undefined;
    expect(push?.['senderUrl']).toBe('https://push.example.org');
    expect(push?.['vapidPublicKey']).toBe(vapidPublicKey);
    expect(String(push?.['token'])).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://push.example.org/v1/tokens');
    expect((calls[0]?.init?.method ?? 'GET').toUpperCase()).toBe('POST');
    expect(new Headers(calls[0]?.init?.headers).get('authorization')).toBe(`Bearer ${operator}`);
    const sent = calls[0]?.init?.body;
    expect(JSON.parse(typeof sent === 'string' ? sent : 'null')).toEqual({
      token: push?.['token'],
    });
    expect(out.stdout).not.toContain(operator);
  });

  it('writes the pairing 0600 to <config dir>/pairing.json: the join code object (room, key, relay)', async () => {
    const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER, pass: RELAY_PASS });
    const { joinCode, code } = await pairedCode(dir);
    const path = join(dir, PAIRING);
    expect(existsSync(path)).toBe(true);
    expect(mode(path)).toBe(0o600);
    const pairing = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(pairing).toEqual(code);
    expect(joinApi().encodeJoinCode(pairing)).toBe(joinCode);
  });

  it('a re-pair overwrites pairing.json with the new room and key, still 0600', async () => {
    const dir = configDir();
    await pairedCode(dir);
    const second = (await pairedCode(dir)).code;
    const path = join(dir, PAIRING);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(second);
    expect(mode(path)).toBe(0o600);
  });
});

describe('trip pair: a relay host outside the allowlist is refused (C19, H7, H9; R7-10)', () => {
  // config.json's own relay.url feeds the allowlist, so it can't be refused; the check is reached
  // through the credentials file's per-user relay url, which must be on the allowlist computed
  // from config.json (relay.url, extraHosts, the public defaults).
  const MESSAGE =
    "this deployment doesn't allow host relay.example.net; ask its operator to add it to extraHosts";

  it('a credentials relay url on a host the allowlist lacks: exit 1, host-not-allowed with §10 message', async () => {
    const dir = configDir(
      { relay: { url: RELAY_URL } },
      { url: OTHER_RELAY, user: RELAY_USER, pass: RELAY_PASS },
    );
    const { out, doc } = await pairJson(dir);
    expect(out.code).toBe(1);
    expect(doc.error).toEqual({ code: 'host-not-allowed', message: MESSAGE });
    expect(doc).not.toHaveProperty('joinCode');
  });

  it('text mode: exit 1, the message on stderr, no QR on stdout', async () => {
    const dir = configDir(
      { relay: { url: RELAY_URL } },
      { url: OTHER_RELAY, user: RELAY_USER, pass: RELAY_PASS },
    );
    const out = await runJoin(['pair', '--config-dir', dir], offline().io);
    expect(out.code).toBe(1);
    expect(out.stderr).toContain(MESSAGE);
    expect(out.stdout).not.toMatch(/[█▀▄]/);
  });

  it('the refusal writes no pairing.json and no SVG, and never prints the relay pass', async () => {
    const dir = configDir(
      { relay: { url: RELAY_URL } },
      { url: OTHER_RELAY, user: RELAY_USER, pass: RELAY_PASS },
    );
    const json = await pairJson(dir);
    const text = await runJoin(['pair', '--config-dir', dir], offline(10).io);
    expect(json.out.code).toBe(1);
    expect(text.code).toBe(1);
    expect(existsSync(join(dir, PAIRING))).toBe(false);
    expect(existsSync(join(dir, SVG))).toBe(false);
    for (const o of [json.out, text]) expect(`${o.stdout}${o.stderr}`).not.toContain(RELAY_PASS);
  });

  it('the same host named in config.json extraHosts is admitted: the code carries that relay', async () => {
    const dir = configDir(
      { relay: { url: RELAY_URL }, extraHosts: ['relay.example.net'] },
      { url: OTHER_RELAY, user: RELAY_USER, pass: RELAY_PASS },
    );
    const { code } = await pairedCode(dir);
    expect(code['relay']).toEqual({ url: OTHER_RELAY, user: RELAY_USER, pass: RELAY_PASS });
  });

  it('a ws:// relay on a host allowlisted only as wss is refused (CSP scheme matching, H9)', async () => {
    const dir = configDir(
      { relay: { url: RELAY_URL } },
      { url: 'ws://relay.example.org/mqtt', user: RELAY_USER, pass: RELAY_PASS },
    );
    const { out, doc } = await pairJson(dir);
    expect(out.code).toBe(1);
    expect(doc.error).toEqual({
      code: 'host-not-allowed',
      message:
        "this deployment doesn't allow host relay.example.org; ask its operator to add it to extraHosts",
    });
  });
});

describe('trip pair: secrets never reach error text (C19, H7)', () => {
  it('a stray argument (perhaps a pass) is a usage error that never echoes it', async () => {
    const dir = configDir();
    for (const argv of [
      ['pair', '--config-dir', dir, RELAY_PASS, '--json'],
      ['pair', '--config-dir', dir, RELAY_PASS],
    ]) {
      const out = await runJoin(argv, offline().io);
      expect(out.code).toBe(2);
      expect(`${out.stdout}${out.stderr}`).not.toContain(RELAY_PASS);
    }
  });

  it('a credentials file that is not JSON: exit 1 naming the file, its content not printed, nothing written', async () => {
    const dir = configDir({ relay: { url: RELAY_URL } });
    writeFileSync(join(dir, CREDS), `user=${RELAY_USER} pass=${RELAY_PASS}`, { mode: 0o600 });
    const out = await runJoin(['pair', '--config-dir', dir, '--json'], offline().io);
    expect(out.code).toBe(1);
    expect(out.stdout).toContain(CREDS);
    expect(`${out.stdout}${out.stderr}`).not.toContain(RELAY_PASS);
    expect(existsSync(join(dir, PAIRING))).toBe(false);
  });
});

describe('trip pair: the pairing files are created 0600, never rewritten in place (C19 fix SEC-2)', () => {
  it('over a pre-existing 0644 pairing.json: a new file (another inode) holds the new key, 0600', async () => {
    const dir = configDir();
    const path = join(dir, PAIRING);
    writeFileSync(path, '{"old":true}\n');
    chmodSync(path, 0o644);
    const before = statSync(path).ino;
    const { code } = await pairedCode(dir);
    const after = statSync(path);
    expect(after.ino).not.toBe(before);
    expect(after.mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(code);
  });

  it('over a pre-existing 0644 join-code.svg: the new SVG is 0600 and no temp file is left', async () => {
    const dir = configDir();
    const svg = join(dir, SVG);
    writeFileSync(svg, '<svg old/>');
    chmodSync(svg, 0o644);
    const out = await runJoin(['pair', '--config-dir', dir], offline(40).io);
    expect(out.code, out.stderr).toBe(0);
    expect(mode(svg)).toBe(0o600);
    expect(readFileSync(svg, 'utf8')).not.toContain('<svg old/>');
    expect(readdirSync(dir).sort()).toEqual([PAIRING, SVG].sort());
  });
});

describe('trip pair: a credentials file readable by others is refused (C19 fix SEC-3)', () => {
  for (const perm of [0o644, 0o640, 0o604]) {
    it(`mode ${perm.toString(8)}: exit 1, bad-config naming the file and chmod 600, its content not printed`, async () => {
      const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER, pass: RELAY_PASS });
      chmodSync(join(dir, CREDS), perm);
      const { out, doc } = await pairJson(dir);
      expect(out.code).toBe(1);
      const error = doc.error as { code?: unknown; message?: unknown };
      expect(error.code).toBe('bad-config');
      expect(String(error.message)).toContain(join(dir, CREDS));
      expect(String(error.message)).toContain('chmod 600');
      expect(`${out.stdout}${out.stderr}`).not.toContain(RELAY_PASS);
      expect(`${out.stdout}${out.stderr}`).not.toContain(RELAY_USER);
      expect(existsSync(join(dir, PAIRING))).toBe(false);
    });
  }

  it('mode 0400 (owner read only) is accepted', async () => {
    const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER, pass: RELAY_PASS });
    chmodSync(join(dir, CREDS), 0o400);
    const { code } = await pairedCode(dir);
    expect(code['relay']).toEqual({ url: RELAY_URL, user: RELAY_USER, pass: RELAY_PASS });
  });
});

// ---------- the QR and its fallback (C19, H7; DESIGN §12.4: modules + 8 columns) ----------

/** The module count of a code of this shape's QR (byte mode, ECC L): length decides it. */
function modulesFor(relay?: Record<string, unknown>): number {
  const sample = joinApi().encodeJoinCode({
    v: 1,
    ...(relay === undefined ? {} : { relay }),
    room: 'A'.repeat(22),
    key: 'A'.repeat(43),
  });
  return QRCode.create([{ data: new TextEncoder().encode(sample), mode: 'byte' }], {
    errorCorrectionLevel: 'L',
  }).modules.size;
}

/** The join code `trip pair` wrote last, from pairing.json. */
const writtenCode = (dir: string): string =>
  joinApi().encodeJoinCode(
    JSON.parse(readFileSync(join(dir, PAIRING), 'utf8')) as Record<string, unknown>,
  );

/** The QR's character rows: the run of lines `span` wide holding only blocks and spaces. */
function qrRows(stdout: string, span: number): string[] {
  const lines = stdout.split('\n');
  const isRow = (l: string): boolean => Array.from(l).length === span && /^[ █▀▄]+$/.test(l);
  const start = lines.findIndex(isRow);
  if (start < 0) return [];
  const rows: string[] = [];
  for (let i = start; i < lines.length && isRow(lines[i] ?? ''); i++) rows.push(lines[i] ?? '');
  return rows;
}

describe('trip pair (text): the terminal QR (C19, H7)', () => {
  it('unknown columns: the QR is printed and decodes back to the join code', async () => {
    const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER, pass: RELAY_PASS });
    const out = await runJoin(['pair', '--config-dir', dir], offline().io);
    expect(out.code, out.stderr).toBe(0);
    const code = writtenCode(dir);
    expect(qrText(out.stdout, [code])).toBe(code);
    expect(existsSync(join(dir, SVG))).toBe(false);
  });

  it('the QR has a 4-module quiet zone: modules + 8 columns, blank 4 modules on every side', async () => {
    const dir = configDir();
    const out = await runJoin(['pair', '--config-dir', dir], offline().io);
    expect(out.code, out.stderr).toBe(0);
    const size = modulesFor();
    const span = size + 8;
    const rows = qrRows(out.stdout, span);
    expect(rows.length, 'no QR rows modules + 8 wide').toBe(Math.ceil(span / 2));
    // Module grid from the character rows: `▀` top, `▄` bottom, `█` both.
    const grid: boolean[][] = [];
    for (const row of rows) {
      const cells = Array.from(row);
      grid.push(cells.map((ch) => ch === '█' || ch === '▀'));
      grid.push(cells.map((ch) => ch === '█' || ch === '▄'));
    }
    const dark = (r: number, c: number): boolean => grid[r]?.[c] === true;
    for (let r = 0; r < span; r++) {
      for (let c = 0; c < span; c++) {
        const inQuiet = r < 4 || c < 4 || r >= span - 4 || c >= span - 4;
        if (inQuiet) expect(dark(r, c), `module (${String(r)}, ${String(c)})`).toBe(false);
      }
    }
    // The finder pattern's corner sits right inside the zone.
    expect(dark(4, 4)).toBe(true);
    expect(dark(span - 5, 4)).toBe(true);
    expect(dark(4, span - 5)).toBe(true);
  });

  it('columns exactly modules + 8: the QR is printed, no SVG', async () => {
    const dir = configDir();
    const out = await runJoin(['pair', '--config-dir', dir], offline(modulesFor() + 8).io);
    expect(out.code, out.stderr).toBe(0);
    const code = writtenCode(dir);
    expect(qrText(out.stdout, [code])).toBe(code);
    expect(existsSync(join(dir, SVG))).toBe(false);
  });

  it('columns known and under modules + 8: an SVG written 0600 to the config dir, its path printed, no terminal QR', async () => {
    const relay = { url: RELAY_URL, user: RELAY_USER, pass: RELAY_PASS };
    const dir = configDir({ relay: { url: RELAY_URL } }, { user: RELAY_USER, pass: RELAY_PASS });
    const out = await runJoin(['pair', '--config-dir', dir], offline(modulesFor(relay) + 7).io);
    expect(out.code, out.stderr).toBe(0);
    const path = join(dir, SVG);
    expect(existsSync(path)).toBe(true);
    expect(mode(path)).toBe(0o600);
    expect(readFileSync(path, 'utf8')).toMatch(/<svg[\s>]/);
    expect(out.stdout).toContain(path);
    expect(out.stdout).not.toMatch(/[█▀▄]/);
    expect(readdirSync(dir)).toContain(PAIRING);
  });

  it('a narrow terminal (40 columns) also falls back to the SVG', async () => {
    const dir = configDir();
    const out = await runJoin(['pair', '--config-dir', dir], offline(40).io);
    expect(out.code, out.stderr).toBe(0);
    expect(modulesFor() + 8).toBeGreaterThan(40);
    expect(existsSync(join(dir, SVG))).toBe(true);
    expect(out.stdout).not.toMatch(/[█▀▄]/);
  });
});

describe('trip pair --github keeps the 4-module quiet zone too (C19, H7)', () => {
  it('its QR is the payload QR modules + 8 wide', async () => {
    const gh = github(200, { [HEADER]: '2027-03-01 00:00:00 UTC' });
    const out = await runJoin(['pair', '--github'], { stdin: stdin(TOKEN), fetch: gh.fetch });
    expect(out.code, out.stderr).toBe(0);
    const payload = linkApi().encodePatPayload({ token: TOKEN, expires: '2027-03-01' });
    const size = QRCode.create([{ data: new TextEncoder().encode(payload), mode: 'byte' }], {
      errorCorrectionLevel: 'L',
    }).modules.size;
    expect(qrRows(out.stdout, size + 8).length).toBe(Math.ceil((size + 8) / 2));
  });
});

// ---------- --schema-dir (C21 F5: a bundled trip.mjs away from the repo) ----------

const REPO_SCHEMA = join(ROOT, 'schema');

describe('trip pair --schema-dir: where the deploy-config schema is read from (C21 F5)', () => {
  it('reads the schema from --schema-dir: a dir without deploy-config.json fails naming that dir', async () => {
    const empty = configDir();
    const out = await runJoin(
      ['pair', '--config-dir', configDir(), '--schema-dir', empty, '--json'],
      offline().io,
    );
    expect(out.code).toBe(1);
    expect(out.stdout).toContain(`the deploy-config schema can't be read from ${empty}`);
  });

  it('with --schema-dir <repo>/schema: the join code as without it', async () => {
    const out = await runJoin(
      ['pair', '--config-dir', configDir(), '--schema-dir', REPO_SCHEMA, '--json'],
      offline().io,
    );
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(String((JSON.parse(out.stdout) as { joinCode: unknown }).joinCode)).toMatch(/^trip1:/);
  });

  it('--schema-dir with no value, or with --github, is a usage error (exit 2)', async () => {
    expect((await runJoin(['pair', '--json', '--schema-dir'], offline().io)).code).toBe(2);
    expect(
      (await runJoin(['pair', '--github', '--schema-dir', REPO_SCHEMA, '--json'], offline().io))
        .code,
    ).toBe(2);
  });

  it('is on the join-code pair line of the usage text', async () => {
    const out = await runJoin(['nope'], offline().io);
    expect(out.stdout + out.stderr).toContain(
      'trip pair [--config-dir <dir>] [--schema-dir <dir>] [--json]',
    );
  });
});
