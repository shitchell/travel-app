/**
 * The `github` source (DESIGN §11.1-§11.4; residue C11-02, C11-04, C11-06): the bundle read raw,
 * network-first with a 4 s timeout and its own `If-None-Match`, and the op-file append through
 * core's `appendLinesWithRetry`. `apiBase` from the source record is used only in test builds;
 * production always talks to `https://api.github.com`.
 */
import { appendLinesWithRetry } from '@trip/core';
import type { AppendLinesResult, GitHubFileState } from '@trip/core';

export const DEFAULT_API_BASE = 'https://api.github.com';
export const BUNDLE_TIMEOUT_MS = 4000;
export const BUNDLE_PATH = 'bundle.json';

/** `kv.source` (residue C11-02). */
export interface GithubSource {
  kind: 'github';
  owner: string;
  repo: string;
  branch: string;
  bundleBranch: string;
  /** The overlay root, such as `~demo`: the op files' mount root and the ops' `actor`. */
  user: string;
  apiBase?: string;
}

const text = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** A source record from what was stored or handed in, with defaults; null when unusable. */
export function toSource(value: unknown): GithubSource | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const { kind, owner, repo, user, branch, bundleBranch, apiBase } = v;
  if (kind !== 'github' || !text(owner) || !text(repo) || !text(user)) return null;
  return {
    kind: 'github',
    owner,
    repo,
    branch: text(branch) ? branch : 'main',
    bundleBranch: text(bundleBranch) ? bundleBranch : 'bundle',
    user,
    ...(text(apiBase) ? { apiBase } : {}),
  };
}

export function apiBaseOf(src: GithubSource): string {
  const base = __TRIP_TEST__ && src.apiBase !== undefined ? src.apiBase : DEFAULT_API_BASE;
  return base.replace(/\/$/, '');
}

function authHeaders(token: string | null): Record<string, string> {
  return token === null ? {} : { Authorization: `Bearer ${token}` };
}

export type BundleFetch =
  | { kind: 'ok'; value: unknown; etag: string | null }
  | { kind: 'not-modified' }
  | { kind: 'missing' }
  | { kind: 'unauthorized' }
  | { kind: 'failed'; reason: string };

/** `GET contents/bundle.json?ref=<bundleBranch>` raw, with the stored ETag and a 4 s timeout. */
export async function fetchBundle(
  src: GithubSource,
  token: string | null,
  etag: string | null,
): Promise<BundleFetch> {
  const ref = encodeURIComponent(src.bundleBranch);
  const url = `${apiBaseOf(src)}/repos/${src.owner}/${src.repo}/contents/${BUNDLE_PATH}?ref=${ref}`;
  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort();
  }, BUNDLE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github.raw',
        ...authHeaders(token),
        ...(etag === null ? {} : { 'If-None-Match': etag }),
      },
      cache: 'no-store',
      signal: abort.signal,
    });
    if (res.status === 304) return { kind: 'not-modified' };
    if (res.status === 404) return { kind: 'missing' };
    if (res.status === 401) return { kind: 'unauthorized' };
    if (res.status !== 200) return { kind: 'failed', reason: `status ${String(res.status)}` };
    const body = await res.text();
    try {
      return { kind: 'ok', value: JSON.parse(body) as unknown, etag: res.headers.get('ETag') };
    } catch {
      return { kind: 'failed', reason: 'the bundle is not JSON' };
    }
  } catch (err) {
    return { kind: 'failed', reason: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/** One PUT appending `lines` to `path` on the source's branch (409/422 retried by core). */
export function appendLines(opts: {
  src: GithubSource;
  token: string;
  path: string;
  lines: readonly string[];
  base: GitHubFileState | null;
  message: string;
}): Promise<AppendLinesResult> {
  return appendLinesWithRetry({
    fetch: (input, init) => fetch(input, init),
    apiBase: apiBaseOf(opts.src),
    owner: opts.src.owner,
    repo: opts.src.repo,
    path: opts.path,
    branch: opts.src.branch,
    token: opts.token,
    lines: opts.lines,
    base: opts.base,
    message: opts.message,
  });
}

/**
 * The repo's default branch, where ops go (residue R6-01): `GET /repos/{owner}/{repo}`'s
 * `default_branch`, which a fine-grained PAT can read (metadata). `main` when the read fails or
 * the reply has none, so a repo whose metadata can't be read still pairs to the usual branch.
 */
export async function fetchDefaultBranch(src: GithubSource, token: string | null): Promise<string> {
  try {
    const res = await fetch(`${apiBaseOf(src)}/repos/${src.owner}/${src.repo}`, {
      headers: { Accept: 'application/vnd.github+json', ...authHeaders(token) },
      cache: 'no-store',
    });
    if (res.status !== 200) return 'main';
    const body = (await res.json()) as unknown;
    const branch =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>)['default_branch']
        : undefined;
    return text(branch) ? branch : 'main';
  } catch {
    return 'main';
  }
}
