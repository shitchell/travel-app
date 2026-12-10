/**
 * A GitHub contents-API mock (BUILD 8 C2, 5.5): msw handlers for the JSON and raw GETs, the PUT
 * and the preflight, built on the responses spike 1 recorded (`./github-fixtures.ts`).
 *
 * The handlers are written once with msw's `http` and `HttpResponse` and use only Web APIs
 * (`crypto.subtle`, `TextEncoder`, `atob`/`btoa`), so Node tests run them in msw's Node server and
 * C11 can apply the same list through Playwright's request routing. The mock never registers
 * msw's browser worker, which would compete with the app's own service worker (residue R4-20).
 * Content is kept per branch, read by `?ref=` and written by the PUT body's `branch` (residue
 * R4-03; not transcribed).
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { githubFixtures as fx } from './github-fixtures.js';

export interface GitHubMockOptions {
  owner: string;
  repo: string;
  /** Default `https://api.github.com`. */
  apiBase?: string;
  /** The branches that exist; default `['main', 'bundle']`. A read of `?ref=` names one. */
  branches?: readonly string[];
  /**
   * The repo's default branch: the metadata route's `default_branch`, and the branch a read with
   * no `?ref=` or a PUT with no `branch` uses. Default `main`; it is added to `branches` if absent.
   */
  defaultBranch?: string;
}

/** A file as the mock holds it. */
export interface GitHubMockFile {
  bytes: Uint8Array;
  text: string;
  /** Git's blob sha-1 of `bytes`. */
  sha: string;
}

export interface GitHubMock {
  /** The msw handlers: the preflight, the JSON and raw GETs, and the PUT. */
  handlers: HttpHandler[];
  /** Puts `content` at `path` on `branch` and returns its blob sha. */
  seed(branch: string, path: string, content: string | Uint8Array): Promise<string>;
  file(branch: string, path: string): GitHubMockFile | undefined;
  /**
   * Makes the next PUT to `path` on `branch` lose a race: another writer's `otherContent` is
   * appended first, and that PUT gets the race 409 (spike 1 §3).
   */
  raceNext(branch: string, path: string, otherContent: string | Uint8Array): void;
  /**
   * Test only (face B `world.expirePat`, design:D109): from now on every request that sends
   * `token` (`Authorization: Bearer <token>`) is answered 401, as GitHub answers an expired PAT.
   */
  expireToken(token: string): void;
  /** Forgets every file, pending race, commit and expired token. */
  reset(): void;
}

interface StoredFile {
  bytes: Uint8Array<ArrayBuffer>;
  sha: string;
}

interface Branch {
  files: Map<string, StoredFile>;
  /** The branch's head commit sha, made on first need. */
  head: string | undefined;
}

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_BRANCH = fx.refs.defaultBranch;
const JSON_WRAP = fx.jsonFormFields.wrapColumns;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBytes(content: string | Uint8Array): Uint8Array<ArrayBuffer> {
  return typeof content === 'string' ? encoder.encode(content) : new Uint8Array(content);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

async function sha1Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Git's blob sha: sha-1 of `"blob <len>\0"` followed by the bytes. */
function blobSha(bytes: Uint8Array): Promise<string> {
  return sha1Hex(concat(encoder.encode(`blob ${String(bytes.byteLength)}\0`), bytes));
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** GitHub's JSON form wraps base64 at 60 columns, each line ending in `\n`. */
function wrappedBase64(bytes: Uint8Array): string {
  const flat = toBase64(bytes);
  let out = '';
  for (let i = 0; i < flat.length; i += JSON_WRAP) out += flat.slice(i, i + JSON_WRAP) + '\n';
  return out;
}

function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function corsHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({ ...fx.cors.headers, ...extra });
}

function errorResponse(status: number, message: string): Response {
  return HttpResponse.json(
    { message, documentation_url: fx.errorBody.documentationUrl, status: String(status) },
    { status, headers: corsHeaders() },
  );
}

function notFound(): Response {
  return errorResponse(fx.notFound.status, fx.notFound.message);
}

/** True when an `If-None-Match` value names `etag` (weak or strong, one of a list, or `*`). */
function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  return ifNoneMatch
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === '*' || tag === etag);
}

export function createGitHubMock(options: GitHubMockOptions): GitHubMock {
  const apiBase = (options.apiBase ?? DEFAULT_API_BASE).replace(/\/$/, '');
  const defaultBranch = options.defaultBranch ?? DEFAULT_BRANCH;
  const listed: readonly string[] = options.branches ?? fx.refs.branches;
  const knownBranches = listed.includes(defaultBranch) ? listed : [...listed, defaultBranch];
  const route = `${apiBase}/repos/${options.owner}/${options.repo}/contents/*`;
  const prefix = `${new URL(apiBase).pathname.replace(/\/$/, '')}/repos/${options.owner}/${options.repo}/contents/`;

  let branches = new Map<string, Branch>();
  let races = new Map<string, Uint8Array<ArrayBuffer>>();
  let commits = 0;
  let expired = new Set<string>();
  /** The tail of the chain every PUT and seed runs on, one at a time. */
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs `task` after every earlier PUT and seed has finished, so each one is atomic. */
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  function init(): void {
    branches = new Map(knownBranches.map((name) => [name, { files: new Map(), head: undefined }]));
    races = new Map();
    commits = 0;
    expired = new Set();
  }
  init();

  function branchOf(name: string, create: boolean): Branch | undefined {
    let branch = branches.get(name);
    if (branch === undefined && create) {
      branch = { files: new Map(), head: undefined };
      branches.set(name, branch);
    }
    return branch;
  }

  async function headOf(name: string, branch: Branch): Promise<string> {
    branch.head ??= await sha1Hex(encoder.encode(`root\0${name}`));
    return branch.head;
  }

  /** Writes a file as a new commit on the branch and returns that commit's sha. */
  async function commit(
    name: string,
    branch: Branch,
    path: string,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<{ commit: string; file: StoredFile }> {
    const file = { bytes, sha: await blobSha(bytes) };
    const parent = await headOf(name, branch);
    commits += 1;
    const sha = await sha1Hex(
      encoder.encode(`commit ${String(commits)}\0${parent}\0${path}\0${file.sha}`),
    );
    branch.files.set(path, file);
    branch.head = sha;
    return { commit: sha, file };
  }

  function pathOf(request: Request): string {
    return decodeURIComponent(new URL(request.url).pathname.slice(prefix.length));
  }

  /** The 401 GitHub answers an expired token with, or undefined to fall through. */
  function expiredAnswer(request: Request): Response | undefined {
    const auth = request.headers.get('Authorization') ?? '';
    const token = /^(?:Bearer|token)\s+(\S+)$/i.exec(auth)?.[1];
    if (token === undefined || !expired.has(token)) return undefined;
    return errorResponse(401, 'Bad credentials');
  }

  const handlers: HttpHandler[] = [
    // First, so an expired token is refused whatever it asks for (the preflight sends none).
    http.all(`${apiBase}/*`, ({ request }) => expiredAnswer(request)),

    http.options(
      route,
      () => new HttpResponse(null, { status: fx.preflight.status, headers: fx.preflight.headers }),
    ),

    http.get(route, ({ request }) => {
      const path = pathOf(request);
      const ref = new URL(request.url).searchParams.get('ref') ?? defaultBranch;
      const file = branchOf(ref, false)?.files.get(path);
      if (file === undefined) return notFound();

      if ((request.headers.get('Accept') ?? '').includes(fx.rawRead.accept)) {
        const etag = `"${file.sha}"`;
        const headers = corsHeaders({ ETag: etag, 'Cache-Control': fx.cacheControl.value });
        if (matchesEtag(request.headers.get('If-None-Match'), etag)) {
          return new HttpResponse(null, { status: fx.rawRead.notModifiedStatus, headers });
        }
        headers.set('Content-Type', fx.rawRead.accept);
        return new HttpResponse(file.bytes, { status: 200, headers });
      }

      const readable = file.bytes.byteLength <= fx.jsonFormBoundary.maxContentBytes;
      return HttpResponse.json(
        {
          type: 'file',
          name: path.slice(path.lastIndexOf('/') + 1),
          path,
          sha: file.sha,
          size: file.bytes.byteLength,
          ...(readable
            ? { encoding: 'base64', content: wrappedBase64(file.bytes) }
            : fx.jsonFormLimit.above),
        },
        { status: 200, headers: corsHeaders({ 'Cache-Control': fx.cacheControl.value }) },
      );
    }),

    http.put(route, async ({ request }) => {
      const path = pathOf(request);
      const body: unknown = await request.json().catch(() => null);
      return serial(() => putFile(path, body));
    }),

    // The repo's metadata, as far as pairing reads it: `default_branch` (residue R6-01; not
    // transcribed, the mock's own default branch, `options.defaultBranch`).
    http.get(`${apiBase}/repos/${options.owner}/${options.repo}`, () =>
      HttpResponse.json(
        {
          name: options.repo,
          full_name: `${options.owner}/${options.repo}`,
          private: true,
          default_branch: defaultBranch,
        },
        { status: 200, headers: corsHeaders() },
      ),
    ),
  ];

  /**
   * One PUT's check and write, run under `serial` so no other PUT or seed interleaves between the
   * sha check and the write: of two PUTs from the same base sha one wins and the other gets 409
   * (spike 1 §3).
   */
  async function putFile(path: string, body: unknown): Promise<Response> {
    if (!isRecord(body) || typeof body['content'] !== 'string') {
      return errorResponse(fx.contentMissing422.status, fx.contentMissing422.message);
    }
    const sha = typeof body['sha'] === 'string' ? body['sha'] : undefined;
    const name = typeof body['branch'] === 'string' ? body['branch'] : defaultBranch;
    const branch = branchOf(name, false);
    if (branch === undefined) return notFound();
    const current = branch.files.get(path);

    const raceKey = `${name}\0${path}`;
    const other = races.get(raceKey);
    if (other !== undefined) {
      // fx.raceBeforeNoSha (not transcribed): a pending race is checked first.
      races.delete(raceKey);
      const expected = await headOf(name, branch);
      const landed = await commit(
        name,
        branch,
        path,
        concat(current?.bytes ?? new Uint8Array(), other),
      );
      return errorResponse(fx.race409.status, `is at ${landed.commit} but expected ${expected}`);
    }
    if (current !== undefined && sha === undefined) {
      return errorResponse(fx.noSha422.status, fx.noSha422.message);
    }
    if (sha !== undefined && sha !== current?.sha) {
      // fx.staleShaMissingPath and fx.staleShaPathPrefix (not transcribed): a sha for a missing
      // path is stale too, and the message starts with the path.
      return errorResponse(fx.staleSha409.status, `${path} does not match ${current?.sha ?? ''}`);
    }

    const written = await commit(name, branch, path, fromBase64(body['content']));
    const etag = (await sha1Hex(encoder.encode(`put\0${written.commit}`))).slice(0, 32);
    return HttpResponse.json(
      {
        content: {
          type: 'file',
          name: path.slice(path.lastIndexOf('/') + 1),
          path,
          sha: written.file.sha,
          size: written.file.bytes.byteLength,
        },
        commit: { sha: written.commit, message: body['message'] },
      },
      {
        // fx.putCreate (not transcribed): a create is 201.
        status: current === undefined ? fx.putCreate.status : 200,
        headers: corsHeaders({ ETag: `W/"${etag}"`, 'Cache-Control': fx.cacheControl.value }),
      },
    );
  }

  return {
    handlers,
    seed(branchName, path, content) {
      return serial(async () => {
        const branch = branchOf(branchName, true);
        if (branch === undefined) throw new Error(`no branch ${branchName}`);
        return (await commit(branchName, branch, path, toBytes(content))).file.sha;
      });
    },
    file(branchName, path) {
      const stored = branches.get(branchName)?.files.get(path);
      if (stored === undefined) return undefined;
      return {
        bytes: new Uint8Array(stored.bytes),
        text: decoder.decode(stored.bytes),
        sha: stored.sha,
      };
    },
    expireToken(token) {
      expired.add(token);
    },
    raceNext(branchName, path, otherContent) {
      races.set(`${branchName}\0${path}`, toBytes(otherContent));
    },
    reset() {
      init();
    },
  };
}

export { githubFixtures } from './github-fixtures.js';
export type { GitHubFixture } from './github-fixtures.js';
