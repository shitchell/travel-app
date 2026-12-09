import { createHash } from 'node:crypto';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appendLinesWithRetry, type AppendLinesOptions } from '@trip/core';
import * as mocks from './index.js';
import { createGitHubMock, githubFixtures } from './github.js';

/**
 * Contract tests: the GitHub contents mock against the responses transcribed from spike 1
 * (.ai/spikes/1-github-round-trip.md 1-3), then the 409/422 retry rule (DESIGN 11.4,
 * design:D103) driven against it, "keys on status, not message text" included.
 * Handlers run in msw's Node server (residue R4-20). Per-branch behaviour (residue R4-03), the
 * error bodies' extra fields, the JSON form's fields, wrapping and exact 1,048,576-byte cutoff, the
 * 201 create, the race-before-no-sha order, a sha for a missing path, the no-content 422 and the
 * path prefix on the stale-sha message have no recorded response, so their tests say
 * "not transcribed" (their fixtures carry `transcribed: false`).
 */

const API = 'https://api.github.com';
const PATH = 'ops/01J0000000000000000000000A/2026-01.jsonl';
const BUNDLE = 'bundle.json';
const TOKEN = 'test-token';
const ONE_MB = 1_048_576;
const CACHE_CONTROL = 'private, max-age=60, s-maxage=60';
const SHA_RE = /^[0-9a-f]{40}$/;
const NO_SHA_MESSAGE = 'Invalid request.\n\n"sha" wasn\'t supplied.';

const LINE_1 = '{"id":"01J0000000000000000000000B"}\n';
const LINE_2 = '{"id":"01J0000000000000000000000C"}\n';
const OTHER = '{"id":"01J0000000000000000000000D"}\n';
const PENDING_1 = '{"id":"01J0000000000000000000000E"}\n';
const PENDING_2 = '{"id":"01J0000000000000000000000F"}\n';

const mock = createGitHubMock({ owner: 'owner', repo: 'data' });
const server = setupServer(...mock.handlers);

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
  mock.reset();
});
afterAll(() => {
  server.close();
});

interface ContentsJson {
  type: string;
  name: string;
  path: string;
  sha: string;
  size: number;
  encoding: string;
  content: string;
}

interface PutJson {
  content: { sha: string };
  commit: { sha: string };
}

interface ErrorJson {
  message: string;
  documentation_url?: unknown;
  status?: unknown;
}

interface FixtureEntry {
  transcribed: boolean;
  source: string;
}

function contentsUrl(path: string, ref?: string): string {
  const query = ref === undefined ? '' : `?ref=${ref}`;
  return `${API}/repos/owner/data/contents/${path}${query}`;
}

function blobSha(bytes: Uint8Array): string {
  return createHash('sha1')
    .update(`blob ${String(bytes.byteLength)}\0`)
    .update(bytes)
    .digest('hex');
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function decodeB64(content: string): string {
  return Buffer.from(content.replace(/\s/g, ''), 'base64').toString('utf8');
}

/** A JSON-lines file of `size` bytes: lines of `x` padding, each ending in `\n`. */
function bigText(size: number): string {
  const line = '{"pad":"' + 'x'.repeat(990) + '"}\n';
  const whole = line.repeat(Math.floor(size / line.length));
  const rest = size - whole.length;
  return rest === 0 ? whole : whole + 'x'.repeat(rest - 1) + '\n';
}

function getJson(path: string, ref?: string): Promise<Response> {
  return fetch(contentsUrl(path, ref), {
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json' },
    cache: 'no-store',
  });
}

function getRaw(
  path: string,
  opts: { ref?: string; ifNoneMatch?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${TOKEN}`,
    Accept: 'application/vnd.github.raw',
  };
  if (opts.ifNoneMatch !== undefined) headers['If-None-Match'] = opts.ifNoneMatch;
  return fetch(contentsUrl(path, opts.ref), { headers, cache: 'no-store' });
}

function put(
  path: string,
  body: { content: string; sha?: string; branch?: string; message?: string },
): Promise<Response> {
  return fetch(contentsUrl(path), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message: 'ops: append', ...body }),
    cache: 'no-store',
  });
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function expectCors(res: Response): void {
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  const exposed = (res.headers.get('Access-Control-Expose-Headers') ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase());
  expect(exposed).toContain('etag');
}

/** Puts `text` on main at PATH and returns the PUT body (to read its commit sha). */
async function putOk(text: string, sha?: string): Promise<PutJson> {
  const res = await put(
    PATH,
    sha === undefined ? { content: b64(text) } : { content: b64(text), sha },
  );
  expect([200, 201]).toContain(res.status);
  return readJson<PutJson>(res);
}

function fixtureEntries(): FixtureEntry[] {
  return Object.values(githubFixtures as unknown as Record<string, FixtureEntry>);
}

describe('exports', () => {
  it('@trip/mocks re-exports createGitHubMock and githubFixtures and keeps packageName', () => {
    expect(mocks.createGitHubMock).toBe(createGitHubMock);
    expect(mocks.githubFixtures).toBe(githubFixtures);
    expect(mocks.packageName).toBe('@trip/mocks');
  });

  it('handlers is a non-empty list of msw handlers', () => {
    expect(mock.handlers.length).toBeGreaterThan(0);
  });
});

describe('githubFixtures (spike 1)', () => {
  it('marks every fixture with transcribed: boolean and a source string', () => {
    const entries = fixtureEntries();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(typeof entry.transcribed).toBe('boolean');
      expect(typeof entry.source).toBe('string');
    }
  });

  it('cites a spike 1 section for every transcribed fixture', () => {
    const transcribed = fixtureEntries().filter((e) => e.transcribed);
    expect(transcribed.length).toBeGreaterThan(0);
    for (const entry of transcribed) {
      expect(entry.source).toMatch(/^spike 1 §[1-3]\b/);
    }
  });

  it('carries the recorded 422 message and Cache-Control value verbatim', () => {
    const text = JSON.stringify(githubFixtures);
    expect(text).toContain(JSON.stringify(NO_SHA_MESSAGE).slice(1, -1));
    expect(text).toContain(CACHE_CONTROL);
  });
});

describe('seed and file', () => {
  it('seed returns the git blob sha-1 of the bytes, and file() reports bytes, text and sha', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    expect(sha).toBe(blobSha(utf8(LINE_1)));
    const file = mock.file('main', PATH);
    expect(file?.text).toBe(LINE_1);
    expect(file?.sha).toBe(sha);
    expect(Array.from(file?.bytes ?? [])).toEqual(Array.from(utf8(LINE_1)));
  });

  it('seed accepts bytes', async () => {
    const bytes = utf8(LINE_2);
    expect(await mock.seed('main', PATH, bytes)).toBe(blobSha(bytes));
    expect(mock.file('main', PATH)?.text).toBe(LINE_2);
  });

  it('reset() forgets every file', async () => {
    await mock.seed('main', PATH, LINE_1);
    mock.reset();
    expect(mock.file('main', PATH)).toBeUndefined();
    expect((await getJson(PATH)).status).toBe(404);
  });
});

describe('§1 CORS (transcribed)', () => {
  it('answers a preflight with 204, allowing Authorization, If-None-Match and PUT', async () => {
    const res = await fetch(contentsUrl(PATH), {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:8080',
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'authorization, if-none-match',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const allowed = (res.headers.get('Access-Control-Allow-Headers') ?? '').toLowerCase();
    expect(allowed).toContain('authorization');
    expect(allowed).toContain('if-none-match');
    expect(res.headers.get('Access-Control-Allow-Methods') ?? '').toContain('PUT');
  });

  it('every response carries Allow-Origin * and exposes ETag, errors included', async () => {
    await mock.seed('main', PATH, LINE_1);
    const raw = await getRaw(PATH);
    expectCors(raw);
    expectCors(await getRaw(PATH, { ifNoneMatch: raw.headers.get('ETag') ?? '' }));
    expectCors(await getJson(PATH));
    expectCors(await put(PATH, { content: b64(LINE_2) }));
    expectCors(await put(PATH, { content: b64(LINE_2), sha: '0'.repeat(40) }));
    expectCors(await put(PATH, { content: b64(LINE_2), sha: blobSha(utf8(LINE_1)) }));
    expectCors(await put('ops/01J0000000000000000000000A/2026-02.jsonl', { content: b64(LINE_1) }));
    expectCors(await getJson('missing.json'));
  });
});

describe('§2 raw reads, ETag and 304 (transcribed)', () => {
  it('a raw GET returns 200, the bytes, the quoted blob sha as ETag and Cache-Control private', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const res = await getRaw(PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get('ETag')).toBe(`"${sha}"`);
    expect(res.headers.get('Cache-Control')).toBe(CACHE_CONTROL);
    expect(await res.text()).toBe(LINE_1);
  });

  it('the raw ETag equals the JSON form sha', async () => {
    await mock.seed('main', PATH, LINE_1);
    const etag = (await getRaw(PATH)).headers.get('ETag');
    const body = await readJson<ContentsJson>(await getJson(PATH));
    expect(etag).toBe(`"${body.sha}"`);
  });

  it('a matching If-None-Match gets 304 with no body', async () => {
    await mock.seed('main', PATH, LINE_1);
    const etag = (await getRaw(PATH)).headers.get('ETag') ?? '';
    const res = await getRaw(PATH, { ifNoneMatch: etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
  });

  it('after a change the same conditional GET gets 200 with a new ETag', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const etag = (await getRaw(PATH)).headers.get('ETag') ?? '';
    await putOk(LINE_1 + LINE_2, sha);
    const res = await getRaw(PATH, { ifNoneMatch: etag });
    expect(res.status).toBe(200);
    expect(res.headers.get('ETag')).not.toBe(etag);
    expect(res.headers.get('ETag')).toBe(`"${blobSha(utf8(LINE_1 + LINE_2))}"`);
    expect(await res.text()).toBe(LINE_1 + LINE_2);
  });

  it('a 1.5 MB file reads raw: 200 with all 1,500,012 bytes, then 304 on a conditional repeat', async () => {
    await mock.seed('main', BUNDLE, bigText(1_500_012));
    const res = await getRaw(BUNDLE);
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.byteLength).toBe(1_500_012);
    const again = await getRaw(BUNDLE, { ifNoneMatch: res.headers.get('ETag') ?? '' });
    expect(again.status).toBe(304);
  });
});

describe('§2 the JSON form and the 1.5 MB file (transcribed)', () => {
  it('a JSON GET returns the blob sha, base64 encoding and the content', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const res = await getJson(PATH);
    expect(res.status).toBe(200);
    const body = await readJson<ContentsJson>(res);
    expect(body).toMatchObject({ sha, encoding: 'base64' });
    expect(decodeB64(body.content)).toBe(LINE_1);
  });

  it('a 1.5 MB file in the JSON form has encoding none and an empty content, with its sha', async () => {
    const sha = await mock.seed('main', BUNDLE, bigText(1_500_012));
    const body = await readJson<ContentsJson>(await getJson(BUNDLE));
    expect(body.encoding).toBe('none');
    expect(body.content).toBe('');
    expect(body.sha).toBe(sha);
  });
});

describe('not transcribed: the JSON form fields and wrapping', () => {
  it('not transcribed: a JSON GET returns type, name, path, sha, size, base64 encoding and the content', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const res = await getJson(PATH);
    expect(res.status).toBe(200);
    const body = await readJson<ContentsJson>(res);
    expect(body).toMatchObject({
      type: 'file',
      name: '2026-01.jsonl',
      path: PATH,
      sha,
      size: utf8(LINE_1).byteLength,
      encoding: 'base64',
    });
    expect(decodeB64(body.content)).toBe(LINE_1);
  });

  it('not transcribed: a 1.5 MB file in the JSON form reports its size', async () => {
    await mock.seed('main', BUNDLE, bigText(1_500_012));
    const body = await readJson<ContentsJson>(await getJson(BUNDLE));
    expect(body.size).toBe(1_500_012);
  });

  it('not transcribed: the JSON form wraps base64 at 60 columns, each line ending in \\n', async () => {
    const text = bigText(1_000);
    await mock.seed('main', PATH, text);
    const body = await readJson<ContentsJson>(await getJson(PATH));
    expect(body.content.endsWith('\n')).toBe(true);
    const lines = body.content.slice(0, -1).split('\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(0, -1)) expect(line).toHaveLength(60);
    expect(lines.join('')).toBe(b64(text));
  });
});

describe('not transcribed: the JSON form 1,048,576-byte boundary', () => {
  it('not transcribed: exactly 1,048,576 bytes is still returned as base64 content', async () => {
    await mock.seed('main', BUNDLE, bigText(ONE_MB));
    const body = await readJson<ContentsJson>(await getJson(BUNDLE));
    expect(body.encoding).toBe('base64');
    expect(decodeB64(body.content).length).toBe(ONE_MB);
  });

  it('not transcribed: 1,048,577 bytes is returned with encoding none and empty content', async () => {
    await mock.seed('main', BUNDLE, bigText(ONE_MB + 1));
    const body = await readJson<ContentsJson>(await getJson(BUNDLE));
    expect(body.encoding).toBe('none');
    expect(body.content).toBe('');
    expect(body.size).toBe(ONE_MB + 1);
  });
});

describe('§2 the PUT response (transcribed)', () => {
  it('an update returns 200 with content.sha (the new blob sha) and commit.sha', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const res = await put(PATH, { content: b64(LINE_1 + LINE_2), sha });
    expect(res.status).toBe(200);
    const body = await readJson<PutJson>(res);
    expect(body.content.sha).toBe(blobSha(utf8(LINE_1 + LINE_2)));
    expect(body.commit.sha).toMatch(SHA_RE);
    expect(mock.file('main', PATH)?.text).toBe(LINE_1 + LINE_2);
  });

  it('the PUT ETag is weak and is not the blob sha', async () => {
    const res = await put(PATH, { content: b64(LINE_1) });
    const etag = res.headers.get('ETag') ?? '';
    const body = await readJson<PutJson>(res);
    expect(etag).toMatch(/^W\/".+"$/);
    expect(etag).not.toContain(body.content.sha);
  });

  it('the PUT response carries Cache-Control private', async () => {
    const res = await put(PATH, { content: b64(LINE_1) });
    expect(res.headers.get('Cache-Control')).toBe(CACHE_CONTROL);
  });
});

describe('not transcribed: PUT outcomes spike 1 did not record', () => {
  it('not transcribed: a create returns 201 with content.sha', async () => {
    const res = await put(PATH, { content: b64(LINE_1) });
    expect(res.status).toBe(201);
    const body = await readJson<PutJson>(res);
    expect(body.content.sha).toBe(blobSha(utf8(LINE_1)));
    expect(mock.file('main', PATH)?.sha).toBe(body.content.sha);
  });

  it('not transcribed: a pending race is checked first and wins over a missing sha', async () => {
    await putOk(LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const res = await put(PATH, { content: b64(LINE_1 + PENDING_1) });
    expect(res.status).toBe(409);
    expect((await readJson<ErrorJson>(res)).message).toMatch(/^is at [0-9a-f]{40} but expected/);
  });

  it('not transcribed: a sha sent for a path that does not exist gets the stale-sha 409', async () => {
    const res = await put(PATH, { content: b64(LINE_1), sha: blobSha(utf8(LINE_2)) });
    expect(res.status).toBe(409);
    expect((await readJson<ErrorJson>(res)).message).toMatch(/does not match $/);
    expect(mock.file('main', PATH)).toBeUndefined();
  });

  it('not transcribed: a PUT with no content gets 422 "content" wasn\'t supplied', async () => {
    const res = await fetch(contentsUrl(PATH), {
      method: 'PUT',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'ops: append' }),
    });
    expect(res.status).toBe(422);
    expect((await readJson<ErrorJson>(res)).message).toBe(githubFixtures.contentMissing422.message);
    expect(mock.file('main', PATH)).toBeUndefined();
  });

  it('not transcribed: the stale-sha message starts with the path', async () => {
    const current = await mock.seed('main', PATH, LINE_1);
    const res = await put(PATH, { content: b64(LINE_1 + PENDING_1), sha: blobSha(utf8(LINE_2)) });
    expect((await readJson<ErrorJson>(res)).message).toBe(`${PATH} does not match ${current}`);
  });

  it('marks each mock-only behaviour transcribed: false in the fixtures', () => {
    expect(githubFixtures.putCreate).toMatchObject({ transcribed: false, status: 201 });
    expect(githubFixtures.raceBeforeNoSha.transcribed).toBe(false);
    expect(githubFixtures.staleShaMissingPath.transcribed).toBe(false);
    expect(githubFixtures.jsonFormFields.transcribed).toBe(false);
    expect(githubFixtures.jsonFormFields.wrapColumns).toBe(60);
    expect(githubFixtures.contentMissing422).toMatchObject({ transcribed: false, status: 422 });
    expect(githubFixtures.staleShaPathPrefix.transcribed).toBe(false);
    expect(githubFixtures.staleSha409.message).toBe('... does not match <blob sha>');
    expect(githubFixtures.jsonFormBoundary).toMatchObject({
      transcribed: false,
      maxContentBytes: ONE_MB,
    });
    expect(githubFixtures.jsonFormLimit.transcribed).toBe(true);
    expect('maxContentBytes' in githubFixtures.jsonFormLimit).toBe(false);
  });
});

describe('§3 conflicts (transcribed)', () => {
  it('a lost race gets 409 "is at <new commit> but expected <old commit>" and the other write lands', async () => {
    const first = await putOk(LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const res = await put(PATH, { content: b64(LINE_1 + PENDING_1), sha: first.content.sha });
    expect(res.status).toBe(409);
    const body = await readJson<ErrorJson>(res);
    const match = /^is at ([0-9a-f]{40}) but expected ([0-9a-f]{40})$/.exec(body.message);
    expect(match?.[2]).toBe(first.commit.sha);
    expect(match?.[1]).toMatch(SHA_RE);
    expect(match?.[1]).not.toBe(first.commit.sha);
    const file = mock.file('main', PATH);
    expect(file?.text).toBe(LINE_1 + OTHER);
    expect(file?.sha).toBe(blobSha(utf8(LINE_1 + OTHER)));
  });

  it('the race affects only the next PUT: a PUT with the fresh sha then succeeds', async () => {
    await putOk(LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const lost = await put(PATH, { content: b64(LINE_1), sha: blobSha(utf8(LINE_1)) });
    expect(lost.status).toBe(409);
    const fresh = blobSha(utf8(LINE_1 + OTHER));
    const res = await put(PATH, { content: b64(LINE_1 + OTHER + PENDING_1), sha: fresh });
    expect(res.status).toBe(200);
  });

  it('a stale sha gets 409 "... does not match <current blob sha>"', async () => {
    const current = await mock.seed('main', PATH, LINE_1);
    const res = await put(PATH, { content: b64(LINE_1 + PENDING_1), sha: blobSha(utf8(LINE_2)) });
    expect(res.status).toBe(409);
    const body = await readJson<ErrorJson>(res);
    expect(body.message).toMatch(new RegExp(`does not match ${current}$`));
    expect(mock.file('main', PATH)?.text).toBe(LINE_1);
  });

  it('a PUT with no sha to a file that exists gets 422 with the recorded message', async () => {
    await mock.seed('main', PATH, LINE_1);
    const res = await put(PATH, { content: b64(PENDING_1) });
    expect(res.status).toBe(422);
    expect((await readJson<ErrorJson>(res)).message).toBe(NO_SHA_MESSAGE);
    expect(mock.file('main', PATH)?.text).toBe(LINE_1);
  });

  it('the race 409 and the stale-sha 409 carry different message texts', async () => {
    const first = await putOk(LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const stalePut = { content: b64(LINE_1), sha: first.content.sha };
    const race = await readJson<ErrorJson>(await put(PATH, stalePut));
    const stale = await readJson<ErrorJson>(await put(PATH, stalePut));
    expect(race.message).not.toBe(stale.message);
    expect(stale.message).toMatch(/does not match [0-9a-f]{40}$/);
  });
});

describe('not transcribed: error bodies and missing paths', () => {
  it('not transcribed: error bodies are JSON with message, documentation_url and status', async () => {
    await mock.seed('main', PATH, LINE_1);
    const body = await readJson<ErrorJson>(await put(PATH, { content: b64(PENDING_1) }));
    expect(typeof body.message).toBe('string');
    expect(typeof body.documentation_url).toBe('string');
    expect(body.status).toBeDefined();
  });

  it('not transcribed: a GET of a missing path gets 404, in the JSON and the raw form', async () => {
    const json = await getJson('missing.json');
    expect(json.status).toBe(404);
    expect(typeof (await readJson<ErrorJson>(json)).message).toBe('string');
    expect((await getRaw('missing.json')).status).toBe(404);
  });
});

describe('not transcribed: refs (residue R4-03)', () => {
  it('not transcribed: content is kept per branch and read by ?ref=', async () => {
    await mock.seed('main', PATH, LINE_1);
    await mock.seed('bundle', PATH, LINE_2);
    expect(await (await getRaw(PATH, { ref: 'main' })).text()).toBe(LINE_1);
    expect(await (await getRaw(PATH, { ref: 'bundle' })).text()).toBe(LINE_2);
    const body = await readJson<ContentsJson>(await getJson(PATH, 'bundle'));
    expect(decodeB64(body.content)).toBe(LINE_2);
  });

  it('not transcribed: a read with no ref reads main', async () => {
    await mock.seed('main', PATH, LINE_1);
    await mock.seed('bundle', PATH, LINE_2);
    expect(await (await getRaw(PATH)).text()).toBe(LINE_1);
  });

  it('not transcribed: a path on one branch only is 404 on the other', async () => {
    await mock.seed('bundle', BUNDLE, LINE_2);
    expect((await getRaw(BUNDLE, { ref: 'bundle' })).status).toBe(200);
    expect((await getRaw(BUNDLE, { ref: 'main' })).status).toBe(404);
  });

  it('not transcribed: a PUT with branch writes only that branch', async () => {
    await mock.seed('main', PATH, LINE_1);
    const res = await put(PATH, { content: b64(LINE_2), branch: 'bundle' });
    expect(res.status).toBe(201);
    expect(mock.file('bundle', PATH)?.text).toBe(LINE_2);
    expect(mock.file('main', PATH)?.text).toBe(LINE_1);
  });

  it('not transcribed: a PUT with no branch writes main', async () => {
    await put(PATH, { content: b64(LINE_1) });
    expect(mock.file('main', PATH)?.text).toBe(LINE_1);
    expect(mock.file('bundle', PATH)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// The retry rule against the mock (DESIGN 11.4, design:D103; design:D111 no-store).
// ---------------------------------------------------------------------------------------------

interface Sent {
  method: string;
  url: string;
  init: RequestInit;
  status: number;
  etag: string | null;
  body: unknown;
}

/** Wraps the global fetch (which msw intercepts), recording each request and its response. */
function recorder() {
  const sent: Sent[] = [];
  const sleeps: number[] = [];
  const recordingFetch = async (input: string, init: RequestInit): Promise<Response> => {
    const res = await fetch(input, init);
    const text = await res.clone().text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON: keep the text
    }
    sent.push({
      method: init.method ?? 'GET',
      url: input,
      init,
      status: res.status,
      etag: res.headers.get('ETag'),
      body,
    });
    return res;
  };
  const sleep = (ms: number): Promise<void> => {
    sleeps.push(ms);
    return Promise.resolve();
  };
  return { sent, sleeps, fetch: recordingFetch, sleep };
}

function retryOptions(
  r: ReturnType<typeof recorder>,
  overrides: Partial<AppendLinesOptions> = {},
): AppendLinesOptions {
  return {
    fetch: r.fetch,
    sleep: r.sleep,
    random: () => 0.5,
    owner: 'owner',
    repo: 'data',
    path: PATH,
    branch: 'main',
    token: TOKEN,
    lines: [PENDING_1, PENDING_2],
    base: null,
    message: 'ops: append',
    ...overrides,
  };
}

function messageOf(body: unknown): string {
  return (body as ErrorJson).message;
}

function expectEachLineOnce(text: string, lines: readonly string[]): void {
  expect(text.endsWith('\n')).toBe(true);
  const all = text
    .slice(0, -1)
    .split('\n')
    .map((l) => `${l}\n`);
  for (const line of lines) {
    expect(all.filter((l) => l === line)).toHaveLength(1);
  }
}

describe('retry contract: appendLinesWithRetry against the mock', () => {
  it('(a) race 409, re-GET, success: the other line and the pending lines each appear once', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(r.sent.map((s) => `${s.method} ${String(s.status)}`)).toEqual([
      'PUT 409',
      'GET 200',
      'PUT 200',
    ]);
    expect(r.sent[1]?.url).toBe(contentsUrl(PATH, 'main'));
    const text = mock.file('main', PATH)?.text ?? '';
    expect(text).toBe(LINE_1 + OTHER + PENDING_1 + PENDING_2);
    expectEachLineOnce(text, [LINE_1, OTHER, PENDING_1, PENDING_2]);
  });

  it('(b) stale sha 409, re-GET, success', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    await putOk(LINE_1 + OTHER, sha);
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(r.sent[0]?.status).toBe(409);
    expect(messageOf(r.sent[0]?.body)).toMatch(/does not match/);
    expect(mock.file('main', PATH)?.text).toBe(LINE_1 + OTHER + PENDING_1 + PENDING_2);
  });

  it('(c) 422 with no sha (base null, the file exists), re-GET, success', async () => {
    await mock.seed('main', PATH, OTHER);
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: null }));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(r.sent[0]?.status).toBe(422);
    expect(mock.file('main', PATH)?.text).toBe(OTHER + PENDING_1 + PENDING_2);
  });

  it('base null on an absent file creates it with 201 on the first PUT', async () => {
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: null }));
    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(r.sent[0]?.status).toBe(201);
    expect(mock.file('main', PATH)?.text).toBe(PENDING_1 + PENDING_2);
  });

  it('a re-GET 404 makes the next PUT a create with no sha', async () => {
    server.use(
      http.put(
        contentsUrl(PATH),
        () => HttpResponse.json({ message: 'conflict' }, { status: 409 }),
        { once: true },
      ),
    );
    const r = recorder();
    const result = await appendLinesWithRetry(
      retryOptions(r, { base: { content: LINE_1, sha: blobSha(utf8(LINE_1)) } }),
    );
    expect(result).toMatchObject({ ok: true, attempts: 2, content: PENDING_1 + PENDING_2 });
    expect(r.sent.map((s) => s.status)).toEqual([409, 404, 201]);
    expect(mock.file('main', PATH)?.text).toBe(PENDING_1 + PENDING_2);
  });

  it('a no-sha 422 whose re-GET is 404 is reported as rejected after one PUT', async () => {
    server.use(
      http.put(
        contentsUrl(PATH),
        () => HttpResponse.json({ message: 'Invalid request.' }, { status: 422 }),
        { once: true },
      ),
    );
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: null }));
    expect(result).toMatchObject({
      ok: false,
      reason: 'rejected',
      status: 422,
      body: { message: 'Invalid request.' },
      attempts: 1,
    });
    expect(r.sent.map((s) => `${s.method} ${String(s.status)}`)).toEqual(['PUT 422', 'GET 404']);
    expect(mock.file('main', PATH)).toBeUndefined();
  });
});

// The statuses are spike 1's; the loser's message is not: the mock runs PUTs one at a time, so the
// loser fails the sha check and gets the stale-sha text, where spike 1 recorded the race text.
describe('spike 1 §3: two writers at once from the same base sha (statuses transcribed)', () => {
  it('two raw PUTs started together get exactly one 200 and one 409, and the winner alone lands (the 409 message is not transcribed)', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const [a, b] = await Promise.all([
      put(PATH, { content: b64(LINE_1 + PENDING_1), sha }),
      put(PATH, { content: b64(LINE_1 + PENDING_2), sha }),
    ]);
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([200, 409]);
    const winner = a.status === 200 ? PENDING_1 : PENDING_2;
    expect(mock.file('main', PATH)?.text).toBe(LINE_1 + winner);
  });

  it('two appendLinesWithRetry calls started together both end ok, each line once', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const base = { content: LINE_1, sha };
    const [a, b] = await Promise.all([
      appendLinesWithRetry(retryOptions(recorder(), { base, lines: [PENDING_1] })),
      appendLinesWithRetry(retryOptions(recorder(), { base, lines: [PENDING_2] })),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    const text = mock.file('main', PATH)?.text ?? '';
    expect(text.split('\n')).toHaveLength(4);
    expect(text.startsWith(LINE_1)).toBe(true);
    expectEachLineOnce(text, [LINE_1, PENDING_1, PENDING_2]);
  });
});

describe('retry contract (d): keys on status, not message text', () => {
  it('retries both 409s although their messages differ (race: commit shas; stale: blob sha)', async () => {
    const shaRace = await mock.seed('main', PATH, LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const race = recorder();
    const raceResult = await appendLinesWithRetry(
      retryOptions(race, { base: { content: LINE_1, sha: shaRace } }),
    );

    mock.reset();
    const shaStale = await mock.seed('main', PATH, LINE_1);
    await putOk(LINE_1 + OTHER, shaStale);
    const stale = recorder();
    const staleResult = await appendLinesWithRetry(
      retryOptions(stale, { base: { content: LINE_1, sha: shaStale } }),
    );

    expect(race.sent[0]?.status).toBe(409);
    expect(stale.sent[0]?.status).toBe(409);
    expect(messageOf(race.sent[0]?.body)).not.toBe(messageOf(stale.sent[0]?.body));
    expect(raceResult).toMatchObject({ ok: true, attempts: 2 });
    expect(staleResult).toMatchObject({ ok: true, attempts: 2 });
  });

  it('does not retry a 422 on a PUT that carried a sha, even with the no-sha message', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    server.use(
      http.put(contentsUrl(PATH), () =>
        HttpResponse.json({ message: NO_SHA_MESSAGE }, { status: 422 }),
      ),
    );
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    expect(result).toMatchObject({ ok: false, reason: 'rejected', status: 422, attempts: 1 });
    expect(r.sent).toHaveLength(1);
    expect(mock.file('main', PATH)?.text).toBe(LINE_1);
  });

  it.each([
    [403, `is at ${'1'.repeat(40)} but expected ${'2'.repeat(40)}`],
    [400, NO_SHA_MESSAGE],
    [500, `${PATH} does not match ${'3'.repeat(40)}`],
  ])('does not retry a %i whose message reads like a 409 or 422', async (status, message) => {
    const sha = await mock.seed('main', PATH, LINE_1);
    server.use(http.put(contentsUrl(PATH), () => HttpResponse.json({ message }, { status })));
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    expect(result).toMatchObject({ ok: false, reason: 'rejected', status, attempts: 1 });
    expect(r.sent).toHaveLength(1);
  });

  it('retries a 409 whose message is unrelated text', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    server.use(
      http.put(
        contentsUrl(PATH),
        () => HttpResponse.json({ message: 'something else entirely' }, { status: 409 }),
        { once: true },
      ),
    );
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(mock.file('main', PATH)?.text).toBe(LINE_1 + PENDING_1 + PENDING_2);
  });
});

describe('retry contract: limits and invariants', () => {
  it('(e) returns exhausted after maxAttempts PUTs that all lose', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    server.use(
      http.put(contentsUrl(PATH), () =>
        HttpResponse.json({ message: 'conflict' }, { status: 409 }),
      ),
    );
    const r = recorder();
    const result = await appendLinesWithRetry(
      retryOptions(r, { base: { content: LINE_1, sha }, maxAttempts: 3 }),
    );
    expect(result).toMatchObject({ ok: false, reason: 'exhausted', status: 409, attempts: 3 });
    expect(r.sent.filter((s) => s.method === 'PUT')).toHaveLength(3);
    expect(r.sleeps).toHaveLength(2);
    expect(mock.file('main', PATH)?.text).toBe(LINE_1);
  });

  it('(f) returns unreadable, and leaves the file alone, when the re-GET finds it above 1 MB', async () => {
    const text = bigText(1_500_012);
    await mock.seed('main', PATH, text);
    const r = recorder();
    const result = await appendLinesWithRetry(
      retryOptions(r, { base: { content: LINE_1, sha: blobSha(utf8(LINE_1)) } }),
    );
    expect(result).toMatchObject({ ok: false, reason: 'unreadable', attempts: 1 });
    expect(r.sent.filter((s) => s.method === 'PUT')).toHaveLength(1);
    expect(mock.file('main', PATH)?.sha).toBe(blobSha(utf8(text)));
  });

  it("(g) the returned sha is the mock's blob sha, not the PUT's ETag", async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    const r = recorder();
    const result = await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    const written = LINE_1 + PENDING_1 + PENDING_2;
    const expected = blobSha(utf8(written));
    expect(result).toMatchObject({ ok: true, sha: expected, content: written });
    expect(mock.file('main', PATH)?.sha).toBe(expected);
    const etag = r.sent[0]?.etag ?? '';
    expect(etag).not.toBe('');
    expect(etag).not.toContain(expected);
  });

  it('(h) every request it sends uses cache no-store', async () => {
    const sha = await mock.seed('main', PATH, LINE_1);
    mock.raceNext('main', PATH, OTHER);
    const r = recorder();
    await appendLinesWithRetry(retryOptions(r, { base: { content: LINE_1, sha } }));
    expect(r.sent.length).toBeGreaterThanOrEqual(3);
    for (const s of r.sent) {
      expect(s.init.cache).toBe('no-store');
    }
  });
});
