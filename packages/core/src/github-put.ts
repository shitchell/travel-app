/**
 * The GitHub contents-API append with the 409/422 retry rule (DESIGN 11.4, design:D103).
 *
 * One PUT appends the pending lines to the file's content. On 409, or on 422 for a PUT that
 * carried no `sha` (the file appeared since this client read it), it waits a jittered backoff,
 * re-reads the file's content and `sha` in the JSON form, re-appends the same pending lines and
 * tries again. The decision keys on the status, never the body's message (spike 1 §3). Every
 * request uses `cache: 'no-store'` (design:D111). Browser-safe: no `node:` imports.
 */

/** A file's text and its blob sha, as the JSON form reports them. */
export interface GitHubFileState {
  content: string;
  sha: string;
}

export interface AppendLinesOptions {
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  /** Default `https://api.github.com`. */
  apiBase?: string;
  owner: string;
  repo: string;
  path: string;
  branch: string;
  token: string;
  /** Each line ends in `\n`. */
  lines: readonly string[];
  /** `null` means the file is believed absent. */
  base: GitHubFileState | null;
  message: string;
  /** Total PUTs, default 5. */
  maxAttempts?: number;
  /** Default `{ baseMs: 250, capMs: 4000 }`. */
  backoff?: { baseMs: number; capMs: number };
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export type AppendLinesResult =
  | { ok: true; sha: string; content: string; attempts: number }
  | {
      ok: false;
      reason: 'rejected' | 'exhausted' | 'unreadable';
      status: number;
      body: unknown;
      attempts: number;
    };

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BACKOFF = { baseMs: 250, capMs: 4000 };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** base64 of the text's UTF-8 bytes, without `Buffer`. */
export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * The text of base64 UTF-8 bytes; whitespace (GitHub wraps at 60 columns) is ignored. Strict, so
 * the next PUT rewrites exactly the bytes read: a leading byte order mark is kept, and bytes that
 * aren't valid UTF-8 (or input that isn't base64) throw instead of being replaced.
 */
export function base64ToUtf8(encoded: string): string {
  const binary = atob(encoded.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Appends `lines` to a contents-API file, retrying on 409 and on a no-`sha` 422.
 *
 * Every answer GitHub gives comes back as an {@link AppendLinesResult}. If `fetch` itself throws,
 * or reading a response body throws, the promise rejects with that error instead: the outcome is
 * then unknown, since the PUT may have landed with its response lost (DESIGN 11.4), so the caller
 * keeps its outbox and a later append's ULID dedupe absorbs a line that did land.
 */
export async function appendLinesWithRetry(opts: AppendLinesOptions): Promise<AppendLinesResult> {
  const apiBase = opts.apiBase ?? DEFAULT_API_BASE;
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const backoff = opts.backoff ?? DEFAULT_BACKOFF;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  const url = `${apiBase}/repos/${opts.owner}/${opts.repo}/contents/${opts.path}`;
  const headers = {
    Authorization: `Bearer ${opts.token}`,
    Accept: 'application/vnd.github+json',
  };
  const pending = opts.lines.join('');

  let base = opts.base;
  let attempts = 0;
  for (;;) {
    const content = (base?.content ?? '') + pending;
    const body: Record<string, string> = {
      message: opts.message,
      content: utf8ToBase64(content),
      branch: opts.branch,
    };
    if (base !== null) body['sha'] = base.sha;

    const res = await opts.fetch(url, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    attempts += 1;
    const resBody = await readBody(res);

    if (res.status === 200 || res.status === 201) {
      const written = isRecord(resBody) ? resBody['content'] : undefined;
      const sha = isRecord(written) ? written['sha'] : undefined;
      if (typeof sha === 'string') return { ok: true, sha, content, attempts };
      return { ok: false, reason: 'rejected', status: res.status, body: resBody, attempts };
    }

    // Status alone decides (design:D103): a 422 is a race only when this PUT had no sha.
    const retry = res.status === 409 || (res.status === 422 && base === null);
    if (!retry) {
      return { ok: false, reason: 'rejected', status: res.status, body: resBody, attempts };
    }
    if (attempts >= maxAttempts) {
      return { ok: false, reason: 'exhausted', status: res.status, body: resBody, attempts };
    }

    const retryIndex = attempts - 1;
    await sleep(random() * Math.min(backoff.capMs, backoff.baseMs * 2 ** retryIndex));

    const got = await opts.fetch(`${url}?ref=${opts.branch}`, {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
    const gotBody = await readBody(got);
    if (got.status === 404) {
      // After a 409 the file may have gone, so create it. After a no-sha 422 a 404 shows the
      // file never appeared: that 422 wasn't a race, so it is reported (DESIGN 11.4).
      if (res.status === 422) {
        return { ok: false, reason: 'rejected', status: res.status, body: resBody, attempts };
      }
      base = null;
      continue;
    }
    if (got.status !== 200 || !isRecord(gotBody)) {
      return { ok: false, reason: 'rejected', status: got.status, body: gotBody, attempts };
    }
    const { encoding, content: encoded, sha } = gotBody;
    if (encoding !== 'base64' || typeof encoded !== 'string' || typeof sha !== 'string') {
      // `encoding: 'none'` above 1 MB: the content can't be read, so it is never overwritten.
      return { ok: false, reason: 'unreadable', status: got.status, body: gotBody, attempts };
    }
    let text: string;
    try {
      text = base64ToUtf8(encoded);
    } catch {
      // Not valid UTF-8: rewriting it would change bytes this client never understood.
      return { ok: false, reason: 'unreadable', status: got.status, body: gotBody, attempts };
    }
    base = { content: text, sha };
  }
}
