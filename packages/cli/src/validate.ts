/**
 * `trip validate` (plan v0.1 C1; design:D74, design:D75, design:D98, design:D3).
 *
 *   trip validate [--json] [--schema-dir <dir>] [--only dialect|data] [--seed N] [--at <iso>] <target>
 *   trip validate [--json] [--schema-dir <dir>] [--only data] --file <path>
 *
 * Two checks, in order: the restricted-dialect lint over every schema in the schema dir (DESIGN
 * §10.1), which stops the command when it finds anything; then each `*.json` data file under the
 * target against the schema whose `$id` is the file's `$schema` (residue R3-01). `<target>` is
 * `demo` (`demoFiles`, residue R3-04, R4-19) or a data directory; a directory with no data file
 * is an error (R3-08), and a symlink under it is an error, not followed. `--file` checks one file,
 * and only if it is a trip data file (`isTripDataFile`, R3-07). The checks are core's
 * (`travel-app:P24`); this module only reads files and formats the result.
 */
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lintSchemas, newerSchemaRefusal, validateDocuments } from '@trip/core';
import type { DataDocument, Finding, SchemaFile } from '@trip/core';
import { demoFiles } from './demo.js';
import { readDataDir, readDataFile, readSchemaDir, readTree } from './files.js';
import { dataset, loadFindings } from './resolve.js';

/** The repo-root `schema/` (DESIGN §2.5), the same distance from `src/` and `dist/`. */
export const DEFAULT_SCHEMA_DIR = fileURLToPath(new URL('../../../schema', import.meta.url));

export type Only = 'dialect' | 'data';

export interface ValidateOptions {
  schemaDir: string;
  only: Only | undefined;
  seed: number;
  atMs: number;
  target: string | undefined;
  /** `--file <path>`: one data file instead of a target (residue R3-07). */
  file: string | undefined;
}

export interface ValidateReport {
  ok: boolean;
  errors: Finding[];
  warnings: Finding[];
}

/** A problem with the command's arguments or inputs (exit 2), not with the data. */
export class ValidateInputError extends Error {}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readSchemas(dir: string): Record<string, DataDocument> {
  if (!isDirectory(dir)) throw new ValidateInputError(`schema dir ${dir} is not a directory`);
  return readSchemaDir(dir);
}

function parsedSchemas(docs: Record<string, DataDocument>): {
  schemas: SchemaFile[];
  unread: { file: string; message: string }[];
} {
  const schemas: SchemaFile[] = [];
  const unread: { file: string; message: string }[] = [];
  for (const [file, doc] of Object.entries(docs)) {
    if (doc.ok) schemas.push({ file, schema: doc.value });
    else unread.push({ file, message: `not JSON: ${doc.message}` });
  }
  return { schemas, unread };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const TRIP_SCHEMA = 'urn:trip:schema:';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether `--file <path>` names a trip data file, one whose `$schema` is a `urn:trip:schema:` id
 * (residue R3-07). Anything else (`package.json`, `tsconfig.json`, a schema, YAML at C1) is not
 * checked, so the fast-feedback hook stays quiet on it. A file that isn't JSON counts when its
 * text declares a trip `$schema`; a file that can't be read counts, so `validate` reports it.
 */
export function isTripDataFile(path: string): boolean {
  if (/\.ya?ml$/i.test(path)) return false;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return true;
  }
  try {
    const value = JSON.parse(text) as unknown;
    const id = isObject(value) ? value['$schema'] : undefined;
    return typeof id === 'string' && id.startsWith(TRIP_SCHEMA);
  } catch {
    return /"\$schema"\s*:\s*"urn:trip:schema:/.test(text);
  }
}

interface Target {
  documents: Record<string, DataDocument>;
  /** Problems with the target itself: symlinks not followed, no data files. */
  problems: Finding[];
}

function readTarget(opts: ValidateOptions): Target {
  const { target, file } = opts;
  if (file !== undefined) {
    if (!isFile(file)) throw new ValidateInputError(`--file ${file} is not a file`);
    return { documents: { [file]: readDataFile(file) }, problems: [] };
  }
  if (target === undefined) throw new ValidateInputError('validate needs a target: demo or a dir');
  if (target === 'demo') {
    const documents: Record<string, DataDocument> = {};
    for (const [name, value] of Object.entries(demoFiles(opts.seed, opts.atMs))) {
      documents[name] = { ok: true, value };
    }
    return { documents, problems: [] };
  }
  if (!isDirectory(target)) {
    throw new ValidateInputError(`target ${target} is neither demo nor a directory`);
  }
  const { documents, symlinks } = readDataDir(target);
  const problems: Finding[] = symlinks.map((link) => ({
    check: 'data',
    file: link,
    path: '',
    message: 'is a symlink; symlinks under the target are not followed',
  }));
  if (Object.keys(documents).length === 0) {
    // An empty or wrong path must not pass (residue R3-08).
    problems.push({
      check: 'data',
      file: '',
      path: '',
      message: `no data files were found under ${target} (only *.json files are read)`,
    });
  }
  return { documents, problems };
}

/**
 * Runs the checks `opts` asks for and returns the report. When the schema check finds no error
 * and the target is `demo` or a data dir, the target is loaded (once per overlay, or the catalog
 * alone) and its load errors, dangling references, CEL findings and resolver findings are
 * reported too (residue C3-08, C5-10, C6-08, C6-09, C6-14; CEL and resolver warnings join the
 * warnings, C5-11). The resolver runs at `--at` in zone `UTC` (C6-13).
 */
export async function validate(opts: ValidateOptions): Promise<ValidateReport> {
  const refused = refusalReport(opts);
  if (refused !== undefined) return refused;
  const report = schemaReport(opts);
  if (!report.ok || opts.file !== undefined || opts.only === 'dialect') return report;
  if (opts.target === undefined) return report;
  const { schemas } = parsedSchemas(readSchemas(opts.schemaDir));
  // The schema pass has already reported any symlink (readDataDir), and found none.
  const files =
    opts.target === 'demo' ? demoFiles(opts.seed, opts.atMs) : readTree(opts.target).files;
  const { errors, warnings } = await loadFindings(dataset(files), schemas, opts.atMs);
  return { ok: errors.length === 0, errors, warnings: [...report.warnings, ...warnings] };
}

/**
 * For a `demo` or data-dir target (not `--file`), a `travel.json` newer than this app refuses
 * before the schema pass, since its files may not fit this app's schemas: the report is the one
 * `load` error `newer-schema` (DESIGN §9; design:D77; residue C3-08, C3-09 (3)).
 */
function refusalReport(opts: ValidateOptions): ValidateReport | undefined {
  if (opts.file !== undefined || opts.target === undefined || opts.only === 'dialect') {
    return undefined;
  }
  if (opts.target !== 'demo' && !isDirectory(opts.target)) return undefined;
  const files =
    opts.target === 'demo' ? demoFiles(opts.seed, opts.atMs) : readTree(opts.target).files;
  const { manifest } = dataset(files);
  const refusal = manifest === undefined ? undefined : newerSchemaRefusal(manifest);
  if (refusal === undefined) return undefined;
  const error: Finding = {
    check: 'load',
    code: refusal.code,
    file: 'travel.json',
    path: '/schema',
    message: refusal.message,
  };
  return { ok: false, errors: [error], warnings: [] };
}

function schemaReport(opts: ValidateOptions): ValidateReport {
  const { schemas, unread } = parsedSchemas(readSchemas(opts.schemaDir));
  // Read the target before checking, so a bad target is a usage error whatever the schemas hold.
  const { documents, problems } =
    opts.only === 'dialect' ? { documents: {}, problems: [] } : readTarget(opts);

  if (opts.only !== 'data') {
    const errors: Finding[] = [
      ...unread.map((u) => ({ check: 'dialect' as const, path: '', ...u })),
      ...lintSchemas(schemas),
    ];
    if (errors.length > 0 || opts.only === 'dialect') {
      return { ok: errors.length === 0, errors, warnings: [] };
    }
  }

  const found = validateDocuments(schemas, documents);
  const errors: Finding[] = [
    ...unread.map((u) => ({ check: 'data' as const, path: '', ...u })),
    ...problems,
    ...found.errors,
  ];
  return { ok: errors.length === 0, errors, warnings: found.warnings };
}

/** The report as human text: each finding as `file#path: message`. */
export function validateText(report: ValidateReport): string {
  const lines: string[] = [];
  const list = (title: string, findings: Finding[]): void => {
    if (findings.length === 0) return;
    lines.push(`${title}:`);
    for (const f of findings) lines.push(`  ${f.file}#${f.path}: ${f.message}`);
  };
  list('errors', report.errors);
  list('warnings', report.warnings);
  lines.push(
    `${report.ok ? 'valid' : 'invalid'}: ${String(report.errors.length)} error(s), ${String(report.warnings.length)} warning(s)`,
  );
  return `${lines.join('\n')}\n`;
}
