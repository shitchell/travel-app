/** Package identity for `@trip/core`. */
export const packageName = '@trip/core';

export { lintSchemaDialect } from './dialect.js';
export type { DialectFinding } from './dialect.js';
export { FORMAT_NAMES } from './formats.js';
export type { FormatName } from './formats.js';
export { appendLinesWithRetry } from './github-put.js';
export type { AppendLinesOptions, AppendLinesResult, GitHubFileState } from './github-put.js';
export { REGISTERED_X_KEYWORDS } from './keywords.js';
export { createAjv, lintSchemas, validateDocuments } from './validator.js';
export type {
  Check,
  CreateAjvOptions,
  DataDocument,
  Finding,
  Findings,
  SchemaFile,
} from './validator.js';
