/**
 * The broker integration suite: the fault cases and the invariant (plan v0.2 C21; BUILD-v55 §4.5,
 * §5.6 integration row; DESIGN §11.4, §12.1, §12.3, §13.1; spec C21-03, C21-04, C21-05).
 *
 * Faults (toxiproxy, on the phone's and the CLI's links to Mosquitto's websockets listener): a
 * broker restart with autosave, overflow past `max_queued_messages`, a connection cut mid-publish,
 * added latency. Sequences: each fault alone, every ordered pair (16, repeats included), and
 * `RANDOM_SEQUENCES` seeded random sequences of 3 to 5 faults (mulberry32, seed `SEED + i`).
 *
 * Invariant, after each sequence (C21-03): the fold of git (the bare repo's `main`, which `trip
 * pull` brings the relay's share into, in `relayed-*`) equals the fold of the ops published, no op
 * lost from git, none applied twice. Checkpoint A comes before the phone flushes its last step's
 * ops to git, so the relay must have carried them; checkpoint B after, the durable-path claim.
 * Every check fails when it compared nothing, so a run can't pass vacuously.
 *
 * Harness (`harness.ts`, `phone.ts`), fold comparison (`compare.ts`) and tally (`tally.ts`) are
 * the implementer's, against `types.ts`.
 */
import { nextUlid } from '@trip/core';
import { checkAppliedOnce, compareFolds } from './compare.js';
import type {
  CheckResult,
  Fault,
  Harness,
  NamedCheck,
  Op,
  PullOutcome,
  Sequence,
  SequenceResult,
  StepKind,
  StepResult,
} from './types.js';

// ---------- the recorded constants (written into the result, C21-04, C21-05, C21-10) ----------

export const SEED = 37;
export const RANDOM_SEQUENCES = 8;
export const RANDOM_MIN_STEPS = 3;
export const RANDOM_MAX_STEPS = 5;
/** Ops the phone publishes per step. */
export const STEP_OPS = 5;
/** The suite broker's `max_queued_messages`. */
export const QUEUE_LIMIT = 20;
/** Ops past `QUEUE_LIMIT` in an overflow step. */
export const OVERFLOW_EXTRA = 5;
/** The suite broker's `autosave_interval`, seconds. */
export const AUTOSAVE_S = 1;
export const LATENCY_MS = 200;
export const JITTER_MS = 50;
/** `trip pull --idle-ms` in a latency step. */
export const LATENCY_IDLE_MS = 3000;
export const SETTLE_ROUNDS = 5;
/** How long a cut waits for the phone's transport to report the link down. */
export const CUT_WAIT_MS = 3000;
/** How long a cut op's publish may take to resolve after the toxic is removed. */
export const RESEND_WAIT_MS = 30_000;
/** How long a settle round waits for the CLI's `ack` to reach the phone. */
export const ACK_WAIT_MS = 3000;
/**
 * Round trips a latency step's pull must make over the CLI's toxic link at the least, each leg at
 * least `LATENCY_MS - JITTER_MS`: the drain's websocket upgrade, CONNECT and SUBSCRIBE before its
 * idle wait starts, and the ack's PUBLISH after it (its own upgrade and CONNECT not counted).
 */
export const PULL_LATENCY_RTTS = 4;
/** Draining pulls an overflow step tries before its publish, to start on an empty CLI queue. */
export const DRAIN_PULLS = 3;
/** How long one child process (a `trip` call, git) may run before it is killed and fails. */
export const CHILD_TIMEOUT_MS = 120_000;
export const BUDGET_MS = 30 * 60 * 1000;

export const FAULTS: readonly Fault[] = ['restart', 'overflow', 'cut', 'latency'];
/** 4 singles + 16 pairs + the random ones. */
export const SEQUENCE_COUNT = FAULTS.length + FAULTS.length ** 2 + RANDOM_SEQUENCES;

export const CONSTANTS: Record<string, number> = {
  SEED,
  RANDOM_SEQUENCES,
  RANDOM_MIN_STEPS,
  RANDOM_MAX_STEPS,
  STEP_OPS,
  QUEUE_LIMIT,
  OVERFLOW_EXTRA,
  AUTOSAVE_S,
  LATENCY_MS,
  JITTER_MS,
  LATENCY_IDLE_MS,
  SETTLE_ROUNDS,
  CUT_WAIT_MS,
  RESEND_WAIT_MS,
  ACK_WAIT_MS,
  PULL_LATENCY_RTTS,
  DRAIN_PULLS,
  CHILD_TIMEOUT_MS,
  BUDGET_MS,
  SEQUENCE_COUNT,
};

/** Each fault's bite check (C21-04). */
export const BITES: Record<Fault, string> = {
  restart: 'restart-queue-survived',
  overflow: 'overflow-dropped',
  cut: 'cut-duplicate-seen',
  latency: 'latency-observed',
};

/** The checks every sequence must carry (C21-05). */
export const INVARIANT_CHECKS: readonly string[] = [
  'fold-equals-published-a',
  'applied-once-a',
  'published-in-git-a',
  'relayed-subset-a',
  'relayed-no-repeat-a',
  'relay-complete',
  'fold-equals-published-b',
  'applied-once-b',
  'published-in-git-b',
  'relayed-subset-b',
  'relayed-no-repeat-b',
  'phone-file-complete',
  'pull-ok',
];

// ---------- sequences ----------

/** mulberry32: a small seeded PRNG, uniform in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The random sequences for `seed`: `random:<i>` from mulberry32(seed + i), 3 to 5 faults each. */
export function randomSequences(seed = SEED, count = RANDOM_SEQUENCES): Sequence[] {
  const out: Sequence[] = [];
  const span = RANDOM_MAX_STEPS - RANDOM_MIN_STEPS + 1;
  for (let i = 0; i < count; i++) {
    const rand = mulberry32(seed + i);
    const length = RANDOM_MIN_STEPS + Math.min(span - 1, Math.floor(rand() * span));
    const steps: Fault[] = [];
    for (let s = 0; s < length; s++) {
      steps.push(FAULTS[Math.min(FAULTS.length - 1, Math.floor(rand() * FAULTS.length))] as Fault);
    }
    out.push({ name: `random:${String(i)}`, steps });
  }
  return out;
}

/** All 28: singles, the 16 ordered pairs (repeats included), then the seeded random ones. */
export function sequences(seed = SEED, count = RANDOM_SEQUENCES): Sequence[] {
  const singles = FAULTS.map((f) => ({ name: `single:${f}`, steps: [f] }));
  const pairs = FAULTS.flatMap((a) =>
    FAULTS.map((b) => ({ name: `pair:${a},${b}`, steps: [a, b] })),
  );
  return [...singles, ...pairs, ...randomSequences(seed, count)];
}

/** The CLI tier's no-fault sequence (C21-09). */
export const BASELINE: Sequence = { name: 'baseline', steps: ['none'] };

// ---------- ops ----------

/** A fixed synthetic ULID: the phone's device. */
export const PHONE_DEVICE = '01JC000000000000000000P37B';
export const TRIP = '2026-11-harbor-visit';
const OP_MS = Date.parse('2026-10-05T10:00:00Z');

/**
 * Op source for sequence `index`: deterministic ids (core `nextUlid` at a fixed ms with a seeded
 * random, so increasing: a later op is newer), hlc in 2026-10, each op ticking its own task.
 */
export function opSource(index: number): (n: number) => Op[] {
  const rand = mulberry32(SEED * 1000 + index);
  let last: string | null = null;
  let k = 0;
  return (n) => {
    const ops: Op[] = [];
    for (let i = 0; i < n; i++) {
      last = nextUlid(last, OP_MS, rand);
      k += 1;
      ops.push({
        v: 1,
        id: last,
        dev: PHONE_DEVICE,
        actor: '~demo',
        hlc: `${new Date(OP_MS + k * 1000).toISOString()}/0000/${PHONE_DEVICE}`,
        target: {
          collection: 'state/ticks',
          key: { trip: TRIP, item: { type: 'task', id: `task-${String(index)}-${String(k)}` } },
        },
        field: 'done',
        op: 'set',
        value: true,
      });
    }
    return ops;
  };
}

// ---------- pure checks (each fails when it compared nothing) ----------

const check = (failures: string[], assertions: number, what: string): CheckResult => {
  if (assertions === 0)
    return { result: 'fail', assertions, detail: `${what}: nothing to compare` };
  if (failures.length > 0) return { result: 'fail', assertions, detail: failures.join('; ') };
  return { result: 'pass', assertions };
};

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

/** `published-in-git`: every published id in some op file of `main`; one assertion per id. */
export function publishedInGit(
  published: readonly string[],
  gitIds: readonly string[],
): CheckResult {
  const git = new Set(gitIds);
  const ids = unique(published);
  const missing = ids.filter((id) => !git.has(id));
  return check(
    missing.length ? [`missing from git: ${missing.join(',')}`] : [],
    ids.length,
    'published-in-git',
  );
}

/** `relayed-subset`: every relayed line's id was published; one assertion per relayed line. */
export function relayedSubset(
  published: readonly string[],
  relayed: readonly string[],
): CheckResult {
  const pub = new Set(published);
  const strangers = relayed.filter((id) => !pub.has(id));
  return check(
    strangers.length ? [`never published: ${strangers.join(',')}`] : [],
    relayed.length,
    'relayed-subset',
  );
}

/** `relayed-no-repeat`: no id twice across `relayed-*`; one assertion per relayed line. */
export function relayedNoRepeat(relayed: readonly string[]): CheckResult {
  const seen = new Set<string>();
  const repeats: string[] = [];
  for (const id of relayed) {
    if (seen.has(id)) repeats.push(id);
    seen.add(id);
  }
  return check(
    repeats.length ? [`relayed twice: ${repeats.join(',')}`] : [],
    relayed.length,
    'relayed-no-repeat',
  );
}

/** `phone-file-complete` (B): every published id in the phone's own file; one per id. */
export function phoneFileComplete(
  published: readonly string[],
  phoneFile: readonly string[],
): CheckResult {
  const file = new Set(phoneFile);
  const ids = unique(published);
  const missing = ids.filter((id) => !file.has(id));
  return check(
    missing.length ? [`not in the phone's file: ${missing.join(',')}`] : [],
    ids.length,
    'phone-file-complete',
  );
}

/**
 * `relay-complete` (A): the settle left no un-acked op (one assertion), every published id is in
 * `relayed-*` (one per id), and none of the unflushed ids is in the phone's file yet (one per id:
 * else checkpoint A would pass through git alone).
 */
export function relayComplete(args: {
  published: readonly string[];
  relayed: readonly string[];
  unacked: readonly string[];
  phoneFile: readonly string[];
  unflushed: readonly string[];
}): CheckResult {
  const failures: string[] = [];
  const relayed = new Set(args.relayed);
  const file = new Set(args.phoneFile);
  const ids = unique(args.published);
  const unflushed = unique(args.unflushed);
  if (args.unacked.length > 0) failures.push(`still un-acked: ${args.unacked.join(',')}`);
  const missing = ids.filter((id) => !relayed.has(id));
  if (missing.length) failures.push(`not relayed: ${missing.join(',')}`);
  const early = unflushed.filter((id) => file.has(id));
  if (early.length) failures.push(`in the phone's file before its flush: ${early.join(',')}`);
  if (unflushed.length === 0) failures.push('no unflushed op: the relay leg carried nothing');
  return check(
    failures,
    ids.length === 0 ? 0 : 1 + ids.length + unflushed.length,
    'relay-complete',
  );
}

/** `pull-ok`: every pull exited 0 with `ok: true`; one assertion per pull. */
export function pullOk(outcomes: readonly PullOutcome[]): CheckResult {
  const bad = outcomes
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => o.code !== 0 || !o.json.ok)
    .map(({ o, i }) => `pull ${String(i)}: exit ${String(o.code)} ${o.json.error?.code ?? ''}`);
  return check(bad, outcomes.length, 'pull-ok');
}

const bite = (name: string, ok: boolean, detail: string): NamedCheck =>
  ok ? { name, result: 'pass', assertions: 1 } : { name, result: 'fail', assertions: 1, detail };

/** `restart-queue-survived`: the broker pid changed and every step id came back from the persisted queue. */
export function restartBite(a: {
  pidBefore: number;
  pidAfter: number;
  stepIds: readonly string[];
  written: readonly string[];
  duplicates: readonly string[];
}): NamedCheck {
  const got = new Set([...a.written, ...a.duplicates]);
  const lost = a.stepIds.filter((id) => !got.has(id));
  const ok = a.pidBefore !== a.pidAfter && a.stepIds.length > 0 && lost.length === 0;
  return bite(
    BITES.restart,
    ok,
    `pid ${String(a.pidBefore)}->${String(a.pidAfter)}, lost ${lost.join(',')}`,
  );
}

/**
 * `overflow-dropped`: the pull delivered fewer of the step's ids than were published, and the
 * dropped ones are the newest (a suffix of `stepIds`, in publish order). When the CLI's queue was
 * empty as the step began (`queueEmpty`: a draining pull before the publish delivered nothing),
 * exactly `stepIds.length - queueLimit` are dropped, so a pull that went idle early fails it;
 * otherwise (something else may have taken queue slots) any non-empty newest suffix passes.
 */
export function overflowBite(a: {
  stepIds: readonly string[];
  delivered: readonly string[];
  queueEmpty: boolean;
  queueLimit?: number;
}): NamedCheck {
  const got = new Set(a.delivered);
  const dropped = a.stepIds.filter((id) => !got.has(id));
  const suffix = a.stepIds.slice(a.stepIds.length - dropped.length);
  const newest = dropped.length > 0 && dropped.every((id, i) => id === suffix[i]);
  const want = a.stepIds.length - (a.queueLimit ?? QUEUE_LIMIT);
  const ok = newest && (!a.queueEmpty || dropped.length === want);
  return bite(
    BITES.overflow,
    ok,
    `dropped ${String(dropped.length)} of ${String(a.stepIds.length)}` +
      `${a.queueEmpty ? ` (want ${String(want)}, the queue empty at the start)` : ''}: ` +
      dropped.join(','),
  );
}

/**
 * `cut-duplicate-seen`: the broker had the cut op's PUBLISH and only its PUBACK was lost, then
 * the re-send reached the CLI as a duplicate. The link went down (`disconnected`) while the cut
 * publish was still unresolved (`pendingAtDisconnect`); a pull taken before the phone could
 * reconnect (the toxic still in place) wrote the cut op (`firstWritten`: so the first send got
 * through); the publish resolved once the toxic was removed (`resent`); and a later pull saw the
 * cut op again as a duplicate (`duplicates`).
 */
export function cutBite(a: {
  cutId: string;
  disconnected: boolean;
  pendingAtDisconnect: boolean;
  firstWritten: readonly string[];
  resent: boolean;
  duplicates: readonly string[];
}): NamedCheck {
  const ok =
    a.disconnected &&
    a.pendingAtDisconnect &&
    a.firstWritten.includes(a.cutId) &&
    a.resent &&
    a.duplicates.includes(a.cutId);
  return bite(
    BITES.cut,
    ok,
    `disconnected ${String(a.disconnected)}, pending at the disconnect ` +
      `${String(a.pendingAtDisconnect)}, first pull wrote ${a.firstWritten.join(',') || 'nothing'}, ` +
      `resent ${String(a.resent)}, duplicates ${a.duplicates.join(',')}`,
  );
}

/** The least a latency step's pull can take: its idle wait plus the CLI link's round trips. */
export const PULL_LATENCY_FLOOR_MS =
  LATENCY_IDLE_MS + PULL_LATENCY_RTTS * 2 * (LATENCY_MS - JITTER_MS);

/**
 * `latency-observed`: the step's slowest timed publish took at least `LATENCY_MS` (the phone's
 * link), and its pull at least `PULL_LATENCY_FLOOR_MS` (the CLI's link).
 */
export function latencyBite(a: {
  timings: readonly number[];
  expected: number;
  pullMs: number;
}): NamedCheck {
  const slowest = a.timings.length ? Math.max(...a.timings) : 0;
  const ok =
    a.timings.length >= a.expected && slowest >= LATENCY_MS && a.pullMs >= PULL_LATENCY_FLOOR_MS;
  return bite(
    BITES.latency,
    ok,
    `${String(a.timings.length)} timings, slowest ${String(slowest)} ms; pull ` +
      `${String(a.pullMs)} ms (floor ${String(PULL_LATENCY_FLOOR_MS)})`,
  );
}

// ---------- running a sequence ----------

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(25);
  }
  return cond();
}

async function within<T>(p: Promise<T>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((r) => {
    timer = setTimeout(() => {
      r(false);
    }, ms);
  });
  try {
    return await Promise.race([
      p.then(
        () => true,
        () => false,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

interface StepCtx {
  h: Harness;
  /** Takes `n` new ops, records them as published by this step. */
  take: (n: number) => Op[];
  pull: (opts?: { idleMs?: number }) => Promise<PullOutcome>;
}

/** A pull, with the relayed ids it added to `main`. */
async function pullWritten(
  ctx: StepCtx,
  opts?: { idleMs?: number },
): Promise<{ out: PullOutcome; written: string[] }> {
  const before = new Set(await ctx.h.relayedIds());
  const out = await ctx.pull(opts);
  const written = (await ctx.h.relayedIds()).filter((id) => !before.has(id));
  return { out, written };
}

/** The fault cases (C21-04). Each runs its fault and its bite pull, and returns its bite. */
export const FAULT_CASES: Record<StepKind, (ctx: StepCtx) => Promise<NamedCheck | undefined>> = {
  async none({ h, take }) {
    await h.phone.publish(take(STEP_OPS));
    return undefined;
  },

  async restart(ctx) {
    const { h } = ctx;
    const ops = ctx.take(STEP_OPS);
    await h.phone.publish(ops);
    await h.phone.stop();
    await sleep(AUTOSAVE_S * 3 * 1000);
    const pidBefore = h.brokerPid();
    await h.killBroker('SIGKILL');
    await h.startBroker();
    const pidAfter = h.brokerPid();
    const { out, written } = await pullWritten(ctx);
    await h.phone.start();
    return restartBite({
      pidBefore,
      pidAfter,
      stepIds: ops.map((o) => o.id),
      written,
      duplicates: out.json.duplicates ?? [],
    });
  },

  async overflow(ctx) {
    // Drain the CLI's queue first: a pull that delivers nothing shows it empty, so the publish
    // below owns every slot and exactly OVERFLOW_EXTRA must drop.
    let queueEmpty = false;
    for (let d = 0; d < DRAIN_PULLS && !queueEmpty; d++) {
      const { out, written } = await pullWritten(ctx);
      queueEmpty =
        out.code === 0 && written.length === 0 && (out.json.duplicates ?? []).length === 0;
    }
    const ops = ctx.take(QUEUE_LIMIT + OVERFLOW_EXTRA);
    await ctx.h.phone.publish(ops);
    const { out, written } = await pullWritten(ctx);
    return overflowBite({
      stepIds: ops.map((o) => o.id),
      delivered: [...written, ...(out.json.duplicates ?? [])],
      queueEmpty,
    });
  },

  async cut(ctx) {
    const { h } = ctx;
    const toxic = await h.addToxic('phone', {
      type: 'limit_data',
      stream: 'downstream',
      attributes: { bytes: 0 },
    });
    const [op] = ctx.take(1);
    if (op === undefined) throw new Error('cut: no op');
    let settled = false;
    const publishing = h.phone.publish([op]);
    const settle = (): void => {
      settled = true;
    };
    void publishing.then(settle, settle);
    const disconnected = await waitFor(() => !h.phone.connected, CUT_WAIT_MS);
    const pendingAtDisconnect = !settled;
    // The toxic stays while the CLI pulls, so the phone can't reconnect and re-send yet: the cut
    // op can reach the CLI here only from its first send.
    const first = await pullWritten(ctx);
    await h.removeToxic('phone', toxic);
    const resent = await within(publishing, RESEND_WAIT_MS);
    await h.phone.publish(ctx.take(STEP_OPS - 1));
    const { out } = await pullWritten(ctx);
    const b = cutBite({
      cutId: op.id,
      disconnected,
      pendingAtDisconnect,
      firstWritten: first.written,
      resent,
      duplicates: out.json.duplicates ?? [],
    });
    return resent
      ? b
      : { ...b, result: 'fail', detail: `${b.detail ?? ''}; the cut publish never resolved` };
  },

  async latency(ctx) {
    const { h } = ctx;
    for (const proxy of ['phone', 'cli'] as const) {
      for (const stream of ['upstream', 'downstream'] as const) {
        await h.addToxic(proxy, {
          type: 'latency',
          stream,
          attributes: { latency: LATENCY_MS, jitter: JITTER_MS },
        });
      }
    }
    const from = h.phone.publishTimings().length;
    await h.phone.publish(ctx.take(STEP_OPS));
    const t0 = Date.now();
    await ctx.pull({ idleMs: LATENCY_IDLE_MS });
    const pullMs = Date.now() - t0;
    await h.clearToxics();
    return latencyBite({
      timings: h.phone.publishTimings().slice(from),
      expected: STEP_OPS,
      pullMs,
    });
  },
};

/**
 * Runs one sequence on a fresh harness and checks the invariant (C21-03, C21-05). The caller
 * disposes the harness (keeping its dirs on a fail).
 */
export async function runSequence(
  h: Harness,
  seq: Sequence,
  index: number,
): Promise<SequenceResult> {
  const nextOps = opSource(index);
  const published: Op[] = [];
  const flushed = new Set<string>();
  const outcomes: PullOutcome[] = [];
  let duplicatesSkipped = 0;
  const pull = async (opts?: { idleMs?: number }): Promise<PullOutcome> => {
    const out = await h.pull(opts);
    outcomes.push(out);
    duplicatesSkipped += out.json.duplicates?.length ?? 0;
    return out;
  };
  const flush = async (): Promise<void> => {
    await h.phone.flush();
    for (const op of published) flushed.add(op.id);
  };

  // The CLI's persistent session must exist before the phone publishes "while the CLI is off".
  await h.phone.start();
  await pull();

  const steps: StepResult[] = [];
  for (let i = 0; i < seq.steps.length; i++) {
    const kind = seq.steps[i] as StepKind;
    const ctx: StepCtx = {
      h,
      take: (n) => {
        const ops = nextOps(n);
        published.push(...ops);
        return ops;
      },
      pull,
    };
    const b = await FAULT_CASES[kind](ctx);
    await h.clearToxics();
    if (i < seq.steps.length - 1) await flush();
    await pull();
    steps.push(b === undefined ? { kind } : { kind, bite: b });
  }

  // Settle: no toxics; pull and re-publish until the phone has nothing un-acked.
  await h.clearToxics();
  for (let r = 0; r < SETTLE_ROUNDS; r++) {
    await pull();
    if (await h.phone.whenAcked(ACK_WAIT_MS)) break;
    await h.phone.restart();
  }
  await pull();

  const ids = published.map((o) => o.id);
  const uniqueIds = unique(ids).length;
  const checks: Record<string, CheckResult> = {};

  const checkpoint = async (
    suffix: 'a' | 'b',
  ): Promise<{ relayed: string[]; phoneFile: string[] }> => {
    const [main, oracle] = [await h.foldMain(), await h.foldOracle(published)];
    checks[`fold-equals-published-${suffix}`] = compareFolds(main, oracle, published);
    checks[`applied-once-${suffix}`] = checkAppliedOnce(main, oracle, uniqueIds);
    const relayed = await h.relayedIds();
    checks[`published-in-git-${suffix}`] = publishedInGit(ids, await h.mainOpIds());
    checks[`relayed-subset-${suffix}`] = relayedSubset(ids, relayed);
    checks[`relayed-no-repeat-${suffix}`] = relayedNoRepeat(relayed);
    return { relayed, phoneFile: await h.phoneFileIds() };
  };

  // Checkpoint A: the last step's ops reached git only through the relay.
  const a = await checkpoint('a');
  checks['relay-complete'] = relayComplete({
    published: ids,
    relayed: a.relayed,
    unacked: h.phone.unacked(),
    phoneFile: a.phoneFile,
    unflushed: ids.filter((id) => !flushed.has(id)),
  });

  // Checkpoint B: the phone flushes everything; git alone is complete.
  await flush();
  const b = await checkpoint('b');
  checks['phone-file-complete'] = phoneFileComplete(ids, b.phoneFile);
  checks['pull-ok'] = pullOk(outcomes);

  const allPass =
    Object.values(checks).every((c) => c.result === 'pass') &&
    steps.every((s) => s.bite === undefined || s.bite.result === 'pass');

  return {
    name: seq.name,
    steps,
    published: ids.length,
    relayed: b.relayed.length,
    duplicatesSkipped,
    pulls: outcomes.length,
    checks,
    result: allPass ? 'pass' : 'fail',
    keptDirs: allPass ? [] : [...h.dirs],
  };
}
