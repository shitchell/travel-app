/**
 * Serves C0's blank fixture page (residue R4-01, R4-17): `tests/e2e/fixtures/blank/`, the test
 * bridge stub's built module at `/bridge.js`, and `/ping`. Every file is read once at start, so a
 * rebuild while the server runs can't serve a half-written file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The blank fixture's directory, from this package's built (or source) module. */
export const BLANK_DIR = fileURLToPath(
  new URL('../../../tests/e2e/fixtures/blank/', import.meta.url),
);

const JS = 'text/javascript; charset=utf-8';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': JS,
};

export interface BlankServer {
  /** The page's URL, ending in `/`. */
  url: string;
  close(): Promise<void>;
}

function loadFiles(): Map<string, { type: string; body: Buffer }> {
  const files = new Map<string, { type: string; body: Buffer }>();
  for (const name of readdirSync(BLANK_DIR)) {
    const type = TYPES[extname(name)];
    if (type !== undefined)
      files.set(`/${name}`, { type, body: readFileSync(join(BLANK_DIR, name)) });
  }
  const bridge = fileURLToPath(import.meta.resolve('@trip/test-bridge'));
  files.set('/bridge.js', { type: JS, body: readFileSync(bridge) });
  const index = files.get('/index.html');
  if (index) files.set('/', index);
  return files;
}

/** Starts the blank page's server on 127.0.0.1 at `port` (0 picks a free one). */
export async function serveBlank(port = 0): Promise<BlankServer> {
  const base = new URL('http://127.0.0.1/');
  const files = loadFiles();
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', base).pathname;
    if (path === '/ping') {
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('ok');
      return;
    }
    const file = files.get(path);
    if (file === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' });
    res.end(file.body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, base.hostname, () => {
      resolve();
    });
  });
  base.port = String((server.address() as AddressInfo).port);
  return {
    url: base.href,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
