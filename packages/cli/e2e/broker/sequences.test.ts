/**
 * The broker suite's sequences, ops and pure checks (plan v0.2 C21; spec C21-04, C21-05, §4).
 */
import { isUlid } from '@trip/core';
import { describe, expect, it } from 'vitest';
import {
  BITES,
  FAULTS,
  RANDOM_SEQUENCES,
  SEED,
  SEQUENCE_COUNT,
  cutBite,
  latencyBite,
  JITTER_MS,
  LATENCY_IDLE_MS,
  LATENCY_MS,
  OVERFLOW_EXTRA,
  PULL_LATENCY_FLOOR_MS,
  PULL_LATENCY_RTTS,
  QUEUE_LIMIT,
  opSource,
  overflowBite,
  phoneFileComplete,
  publishedInGit,
  pullOk,
  randomSequences,
  relayComplete,
  relayedNoRepeat,
  relayedSubset,
  restartBite,
  sequences,
  PHONE_DEVICE,
} from './suite.js';

describe('sequences()', () => {
  it('records the seed 37 and 8 random sequences, 28 sequences in all', () => {
    expect(SEED).toBe(37);
    expect(RANDOM_SEQUENCES).toBe(8);
    expect(SEQUENCE_COUNT).toBe(28);
    expect(sequences()).toHaveLength(28);
  });

  it('singles cover each fault exactly once', () => {
    const singles = sequences().filter((s) => s.name.startsWith('single:'));
    expect(singles).toHaveLength(4);
    expect(singles.map((s) => s.steps)).toEqual([['restart'], ['overflow'], ['cut'], ['latency']]);
    expect(singles.map((s) => s.name)).toEqual(FAULTS.map((f) => `single:${f}`));
  });

  it('pairs are exactly the 16 ordered pairs, repeats included', () => {
    const pairs = sequences().filter((s) => s.name.startsWith('pair:'));
    expect(pairs).toHaveLength(16);
    const keys = pairs.map((s) => s.steps.join(','));
    expect(new Set(keys).size).toBe(16);
    for (const a of FAULTS) {
      for (const b of FAULTS) {
        expect(pairs).toContainEqual({ name: `pair:${a},${b}`, steps: [a, b] });
      }
    }
  });

  it('random sequences for SEED are the same on two calls', () => {
    expect(randomSequences(SEED)).toEqual(randomSequences(SEED));
    expect(sequences().filter((s) => s.name.startsWith('random:'))).toEqual(randomSequences(SEED));
  });

  it('random sequences for SEED + 1 differ from SEED', () => {
    expect(randomSequences(SEED + 1)).not.toEqual(randomSequences(SEED));
  });

  it('random sequences are 3 to 5 known faults long, named random:<i>', () => {
    const random = randomSequences(SEED);
    expect(random).toHaveLength(8);
    random.forEach((s, i) => {
      expect(s.name).toBe(`random:${String(i)}`);
      expect(s.steps.length).toBeGreaterThanOrEqual(3);
      expect(s.steps.length).toBeLessThanOrEqual(5);
      for (const f of s.steps) expect(FAULTS).toContain(f);
    });
  });

  it('sequence names are unique', () => {
    const names = sequences().map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('opSource', () => {
  it('gives deterministic, increasing ULIDs per sequence, each ticking its own task', () => {
    const a = opSource(3)(6);
    const again = opSource(3)(6);
    expect(a.map((o) => o.id)).toEqual(again.map((o) => o.id));
    for (const op of a) {
      expect(isUlid(op.id)).toBe(true);
      expect(op).toMatchObject({
        dev: PHONE_DEVICE,
        actor: '~demo',
        field: 'done',
        op: 'set',
        value: true,
      });
      expect(op.target.collection).toBe('state/ticks');
      expect(op.hlc.startsWith('2026-10-')).toBe(true);
    }
    const ids = a.map((o) => o.id);
    expect([...ids].sort()).toEqual(ids);
    const tasks = a.map((o) => JSON.stringify(o.target.key));
    expect(new Set(tasks).size).toBe(6);
  });

  it('continues without repeating across calls and differs between sequences', () => {
    const next = opSource(1);
    const ids = [...next(3), ...next(3)].map((o) => o.id);
    expect(new Set(ids).size).toBe(6);
    expect(opSource(2)(3).map((o) => o.id)).not.toEqual(opSource(1)(3).map((o) => o.id));
  });
});

describe('invariant id checks', () => {
  it('published-in-git passes with one assertion per published id, fails on a missing one', () => {
    expect(publishedInGit(['a', 'b'], ['b', 'a', 'a'])).toMatchObject({
      result: 'pass',
      assertions: 2,
    });
    expect(publishedInGit(['a', 'b'], ['a']).result).toBe('fail');
  });

  it('relayed-subset fails on a relayed id never published, one assertion per relayed line', () => {
    expect(relayedSubset(['a', 'b'], ['a', 'b'])).toMatchObject({ result: 'pass', assertions: 2 });
    expect(relayedSubset(['a'], ['a', 'x']).result).toBe('fail');
  });

  it('relayed-no-repeat fails on an id relayed twice', () => {
    expect(relayedNoRepeat(['a', 'b', 'c'])).toMatchObject({ result: 'pass', assertions: 3 });
    expect(relayedNoRepeat(['a', 'b', 'a']).result).toBe('fail');
  });

  it('phone-file-complete fails when the phone file lacks a published id', () => {
    expect(phoneFileComplete(['a', 'b'], ['a', 'b'])).toMatchObject({
      result: 'pass',
      assertions: 2,
    });
    expect(phoneFileComplete(['a', 'b'], ['a']).result).toBe('fail');
  });

  it('relay-complete passes when everything was relayed, nothing un-acked, and unflushed ops are not in git yet', () => {
    const ok = relayComplete({
      published: ['a', 'b'],
      relayed: ['a', 'b'],
      unacked: [],
      phoneFile: [],
      unflushed: ['a', 'b'],
    });
    expect(ok.result).toBe('pass');
    expect(ok.assertions).toBe(5);
  });

  it('relay-complete fails on an un-acked op, an unrelayed op, or an unflushed op already in the phone file', () => {
    const base = {
      published: ['a', 'b'],
      relayed: ['a', 'b'],
      unacked: [] as string[],
      phoneFile: [] as string[],
      unflushed: ['b'],
    };
    expect(relayComplete({ ...base, unacked: ['b'] }).result).toBe('fail');
    expect(relayComplete({ ...base, relayed: ['a'] }).result).toBe('fail');
    expect(relayComplete({ ...base, phoneFile: ['a', 'b'] }).result).toBe('fail');
  });

  it('relay-complete fails when no op was left for the relay to carry (a vacuous checkpoint A)', () => {
    expect(
      relayComplete({
        published: ['a'],
        relayed: ['a'],
        unacked: [],
        phoneFile: ['a'],
        unflushed: [],
      }).result,
    ).toBe('fail');
  });

  it('every id check fails when it compared nothing', () => {
    expect(publishedInGit([], ['a'])).toMatchObject({ result: 'fail', assertions: 0 });
    expect(relayedSubset(['a'], [])).toMatchObject({ result: 'fail', assertions: 0 });
    expect(relayedNoRepeat([])).toMatchObject({ result: 'fail', assertions: 0 });
    expect(phoneFileComplete([], [])).toMatchObject({ result: 'fail', assertions: 0 });
    expect(
      relayComplete({ published: [], relayed: [], unacked: [], phoneFile: [], unflushed: [] })
        .result,
    ).toBe('fail');
    expect(pullOk([]).result).toBe('fail');
  });

  it('pull-ok counts one assertion per pull and fails on a non-zero exit or ok: false', () => {
    const good = { code: 0, json: { ok: true }, stdout: '', stderr: '' };
    expect(pullOk([good, good])).toMatchObject({ result: 'pass', assertions: 2 });
    expect(pullOk([good, { ...good, code: 1 }]).result).toBe('fail');
    expect(pullOk([{ ...good, json: { ok: false } }]).result).toBe('fail');
  });
});

describe('fault bites', () => {
  it('restart-queue-survived needs a new broker pid and every step id back', () => {
    const base = {
      pidBefore: 10,
      pidAfter: 11,
      stepIds: ['a', 'b', 'c'],
      written: ['a', 'b'],
      duplicates: ['c'],
    };
    expect(restartBite(base)).toMatchObject({ name: BITES.restart, result: 'pass', assertions: 1 });
    expect(restartBite({ ...base, pidAfter: 10 }).result).toBe('fail');
    expect(restartBite({ ...base, duplicates: [] }).result).toBe('fail');
  });

  it('overflow-dropped needs some dropped, and the dropped ones the newest', () => {
    const stepIds = ['a', 'b', 'c', 'd', 'e'];
    const loose = { stepIds, queueEmpty: false, queueLimit: 3 };
    expect(overflowBite({ ...loose, delivered: ['a', 'b', 'c'] })).toMatchObject({
      name: BITES.overflow,
      result: 'pass',
      assertions: 1,
    });
    expect(overflowBite({ ...loose, delivered: stepIds }).result).toBe('fail');
    expect(overflowBite({ ...loose, delivered: ['a', 'b', 'e'] }).result).toBe('fail');
  });

  it('overflow-dropped on an empty queue needs exactly published - queueLimit dropped (C21-VAC-2)', () => {
    const stepIds = ['a', 'b', 'c', 'd', 'e'];
    const exact = { stepIds, queueEmpty: true, queueLimit: 3 };
    expect(overflowBite({ ...exact, delivered: ['a', 'b', 'c'] }).result).toBe('pass');
    // A pull that went idle early: a newest suffix, but too long. The loose bite passed it.
    expect(overflowBite({ ...exact, queueEmpty: false, delivered: ['a', 'b'] }).result).toBe(
      'pass',
    );
    expect(overflowBite({ ...exact, delivered: ['a', 'b'] }).result).toBe('fail');
    expect(overflowBite({ ...exact, delivered: ['a', 'b', 'c', 'd'] }).result).toBe('fail');
    expect(overflowBite({ ...exact, delivered: ['a', 'b', 'e'] }).result).toBe('fail');
  });

  it('overflow-dropped defaults queueLimit to QUEUE_LIMIT', () => {
    const stepIds = Array.from(
      { length: QUEUE_LIMIT + OVERFLOW_EXTRA },
      (_, i) => `id-${String(i)}`,
    );
    const delivered = stepIds.slice(0, QUEUE_LIMIT);
    expect(overflowBite({ stepIds, delivered, queueEmpty: true }).result).toBe('pass');
    expect(overflowBite({ stepIds, delivered: delivered.slice(1), queueEmpty: true }).result).toBe(
      'fail',
    );
  });

  const cut = {
    cutId: 'x',
    disconnected: true,
    pendingAtDisconnect: true,
    firstWritten: ['x'],
    resent: true,
    duplicates: ['x'],
  };

  it('cut-duplicate-seen needs the link down and the cut id among the duplicates', () => {
    expect(cutBite(cut)).toMatchObject({ name: BITES.cut, result: 'pass', assertions: 1 });
    expect(cutBite({ ...cut, duplicates: [] }).result).toBe('fail');
    expect(cutBite({ ...cut, disconnected: false }).result).toBe('fail');
    expect(cutBite({ ...cut, resent: false }).result).toBe('fail');
  });

  it('cut-duplicate-seen needs the first send at the CLI before any re-send, its PUBACK lost (C21-VAC-1)', () => {
    // The old bite passed both: the link down and the id a duplicate (Live's re-publish alone).
    expect(cutBite({ ...cut, firstWritten: [] }).result).toBe('fail');
    expect(cutBite({ ...cut, firstWritten: ['y'] }).result).toBe('fail');
    expect(cutBite({ ...cut, pendingAtDisconnect: false }).result).toBe('fail');
  });

  it('latency-observed needs the slowest publish at or past LATENCY_MS', () => {
    const pullMs = PULL_LATENCY_FLOOR_MS;
    expect(latencyBite({ timings: [5, LATENCY_MS, 9, 9, 9], expected: 5, pullMs })).toMatchObject({
      name: BITES.latency,
      result: 'pass',
      assertions: 1,
    });
    expect(latencyBite({ timings: [5, LATENCY_MS - 1, 9, 9, 9], expected: 5, pullMs }).result).toBe(
      'fail',
    );
    expect(latencyBite({ timings: [], expected: 5, pullMs }).result).toBe('fail');
  });

  it("latency-observed needs the pull past its idle wait plus the CLI link's round trips (C21-VAC-4)", () => {
    expect(PULL_LATENCY_FLOOR_MS).toBe(
      LATENCY_IDLE_MS + PULL_LATENCY_RTTS * 2 * (LATENCY_MS - JITTER_MS),
    );
    expect(PULL_LATENCY_FLOOR_MS).toBeGreaterThan(LATENCY_IDLE_MS);
    // The old bite timed only the phone: a pull at its bare idle wait passed it.
    const timings = [5, LATENCY_MS, 9, 9, 9];
    expect(latencyBite({ timings, expected: 5, pullMs: LATENCY_IDLE_MS + 50 }).result).toBe('fail');
    expect(latencyBite({ timings, expected: 5, pullMs: PULL_LATENCY_FLOOR_MS - 1 }).result).toBe(
      'fail',
    );
  });
});
