/**
 * The `.y4m` QR fixture generator and its decoder (plan v0.1 C12, deviation D-22; BUILD 5.3:
 * Chrome's fake camera fed a QR video, `--use-file-for-fake-video-capture=<qr>.y4m`; residue
 * R4-11). The caller names the output path, a gitignored or temporary one, and the payload is
 * generated at test time, so nothing credential-shaped is ever committed. `decodeQr` is jsQR, the
 * app's fallback decoding path. C15 reuses both for pairing.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import jsQR from 'jsqr';
import QRCode from 'qrcode';

/** One frame of RGBA pixels, as `ImageData` holds them. */
export interface QrFrame {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface QrVideo {
  path: string;
  width: number;
  height: number;
  frames: number;
}

export interface QrVideoOptions {
  width?: number;
  height?: number;
  frames?: number;
}

/** A 4:3 frame Chrome's fake camera serves as is; even sides, as 4:2:0 needs. */
const WIDTH = 640;
const HEIGHT = 480;
/** Identical frames: the fake camera loops the file, so every frame carries the code. */
const FRAMES = 3;
/** The quiet zone around the code, in modules (the QR spec's minimum). */
const QUIET = 4;
/** Video-range luma for dark and light modules, and the neutral chroma. */
const DARK = 16;
const LIGHT = 235;
const NEUTRAL = 128;

/**
 * Writes `payload` as a QR code, centred on a light frame, to `path` as a YUV4MPEG2 4:2:0 video
 * of identical frames (creating the directory), and returns the file's shape.
 */
export async function writeQrY4m(
  payload: string,
  path: string,
  opts: QrVideoOptions = {},
): Promise<QrVideo> {
  const width = opts.width ?? WIDTH;
  const height = opts.height ?? HEIGHT;
  const frames = opts.frames ?? FRAMES;
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error('4:2:0 needs even frame sides');
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const scale = Math.floor(Math.min(width, height) / (size + 2 * QUIET));
  if (scale < 1) throw new Error(`a ${String(width)}x${String(height)} frame is too small`);
  const left = Math.floor((width - size * scale) / 2);
  const top = Math.floor((height - size * scale) / 2);

  const luma = Buffer.alloc(width * height, LIGHT);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!qr.modules.get(r, c)) continue;
      for (let y = 0; y < scale; y++) {
        const row = (top + r * scale + y) * width + left + c * scale;
        luma.fill(DARK, row, row + scale);
      }
    }
  }
  const chroma = Buffer.alloc((width * height) / 2, NEUTRAL);
  const frame = Buffer.concat([Buffer.from('FRAME\n', 'latin1'), luma, chroma]);
  const header = Buffer.from(
    `YUV4MPEG2 W${String(width)} H${String(height)} F30:1 Ip A1:1 C420jpeg\n`,
    'latin1',
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, Buffer.concat([header, ...Array.from({ length: frames }, () => frame)]));
  return { path, width, height, frames };
}

/** The QR payload in `frame` (jsQR), or null when it holds no readable code. */
export function decodeQr(frame: QrFrame): string | null {
  return jsQR(frame.data, frame.width, frame.height)?.data ?? null;
}
