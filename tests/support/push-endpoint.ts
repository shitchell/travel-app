/**
 * A recording fake push service for the push sender's tests (plan v0.2 C22a; residue R7P-03,
 * C22a-07; testing-strategy §5 "a recording fake subscription endpoint").
 *
 *   const fake = await startPushEndpoint();   // { url, endpoint(name), requests, respond, close }
 *   fake.endpoint('phone-a')                  // 'http://127.0.0.1:<port>/push/phone-a'
 *   fake.respond('phone-a', 410)              // later pushes to that endpoint get 410
 *   fake.requests                             // [{method, path, headers, body}] in arrival order
 *   await fake.close();
 *
 * A `node:http` server on 127.0.0.1 (the loopback `http:` endpoint `--test-mode` admits). It answers
 * 201, as a push service does, unless told otherwise. Importable from vitest and Playwright.
 */
import { createServer, type IncomingHttpHeaders } from 'node:http';

export interface RecordedPush {
  method: string;
  /** The request path, e.g. `/push/phone-a`. */
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface PushEndpoint {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  /** A subscription endpoint URL on this fake for `name`. */
  endpoint: (name: string) => string;
  /** Every request so far, in arrival order. */
  requests: RecordedPush[];
  /** The requests that reached `endpoint(name)`. */
  to: (name: string) => RecordedPush[];
  /** Sets the status later requests to `endpoint(name)` get (default 201). */
  respond: (name: string, status: number) => void;
  close: () => Promise<void>;
}

export async function startPushEndpoint(): Promise<PushEndpoint> {
  const requests: RecordedPush[] = [];
  const statuses = new Map<string, number>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '';
      requests.push({
        method: req.method ?? '',
        path,
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      const name = decodeURIComponent(path.replace(/^\/push\//, ''));
      res.statusCode = statuses.get(name) ?? 201;
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('startPushEndpoint: no port');
  const url = `http://127.0.0.1:${String(addr.port)}`;
  const endpoint = (name: string): string => `${url}/push/${encodeURIComponent(name)}`;
  return {
    url,
    endpoint,
    requests,
    to: (name) => requests.filter((r) => r.path === `/push/${encodeURIComponent(name)}`),
    respond: (name, status) => {
      statuses.set(name, status);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
