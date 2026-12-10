/**
 * The fake camera (plan v0.1 C12, deviation D-22; BUILD 5.3: "QR pairing through Chrome's fake
 * camera (exercises the jsQR fallback path)"; residue R4-11). The test generates a `.y4m` QR video
 * at test time with `writeQrY4m`, from a synthetic payload that matches no credential pattern,
 * into Playwright's gitignored output directory; Chromium is launched with that file as its fake
 * camera; the camera fixture page grabs a frame; `decodeQr` (jsQR) reads the payload back.
 *
 * The generator and decoder are read off their module at run time, so the spec compiles before
 * C12's implementation exists (it fails at run time until it does).
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { ROOT } from './support/spawn.js';
import { FIXTURES, serveDir } from './support/sw-session.js';

/** Synthetic, pairing-shaped (DESIGN 11.4's `{v, token, expires}`); no real token's prefix or shape. */
const PAYLOAD =
  'synthetic-c12-camera {"v":1,"token":"not-a-real-token-camera","expires":"2026-12-31T00:00:00Z"}';

interface Frame {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}
interface QrFixture {
  writeQrY4m: (payload: string, path: string) => Promise<{ path: string }>;
  decodeQr: (frame: Frame) => string | null;
}

async function qrFixture(): Promise<QrFixture> {
  const spec = join(ROOT, 'packages', 'trip-drive', 'src', 'qr-fixture.ts');
  const mod = (await import(spec)) as Partial<QrFixture>;
  if (typeof mod.writeQrY4m !== 'function' || typeof mod.decodeQr !== 'function') {
    throw new Error(
      'packages/trip-drive/src/qr-fixture.ts does not export writeQrY4m and decodeQr yet',
    );
  }
  return mod as QrFixture;
}

test('fake camera: a QR video generated from a synthetic payload decodes, from a frame the page grabbed, to that payload', async ({
  browserName,
}, testInfo) => {
  // The fake-camera flags are Chromium's own.
  expect(browserName).toBe('chromium');
  test.setTimeout(90_000);
  const { writeQrY4m, decodeQr } = await qrFixture();
  // Under test-results/ (gitignored), so nothing credential-shaped is ever committed.
  const video = testInfo.outputPath('pair.y4m');
  expect(video.startsWith(join(ROOT, 'test-results'))).toBe(true);
  await writeQrY4m(PAYLOAD, video);
  expect(statSync(video).size).toBeGreaterThan(0);

  const server = await serveDir(join(FIXTURES, 'camera'));
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
  });
  try {
    const context = await browser.newContext();
    await context.grantPermissions(['camera'], { origin: new URL(server.url).origin });
    const page = await context.newPage();
    await page.goto(server.url);
    // The first frames may predate the file's; read until one decodes, and it must be the payload.
    await expect
      .poll(
        async () => {
          const raw = await page.evaluate(() =>
            (
              window as unknown as {
                grabFrame(): Promise<{ width: number; height: number; data: number[] }>;
              }
            ).grabFrame(),
          );
          expect(raw.width).toBeGreaterThan(0);
          return decodeQr({
            data: Uint8ClampedArray.from(raw.data),
            width: raw.width,
            height: raw.height,
          });
        },
        { timeout: 30_000 },
      )
      .toBe(PAYLOAD);
  } finally {
    await browser.close();
    await server.close();
  }
});
