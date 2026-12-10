/**
 * The visual gate's subject in `trip-drive` (BUILD 5.3; BUILD 6 deferred table, visual; C13):
 *
 * - `session.screenshot({scheme})`: a PNG of the viewport in that colour scheme (default light),
 *   animations disabled and the caret hidden; the page is back in the light scheme afterwards.
 * - The browser a journey launches (`visualEnv`, `VISUAL_ARGS`) sees only the repo's font
 *   (`packages/trip-drive/fonts/`, DejaVu Sans): every family, generic or named, renders in it,
 *   whatever the host has installed, so a baseline made on one machine holds on another.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, chromium, type Browser } from '@playwright/test';
import * as drive from '../../packages/trip-drive/src/index.js';

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Visual</title>
    <style>
      body { background: #fff; color: #111; }
      @media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } }
    </style>
  </head>
  <body>
    <main>
      <h1>Visual</h1>
      <p id="sans" style="font-family: sans-serif">Sans</p>
      <p id="serif" style="font-family: serif">Serif</p>
      <p id="mono" style="font-family: monospace">Mono</p>
      <p id="ui" style="font-family: system-ui">System</p>
      <p id="named" style="font-family: 'Noto Sans', 'Liberation Sans', Arial">Named</p>
      <p id="default">Default</p>
    </main>
  </body>
</html>`;

let server: Server | undefined;
let url = '';
let browser: Browser | undefined;

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  browser = await chromium.launch({
    env: drive.visualEnv(drive.BROWSER_ENV),
    args: drive.VISUAL_ARGS,
  });
});

test.afterAll(async () => {
  await browser?.close();
  await new Promise((done) => server?.close(done));
});

async function open(): Promise<drive.Session> {
  if (browser === undefined) throw new Error('the browser did not start');
  return drive.openSession({ browser, baseURL: url });
}

test('screenshot: light and dark PNGs differ for a page with a dark scheme, and the page is back in light afterwards', async () => {
  const s = await open();
  try {
    const light = await s.screenshot();
    const dark = await s.screenshot({ scheme: 'dark' });
    expect(light.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(drive.diffPixels(light, await s.screenshot({ scheme: 'light' }))).toBe(0);
    expect(drive.diffPixels(dark, light)).toBeGreaterThan(0);
    expect(await s.page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(
      false,
    );
  } finally {
    await s.close();
  }
});

test('fonts: every family on the page, generic or named, renders in the repo font, DejaVu Sans', async () => {
  const s = await open();
  try {
    const cdp = await s.context.newCDPSession(s.page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const used: Record<string, string[]> = {};
    for (const id of ['sans', 'serif', 'mono', 'ui', 'named', 'default']) {
      const { nodeId } = await cdp.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `#${id}`,
      });
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      used[id] = fonts.map((f) => f.familyName);
    }
    const want = Object.fromEntries(Object.keys(used).map((id) => [id, ['DejaVu Sans']]));
    expect(used).toEqual(want);
  } finally {
    await s.close();
  }
});
