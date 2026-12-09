/** Package identity for `@trip/core`. */
export const packageName = '@trip/core';

export { lintSchemaDialect } from './dialect.js';
export type { DialectFinding } from './dialect.js';
export { FORMAT_NAMES } from './formats.js';
export type { FormatName } from './formats.js';
export { appendLinesWithRetry } from './github-put.js';
export type { AppendLinesOptions, AppendLinesResult, GitHubFileState } from './github-put.js';
export { REGISTERED_X_KEYWORDS } from './keywords.js';
export { SCHEMA_VERSION, load, newerSchemaRefusal } from './loader.js';
export type {
  Layer,
  LoadFail,
  LoadOk,
  LoadOptions,
  LoadResult,
  Manifest,
  Mount,
  Refusal,
  Registration,
  Root,
} from './loader.js';
export {
  MergeError,
  identityFor,
  merge,
  mergeLayers,
  registerMergeOp,
  resolvePresets,
} from './merge.js';
export type {
  IdentityLookup,
  IdentitySource,
  ListPath,
  MergeNotice,
  MergeOp,
  MergeOpContext,
  MergeOptions,
} from './merge.js';
export { findDanglingRefs } from './refs.js';
export {
  createSource,
  memorySource,
  parserFor,
  registerParser,
  registerSource,
} from './sources.js';
export type {
  Parser,
  ReadResult,
  Source,
  SourceCaps,
  SourceEntry,
  SourceFactory,
} from './sources.js';
export { createAjv, lintSchemas, validateDocuments } from './validator.js';
export type {
  Check,
  CreateAjvOptions,
  DataDocument,
  Finding,
  Findings,
  SchemaFile,
} from './validator.js';
