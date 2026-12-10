/**
 * C12's `.y4m` QR fixture generator and the decoder its fake-camera check uses (plan v0.1 C12,
 * deviation D-22; residue R4-11; BUILD §5.3: Chrome's fake camera fed a `<qr>.y4m` file, decoded
 * by jsQR, the fallback path). C15 reuses both, feeding the generator `trip pair --github`'s
 * payload. The video is written at test time to a path the caller gives (a gitignored or temp
 * one), so no credential-shaped file is ever committed; the payloads here are synthetic.
 *
 * The round trip reads the file with this test's own Y4M reader, so it checks the file Chrome
 * reads, not the generator's idea of it.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeQr, writeQrY4m } from './qr-fixture.js';

/** A synthetic pairing-shaped payload (DESIGN §11.4's `{v, token, expires}`); no real token's shape. */
const PAYLOAD =
  'synthetic-c12-qr {"v":1,"token":"not-a-real-token-c12","expires":"2026-12-31T00:00:00Z"}';

interface Y4m {
  width: number;
  height: number;
  colour: string | undefined;
  frames: Buffer[];
}

/** Parses a YUV4MPEG2 file: its header's W, H and C tags, and every frame's luma plane. */
function readY4m(bytes: Buffer): Y4m {
  const eol = bytes.indexOf(0x0a);
  const header = bytes.subarray(0, eol).toString('latin1').split(' ');
  expect(header[0]).toBe('YUV4MPEG2');
  const tag = (t: string): string | undefined =>
    header.find((h) => h.startsWith(t))?.slice(t.length);
  const width = Number(tag('W'));
  const height = Number(tag('H'));
  const colour = tag('C');
  const frameBytes = (width * height * 3) / 2;
  const frames: Buffer[] = [];
  let at = eol + 1;
  while (at < bytes.length) {
    const lineEnd = bytes.indexOf(0x0a, at);
    expect(bytes.subarray(at, at + 5).toString('latin1')).toBe('FRAME');
    const start = lineEnd + 1;
    frames.push(bytes.subarray(start, start + width * height));
    at = start + frameBytes;
  }
  expect(at).toBe(bytes.length);
  return { width, height, colour, frames };
}

/** One luma plane as grey RGBA, the shape jsQR (and the camera fixture page) hands the decoder. */
function lumaToRgba(luma: Buffer, width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const y = luma[i] ?? 0;
    rgba[i * 4] = y;
    rgba[i * 4 + 1] = y;
    rgba[i * 4 + 2] = y;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'c12-qr-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('writeQrY4m', () => {
  it('writes a 4:2:0 YUV4MPEG2 video (the format Chrome --use-file-for-fake-video-capture reads) at the given path', async () => {
    const path = join(dir, 'pair.y4m');
    const info = await writeQrY4m(PAYLOAD, path);
    expect(info.path).toBe(path);
    expect(statSync(path).size).toBeGreaterThan(0);
    const y4m = readY4m(readFileSync(path));
    expect(y4m.width).toBe(info.width);
    expect(y4m.height).toBe(info.height);
    expect(y4m.width % 2).toBe(0);
    expect(y4m.height % 2).toBe(0);
    // No C tag means 4:2:0 too; any 4:2:0 variant (420, 420jpeg, 420mpeg2, 420paldv) is accepted.
    expect(y4m.colour === undefined || y4m.colour.startsWith('420')).toBe(true);
    expect(y4m.frames.length).toBe(info.frames);
    expect(info.frames).toBeGreaterThanOrEqual(1);
  });

  it('round-trips: the first frame decodes to the same payload', async () => {
    const path = join(dir, 'pair.y4m');
    await writeQrY4m(PAYLOAD, path);
    const y4m = readY4m(readFileSync(path));
    const first = y4m.frames[0];
    if (first === undefined) throw new Error('no frame');
    const decoded = decodeQr({
      data: lumaToRgba(first, y4m.width, y4m.height),
      width: y4m.width,
      height: y4m.height,
    });
    expect(decoded).toBe(PAYLOAD);
  });

  it('round-trips on every frame (the fake camera loops the file, so any frame may be the one read)', async () => {
    const path = join(dir, 'pair.y4m');
    await writeQrY4m(PAYLOAD, path);
    const y4m = readY4m(readFileSync(path));
    const decoded = y4m.frames.map((f) =>
      decodeQr({
        data: lumaToRgba(f, y4m.width, y4m.height),
        width: y4m.width,
        height: y4m.height,
      }),
    );
    expect(new Set(decoded)).toEqual(new Set([PAYLOAD]));
  });

  it('round-trips a PAT-sized payload (a ~93-character token inside the pairing JSON) with JSON punctuation intact', async () => {
    const token = `synthetic_${'x0'.repeat(41)}_c12`;
    const long = `synthetic-c12-qr ${JSON.stringify({ v: 1, token, expires: '2027-01-31T00:00:00Z' })}`;
    expect(long.length).toBeGreaterThan(140);
    const path = join(dir, 'long.y4m');
    await writeQrY4m(long, path);
    const y4m = readY4m(readFileSync(path));
    const first = y4m.frames[0];
    if (first === undefined) throw new Error('no frame');
    expect(
      decodeQr({
        data: lumaToRgba(first, y4m.width, y4m.height),
        width: y4m.width,
        height: y4m.height,
      }),
    ).toBe(long);
  });
});

describe('decodeQr', () => {
  it('returns null for a frame with no QR code in it', () => {
    const width = 320;
    const height = 240;
    const blank = lumaToRgba(Buffer.alloc(width * height, 235), width, height);
    expect(decodeQr({ data: blank, width, height })).toBeNull();
  });
});
