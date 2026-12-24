import { deflateSync } from 'node:zlib';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { appDefines } from './src/defines.js';
import { deployPlugin, envPath, prepareDeployBuild } from './src/deploy/build.js';
import { ICON_SIZES } from './src/deploy/manifest.js';

const BACKGROUND: readonly [number, number, number] = [31, 78, 121];
const FOREGROUND: readonly [number, number, number] = [245, 247, 250];
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** The CRC-32 polynomial, reversed. */
const CRC_POLY = 3988292384;
const ALL_ONES = 4294967295;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? CRC_POLY ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = ALL_ONES;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 255] ?? 0) ^ (c >>> 8);
  return (c ^ ALL_ONES) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * A square RGB PNG, `size` pixels wide: a plain background with a lighter square in the middle,
 * generic by construction (no image file carried in the repo).
 */
function iconPng(size: number): Buffer {
  const row = 1 + size * 3;
  const pixels = Buffer.alloc(row * size);
  const lo = Math.round(size * 0.3);
  const hi = Math.round(size * 0.7);
  for (let y = 0; y < size; y++) {
    pixels[y * row] = 0; // the row's filter: none
    for (let x = 0; x < size; x++) {
      const inner = x >= lo && x < hi && y >= lo && y < hi;
      const [r, g, b] = inner ? FOREGROUND : BACKGROUND;
      const at = y * row + 1 + x * 3;
      pixels[at] = r;
      pixels[at + 1] = g;
      pixels[at + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const iconPath = (size: number): string => `icons/icon-${String(size)}.png`;

/** Emits the manifest's icons into the build, so the manifest and the precache find them. */
function icons(): Plugin {
  return {
    name: 'trip-icons',
    apply: 'build',
    generateBundle() {
      for (const size of ICON_SIZES) {
        this.emitFile({ type: 'asset', fileName: iconPath(size), source: iconPng(size) });
      }
    },
  };
}

/**
 * `--mode test` is the test build (BUILD-v2 5.2); its output goes to `dist-test/`. Every other mode
 * defines `__TRIP_TEST__` false. The test build differs from production in exactly these
 * `__TRIP_TEST__` branches (residue R6-04 record): the page's test bridge (`main.ts`), face B's
 * service-worker messages, start info and world clock (`sw.ts`), and the GitHub source pointed at
 * the same-origin `/gh` mock (`pairing.ts` sets `apiBase`; `source-github.ts` honours it only
 * here).
 *
 * `__TRIP_REAL_GEO__` is true only when the env `TRIP_REAL_GEO` is `1` (scripts/test-device sets
 * it for the device suite's test build): `main.ts` then leaves the test build on the browser's
 * real geolocation, which `adb emu geo fix` drives on the emulator, instead of the bridge's fake
 * one. The bridge's `world.setLocation` then throws "this page has no fake geolocation".
 *
 * The service worker is the app's own `src/sw.ts`, built by vite-plugin-pwa's `injectManifest`
 * (residue C11-04) with the same `define`, and registered by the generated `registerSW.js` (a
 * script with a `src`, never an inline one, so the strict CSP holds).
 *
 * Both modes are the per-config build (C16-R1, residue R6-04): `TRIP_CONFIG` is the path of the
 * assembled `config.json` (unset or empty: the empty config), `TRIP_OUTSIDE_SENDS` another
 * outside-sends list (a test seam), `TRIP_OUT_DIR` the output directory (unset or empty:
 * `dist/` or `dist-test/`). Relative paths resolve against the directory pnpm was run from. The config is validated, and the list checked against its allowlist, here, before vite
 * bundles anything; `deployPlugin` writes the CSP, the boot script, the manifest (from the config,
 * so vite-plugin-pwa's own is off), `config.json` and `version.json`.
 */
export default defineConfig(({ mode }) => {
  const test = mode === 'test';
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const deploy = prepareDeployBuild({
    configFile: envPath(process.env['TRIP_CONFIG'], base),
    listFile: envPath(process.env['TRIP_OUTSIDE_SENDS'], base),
  });
  return {
    base: './',
    define: appDefines(mode, process.env),
    // The search worker (chunk 47) is an ES module worker, same origin (CSP `worker-src 'self'`).
    worker: { format: 'es' },
    build: {
      outDir: envPath(process.env['TRIP_OUT_DIR'], base) ?? (test ? 'dist-test' : 'dist'),
      emptyOutDir: true,
    },
    plugins: [
      icons(),
      deployPlugin(deploy, process.cwd()),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        injectRegister: 'script',
        injectManifest: {
          rollupFormat: 'iife',
          // The manifest (vite-plugin-pwa's own, now off, added it itself) and the deployment's
          // config.json are precached with the shell, so an offline start reads them too; so is
          // the build's outside-sends.json (chunk 50), read by the "how we use your data" page.
          globPatterns: ['**/*.{js,css,html,webmanifest}', 'config.json', 'outside-sends.json'],
        },
        manifest: false,
      }),
    ],
  };
});
