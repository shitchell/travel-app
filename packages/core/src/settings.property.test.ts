/**
 * The settings stack's properties (BUILD §5.6 "layer order"; DESIGN §15.5; design:D156; spec-gate
 * digest `.ai/c13-spec.md` S1). The oracle is written here by hand from the 8-entry order, never
 * through the code under test. Runs are deterministic (a fixed seed).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildSettingsStack, createSettingsRegistry, resolveSetting } from './settings.js';

const RUNS = { seed: 20261210, numRuns: 300 };

const STORED = ['catalog', 'user', 'trip', 'device'] as const;
type Stored = (typeof STORED)[number];
const ORDER = ['built-in', ...STORED] as const;

const KEYS = ['k.a', 'k.b', 'k.c'] as const;

/** Each key's levels: built-in always, plus a random subset of the stored levels. */
const levelsArb = fc.subarray([...STORED]).map((s) => ['built-in', ...s]);
const valuesArb = fc.record(
  Object.fromEntries(STORED.map((l) => [l, fc.option(fc.integer({ min: 0, max: 99 }))])) as Record<
    Stored,
    fc.Arbitrary<number | null>
  >,
);

const caseArb = fc.record({
  levels: fc.tuple(levelsArb, levelsArb, levelsArb),
  values: fc.tuple(valuesArb, valuesArb, valuesArb),
});

describe('resolveSetting properties (S1)', () => {
  it('the winner is the highest declared level that sets the key; else the built-in default', () => {
    fc.assert(
      fc.property(caseArb, ({ levels, values }) => {
        const reg = createSettingsRegistry();
        reg.registerSettings(
          'k',
          Object.fromEntries(
            KEYS.map((key, i) => [
              key,
              {
                type: 'number',
                default: -1 - i,
                tier: 'basic',
                description: 'd',
                section: 'S',
                levels: levels[i],
              },
            ]),
          ),
        );
        const stored: Partial<Record<Stored, Record<string, number>>> = {};
        KEYS.forEach((key, i) => {
          for (const level of STORED) {
            const v = values[i]?.[level] ?? null;
            if (v !== null) (stored[level] ??= {})[key] = v;
          }
        });
        const stack = buildSettingsStack({ registry: reg, levels: stored });
        KEYS.forEach((key, i) => {
          let want: { value: number; layer: string } = { value: -1 - i, layer: 'built-in' };
          for (const level of ORDER) {
            if (level === 'built-in') continue;
            const v = values[i]?.[level] ?? null;
            if (v !== null && levels[i]?.includes(level) === true)
              want = { value: v, layer: level };
          }
          expect(resolveSetting(stack, key)).toEqual({ key, ...want });
        });
      }),
      RUNS,
    );
  });

  it('resolution does not depend on the order the levels object lists its members', () => {
    fc.assert(
      fc.property(
        fc.shuffledSubarray([...STORED], { minLength: 1 }),
        fc.array(fc.integer({ min: 0, max: 99 }), { minLength: 4, maxLength: 4 }),
        (order, nums) => {
          const reg = createSettingsRegistry();
          reg.registerSettings('k', {
            'k.a': {
              type: 'number',
              default: 0,
              tier: 'basic',
              description: 'd',
              section: 'S',
              levels: [...ORDER],
            },
          });
          const levels: Partial<Record<Stored, Record<string, number>>> = {};
          order.forEach((level) => {
            levels[level] = { 'k.a': nums[STORED.indexOf(level)] ?? 0 };
          });
          const highest = [...order].sort((a, b) => STORED.indexOf(b) - STORED.indexOf(a))[0];
          const got = resolveSetting(buildSettingsStack({ registry: reg, levels }), 'k.a');
          expect(got?.layer).toBe(highest);
          expect(got?.value).toBe(nums[STORED.indexOf(highest as Stored)]);
        },
      ),
      RUNS,
    );
  });

  it('safe mode always names built-in, whatever is stored', () => {
    fc.assert(
      fc.property(valuesArb, (vals) => {
        const reg = createSettingsRegistry();
        reg.registerSettings('k', {
          'k.a': {
            type: 'number',
            default: 7,
            tier: 'basic',
            description: 'd',
            section: 'S',
            levels: [...ORDER],
          },
        });
        const levels: Partial<Record<Stored, Record<string, number>>> = {};
        for (const level of STORED) {
          const v = vals[level];
          if (v !== null) levels[level] = { 'k.a': v };
        }
        const got = resolveSetting(
          buildSettingsStack({ registry: reg, levels, safe: true }),
          'k.a',
        );
        expect(got).toEqual({ key: 'k.a', value: 7, layer: 'built-in' });
      }),
      RUNS,
    );
  });
});
