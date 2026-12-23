/**
 * Serves C0's blank fixture page (residue R4-01, R4-17): `tests/e2e/fixtures/blank/`, the test
 * bridge stub's built module at `/bridge.js` (its sibling modules beside it), and `/ping`. Every file is read once at start, so a
 * rebuild while the server runs can't serve a half-written file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, join } from 'node:path';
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
  // The bridge's own modules beside it (`./geolocation.js`, chunk 45), which `/bridge.js`
  // imports relative to itself, so from `/`; a fixture file of the same name wins.
  const bridgeDir = dirname(bridge);
  for (const name of readdirSync(bridgeDir)) {
    if (extname(name) !== '.js' || join(bridgeDir, name) === bridge || files.has(`/${name}`))
      continue;
    files.set(`/${name}`, { type: JS, body: readFileSync(join(bridgeDir, name)) });
  }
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

const STATIC_TYPES: Record<string, string> = {
  ...TYPES,
  '.mjs': JS,
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/**
 * Serves `dir`'s files (top level only, read once at start) on 127.0.0.1 at a free port, with no
 * caching: the page a journey's `page:` names, and its neighbours.
 */
export async function serveDir(dir: string): Promise<BlankServer> {
  const files = new Map<string, { type: string; body: Buffer }>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const type = STATIC_TYPES[extname(entry.name)];
    if (entry.isFile() && type !== undefined) {
      files.set(`/${entry.name}`, { type, body: readFileSync(join(dir, entry.name)) });
    }
  }
  const base = new URL('http://127.0.0.1/');
  const server = createServer((req, res) => {
    const file = files.get(decodeURIComponent(new URL(req.url ?? '/', base).pathname));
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
    server.listen(0, base.hostname, () => {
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
