/**
 * The fold comparison (`compare.ts`; plan v0.2 C21; spec C21-05 `fold-equals-published`,
 * `applied-once`). Folds are `trip apply-ops --json` objects; `state/watermark.json` is left out
 * (its keys are op file paths, which differ between git and the oracle by design).
 */
import { describe, expect, it } from 'vitest';
import { checkAppliedOnce, compareFolds } from './compare.js';
import { opSource } from './suite.js';
import type { ApplyOpsJson, Op, UserFold } from './types.js';

const TRIP = '2026-11-harbor-visit';

function ticksOf(ops: Op[]): Record<string, unknown> {
  const task: Record<string, unknown> = {};
  for (const op of ops) {
    const item = (op.target.key as { item: { id: string } }).item;
    task[item.id] = { _: { _: { done: op.value } } };
  }
  return { $schema: 'urn:trip:schema:ticks', [TRIP]: { task } };
}

function fold(
  ops: Op[],
  over: Partial<UserFold> = {},
  files: Record<string, unknown> = {},
): ApplyOpsJson {
  const user: UserFold = {
    changed: ['~demo/state/ticks.json'],
    files: {
      '~demo/state/clock.json': { $schema: 'urn:trip:schema:clock', n: ops.length },
      '~demo/state/quarantine.json': { $schema: 'urn:trip:schema:quarantine', entries: [] },
      '~demo/state/watermark.json': {
        $schema: 'urn:trip:schema:watermark',
        files: { 'ops/P/2026-10.jsonl': ops.length },
      },
      '~demo/state/ticks.json': ticksOf(ops),
      ...files,
    },
    diagnostics: {
      applied: ops.length,
      skipped: { count: 0, ops: [] },
      quarantined: { count: 0 },
      unterminated: [],
    },
    foldedThrough: {},
    machineDevices: [],
    ...over,
  };
  return { ok: true, users: { '~demo': user } };
}

const published = opSource(0)(4);

describe('compareFolds (fold-equals-published)', () => {
  it('equal folds pass even when their watermarks differ', () => {
    const main = fold(published);
    const oracle = fold(published);
    const mainFiles = main.users?.['~demo']?.files as Record<string, unknown>;
    mainFiles['~demo/state/watermark.json'] = {
      $schema: 'urn:trip:schema:watermark',
      files: { 'ops/P/2026-10.jsonl': 2, 'ops/C/relayed-2026-10.jsonl': 4 },
    };
    const r = compareFolds(main, oracle, published);
    expect(r.result).toBe('pass');
  });

  it('counts one assertion per file compared plus one per published tick', () => {
    const r = compareFolds(fold(published), fold(published), published);
    // clock, quarantine, ticks (watermark left out) + 4 ticks
    expect(r.assertions).toBe(3 + published.length);
  });

  it('a missing tick fails', () => {
    const r = compareFolds(fold(published.slice(0, 3)), fold(published), published);
    expect(r.result).toBe('fail');
  });

  it('a tick missing from both sides still fails (the published op must be present)', () => {
    const r = compareFolds(fold(published.slice(0, 3)), fold(published.slice(0, 3)), published);
    expect(r.result).toBe('fail');
  });

  it('an extra table fails', () => {
    const r = compareFolds(
      fold(published, {}, { '~demo/ratings/usage.json': { x: 1 } }),
      fold(published),
      published,
    );
    expect(r.result).toBe('fail');
  });

  it('a changed value fails', () => {
    const main = fold(published);
    const ticks = main.users?.['~demo']?.files['~demo/state/ticks.json'] as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const first = (published[0]?.target.key as { item: { id: string } }).item.id;
    (ticks[TRIP] as { task: Record<string, unknown> }).task[first] = { _: { _: { done: false } } };
    expect(compareFolds(main, fold(published), published).result).toBe('fail');
  });

  it('a failed apply-ops or a missing ~demo fold fails', () => {
    expect(compareFolds({ ok: false }, fold(published), published).result).toBe('fail');
    expect(compareFolds({ ok: true, users: {} }, fold(published), published).result).toBe('fail');
  });

  it('nothing published fails (no vacuous pass)', () => {
    expect(compareFolds(fold([]), fold([]), []).result).toBe('fail');
  });
});

describe('checkAppliedOnce (applied-once)', () => {
  it('passes when applied equals the unique published ids on both sides and nothing is quarantined', () => {
    const r = checkAppliedOnce(fold(published), fold(published), published.length);
    expect(r.result).toBe('pass');
    expect(r.assertions).toBeGreaterThan(0);
  });

  it('applied different from the unique ids fails (an op applied twice, or not at all)', () => {
    const twice = fold(published, {
      diagnostics: {
        applied: published.length + 1,
        skipped: { count: 0, ops: [] },
        quarantined: { count: 0 },
        unterminated: [],
      },
    });
    expect(checkAppliedOnce(twice, fold(published), published.length).result).toBe('fail');
    const short = fold(published, {
      diagnostics: {
        applied: published.length - 1,
        skipped: { count: 0, ops: [] },
        quarantined: { count: 0 },
        unterminated: [],
      },
    });
    expect(checkAppliedOnce(fold(published), short, published.length).result).toBe('fail');
  });

  it('a quarantined op fails', () => {
    const q = fold(published, {
      diagnostics: {
        applied: published.length,
        skipped: { count: 0, ops: [] },
        quarantined: { count: 1 },
        unterminated: [],
      },
    });
    expect(checkAppliedOnce(q, fold(published), published.length).result).toBe('fail');
  });

  it('zero unique ids fails (no vacuous pass)', () => {
    expect(checkAppliedOnce(fold([]), fold([]), 0).result).toBe('fail');
  });
});
