/**
 * Reads the built test app (`packages/app/dist-test/`, written by the e2e tier's `build:test`) as
 * text, to find where mqtt.js landed (plan v0.2 C20; spec H15: `import('mqtt')` after first
 * render, a separate chunk, "the main entry chunk doesn't contain mqtt.js").
 *
 * mqtt.js is recognised by string literals of its own that minification keeps (its CONNACK
 * error texts and timeouts), never by a file name: Vite names chunks as it likes.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_BUILD } from './app.js';

/** Literals mqtt.js 5.16's browser build carries and no app module does. */
export const MQTT_MARKERS = [
  'connack timeout',
  'Keepalive timeout',
  'Unacceptable protocol version',
] as const;

export interface BuiltChunks {
  /** The entry chunk `index.html` loads, as `assets/<file>`. */
  entry: string;
  /** The entry and every chunk it imports statically (transitively), as `assets/<file>`. */
  eager: string[];
  /** Every `.js` file under `assets/`, as `assets/<file>`. */
  all: string[];
  /** The text of a file under the build, by its `assets/<file>` path. */
  text(file: string): string;
}

/** Whether `text` holds every mqtt.js marker. */
export function hasMqtt(text: string): boolean {
  return MQTT_MARKERS.every((m) => text.includes(m));
}

/** Whether `text` holds any mqtt.js marker. */
export function hasAnyMqtt(text: string): boolean {
  return MQTT_MARKERS.some((m) => text.includes(m));
}

/** The built test app's chunks; throws when the build is missing (a missing build never passes). */
export function builtChunks(root: string = TEST_BUILD): BuiltChunks {
  const html = join(root, 'index.html');
  if (!existsSync(html)) throw new Error(`no test build at ${root} (run pnpm run build:test)`);
  const page = readFileSync(html, 'utf8');
  const scripts = [...page.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  const entryTag = scripts.find((t) => /\btype="module"/.test(t) && /\bsrc="/.test(t));
  const src = entryTag === undefined ? undefined : /\bsrc="([^"]+)"/.exec(entryTag)?.[1];
  if (src === undefined) throw new Error('index.html has no module script with a src');
  const entry = src.replace(/^\.?\//, '');
  const text = (file: string): string => readFileSync(join(root, file), 'utf8');
  const all = readdirSync(join(root, 'assets'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `assets/${f}`);
  // Static imports only (`import"./x.js"`, `from"./x.js"`): a dynamic `import("./x.js")` has a
  // paren between, so the lazy chunk stays out of the eager set.
  const eager = new Set<string>();
  const visit = (file: string): void => {
    if (eager.has(file)) return;
    eager.add(file);
    const dir = file.slice(0, file.lastIndexOf('/') + 1);
    for (const m of text(file).matchAll(/(?:\bfrom|\bimport)\s*["'](\.{1,2}\/[^"']+\.js)["']/g)) {
      const rel = m[1] ?? '';
      visit(new URL(rel, `file:///${dir}`).pathname.slice(1));
    }
  };
  visit(entry);
  return { entry, eager: [...eager], all, text };
}

/** The lazy chunk holding mqtt.js, as `assets/<file>`; throws when no chunk holds it. */
export function mqttChunk(chunks: BuiltChunks = builtChunks()): string {
  const found = chunks.all.filter((f) => hasMqtt(chunks.text(f)));
  if (found.length !== 1) {
    throw new Error(`expected one chunk holding mqtt.js, found ${String(found.length)}`);
  }
  return found[0] as string;
}
