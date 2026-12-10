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

  it('lists `trip pair --github [--json]` in the usage text, as the other commands are', async () => {
    const out = await run(['no-such-command']);
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/trip pair --github \[--json\]/);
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
