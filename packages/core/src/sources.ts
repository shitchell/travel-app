/**
 * Sources and parsers (DESIGN §11.1; design:D100). `registerSource` and `registerParser` are the
 * one way in, for built-ins too (CP14): `memory` (the fake Source of testing-strategy §5) and the
 * `json` parser register here. Browser-safe: no `node:` imports.
 */

export interface SourceCaps {
  list: boolean;
  write: boolean;
  watch: boolean;
}

export interface SourceEntry {
  path: string;
  version: string;
}

export type ReadResult = { bytes: Uint8Array; version: string } | 'not-modified';

/** DESIGN §11.1's `Source`; `write` and `watch` are later chunks'. */
export interface Source {
  readonly id: string;
  readonly kind: string;
  readonly caps: SourceCaps;
  head(): Promise<{ version: string }>;
  list?(prefix?: string): AsyncIterable<SourceEntry>;
  read(path: string, opts?: { ifNoneMatch?: string }): Promise<ReadResult>;
}

/** DESIGN §11.1's `Parser`; `ext` lists extensions without the dot (`['json']`). */
export interface Parser {
  readonly ext: string[];
  parse(bytes: Uint8Array, path: string): unknown;
}

export type SourceFactory = (options: unknown) => Source;

const sourceKinds = new Map<string, SourceFactory>();
const parsers = new Map<string, Parser>();

/** Registers a source kind; a later registration of the same kind replaces the earlier. */
export function registerSource(kind: string, factory: SourceFactory): void {
  sourceKinds.set(kind, factory);
}

/** Builds a source of a registered kind; an unregistered kind throws, naming it. */
export function createSource(kind: string, options: unknown): Source {
  const factory = sourceKinds.get(kind);
  if (factory === undefined) throw new Error(`no source kind ${kind} is registered`);
  return factory(options);
}

/** Registers a parser for each of its extensions; a later one wins an extension. */
export function registerParser(parser: Parser): void {
  for (const ext of parser.ext) parsers.set(ext.toLowerCase(), parser);
}

/** The parser registered for `path`'s extension, if any. */
export function parserFor(path: string): Parser | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? undefined : parsers.get(name.slice(dot + 1).toLowerCase());
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A 32-bit hash of the bytes, as 8 hex digits: a content version for sources with no other. */
function contentVersion(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') return encoder.encode(value);
  return encoder.encode(JSON.stringify(value));
}

function asyncIterable<T>(items: readonly T[]): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const it = items[Symbol.iterator]();
      return { next: () => Promise.resolve(it.next()) };
    },
  };
}

let memoryCount = 0;

/**
 * A read-only Source over an in-memory map of path to content: a `Uint8Array` or a string is
 * those bytes, anything else is its JSON text. Paths are relative, `/`-separated.
 */
export function memorySource(files: Record<string, unknown>): Source {
  const entries = new Map<string, { bytes: Uint8Array; version: string }>();
  for (const [path, value] of Object.entries(files)) {
    const bytes = toBytes(value);
    entries.set(path, { bytes, version: contentVersion(bytes) });
  }
  const all = [...entries]
    .map(([path, e]) => `${path} ${e.version}`)
    .sort()
    .join('\n');
  const version = contentVersion(encoder.encode(all));
  memoryCount += 1;
  return {
    id: `memory-${String(memoryCount)}`,
    kind: 'memory',
    caps: { list: true, write: false, watch: false },
    head: () => Promise.resolve({ version }),
    list(prefix = '') {
      const listed = [...entries]
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, e]) => ({ path, version: e.version }));
      return asyncIterable(listed);
    },
    read(path, opts) {
      const e = entries.get(path);
      if (e === undefined) return Promise.reject(new Error(`no file ${path}`));
      if (opts?.ifNoneMatch === e.version) return Promise.resolve('not-modified');
      return Promise.resolve({ bytes: e.bytes, version: e.version });
    },
  };
}

registerSource('memory', (options) =>
  memorySource(
    typeof options === 'object' && options !== null ? (options as Record<string, unknown>) : {},
  ),
);

registerParser({
  ext: ['json'],
  parse: (bytes) => JSON.parse(decoder.decode(bytes)) as unknown,
});
