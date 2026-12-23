/**
 * `parseStep`'s `select` journey step (chunk 43, plan C23a): `select: {role, name, value}` picks
 * the option `value` of a `<select>` (role combobox) found by role and exact accessible name, so a
 * journey can drive the generated settings pages' enum controls. Its shape follows `fill`: a
 * target plus a string value, any other key refused, allowed with or without `app: demo`.
 */
import { describe, expect, it } from 'vitest';
import { parseStep } from './journey.js';

const TARGET = { role: 'combobox', name: 'Spacing and target size' };

describe('parseStep select', () => {
  it('parses a select step into its target and the option value to pick', () => {
    const parsed = parseStep({ select: { ...TARGET, value: 'compact' } }, true);
    expect(parsed.step).toEqual({ kind: 'select', target: TARGET, value: 'compact' });
  });

  it('labels a select step with its kind, target and value, as fill is labelled', () => {
    const parsed = parseStep({ select: { ...TARGET, value: 'compact' } }, true);
    expect(parsed.label).toBe('select combobox "Spacing and target size" "compact"');
  });

  it('is allowed in a journey without app: demo (a page journey)', () => {
    const parsed = parseStep({ select: { ...TARGET, value: 'big' } }, false);
    expect(parsed.step).toEqual({ kind: 'select', target: TARGET, value: 'big' });
  });

  it('refuses a select step with no value', () => {
    expect(() => parseStep({ select: TARGET }, true)).toThrow(/select: needs a string value/);
  });

  it('refuses a select step whose value is not a string', () => {
    expect(() => parseStep({ select: { ...TARGET, value: 2 } }, true)).toThrow(
      /select: needs a string value/,
    );
  });

  it('refuses a select step with a key beyond role, name and value', () => {
    expect(() => parseStep({ select: { ...TARGET, value: 'compact', index: 1 } }, true)).toThrow(
      /role and name/,
    );
  });

  it('refuses a select step whose target has no name', () => {
    expect(() => parseStep({ select: { role: 'combobox', value: 'compact' } }, true)).toThrow(
      /role and name/,
    );
  });
});
