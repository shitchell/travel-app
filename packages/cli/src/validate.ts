/**
 * `trip validate` (plan v0.1 C1; design:D74, design:D75, design:D98, design:D3).
 *
 *   trip validate [--json] [--schema-dir <dir>] [--only dialect|data] [--seed N] [--at <iso>] <target>
 *
 * Two checks, in order: the restricted-dialect lint over every schema in the schema dir (DESIGN
 * §10.1), which stops the command when it finds anything; then each `*.json` data file under the
 * target against the schema whose `$id` is the file's `$schema` (residue R3-01). `<target>` is
 * `demo` (`demoFiles`, residue R3-04, R4-19) or a data directory. The checks are core's
 * (`travel-app:P24`); this module only reads files and formats the result.
 */
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lintSchemas, validateDocuments } from '@trip/core';
import type { DataDocument, Finding, SchemaFile } from '@trip/core';
import { demoFiles } from './demo.js';
import { readDataDir, readSchemaDir } from './files.js';

/** The repo-root `schema/` (DESIGN §2.5), the same distance from `src/` and `dist/`. */
export const DEFAULT_SCHEMA_DIR = fileURLToPath(new URL('../../../schema', import.meta.url));

export type Only = 'dialect' | 'data';

export interface ValidateOptions {
  schemaDir: string;
  only: Only | undefined;
  seed: number;
  atMs: number;
  target: string | undefined;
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

function readTarget(opts: ValidateOptions): Record<string, DataDocument> {
  const { target } = opts;
  if (target === undefined) throw new ValidateInputError('validate needs a target: demo or a dir');
  if (target === 'demo') {
    const out: Record<string, DataDocument> = {};
    for (const [file, value] of Object.entries(demoFiles(opts.seed, opts.atMs))) {
      out[file] = { ok: true, value };
    }
    return out;
  }
  if (!isDirectory(target)) {
    throw new ValidateInputError(`target ${target} is neither demo nor a directory`);
  }
  return readDataDir(target);
}

/** Runs the checks `opts` asks for and returns the report. */
export function validate(opts: ValidateOptions): ValidateReport {
  const { schemas, unread } = parsedSchemas(readSchemas(opts.schemaDir));
  // Read the target before checking, so a bad target is a usage error whatever the schemas hold.
  const documents = opts.only === 'dialect' ? {} : readTarget(opts);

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
