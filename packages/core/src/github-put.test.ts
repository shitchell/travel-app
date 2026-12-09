import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { appendLinesWithRetry, type AppendLinesOptions } from './github-put.js';

/**
 * Unit tests for the 409/422 retry rule (DESIGN 11.4, design:D103), with a scripted stub `fetch`.
 * The contract tests against the GitHub contents mock live in packages/mocks.
 */

const PATH = 'ops/01J0000000000000000000000A/2026-01.jsonl';
const PUT_URL = `https://api.github.com/repos/owner/data/contents/${PATH}`;
const GET_URL = `${PUT_URL}?ref=main`;
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

interface Call {
  input: string;
  init: RequestInit;
}

interface PutBody {
  message: string;
  content: string;
  branch: string;
  sha?: string;
}

type Reply = () => Response;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Reply {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
}

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

/** GitHub wraps the JSON form's base64 at 60 characters with `\n`. */
function wrapped(text: string): string {
  return (b64(text).match(/.{1,60}/g) ?? []).join('\n') + '\n';
}

function fileJson(text: string, sha: string): Reply {
  return json(200, {
    type: 'file',
    name: '2026-01.jsonl',
    path: PATH,
    sha,
    size: Buffer.byteLength(text, 'utf8'),
    encoding: 'base64',
    content: wrapped(text),
  });
}

function putOk(status: 200 | 201, sha: string): Reply {
  return json(
    status,
    { content: { sha, path: PATH }, commit: { sha: SHA_C } },
    { ETag: 'W/"0123456789abcdef0123456789abcdef"' },
  );
}

/** A stub fetch that answers calls in order from `replies`, recording every call and sleep. */
function script(replies: readonly Reply[]) {
  const calls: Call[] = [];
  const log: string[] = [];
  const sleeps: number[] = [];
  let next = 0;
  const fetch = (input: string, init: RequestInit): Promise<Response> => {
    calls.push({ input, init });
    log.push(`${init.method ?? 'GET'} ${input}`);
    const reply = replies[next];
    next += 1;
    if (reply === undefined) {
      return Promise.reject(new Error(`unexpected request ${String(next)}: ${input}`));
    }
    return Promise.resolve(reply());
  };
  const sleep = (ms: number): Promise<void> => {
    sleeps.push(ms);
    log.push(`sleep ${String(ms)}`);
    return Promise.resolve();
  };
  return { calls, log, sleeps, fetch, sleep };
}

function options(
  s: ReturnType<typeof script>,
  overrides: Partial<AppendLinesOptions> = {},
): AppendLinesOptions {
  return {
    fetch: s.fetch,
    sleep: s.sleep,
    random: () => 1,
    owner: 'owner',
    repo: 'data',
    path: PATH,
    branch: 'main',
    token: 'test-token',
    lines: [LINE],
    base: { content: OLD, sha: SHA_A },
    message: 'ops: append',
    ...overrides,
  };
}

function bodyOf(call: Call | undefined): PutBody {
  const body = call?.init.body;
  return JSON.parse(typeof body === 'string' ? body : 'null') as PutBody;
}

function headerOf(call: Call | undefined, name: string): string | null {
  return new Headers(call?.init.headers).get(name);
}

const LINE = '{"id":"01J0000000000000000000000B"}\n';
const LINE_2 = '{"id":"01J0000000000000000000000D"}\n';
const OLD = '{"id":"01J0000000000000000000000C"}\n';

describe('appendLinesWithRetry exports', () => {
  it('is re-exported from @trip/core', () => {
    expect(core.appendLinesWithRetry).toBe(appendLinesWithRetry);
  });
});

describe('appendLinesWithRetry request shape', () => {
  it('PUTs to the contents path with bearer auth, the GitHub JSON media type and no-store', async () => {
    const s = script([putOk(200, SHA_B)]);
    await appendLinesWithRetry(options(s));
    const call = s.calls[0];
    expect(s.calls).toHaveLength(1);
    expect(call?.input).toBe(PUT_URL);
    expect(call?.init.method).toBe('PUT');
    expect(call?.init.cache).toBe('no-store');
    expect(headerOf(call, 'Authorization')).toBe('Bearer test-token');
    expect(headerOf(call, 'Accept')).toBe('application/vnd.github+json');
  });

  it('sends message, branch, base sha and base64(utf8(base content + lines)) in the body', async () => {
    const s = script([putOk(200, SHA_B)]);
    await appendLinesWithRetry(options(s, { lines: [LINE, LINE_2] }));
    expect(bodyOf(s.calls[0])).toEqual({
      message: 'ops: append',
      content: b64(OLD + LINE + LINE_2),
      branch: 'main',
      sha: SHA_A,
    });
  });

  it('encodes non-ASCII text as UTF-8 before base64', async () => {
    const s = script([putOk(200, SHA_B)]);
    const text = '{"note":"éè ✓ \u{1F600}"}\n';
    await appendLinesWithRetry(options(s, { base: { content: text, sha: SHA_A }, lines: [LINE] }));
    expect(bodyOf(s.calls[0]).content).toBe(b64(text + LINE));
  });

  it('leaves sha out of the body and treats the content as empty when base is null', async () => {
    const s = script([putOk(201, SHA_B)]);
    await appendLinesWithRetry(options(s, { base: null }));
    const body = bodyOf(s.calls[0]);
    expect('sha' in body).toBe(false);
    expect(body.content).toBe(b64(LINE));
  });

  it('uses apiBase when given', async () => {
    const s = script([putOk(200, SHA_B)]);
    await appendLinesWithRetry(options(s, { apiBase: 'http://localhost:8080/api' }));
    expect(s.calls[0]?.input).toBe(`http://localhost:8080/api/repos/owner/data/contents/${PATH}`);
  });
});

describe('appendLinesWithRetry success', () => {
  it('returns ok on 200 with sha from the body content.sha, never the weak ETag', async () => {
    const s = script([putOk(200, SHA_B)]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toEqual({ ok: true, sha: SHA_B, content: OLD + LINE, attempts: 1 });
  });

  it('returns ok on 201 (a created file) with the text it wrote', async () => {
    const s = script([putOk(201, SHA_B)]);
    const result = await appendLinesWithRetry(options(s, { base: null }));
    expect(result).toEqual({ ok: true, sha: SHA_B, content: LINE, attempts: 1 });
  });
});

describe('appendLinesWithRetry status table', () => {
  it.each([400, 401, 403, 404, 500, 502])(
    'returns rejected at once on %i, with the status and parsed body',
    async (status) => {
      const s = script([json(status, { message: 'nope' })]);
      const result = await appendLinesWithRetry(options(s));
      expect(result).toEqual({
        ok: false,
        reason: 'rejected',
        status,
        body: { message: 'nope' },
        attempts: 1,
      });
      expect(s.calls).toHaveLength(1);
      expect(s.sleeps).toEqual([]);
    },
  );

  it('retries a 409', async () => {
    const s = script([json(409, { message: 'conflict' }), fileJson(OLD, SHA_B), putOk(200, SHA_C)]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
  });

  it('retries a 422 on a PUT that carried no sha', async () => {
    const s = script([json(422, { message: 'x' }), fileJson(OLD, SHA_B), putOk(200, SHA_C)]);
    const result = await appendLinesWithRetry(options(s, { base: null }));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(bodyOf(s.calls[2]).sha).toBe(SHA_B);
  });

  it('returns rejected on a 422 for a PUT that carried a sha', async () => {
    const s = script([json(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' })]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: false, reason: 'rejected', status: 422, attempts: 1 });
    expect(s.calls).toHaveLength(1);
  });

  it('decides on status alone: a 403 carrying a race message is rejected, not retried', async () => {
    const s = script([json(403, { message: `is at ${SHA_B} but expected ${SHA_A}` })]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: false, reason: 'rejected', status: 403, attempts: 1 });
    expect(s.calls).toHaveLength(1);
  });

  it('decides on status alone: a 409 whose body is not JSON is still retried', async () => {
    const s = script([
      () => new Response('not json', { status: 409 }),
      fileJson(OLD, SHA_B),
      putOk(200, SHA_C),
    ]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
  });
});

describe('appendLinesWithRetry retry sequence', () => {
  it('sleeps, then re-GETs the JSON form at ?ref=<branch> with no-store and auth, then PUTs again', async () => {
    const s = script([json(409, {}), fileJson(OLD, SHA_B), putOk(200, SHA_C)]);
    await appendLinesWithRetry(options(s));
    expect(s.log).toEqual([`PUT ${PUT_URL}`, 'sleep 250', `GET ${GET_URL}`, `PUT ${PUT_URL}`]);
    const get = s.calls[1];
    expect(get?.init.cache).toBe('no-store');
    expect(headerOf(get, 'Authorization')).toBe('Bearer test-token');
    expect(headerOf(get, 'Accept')).not.toBe('application/vnd.github.raw');
  });

  it('re-appends the same pending lines to the fresh content, with the fresh sha', async () => {
    const fresh = OLD + LINE_2;
    const s = script([json(409, {}), fileJson(fresh, SHA_B), putOk(200, SHA_C)]);
    const result = await appendLinesWithRetry(options(s));
    expect(bodyOf(s.calls[2])).toEqual({
      message: 'ops: append',
      content: b64(fresh + LINE),
      branch: 'main',
      sha: SHA_B,
    });
    expect(result).toEqual({ ok: true, sha: SHA_C, content: fresh + LINE, attempts: 2 });
  });

  it('appends the pending lines once per PUT, never accumulating them across retries', async () => {
    const s = script([
      json(409, {}),
      fileJson(OLD, SHA_B),
      json(409, {}),
      fileJson(OLD + LINE_2, SHA_C),
      putOk(200, SHA_A),
    ]);
    await appendLinesWithRetry(options(s));
    expect(bodyOf(s.calls[4]).content).toBe(b64(OLD + LINE_2 + LINE));
  });

  it('treats a re-GET 404 as an absent file: the next PUT has no sha and only the lines', async () => {
    const s = script([json(409, {}), json(404, { message: 'Not Found' }), putOk(201, SHA_B)]);
    const result = await appendLinesWithRetry(options(s));
    const body = bodyOf(s.calls[2]);
    expect('sha' in body).toBe(false);
    expect(body.content).toBe(b64(LINE));
    expect(result).toEqual({ ok: true, sha: SHA_B, content: LINE, attempts: 2 });
  });

  it('returns unreadable, without another PUT, when the re-GET says encoding none (above 1 MB)', async () => {
    const s = script([
      json(409, {}),
      json(200, {
        type: 'file',
        name: '2026-01.jsonl',
        path: PATH,
        sha: SHA_B,
        size: 1_500_012,
        encoding: 'none',
        content: '',
      }),
    ]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: false, reason: 'unreadable', attempts: 1 });
    expect(s.calls).toHaveLength(2);
  });

  it('returns rejected with the 422, without another PUT, when a no-sha 422 is followed by a re-GET 404', async () => {
    const s = script([json(422, { message: 'other' }), json(404, { message: 'Not Found' })]);
    const result = await appendLinesWithRetry(options(s, { base: null }));
    expect(result).toEqual({
      ok: false,
      reason: 'rejected',
      status: 422,
      body: { message: 'other' },
      attempts: 1,
    });
    expect(s.calls).toHaveLength(2);
  });

  it('keeps a leading byte order mark read on the re-GET in the next PUT', async () => {
    const fresh = String.fromCharCode(65279) + OLD;
    const s = script([json(409, {}), fileJson(fresh, SHA_B), putOk(200, SHA_C)]);
    const result = await appendLinesWithRetry(options(s));
    expect(bodyOf(s.calls[2]).content).toBe(b64(fresh + LINE));
    expect(result).toMatchObject({ ok: true, content: fresh + LINE });
  });

  it('returns unreadable, without another PUT, when the re-GET content is not valid UTF-8', async () => {
    const s = script([
      json(409, {}),
      json(200, {
        type: 'file',
        name: '2026-01.jsonl',
        path: PATH,
        sha: SHA_B,
        size: 2,
        encoding: 'base64',
        content: Buffer.from([255, 10]).toString('base64') + '\n',
      }),
    ]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: false, reason: 'unreadable', status: 200, attempts: 1 });
    expect(s.calls).toHaveLength(2);
  });

  it('returns rejected with the re-GET status when the re-GET fails otherwise', async () => {
    const s = script([json(409, {}), json(500, { message: 'boom' })]);
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: false, reason: 'rejected', status: 500, attempts: 1 });
    expect(s.calls).toHaveLength(2);
  });
});

describe('appendLinesWithRetry when fetch throws', () => {
  it('rejects the promise (the outcome is unknown, so the caller keeps its outbox)', async () => {
    const fetch = (): Promise<Response> => Promise.reject(new TypeError('network down'));
    const s = script([]);
    await expect(appendLinesWithRetry(options(s, { fetch }))).rejects.toThrow('network down');
  });
});

describe('appendLinesWithRetry exhaustion', () => {
  function always409(puts: number): Reply[] {
    const replies: Reply[] = [];
    for (let i = 0; i < puts; i += 1) {
      replies.push(json(409, { message: `round ${String(i)}` }));
      if (i < puts - 1) replies.push(fileJson(OLD, SHA_B));
    }
    return replies;
  }

  it('returns exhausted with the last status and body after maxAttempts PUTs', async () => {
    const s = script(always409(3));
    const result = await appendLinesWithRetry(options(s, { maxAttempts: 3 }));
    expect(result).toEqual({
      ok: false,
      reason: 'exhausted',
      status: 409,
      body: { message: 'round 2' },
      attempts: 3,
    });
    expect(s.calls.filter((c) => c.init.method === 'PUT')).toHaveLength(3);
  });

  it('defaults maxAttempts to 5 PUTs', async () => {
    const s = script(always409(5));
    const result = await appendLinesWithRetry(options(s));
    expect(result).toMatchObject({ ok: false, reason: 'exhausted', attempts: 5 });
    expect(s.calls.filter((c) => c.init.method === 'PUT')).toHaveLength(5);
  });
});

describe('appendLinesWithRetry jittered backoff', () => {
  function retries(puts: number): Reply[] {
    const replies: Reply[] = [];
    for (let i = 0; i < puts - 1; i += 1) {
      replies.push(json(409, {}), fileJson(OLD, SHA_B));
    }
    replies.push(putOk(200, SHA_C));
    return replies;
  }

  it('sleeps random() * min(capMs, baseMs * 2 ** retryIndex) before each retry', async () => {
    const s = script(retries(4));
    await appendLinesWithRetry(
      options(s, { random: () => 0.5, backoff: { baseMs: 100, capMs: 10_000 } }),
    );
    expect(s.sleeps).toEqual([50, 100, 200]);
  });

  it('caps the backoff window at capMs', async () => {
    const s = script(retries(6));
    await appendLinesWithRetry(
      options(s, { maxAttempts: 6, random: () => 1, backoff: { baseMs: 100, capMs: 300 } }),
    );
    expect(s.sleeps).toEqual([100, 200, 300, 300, 300]);
  });

  it('defaults the backoff to baseMs 250 and capMs 4000', async () => {
    const s = script(retries(7));
    await appendLinesWithRetry(options(s, { maxAttempts: 7, random: () => 1 }));
    expect(s.sleeps).toEqual([250, 500, 1000, 2000, 4000, 4000]);
  });

  it('sleeps zero when random() is 0 (full jitter starts at zero)', async () => {
    const s = script(retries(2));
    await appendLinesWithRetry(options(s, { random: () => 0 }));
    expect(s.sleeps).toEqual([0]);
  });

  it('sleeps only before a retry, not after the PUT that exhausts maxAttempts', async () => {
    const s = script([json(409, {}), fileJson(OLD, SHA_B), json(409, {})]);
    await appendLinesWithRetry(options(s, { maxAttempts: 2 }));
    expect(s.sleeps).toHaveLength(1);
  });
});
