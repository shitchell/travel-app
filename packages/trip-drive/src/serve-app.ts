/**
 * `serveApp` (residue C11-03, R4-08, R4-20): one Node server for the app's test build and C2's
 * GitHub mock, same origin, so the app reaches the mock with no CORS, in the journeys and through
 * one `adb reverse` port on the emulator. `/gh/**` goes through the mock's msw handlers; every
 * request answered there is recorded (`requests()`), and every PUT the mock answered 2xx
 * (`puts()`), so a test can show what reached the mock, page and service worker alike; `served()`
 * records every request the server answered at all.
 */
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { createGitHubMock } from '@trip/mocks';
import type { GitHubMock } from '@trip/mocks';
import { getResponse } from 'msw';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/** Where the mock answers, under the server's origin. */
const GH = '/gh';

/** Connection-level headers the re-built request leaves out. */
const HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive']);

export interface ServeAppOptions {
  /** The built app (`packages/app/dist-test/`). */
  dir: string;
  /** Default 0: a free port. */
  port?: number;
  owner: string;
  repo: string;
  /** The mock repo's default branch (where pairing sends ops, R6-01); default `main`. */
  defaultBranch?: string;
}

export interface ServedApp {
  /** The origin's URL, ending in `/`. */
  url: string;
  mock: GitHubMock;
  /** Every PUT the mock answered 2xx, in order. */
  puts(): { path: string; branch: string }[];
  /** Every request answered under `/gh/`, in order. */
  requests(): { method: string; path: string }[];
  /** Every request the server answered, any path (files, `/ping`, `/gh/`, 404s), in order. */
  served(): { method: string; path: string }[];
  close(): Promise<void>;
}

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function branchOf(bytes: Buffer): string {
  try {
    const parsed = JSON.parse(bytes.toString('utf8')) as unknown;
    if (typeof parsed === 'object' && parsed !== null) {
      const branch = (parsed as Record<string, unknown>)['branch'];
      if (typeof branch === 'string') return branch;
    }
  } catch {
    // not JSON: the mock answers it
  }
  return 'main';
}

/** Starts the server on 127.0.0.1 at `port` (0 picks a free one). */
export async function serveApp(opts: ServeAppOptions): Promise<ServedApp> {
  const root = resolve(opts.dir);
  const base = new URL('http://127.0.0.1/');
  const puts: { path: string; branch: string }[] = [];
  const requests: { method: string; path: string }[] = [];
  const served: { method: string; path: string }[] = [];
  // The mock's routes name a fixed internal origin; each request is re-addressed to it, so the
  // mock answers whatever host the client used (`localhost` through `adb reverse`, or 127.0.0.1).
  const mockOrigin = new URL('http://127.0.0.1/');
  const mock = createGitHubMock({
    owner: opts.owner,
    repo: opts.repo,
    apiBase: new URL(GH, mockOrigin).href,
    ...(opts.defaultBranch === undefined ? {} : { defaultBranch: opts.defaultBranch }),
  });
  const contentsPrefix = `${GH}/repos/${opts.owner}/${opts.repo}/contents/`;

  async function serveMock(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const bytes = method === 'GET' || method === 'HEAD' ? undefined : await body(req);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (HOP.has(name)) continue;
      if (typeof value === 'string') headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(', '));
    }
    const request = new Request(new URL(url.pathname + url.search, mockOrigin), {
      method,
      headers,
      ...(bytes === undefined ? {} : { body: new Uint8Array(bytes) }),
    });
    const answer = await getResponse(mock.handlers, request);
    requests.push({ method, path: url.pathname });
    if (answer === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('no mock route');
      return;
    }
    if (method === 'PUT' && answer.status >= 200 && answer.status < 300) {
      const path = decodeURIComponent(url.pathname.slice(contentsPrefix.length));
      puts.push({ path, branch: bytes === undefined ? 'main' : branchOf(bytes) });
    }
    const out: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      out[name] = value;
    });
    res.writeHead(answer.status, out);
    res.end(Buffer.from(await answer.arrayBuffer()));
  }

  async function serveFile(res: ServerResponse, pathname: string): Promise<void> {
    const rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const abs = resolve(join(root, rel));
    const type = TYPES[extname(abs)];
    const inside = abs.startsWith(root + sep);
    if (!inside || type === undefined || !(await stat(abs).catch(() => null))?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(await readFile(abs));
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', base);
    served.push({ method: req.method ?? 'GET', path: url.pathname });
    const done = (): Promise<void> => {
      if (url.pathname === '/ping') {
        res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        res.end('ok');
        return Promise.resolve();
      }
      if (url.pathname.startsWith(`${GH}/`)) return serveMock(req, res, url);
      return serveFile(res, url.pathname);
    };
    done().catch((err: unknown) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(err instanceof Error ? err.message : String(err));
    });
  });
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(opts.port ?? 0, base.hostname, () => {
      ok();
    });
  });
  base.port = String((server.address() as AddressInfo).port);
  // Closing twice is closing once.
  let closed: Promise<void> | undefined;

  return {
    url: base.href,
    mock,
    puts: () => puts.map((p) => ({ ...p })),
    requests: () => requests.map((r) => ({ ...r })),
    served: () => served.map((r) => ({ ...r })),
    close: () =>
      (closed ??= new Promise<void>((ok, fail) => {
        server.close((err) => {
          if (err) fail(err);
          else ok();
        });
        server.closeAllConnections();
      })),
  };
}
