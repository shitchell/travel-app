/**
 * Token use in CSS is enforced (DESIGN §15.8 "Enforced by a stylelint rule in CI
 * (`declaration-strict-value` for color, size and font properties)"; design:D166; spec-gate digest
 * `.ai/c13-spec.md` T3, GAP-T1). The repo's `stylelint.config.js` is the gate `pnpm stylelint`
 * runs over `packages/**\/*.css`; these cases lint bite fixtures in `tests/fixtures/stylelint/`
 * (outside that glob) and inline snippets with the same config.
 *
 * GAP-T1: the strict-value list gains the size, radius, line-height, inset, offset, font-weight
 * and shadow properties; `0`, `auto`, `100%` and `none` stay allowed.
 */
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CONFIG = join(ROOT, 'stylelint.config.js');
const FIXTURES = join(ROOT, 'tests', 'fixtures', 'stylelint');
const RULE = 'scale-unlimited/declaration-strict-value';

/** The strict-value warnings stylelint gives for a file or a snippet. */
async function strictWarnings(input: { file: string } | { code: string }): Promise<string[]> {
  const options =
    'file' in input
      ? { files: [input.file], configFile: CONFIG }
      : {
          code: input.code,
          codeFilename: join(ROOT, 'packages/app/src/w.css'),
          configFile: CONFIG,
        };
  const { results } = await stylelint.lint(options);
  return results.flatMap((r) => r.warnings.filter((w) => w.rule === RULE).map((w) => w.text));
}

describe('stylelint refuses raw values where a token is required (bite fixtures)', () => {
  it('bite: a raw colour (#fff) in a widget rule', async () => {
    const warnings = await strictWarnings({ file: join(FIXTURES, 'raw-color.css') });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('color');
  });

  it('bite: a raw size (width: 12px) in a widget rule (GAP-T1)', async () => {
    const warnings = await strictWarnings({ file: join(FIXTURES, 'raw-size.css') });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('width');
  });

  it('bite: a raw radius (border-radius: 4px) in a widget rule (GAP-T1)', async () => {
    const warnings = await strictWarnings({ file: join(FIXTURES, 'raw-radius.css') });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('border-radius');
  });

  it('passes a rule that uses only tokens and the allowed keywords', async () => {
    expect(await strictWarnings({ file: join(FIXTURES, 'tokens-only.css') })).toEqual([]);
  });
});

describe('the strict-value property list (GAP-T1)', () => {
  const refused: [string, string][] = [
    ['background-color', '#fff'],
    ['margin', '8px'],
    ['padding', '8px'],
    ['gap', '4px'],
    ['font-size', '14px'],
    ['font-family', 'serif'],
    ['z-index', '10'],
    ['width', '12px'],
    ['height', '12px'],
    ['min-width', '10rem'],
    ['max-width', '40ch'],
    ['min-height', '2rem'],
    ['max-height', '50vh'],
    ['border-radius', '4px'],
    ['line-height', '1.4'],
    ['inset', '4px'],
    ['top', '4px'],
    ['right', '4px'],
    ['bottom', '4px'],
    ['left', '4px'],
    ['font-weight', '700'],
    ['box-shadow', '0 1px 2px var(--color-text)'],
  ];
  it.each(refused)('refuses a raw %s: %s', async (prop, value) => {
    const warnings = await strictWarnings({ code: `.w {\n  ${prop}: ${value};\n}\n` });
    expect(warnings).toHaveLength(1);
  });

  const allowed: [string, string][] = [
    ['width', '100%'],
    ['height', 'auto'],
    ['max-width', 'none'],
    ['top', '0'],
    ['margin', '0'],
    ['box-shadow', 'none'],
    ['width', 'var(--space-page)'],
    ['--space-local', '12px'],
  ];
  it.each(allowed)('allows %s: %s', async (prop, value) => {
    expect(await strictWarnings({ code: `.w {\n  ${prop}: ${value};\n}\n` })).toEqual([]);
  });
});
