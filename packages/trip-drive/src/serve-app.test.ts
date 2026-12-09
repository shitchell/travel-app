/**
 * `serveApp`: one Node server for the test build and the GitHub mock, same origin (plan v0.1 C11;
 * residue C11-03, R4-08, R4-20; contract `.ai/reports/c11-contract.md` "Face C additions").
 *
 *   serveApp({dir, port?, owner, repo}) -> {url, mock, puts(), close()}
 *
 * It serves `dir` statically (`/` is index.html; `cache-control: no-store`), answers `/ping`, and
 * answers `/gh/**` through C2's msw handlers (`apiBase` `<origin>/gh`); `puts()` lists every PUT
 * the mock answered 2xx, in order.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serveApp } from './serve-app.js';

const OWNER = 'demo-owner';
const REPO = 'demo-data';
const INDEX = '<!doctype html><title>Trip</title><main>served-index-marker</main>\n';
const SCRIPT = 'export const marker = "served-script-marker";\n';
const MANIFEST = '{"name":"Trip"}\n';

interface Served {
  url: string;
  mock: {
    seed(branch: string, path: string, content: string): Promise<string>;
    file(branch: string, path: string): { text: string; sha: string } | undefined;
  };
  puts(): { path: string; branch: string }[];
  served(): { method: string; path: string }[];
  close(): Promise<void>;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function start(): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), 'trip-serve-app-'));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'index.html'), INDEX);
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'main.js'), SCRIPT);
  writeFileSync(join(dir, 'manifest.webmanifest'), MANIFEST);
  const served = (await serveApp({ dir, owner: OWNER, repo: REPO })) as Served;
  cleanups.push(() => served.close());
  return served;
}

const at = (s: Served, path: string): string => new URL(path, s.url).href;
const contents = (s: Served, path: string): string =>
  at(s, `/gh/repos/${OWNER}/${REPO}/contents/${path}`);
const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

describe('serveApp: the static test build (C11-03)', () => {
  it("serves the dir's index.html at /, as HTML, never cached", async () => {
    const s = await start();
    const res = await fetch(at(s, '/'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('serves a nested .js file with a JavaScript MIME type', async () => {
    const s = await start();
    const res = await fetch(at(s, '/assets/main.js'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SCRIPT);
    expect(res.headers.get('content-type')).toMatch(/javascript/);
  });

  it('serves a .webmanifest as application/manifest+json', async () => {
    const s = await start();
    const res = await fetch(at(s, '/manifest.webmanifest'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/manifest\+json/);
  });

  it('a missing file is 404', async () => {
    const s = await start();
    const res = await fetch(at(s, '/no-such-file.js'));
    expect(res.status).toBe(404);
  });

  it('answers /ping', async () => {
    const s = await start();
    const res = await fetch(at(s, '/ping'));
    expect(res.status).toBe(200);
  });

  it('served() records every request it answers, files, /ping, /gh/ and 404s, in order', async () => {
    const s = await start();
    expect(s.served()).toEqual([]);
    await fetch(at(s, '/'));
    await fetch(at(s, '/assets/main.js'));
    await fetch(at(s, '/ping'));
    await fetch(at(s, '/no-such-file.js'));
    await fetch(contents(s, 'x.json'), { method: 'HEAD' });
    expect(s.served()).toEqual([
      { method: 'GET', path: '/' },
      { method: 'GET', path: '/assets/main.js' },
      { method: 'GET', path: '/ping' },
      { method: 'GET', path: '/no-such-file.js' },
      { method: 'HEAD', path: `/gh/repos/${OWNER}/${REPO}/contents/x.json` },
    ]);
  });

  it('close() stops the server', async () => {
    const s = await start();
    expect((await fetch(at(s, '/ping'))).status).toBe(200);
    await s.close();
    await expect(fetch(at(s, '/ping'))).rejects.toThrow();
  });
});

describe('serveApp: the GitHub mock under /gh (C11-03, R4-20)', () => {
  const PATH = '~demo/trips/example.json';
  const TEXT = '{"$schema":"urn:trip:schema:trips"}\n';

  it('the raw form returns a seeded file byte for byte, with an ETag', async () => {
    const s = await start();
    await s.mock.seed('main', PATH, TEXT);
    const res = await fetch(`${contents(s, PATH)}?ref=main`, {
      headers: { Accept: 'application/vnd.github.raw' },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(TEXT);
    expect(res.headers.get('etag')).toBe(`"${s.mock.file('main', PATH)?.sha ?? ''}"`);
  });

  it('the JSON form returns the file base64-encoded, with its sha', async () => {
    const s = await start();
    const sha = await s.mock.seed('main', PATH, TEXT);
    const res = await fetch(`${contents(s, PATH)}?ref=main`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sha: string; content: string; encoding: string };
    expect(body.sha).toBe(sha);
    expect(body.encoding).toBe('base64');
    expect(Buffer.from(body.content.replace(/\s/g, ''), 'base64').toString('utf8')).toBe(TEXT);
  });

  it('reads by ref: a file seeded on bundle is not on main', async () => {
    const s = await start();
    await s.mock.seed('bundle', 'bundle.json', '{}\n');
    const onBundle = await fetch(`${contents(s, 'bundle.json')}?ref=bundle`, {
      headers: { Accept: 'application/vnd.github.raw' },
    });
    expect(onBundle.status).toBe(200);
    const onMain = await fetch(`${contents(s, 'bundle.json')}?ref=main`, {
      headers: { Accept: 'application/vnd.github.raw' },
    });
    expect(onMain.status).toBe(404);
  });

  it('a PUT lands in the mock and is recorded in puts() with its path and branch', async () => {
    const s = await start();
    expect(s.puts()).toEqual([]);
    const path = '~demo/ops/01JC000000000000000000DA01/2026-12.jsonl';
    const res = await fetch(contents(s, path), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'ops', content: b64('{"a":1}\n'), branch: 'main' }),
    });
    expect(res.status).toBe(201);
    expect(s.mock.file('main', path)?.text).toBe('{"a":1}\n');
    expect(s.puts()).toEqual([{ path, branch: 'main' }]);
  });

  it('puts() keeps order and leaves out a PUT the mock refused', async () => {
    const s = await start();
    const path = '~demo/ops/01JC000000000000000000DA01/2026-12.jsonl';
    const first = await fetch(contents(s, path), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'ops', content: b64('{"a":1}\n'), branch: 'main' }),
    });
    expect(first.status).toBe(201);
    // No sha for an existing file: the mock's 422.
    const refused = await fetch(contents(s, path), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'ops', content: b64('{"a":1}\n{"b":2}\n'), branch: 'main' }),
    });
    expect(refused.status).toBe(422);
    const sha = s.mock.file('main', path)?.sha;
    const second = await fetch(contents(s, path), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'ops',
        content: b64('{"a":1}\n{"b":2}\n'),
        branch: 'main',
        sha,
      }),
    });
    expect(second.status).toBe(200);
    expect(s.puts()).toEqual([
      { path, branch: 'main' },
      { path, branch: 'main' },
    ]);
  });

  it('two servers get two ports and two separate mocks', async () => {
    const a = await start();
    const b = await start();
    expect(a.url).not.toBe(b.url);
    await a.mock.seed('main', PATH, TEXT);
    expect(b.mock.file('main', PATH)).toBeUndefined();
  });
});
