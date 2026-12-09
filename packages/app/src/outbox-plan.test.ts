/**
 * The outbox's pure planning (plan v0.1 C11; residue C11-06; DESIGN §13.1, §11.1; design:D86,
 * design:D103, design:D104, design:D124; contract `.ai/reports/c11-contract.md` "outbox-plan.ts").
 *
 *   stampOp(intent, {device, actor, lastUlid, lastHlc, nowMs}) -> {op, lastUlid, lastHlc}
 *   opFilePath({user, device, nowMs, part}) -> '<user>/ops/<device>/<yyyy-mm>[.<n>].jsonl'
 *   needsRollover(currentBytes, appendBytes) -> sum > 512 KiB
 *   toLines(ops) -> one JSON.stringify(op) + '\n' per op, in id order
 *   retire(records, bundleView, device) -> the records that stay (core isRetired drops the rest)
 *
 * The property "the outbox never retires an op git lacks" (BUILD §5.6) is checked here against
 * the shell's own `retire`, over op files whose `folded_through` core computes.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  compareHlc,
  foldFiles,
  foldedThrough,
  isUlid,
  nextUlid,
  parseHlc,
  ulidTime,
} from '@trip/core';
import type { Op } from '@trip/core';
import {
  fieldHlc,
  needsRollover,
  opFilePath,
  retire,
  stampOp,
  swapAllowed,
  toLines,
} from './outbox-plan.js';

const USER = '~demo';
const DEV = '01JC000000000000000000DA01';
const OTHER_DEV = '01JC000000000000000000DB01';
const T0 = Date.parse('2026-12-09T10:20:30.000Z');
const LIMIT = 512 * 1024;

const INTENT = {
  target: {
    collection: 'state/ticks',
    key: { trip: '2026-11-harbor-visit', item: { type: 'task', id: 'task-a' } },
  },
  field: 'done',
  op: 'set',
  value: true,
};

interface Stamped {
  op: Op;
  lastUlid: string;
  lastHlc: string;
}

const stamp = (
  intent: Record<string, unknown>,
  lastUlid: string | null,
  lastHlc: string | null,
  nowMs: number,
): Stamped => stampOp(intent, { device: DEV, actor: USER, lastUlid, lastHlc, nowMs });

interface OutboxRecord {
  op: Op;
  delivered: boolean;
}

describe('stampOp: the op it stamps (C11-06; DESIGN §13.1)', () => {
  it('stamps v 1, a ULID id, dev, actor and an HLC of this device, and keeps the intent', () => {
    const { op } = stamp(INTENT, null, null, T0);
    const { v, id: opId, dev, actor, hlc, target, field, value } = op;
    expect(v).toBe(1);
    expect(isUlid(opId)).toBe(true);
    expect(dev).toBe(DEV);
    expect(actor).toBe(USER);
    expect(parseHlc(hlc)).toEqual({ ms: T0, counter: 0, dev: DEV });
    expect(target).toEqual(INTENT.target);
    expect(field).toBe('done');
    expect(op.op).toBe('set');
    expect(value).toBe(true);
  });

  it("a fresh id carries the wall clock's time", () => {
    expect(ulidTime(stamp(INTENT, null, null, T0).op.id)).toBe(T0);
  });

  it('keeps a base when the intent has one, and has none when it does not', () => {
    expect(stamp({ ...INTENT, base: false }, null, null, T0).op.base).toBe(false);
    expect(Object.hasOwn(stamp(INTENT, null, null, T0).op, 'base')).toBe(false);
  });

  it('returns the new counters: lastUlid is the op id, lastHlc the op hlc', () => {
    const s = stamp(INTENT, null, null, T0);
    expect(s.lastUlid).toBe(s.op.id);
    expect(s.lastHlc).toBe(s.op.hlc);
  });

  it('does not change the intent it is given', () => {
    const intent = structuredClone(INTENT);
    stamp(intent, null, null, T0);
    expect(intent).toEqual(INTENT);
  });
});

describe('stampOp: ids and HLCs only go forward (C11-06; DESIGN §13.1)', () => {
  it('successive calls give increasing ids and HLCs even as the clock goes back', () => {
    const clocks = [T0, T0 - 60_000, T0 - 120_000, T0 - 120_000, T0 + 1];
    let lastUlid: string | null = null;
    let lastHlc: string | null = null;
    const ops: Op[] = [];
    for (const nowMs of clocks) {
      const s = stamp(INTENT, lastUlid, lastHlc, nowMs);
      ops.push(s.op);
      lastUlid = s.lastUlid;
      lastHlc = s.lastHlc;
    }
    expect(ops).toHaveLength(clocks.length);
    for (let i = 1; i < ops.length; i++) {
      const a = ops[i - 1];
      const b = ops[i];
      if (a === undefined || b === undefined) throw new Error('five ops were stamped');
      expect(b.id > a.id, `${b.id} after ${a.id}`).toBe(true);
      expect(compareHlc(b.hlc, a.hlc)).toBeGreaterThan(0);
    }
  });

  it('an id after a persisted lastUlid from the future is still greater', () => {
    const future = stamp(INTENT, null, null, T0 + 86_400_000);
    const next = stamp(INTENT, future.lastUlid, future.lastHlc, T0);
    expect(next.op.id > future.op.id).toBe(true);
    expect(compareHlc(next.op.hlc, future.op.hlc)).toBeGreaterThan(0);
  });

  it('property: over any run of clock steps, forward or back, ids and HLCs strictly increase', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -600_000, max: 600_000 }), { minLength: 1, maxLength: 40 }),
        (steps) => {
          let now = T0;
          let lastUlid: string | null = null;
          let lastHlc: string | null = null;
          for (const dt of steps) {
            now += dt;
            const s = stamp(INTENT, lastUlid, lastHlc, now);
            if (lastUlid !== null) expect(s.op.id > lastUlid).toBe(true);
            if (lastHlc !== null) expect(compareHlc(s.op.hlc, lastHlc)).toBeGreaterThan(0);
            lastUlid = s.lastUlid;
            lastHlc = s.lastHlc;
          }
        },
      ),
      { seed: 20261209, numRuns: 200 },
    );
  });
});

describe('swapAllowed: the bundle swap is a compare-and-swap on the ETag (C11-04)', () => {
  it('swaps while the stored ETag is the one the fetch was sent with', () => {
    expect(swapAllowed({ etag: '"a"' }, '"a"')).toBe(true);
  });
  it('a first bundle: nothing stored, and the fetch sent no ETag', () => {
    expect(swapAllowed(undefined, null)).toBe(true);
    expect(swapAllowed({ etag: null }, null)).toBe(true);
  });
  it('another tab swapped first: the stored ETag moved on, so no swap', () => {
    expect(swapAllowed({ etag: '"b"' }, '"a"')).toBe(false);
    expect(swapAllowed({ etag: '"b"' }, null)).toBe(false);
    expect(swapAllowed(undefined, '"a"')).toBe(false);
  });
});

describe("stampOp: past the field's last edit, on a slow clock (DESIGN §13.1)", () => {
  /** Another device's edit to INTENT's field, stamped 5 minutes ahead of this device's clock. */
  const REMOTE_MS = T0 + 5 * 60_000;
  const REMOTE: Op = {
    ...(INTENT as unknown as Op),
    v: 1,
    id: nextUlid(null, REMOTE_MS),
    dev: OTHER_DEV,
    actor: USER,
    hlc: `${new Date(REMOTE_MS).toISOString()}/0000/${OTHER_DEV}`,
    value: false,
  };
  const remoteFile = `ops/${OTHER_DEV}/2026-12.jsonl`;
  const ownFile = `ops/${DEV}/2026-12.jsonl`;

  /** The fold of the op files, keyed by data-dir path (as the shell's combined view is). */
  function folded(files: Record<string, string>): Record<string, unknown> {
    const out = foldFiles({ user: USER, nowMs: REMOTE_MS, files });
    const view: Record<string, unknown> = {};
    for (const [path, doc] of Object.entries(out.files)) view[`${USER}/${path}`] = doc;
    return view;
  }
  /** `done` of INTENT's task in the folded ticks. */
  function doneOf(view: Record<string, unknown>): unknown {
    type O = Record<string, unknown>;
    const ticks = view[`${USER}/state/ticks.json`] as O | undefined;
    const trip = ticks?.[INTENT.target.key.trip] as O | undefined;
    const item = (trip?.['task'] as O | undefined)?.[INTENT.target.key.item.id] as O | undefined;
    return ((item?.['_'] as O | undefined)?.['_'] as O | undefined)?.['done'];
  }

  it("fieldHlc reads the field's entry from the combined view's clock", () => {
    const view = folded({ [remoteFile]: `${JSON.stringify(REMOTE)}\n` });
    expect(doneOf(view)).toBe(false);
    expect(fieldHlc(INTENT, view, USER)).toBe(REMOTE.hlc);
  });

  it('fieldHlc is null for a field with no entry, and for a view with no clock', () => {
    const view = folded({ [remoteFile]: `${JSON.stringify(REMOTE)}\n` });
    const other = {
      ...INTENT,
      target: { ...INTENT.target, key: { ...INTENT.target.key, item: { type: 'task', id: 'b' } } },
    };
    expect(fieldHlc(other, view, USER)).toBeNull();
    expect(fieldHlc(INTENT, {}, USER)).toBeNull();
  });

  it('a remote HLC ahead of the wall clock: the new op is stamped later than it', () => {
    const s = stampOp(INTENT, {
      device: DEV,
      actor: USER,
      lastUlid: null,
      lastHlc: null,
      nowMs: T0,
      seenHlc: REMOTE.hlc,
    });
    expect(compareHlc(s.op.hlc, REMOTE.hlc)).toBeGreaterThan(0);
    expect(s.lastHlc).toBe(s.op.hlc);
  });

  it("the new edit wins the fold over the other device's older one", () => {
    const view = folded({ [remoteFile]: `${JSON.stringify(REMOTE)}\n` });
    const s = stampOp(INTENT, {
      device: DEV,
      actor: USER,
      lastUlid: null,
      lastHlc: null,
      nowMs: T0,
      seenHlc: fieldHlc(INTENT, view, USER),
    });
    const both = folded({
      [remoteFile]: `${JSON.stringify(REMOTE)}\n`,
      [ownFile]: `${JSON.stringify(s.op)}\n`,
    });
    expect(doneOf(both)).toBe(true);
  });
});

describe('opFilePath (C11-06; DESIGN §13.1)', () => {
  it("part 0 is the month's file: <user>/ops/<device>/<yyyy-mm>.jsonl", () => {
    expect(opFilePath({ user: USER, device: DEV, nowMs: T0, part: 0 })).toBe(
      `~demo/ops/${DEV}/2026-12.jsonl`,
    );
  });

  it('part n >= 1 is <yyyy-mm>.<n>.jsonl', () => {
    expect(opFilePath({ user: USER, device: DEV, nowMs: T0, part: 1 })).toBe(
      `~demo/ops/${DEV}/2026-12.1.jsonl`,
    );
    expect(opFilePath({ user: USER, device: DEV, nowMs: T0, part: 2 })).toBe(
      `~demo/ops/${DEV}/2026-12.2.jsonl`,
    );
  });

  it('the month is the UTC month of nowMs', () => {
    // 23:30 on 30 November in UTC-5 is already December in UTC.
    const lateNovemberWest = Date.parse('2026-11-30T23:30:00-05:00');
    expect(opFilePath({ user: USER, device: DEV, nowMs: lateNovemberWest, part: 0 })).toBe(
      `~demo/ops/${DEV}/2026-12.jsonl`,
    );
    const lastMs = Date.parse('2026-12-31T23:59:59.999Z');
    expect(opFilePath({ user: USER, device: DEV, nowMs: lastMs, part: 0 })).toBe(
      `~demo/ops/${DEV}/2026-12.jsonl`,
    );
    const firstMs = Date.parse('2027-01-01T00:00:00.000Z');
    expect(opFilePath({ user: USER, device: DEV, nowMs: firstMs, part: 0 })).toBe(
      `~demo/ops/${DEV}/2027-01.jsonl`,
    );
  });

  it('a single-digit month is zero-padded', () => {
    const march = Date.parse('2027-03-15T12:00:00.000Z');
    expect(opFilePath({ user: USER, device: DEV, nowMs: march, part: 0 })).toBe(
      `~demo/ops/${DEV}/2027-03.jsonl`,
    );
  });
});

describe('needsRollover: the 512 KiB boundary (C11-06)', () => {
  it('a sum exactly at 512 KiB stays in the file', () => {
    expect(needsRollover(LIMIT - 100, 100)).toBe(false);
    expect(needsRollover(LIMIT, 0)).toBe(false);
    expect(needsRollover(0, LIMIT)).toBe(false);
  });

  it('one byte past 512 KiB rolls over', () => {
    expect(needsRollover(LIMIT - 100, 101)).toBe(true);
    expect(needsRollover(LIMIT, 1)).toBe(true);
    expect(needsRollover(0, LIMIT + 1)).toBe(true);
  });

  it('a small append to a small file stays', () => {
    expect(needsRollover(1000, 1000)).toBe(false);
  });
});

describe('toLines (C11-06; design:D103)', () => {
  it('one JSON line with a newline per op, in id order whatever order it is given', () => {
    const a = stamp(INTENT, null, null, T0);
    const b = stamp({ ...INTENT, value: false }, a.lastUlid, a.lastHlc, T0 + 1);
    const c = stamp(INTENT, b.lastUlid, b.lastHlc, T0 + 2);
    expect(toLines([c.op, a.op, b.op])).toEqual([
      `${JSON.stringify(a.op)}\n`,
      `${JSON.stringify(b.op)}\n`,
      `${JSON.stringify(c.op)}\n`,
    ]);
  });

  it('keeps members it does not know, verbatim', () => {
    const op = { ...stamp(INTENT, null, null, T0).op, extra: { kept: [1, 2] } };
    expect(toLines([op])).toEqual([`${JSON.stringify(op)}\n`]);
  });

  it('no ops, no lines', () => {
    expect(toLines([])).toEqual([]);
  });
});

// ---------- retirement ----------

/** Op ids: 26 symbols, increasing with `n`. */
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

function record(n: number, delivered: boolean): OutboxRecord {
  return {
    op: {
      v: 1,
      id: id(n),
      dev: DEV,
      actor: USER,
      hlc: `2026-12-09T10:00:${String(n).padStart(2, '0')}.000Z/0000/${DEV}`,
      ...INTENT,
    },
    delivered,
  };
}

const kept = (records: OutboxRecord[], view: unknown): string[] =>
  retire<OutboxRecord>(records, view, DEV).map((r) => r.op.id);

describe('retire: the rule (C11-06; C7-09; design:D124)', () => {
  it('drops a delivered op at or below folded_through[self] that is not quarantined', () => {
    const view = { foldedThrough: { [DEV]: id(2) }, quarantine: [] };
    expect(kept([record(1, true), record(2, true)], view)).toEqual([]);
  });

  it('keeps an undelivered op, even at or below folded_through[self]', () => {
    const view = { foldedThrough: { [DEV]: id(5) }, quarantine: [] };
    expect(kept([record(1, false), record(5, false)], view)).toEqual([id(1), id(5)]);
  });

  it('keeps a delivered op above folded_through[self]', () => {
    const view = { foldedThrough: { [DEV]: id(2) }, quarantine: [] };
    expect(kept([record(2, true), record(3, true)], view)).toEqual([id(3)]);
  });

  it('keeps a delivered op the bundle holds in quarantine', () => {
    const view = { foldedThrough: { [DEV]: id(5) }, quarantine: [id(4)] };
    expect(kept([record(3, true), record(4, true)], view)).toEqual([id(4)]);
  });

  it("keeps every op when only another device's folded_through is set", () => {
    const view = { foldedThrough: { [OTHER_DEV]: id(9) }, quarantine: [] };
    expect(kept([record(1, true), record(2, true)], view)).toEqual([id(1), id(2)]);
  });

  it('keeps every op when the bundle has no folded_through at all', () => {
    const view = { foldedThrough: {}, quarantine: [] };
    expect(kept([record(1, true)], view)).toEqual([id(1)]);
  });

  it('a mixed outbox: only the delivered, folded ones not quarantined go', () => {
    const view = { foldedThrough: { [DEV]: id(4) }, quarantine: [id(2)] };
    const records = [
      record(1, true),
      record(2, true),
      record(3, false),
      record(4, true),
      record(5, true),
    ];
    expect(kept(records, view)).toEqual([id(2), id(3), id(5)]);
  });
});

describe('retire: the outbox never retires an op git lacks (BUILD §5.6; DESIGN §13.1)', () => {
  type Fate = 'pending' | 'delivered' | 'lost';
  const FATE: fc.Arbitrary<Fate> = fc.constantFrom('pending', 'delivered', 'lost');
  const OP_FILE = `ops/${DEV}/2026-12.jsonl`;

  it('property: every op retire drops is delivered, on a folded line of its own op file, and not quarantined', () => {
    let retiredTotal = 0;
    let keptUndeliveredBelow = 0;
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ dt: fc.integer({ min: -5000, max: 5000 }), fate: FATE, held: fc.boolean() }),
          { minLength: 1, maxLength: 30 },
        ),
        fc.nat(),
        (steps, foldPick) => {
          // Stamp the ops through the shell's own stampOp, the clock stepping either way.
          let now = T0;
          let lastUlid: string | null = null;
          let lastHlc: string | null = null;
          const records: OutboxRecord[] = [];
          const fates = new Map<string, Fate>();
          const held: string[] = [];
          for (const step of steps) {
            now += step.dt;
            const s = stamp(INTENT, lastUlid, lastHlc, now);
            lastUlid = s.lastUlid;
            lastHlc = s.lastHlc;
            records.push({ op: s.op, delivered: step.fate === 'delivered' });
            fates.set(s.op.id, step.fate);
            if (step.held) held.push(s.op.id);
          }
          // Git's copy of the op file: every op a PUT reached (delivered, or the response lost),
          // in id order as flushes append them. CI folded a prefix of its lines.
          const inGit = records.filter((r) => fates.get(r.op.id) !== 'pending');
          const text = toLines(inGit.map((r) => r.op)).join('');
          const foldedCount = inGit.length === 0 ? 0 : foldPick % (inGit.length + 1);
          const folded = new Set(inGit.slice(0, foldedCount).map((r) => r.op.id));
          const view = {
            foldedThrough: foldedThrough(
              { [OP_FILE]: text },
              { $schema: 'urn:trip:schema:watermark', files: { [OP_FILE]: foldedCount } },
            ),
            quarantine: held,
          };

          const left = retire<OutboxRecord>(records, view, DEV);
          const stays = new Set(left.map((r) => r.op.id));
          const through = view.foldedThrough[DEV];
          for (const r of records) {
            if (stays.has(r.op.id)) {
              if (!r.delivered && through !== undefined && r.op.id <= through) {
                keptUndeliveredBelow++;
              }
              continue;
            }
            retiredTotal++;
            expect(r.delivered, `${r.op.id} retired undelivered`).toBe(true);
            expect(folded.has(r.op.id), `${r.op.id} retired but no fold read it`).toBe(true);
            expect(held, `${r.op.id} retired while quarantined`).not.toContain(r.op.id);
          }
          // And the converse: what the rule allows to go, goes.
          for (const r of records) {
            const allowed = r.delivered && folded.has(r.op.id) && !held.includes(r.op.id);
            expect(stays.has(r.op.id), r.op.id).toBe(!allowed);
          }
        },
      ),
      { seed: 20261209, numRuns: 300 },
    );
    // Not vacuous: ops retired, and undelivered ops under folded_through were kept.
    expect(retiredTotal).toBeGreaterThan(0);
    expect(keptUndeliveredBelow).toBeGreaterThan(0);
  });
});
