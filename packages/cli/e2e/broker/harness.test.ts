/**
 * The suite broker's `max_inflight_messages` stays below `max_queued_messages` (C21-12): equal, a
 * full offline queue over Mosquitto's websockets listener leaves its last message unsent on
 * reconnect, and the overflow bite would count it dropped.
 */
import { describe, expect, it } from 'vitest';
import { inflightLimit } from './harness.js';
import { QUEUE_LIMIT } from './suite.js';

describe('inflightLimit', () => {
  it("is below the suite's queue limit", () => {
    expect(inflightLimit(QUEUE_LIMIT)).toBeLessThan(QUEUE_LIMIT);
    expect(inflightLimit(QUEUE_LIMIT)).toBeGreaterThanOrEqual(1);
  });

  it('is below any queue limit above 1, and at least 1', () => {
    for (const q of [2, 3, 20, 1000]) expect(inflightLimit(q)).toBeLessThan(q);
    expect(inflightLimit(1)).toBe(1);
  });
});
