/**
 * Capture's serialisation (C26-COR-03): two captures into one trip in quick succession both land,
 * because the second reads the data only after the first's op is enqueued.
 */
import { describe, expect, it } from 'vitest';
import { serialCapture } from './capture.js';

type Lists = Record<string, string[]>;

/** A fake store: `read` sees an enqueued op only once `enqueue` resolves (after a tick). */
function store() {
  const lists: Lists = {};
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  return {
    lists,
    read: async (): Promise<Lists> => {
      await tick();
      return structuredClone(lists);
    },
    plan: (d: Lists, trip: string, activity: string) => {
      const cur = d[trip] ?? [];
      return cur.includes(activity) ? undefined : { trip, value: [...cur, activity] };
    },
    enqueue: async (intent: unknown): Promise<void> => {
      await tick();
      const { trip, value } = intent as { trip: string; value: string[] };
      lists[trip] = value; // a set: last writer wins
    },
  };
}

describe('serialCapture', () => {
  it('two captures into one trip, not awaited in between, both land', async () => {
    const s = store();
    const capture = serialCapture(s);
    await Promise.all([capture('t', 'a'), capture('t', 'b')]);
    expect(s.lists['t']).toEqual(['a', 'b']);
  });

  it('a failed capture does not stop the next', async () => {
    const s = store();
    let fail = true;
    const capture = serialCapture({
      ...s,
      enqueue: async (i: unknown) => {
        if (fail) {
          fail = false;
          throw new Error('outbox down');
        }
        await s.enqueue(i);
      },
    });
    const first = capture('t', 'a');
    const second = capture('t', 'b');
    await expect(first).rejects.toThrow('outbox down');
    await second;
    expect(s.lists['t']).toEqual(['b']);
  });

  it('nothing is enqueued when the plan has none (already listed)', async () => {
    const s = store();
    s.lists['t'] = ['a'];
    await serialCapture(s)('t', 'a');
    expect(s.lists['t']).toEqual(['a']);
  });
});
