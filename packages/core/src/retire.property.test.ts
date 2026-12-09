/**
 * "The outbox never retires an op git lacks" (BUILD §5.6; DESIGN §13.1 "Outbox retirement",
 * design:D124; plan C7 "The outbox property is C7's"; residue C7-09).
 *
 * A model of one phone with an outbox, over random histories of four steps:
 * - make: an op stamped with nextUlid / hlcTick (the wall clock may step backwards);
 * - flush: the PUT succeeds (all pending lines appended to the phone's own op file, marked
 *   delivered), fails (nothing), or succeeds with the response lost (appended, not marked, so a
 *   later flush appends the same lines again);
 * - relay: the CLI appends a copy of some outbox op to its own relayed-* file, whether or not git
 *   has the op yet;
 * - fold: foldFiles over git as CI sees it. CI's view of the phone file may lag the latest PUT (it
 *   advances, never goes back), so a relayed copy can be ahead of what the fold saw of the phone.
 *
 * After each fold, every outbox op that isRetired says to drop must be on a line of the phone's own
 * op file in the tree that fold read, never only in the relayed file. Retired ops leave the outbox.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FoldFilesResult, QuarantineFile } from './index.js';
import { foldFiles, hlcTick, isRetired, nextUlid } from './index.js';

type Obj = Record<string, unknown>;

const RUNS = { seed: 20261209, numRuns: 200 };

const USER = '~demo';
const PHONE = '01J0000000000000000000000P';
const CLI = '01J0000000000000000000000C';
const TRIP = '2026-11-demo-trip';
const T0 = Date.UTC(2026, 10, 23, 8, 0, 0, 0);
const PHONE_FILE = `ops/${PHONE}/2026-11.jsonl`;
const RELAYED_FILE = `ops/${CLI}/relayed-2026-11.jsonl`;
const TASKS = ['demo-task-a', 'demo-task-b', 'demo-task-c'];

type Step =
  | { kind: 'make'; dt: number; task: number; value: boolean }
  | { kind: 'flush'; result: 'ok' | 'fail' | 'lost' }
  | { kind: 'relay'; pick: number }
  | { kind: 'fold'; advance: number };

const STEP: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('make' as const),
      dt: fc.integer({ min: -3000, max: 3000 }),
      task: fc.nat({ max: TASKS.length - 1 }),
      value: fc.boolean(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('flush' as const),
      result: fc.constantFrom('ok' as const, 'fail' as const, 'lost' as const),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('relay' as const), pick: fc.nat() }) },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant('fold' as const), advance: fc.nat({ max: 3 }) }),
  },
);

/** A deterministic random source in [0, 1) from a seed. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The op ids on a file's lines. */
const idsIn = (text: string): Set<string> =>
  new Set(
    text
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => String((JSON.parse(l) as Obj)['id'])),
  );

const quarantineIds = (r: FoldFilesResult): string[] =>
  Object.keys((r.files['state/quarantine.json'] as QuarantineFile).ops);

interface Entry {
  id: string;
  line: string;
  delivered: boolean;
}

/** One phone, its outbox, git as CI sees it, and the CLI's relayed file. */
class World {
  wall = T0;
  maxWall = T0;
  lastId: string | null = null;
  lastHlc: string | null = null;
  outbox: Entry[] = [];
  /** The phone's own op file after each append that reached git. */
  snapshots: string[] = [''];
  /** How far CI's view of the phone file has got (an index into snapshots). */
  seen = 0;
  relayed = '';
  /** Fold-owned state files, carried from fold to fold. */
  state: Record<string, string> = {};
  retired = 0;
  relayAhead = 0;

  constructor(private readonly random: () => number) {}

  make(dt: number, task: number, value: boolean): void {
    this.wall += dt;
    this.maxWall = Math.max(this.maxWall, this.wall);
    const id = nextUlid(this.lastId, this.wall, this.random);
    const stamp = hlcTick(this.lastHlc, this.wall, PHONE);
    this.lastId = id;
    this.lastHlc = stamp;
    const op = {
      v: 1,
      id,
      dev: PHONE,
      actor: USER,
      hlc: stamp,
      target: {
        collection: 'state/ticks',
        key: { trip: TRIP, item: { type: 'task', id: TASKS[task] ?? 'demo-task-a' } },
      },
      field: 'done',
      op: 'set',
      value,
    };
    this.outbox.push({ id, line: `${JSON.stringify(op)}\n`, delivered: false });
  }

  flush(result: 'ok' | 'fail' | 'lost'): void {
    const pending = this.outbox.filter((e) => !e.delivered);
    if (pending.length === 0 || result === 'fail') return;
    const phone = (this.snapshots.at(-1) ?? '') + pending.map((e) => e.line).join('');
    this.snapshots.push(phone);
    if (result === 'ok') for (const e of pending) e.delivered = true;
  }

  relay(pick: number): void {
    const e = this.outbox[pick % Math.max(1, this.outbox.length)];
    if (e !== undefined) this.relayed += e.line;
  }

  fold(advance: number): void {
    this.seen = Math.min(this.snapshots.length - 1, this.seen + advance);
    const phone = this.snapshots[this.seen] ?? '';
    const files = { ...this.state, [PHONE_FILE]: phone, [RELAYED_FILE]: this.relayed };
    const r = foldFiles({ user: USER, nowMs: this.maxWall, files });
    for (const [path, value] of Object.entries(r.files)) {
      this.state[path] = `${JSON.stringify(value)}\n`;
    }
    const inGit = idsIn(phone);
    const inRelay = idsIn(this.relayed);
    const bundle = { foldedThrough: r.foldedThrough, quarantine: quarantineIds(r) };
    if ([...inRelay].some((i) => !inGit.has(i))) this.relayAhead++;
    const keep: Entry[] = [];
    for (const e of this.outbox) {
      if (isRetired(e.id, e.delivered, PHONE, bundle)) {
        // The property: a retired op is on a line of the phone's own file that this fold read.
        expect(inGit.has(e.id), `retired ${e.id} is not in the phone's own op file`).toBe(true);
        this.retired++;
      } else {
        keep.push(e);
      }
    }
    this.outbox = keep;
  }

  apply(step: Step): void {
    if (step.kind === 'make') this.make(step.dt, step.task, step.value);
    else if (step.kind === 'flush') this.flush(step.result);
    else if (step.kind === 'relay') this.relay(step.pick);
    else this.fold(step.advance);
  }
}

describe('the outbox never retires an op git lacks (BUILD §5.6; DESIGN §13.1; design:D124; C7-09)', () => {
  it("property: over random make / flush / relay / fold histories, every retired op is in the phone's own op file", () => {
    const CASE = fc.tuple(fc.array(STEP, { minLength: 1, maxLength: 40 }), fc.integer());
    let retired = 0;
    let relayAhead = 0;
    fc.assert(
      fc.property(CASE, ([steps, seed]) => {
        const world = new World(seeded(seed));
        for (const step of steps) world.apply(step);
        // Progress, so the property can't pass by never retiring: once a PUT lands and the fold
        // sees all of git, every op left in the outbox retires.
        world.flush('ok');
        world.fold(world.snapshots.length);
        expect(world.outbox).toEqual([]);
        retired += world.retired;
        relayAhead += world.relayAhead;
      }),
      RUNS,
    );
    // Not vacuous: ops retire, and folds ran with relayed copies git didn't have yet.
    expect(retired).toBeGreaterThan(0);
    expect(relayAhead).toBeGreaterThan(0);
  });

  it('an op only in the relayed file is never retired, though foldFiles applied it', () => {
    const random = seeded(7);
    const older = nextUlid(null, T0, random);
    const newer = nextUlid(older, T0 + 1000, random);
    const op = (id: string, ms: number, task: string): Obj => ({
      v: 1,
      id,
      dev: PHONE,
      actor: USER,
      hlc: `${new Date(ms).toISOString()}/0000/${PHONE}`,
      target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: task } } },
      field: 'done',
      op: 'set',
      value: true,
    });
    const relayedOnly = foldFiles({
      user: USER,
      nowMs: T0 + 2000,
      files: { [RELAYED_FILE]: `${JSON.stringify(op(newer, T0 + 1000, 'demo-task-b'))}\n` },
    });
    const ticks = relayedOnly.files['state/ticks.json'] as Obj;
    expect((((ticks[TRIP] as Obj)['task'] as Obj)['demo-task-b'] as Obj)['_']).toEqual({
      _: { done: true },
    });
    expect(relayedOnly.foldedThrough[PHONE]).toBeUndefined();
    const bundle1 = { foldedThrough: relayedOnly.foldedThrough, quarantine: [] };
    expect(isRetired(newer, true, PHONE, bundle1)).toBe(false);

    // With an older op of its own in git, the relayed newer one still isn't retired.
    const both = foldFiles({
      user: USER,
      nowMs: T0 + 2000,
      files: {
        [PHONE_FILE]: `${JSON.stringify(op(older, T0, 'demo-task-a'))}\n`,
        [RELAYED_FILE]: `${JSON.stringify(op(newer, T0 + 1000, 'demo-task-b'))}\n`,
      },
    });
    expect(both.foldedThrough[PHONE]).toBe(older);
    const bundle2 = { foldedThrough: both.foldedThrough, quarantine: [] };
    expect(isRetired(older, true, PHONE, bundle2)).toBe(true);
    expect(isRetired(newer, true, PHONE, bundle2)).toBe(false);
  });
});
