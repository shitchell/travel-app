/**
 * `trip pair --github`'s QR, read back (plan v0.1 C15, deviations D-17, D-22; DESIGN §11.4 "PAT
 * handoff": `trippat1:` + raw JSON `{v: 1, token, expires}`, byte mode, ECC L; residue R4-11).
 *
 * Two things the pairing journey relies on:
 * 1. The QR the CLI prints on the terminal decodes, with jsQR (the app's fallback decoder), to
 *    exactly core's `encodePatPayload` output, in byte mode at ECC L.
 * 2. Core's encoder feeds C12's `.y4m` fixture generator: encode, write the fake-camera video,
 *    read its frame back, decode with C12's `decodeQr`, then core's `decodePatPayload` gives the
 *    input back. The video goes to a temp dir and the tokens are synthetic, so nothing
 *    credential-shaped is committed (R4-11).
 *
 * The test lives here rather than in packages/cli because jsQR and C12's generator are
 * trip-drive's (trip-drive already depends on @trip/cli; the reverse would be a cycle).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as cliModule from '@trip/cli';
import * as coreModule from '@trip/core';
import { decodeQr, writeQrY4m } from './qr-fixture.js';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface Result {
  code: number;
  stdout: string;
  stderr: string;
}
type Run = (argv: string[], io?: { stdin: () => Promise<string>; fetch: Fetch }) => Promise<Result>;
interface PatApi {
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
  decodePatPayload: (
    text: string,
  ) =>
    | { ok: true; payload: { v: 1; token: string; expires: string | null } }
    | { ok: false; reason: string };
}

function run(argv: string[], io: { stdin: () => Promise<string>; fetch: Fetch }): Promise<Result> {
  const fn = (cliModule as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv, io) yet');
  return fn(argv, io);
}

function pat(): PatApi {
  const c = coreModule as unknown as Partial<PatApi>;
  if (typeof c.encodePatPayload !== 'function' || typeof c.decodePatPayload !== 'function') {
    throw new Error('@trip/core does not export encodePatPayload, decodePatPayload yet');
  }
  return c as PatApi;
}

const TOKEN = 'not-a-real-token-c15-qr';
const HEADER = 'github-authentication-token-expiration';

/** GitHub answering 200, with the expiry header when `expires` is given. */
function github(expires: string | undefined): Fetch {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (expires !== undefined) headers[HEADER] = expires;
  return () => Promise.resolve(new Response('{}', { status: 200, headers }));
}

// ---------- reading a terminal QR ----------

/** Pixels per character cell: terminal cells are about twice as tall as wide. */
const CELL_W = 4;
const CELL_H = 8;
const MARGIN = 40;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * Renders terminal text to a grey RGBA frame: `█` a dark cell, `▀`/`▄` its top/bottom half dark,
 * anything else light. `xScale` widens each cell (for a renderer that draws one `█` per module).
 */
function renderTerminal(
  text: string,
  xScale: number,
): { data: Uint8ClampedArray; width: number; height: number } {
  const lines = text.replace(ANSI, '').split('\n');
  const cols = Math.max(...lines.map((l) => Array.from(l).length));
  const cw = CELL_W * xScale;
  const width = cols * cw + 2 * MARGIN;
  const height = lines.length * CELL_H + 2 * MARGIN;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const dark = (x0: number, y0: number, w: number, h: number): void => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * width + x) * 4;
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
      }
    }
  };
  lines.forEach((line, r) => {
    Array.from(line).forEach((ch, c) => {
      const x = MARGIN + c * cw;
      const y = MARGIN + r * CELL_H;
      if (ch === '█') dark(x, y, cw, CELL_H);
      else if (ch === '▀') dark(x, y, cw, CELL_H / 2);
      else if (ch === '▄') dark(x, y + CELL_H / 2, cw, CELL_H / 2);
    });
  });
  return { data, width, height };
}

/** jsQR's reading of a terminal QR (either polarity, either cell width), or null. */
function readTerminalQr(text: string): ReturnType<typeof jsQR> {
  for (const xScale of [1, 2]) {
    const f = renderTerminal(text, xScale);
    const got = jsQR(f.data, f.width, f.height, { inversionAttempts: 'attemptBoth' });
    if (got !== null) return got;
  }
  return null;
}

// ---------- reading a .y4m frame ----------

/** The first frame's luma plane of a YUV4MPEG2 file, as grey RGBA. */
function firstY4mFrame(path: string): { data: Uint8ClampedArray; width: number; height: number } {
  const bytes = readFileSync(path);
  const eol = bytes.indexOf(0x0a);
  const header = bytes.subarray(0, eol).toString('latin1').split(' ');
  const tag = (t: string): number => Number(header.find((h) => h.startsWith(t))?.slice(t.length));
  const width = tag('W');
  const height = tag('H');
  const start = bytes.indexOf(0x0a, eol + 1) + 1;
  const luma = bytes.subarray(start, start + width * height);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const y = luma[i] ?? 0;
    data.set([y, y, y, 255], i * 4);
  }
  return { data, width, height };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'c15-pair-qr-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('trip pair --github: the terminal QR', () => {
  it.each([
    ['with an expiry header', '2027-03-01 00:00:00 UTC', '2027-03-01'],
    ['with no expiry header', undefined, null],
  ])('%s: decodes with jsQR to exactly the trippat1: payload', async (_n, header, expires) => {
    const out = await run(['pair', '--github'], {
      stdin: () => Promise.resolve(`${TOKEN}\n`),
      fetch: github(header),
    });
    expect(out.code).toBe(0);
    const got = readTerminalQr(out.stdout);
    expect(got, 'no QR readable in the terminal output').not.toBeNull();
    expect(got?.data).toBe(pat().encodePatPayload({ token: TOKEN, expires }));
  });

  it('is byte mode: every data segment jsQR reads is a byte segment', async () => {
    const out = await run(['pair', '--github'], {
      stdin: () => Promise.resolve(TOKEN),
      fetch: github('2027-03-01 00:00:00 UTC'),
    });
    const got = readTerminalQr(out.stdout);
    expect(got).not.toBeNull();
    const types: string[] = (got?.chunks ?? []).map((c) => c.type);
    const kinds = types.filter((t) => t !== 'eci');
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set(kinds)).toEqual(new Set(['byte']));
  });

  it('is ECC L: its version is the smallest that fits the payload at L (smaller than at M)', async () => {
    const out = await run(['pair', '--github'], {
      stdin: () => Promise.resolve(TOKEN),
      fetch: github('2027-03-01 00:00:00 UTC'),
    });
    const payload = pat().encodePatPayload({ token: TOKEN, expires: '2027-03-01' });
    const atL = QRCode.create(payload, { errorCorrectionLevel: 'L' }).version;
    const atM = QRCode.create(payload, { errorCorrectionLevel: 'M' }).version;
    expect(atL).toBeLessThan(atM); // the payload is sized so the levels differ
    const got = readTerminalQr(out.stdout);
    expect(got).not.toBeNull();
    expect(got?.version).toBe(atL);
  });
});

describe("core's encoder feeds C12's .y4m generator (round trip)", () => {
  it.each([
    ['a dated expiry', { token: TOKEN, expires: '2027-03-01' }],
    ['expires null', { token: TOKEN, expires: null }],
    [
      'a long token, the length of a fine-grained PAT',
      { token: `not-a-real-token-c15-${'x'.repeat(72)}`, expires: '2027-12-31' },
    ],
  ])(
    '%s: encode -> writeQrY4m -> decodeQr -> decodePatPayload gives the input',
    async (_n, input) => {
      const { encodePatPayload, decodePatPayload } = pat();
      const payload = encodePatPayload(input);
      const video = await writeQrY4m(payload, join(dir, 'pair.y4m'));
      expect(video.path).toBe(join(dir, 'pair.y4m'));
      const text = decodeQr(firstY4mFrame(video.path));
      expect(text).toBe(payload);
      expect(decodePatPayload(text ?? '')).toEqual({ ok: true, payload: { v: 1, ...input } });
    },
  );
});
