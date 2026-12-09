/**
 * The CEL-types check of `trip validate` (DESIGN §7, §9; design:D57, design:D58, design:D67,
 * design:D68; residue C5-09, C5-10, C5-11). Every string at a schema node marked `x-cel:
 * <accepted types>` is type-checked by the manifest's expression dialect, against the one
 * environment built from `CEL_TABLE`; the walk is the refs pass's (`schema-walk.ts`), so it is as
 * generic (P10). Browser-safe.
 *
 * - `cel-type`: the expression doesn't parse or type-check (error);
 * - `cel-result-type`: it does, but its type is neither `dyn` nor an accepted one (error);
 * - `cel-zone-ambiguous`: any `date(…)` call, a literal or not (D58; warning);
 * - `cel-duration-over-date`: `instant(<maybe a date>) ± duration('…')` (D57; warning);
 * - `unknown-dialect`: the manifest's `expr` names no registered dialect; nothing is checked.
 */
import { parse, serialize } from '@marcbachmann/cel-js';
import type { ASTNode } from '@marcbachmann/cel-js';
import { createEvaluator } from './cel.js';
import type { Evaluator } from './cel.js';
import type { LoadOk } from './loader.js';
import { collectMarked } from './schema-walk.js';
import type { Finding, SchemaFile } from './validator.js';

function isNode(value: unknown): value is ASTNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { op?: unknown }).op === 'string'
  );
}

/** Each AST node under `value` (a node, or the arrays in a node's `args`), depth first. */
function nodes(value: unknown, out: ASTNode[] = []): ASTNode[] {
  if (Array.isArray(value)) {
    for (const v of value) nodes(v, out);
  } else if (isNode(value)) {
    out.push(value);
    nodes(value.args, out);
  }
  return out;
}

/** A call node `name(...)`, with its arguments. */
function call(node: ASTNode, name: string): ASTNode[] | undefined {
  if (node.op !== 'call') return undefined;
  const [fn, args] = node.args;
  return fn === name ? args : undefined;
}

/** The standalone types an `instant()` argument can have that are known not to be a date. */
const NOT_A_DATE = ['LocalDateTime', 'google.protobuf.Timestamp'];

function isStringLiteral(node: ASTNode | undefined): boolean {
  return node?.op === 'value' && typeof node.args === 'string';
}

/**
 * The warnings of C5-11 for an expression; none for one that doesn't parse. Exported for its
 * tests (a stub evaluator types an argument no `CEL_TABLE` source can); not part of `@trip/core`.
 *
 * - every `date(…)` call warns `cel-zone-ambiguous` (D58): a literal's zone depends on where it is
 *   used, and a non-literal argument is outside what `date()` is for (literals only);
 * - `instant(x) ± duration('…')` warns `cel-duration-over-date` (D57) unless `x` is known not to
 *   be a date: its standalone type is `LocalDateTime` or a timestamp. A `LocalDate`, a `dyn` (a
 *   Leg's `from` is a date at runtime) and a standalone check that fails (a macro variable such as
 *   `d` in `exists(d, …)` is undeclared on its own) all warn.
 */
export function celWarnings(
  evaluator: Evaluator,
  expr: string,
): { code: string; message: string }[] {
  const out: { code: string; message: string }[] = [];
  let ast: ASTNode;
  try {
    ast = parse(expr).ast;
  } catch {
    return out;
  }
  for (const node of nodes(ast)) {
    const dateArgs = call(node, 'date');
    if (dateArgs !== undefined) {
      out.push({
        code: 'cel-zone-ambiguous',
        message:
          dateArgs.length === 1 && isStringLiteral(dateArgs[0])
            ? `${serialize(node)}: a date literal's zone depends on where it is used (DESIGN §5.5)`
            : `${serialize(node)}: date() takes only literals; its zone depends on where it is used (DESIGN §5.5)`,
      });
    }
    if (node.op === '+' || node.op === '-') {
      const [left, right] = node.args;
      const isDuration = (n: ASTNode): boolean => {
        const a = call(n, 'duration');
        return a?.length === 1 && isStringLiteral(a[0]);
      };
      const isDateInstant = (n: ASTNode): boolean => {
        const a = call(n, 'instant');
        const arg = a?.length === 1 ? a[0] : undefined;
        if (arg === undefined) return false;
        const r = evaluator.check(serialize(arg));
        return !r.valid || NOT_A_DATE.every((t) => r.type !== t);
      };
      if (
        (isDuration(left) && isDateInstant(right)) ||
        (isDuration(right) && isDateInstant(left))
      ) {
        out.push({
          code: 'cel-duration-over-date',
          message: `${serialize(node)}: a duration over a date shifts the wall clock across DST; use days_before/days_after (DESIGN §5.5)`,
        });
      }
    }
  }
  return out;
}

/** The CEL findings of a successful load (see the module comment). */
export function findCelFindings(
  loaded: LoadOk,
  schemas: readonly SchemaFile[],
  manifest: unknown,
): { errors: Finding[]; warnings: Finding[] } {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const expr =
    typeof manifest === 'object' && manifest !== null
      ? (manifest as Record<string, unknown>)['expr']
      : undefined;
  let evaluator: Evaluator;
  try {
    evaluator = createEvaluator(
      typeof expr === 'string' ? expr : expr === undefined ? 'cel@1' : '',
    );
  } catch (err) {
    errors.push({
      check: 'cel',
      code: 'unknown-dialect',
      file: 'travel.json',
      path: '/expr',
      message: err instanceof Error ? err.message : String(err),
    });
    return { errors, warnings };
  }
  for (const { file, path, mark, value } of collectMarked(loaded, schemas, manifest, 'x-cel')) {
    const r = evaluator.check(value);
    const accepted = mark.split('|');
    const type = r.type ?? 'dyn';
    if (!r.valid) {
      const first = (r.error ?? 'invalid expression').split('\n')[0] ?? '';
      errors.push({ check: 'cel', code: 'cel-type', file, path, message: first });
    } else if (type !== 'dyn' && !accepted.includes(type)) {
      errors.push({
        check: 'cel',
        code: 'cel-result-type',
        file,
        path,
        message: `returns ${type}, but this field takes ${accepted.join(' | ')}`,
      });
    }
    // The warnings read the syntax tree, so any expression that parses gets them, one that fails
    // the type check too: cel-js 8.0.0 types `duration + timestamp` as a duration (its built-in
    // overload has no return type, so it takes the left operand's), so `duration('1h') +
    // instant(d) > now` is a cel-type error there, and it still deserves D57's warning.
    for (const w of celWarnings(evaluator, value)) {
      warnings.push({ check: 'cel', code: w.code, file, path, message: w.message });
    }
  }
  return { errors, warnings };
}
