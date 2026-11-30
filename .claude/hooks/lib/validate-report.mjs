// Validate a chunk report file against .ai/schemas/chunk-report.schema.json (BUILD 4.3).
//
// Usage: validate-report.mjs <report.json> [expected-chunk]
//   expected-chunk: when given, the report's `chunk` field must equal it.
// Prints one problem per line on stdout. Exit: 0 valid, 1 invalid, 2 usage or schema error.

import Ajv2020 from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const schemaDir = join(dirname(fileURLToPath(import.meta.url)), '../../../.ai/schemas');
const [reportPath, expectedChunk] = process.argv.slice(2);

function done(code, lines) {
  if (lines.length > 0) process.stdout.write(`${lines.join('\n')}\n`);
  process.exit(code);
}

if (!reportPath) done(2, ['usage: validate-report.mjs <report.json> [expected-chunk]']);

let ajv;
try {
  ajv = new Ajv2020({ allErrors: true, strict: true });
  for (const name of ['review-finding.schema.json', 'chunk-report.schema.json']) {
    ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, name), 'utf8')));
  }
} catch (err) {
  done(2, [`schema error: ${err instanceof Error ? err.message : String(err)}`]);
}

let text;
try {
  text = readFileSync(reportPath, 'utf8');
} catch (err) {
  const code = err instanceof Error && 'code' in err ? err.code : '';
  done(1, [code === 'ENOENT' ? `${reportPath}: no such file` : `${reportPath}: unreadable`]);
}

let report;
try {
  report = JSON.parse(text);
} catch (err) {
  done(1, [`${reportPath}: not valid JSON (${err instanceof Error ? err.message : String(err)})`]);
}

const validate = ajv.getSchema('chunk-report.schema.json');
const problems = [];
if (!validate(report)) {
  for (const e of validate.errors ?? []) {
    const where = e.instancePath || '(top level)';
    const extra =
      e.keyword === 'additionalProperties'
        ? `: ${String(e.params.additionalProperty)}`
        : e.keyword === 'enum'
          ? `: ${e.params.allowedValues.map(String).join(', ')}`
          : '';
    problems.push(`${where} ${e.message ?? 'is invalid'}${extra}`);
  }
}
if (expectedChunk && report !== null && typeof report === 'object' && 'chunk' in report) {
  if (report.chunk !== expectedChunk) {
    problems.push(
      `/chunk is ${JSON.stringify(report.chunk)} but the file is named for chunk "${expectedChunk}"`,
    );
  }
}
done(problems.length > 0 ? 1 : 0, problems);
