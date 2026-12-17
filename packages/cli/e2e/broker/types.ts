/**
 * The broker suite's contract (plan v0.2 C21; BUILD-v55 §4.5; spec C21-01..C21-05, C21-09).
 *
 * `suite.ts` (the test author's: the fault cases, the sequences and the invariant) is written
 * against these types; the implementer's `harness.ts`, `phone.ts`, `compare.ts` and `tally.ts`
 * provide them:
 *
 *   harness.ts  export const makeHarness: MakeHarness
 *   compare.ts  export function compareFolds(main, oracle, published, user?): CheckResult
 *               export function checkAppliedOnce(main, oracle, uniqueIds, user?): CheckResult
 *   tally.ts    export function tally(results: SequenceResult[], meta: TallyMeta): SuiteResult
 *   phone.ts    the `Phone` behind `Harness.phone` (the app's `Live` over core's `MqttTransport`)
 */
import type { Op } from '@trip/core';

export type { Op };

/** The four toxiproxy faults (BUILD-v55 §4.5). */
export type Fault = 'restart' | 'overflow' | 'cut' | 'latency';

/** A step: a fault, or `none` (publish `STEP_OPS` ops, no fault; the CLI-tier baseline only). */
export type StepKind = Fault | 'none';

/** One sequence: `single:<f>`, `pair:<f1>,<f2>`, `random:<i>` or `baseline`. */
export interface Sequence {
  name: string;
  steps: StepKind[];
}

export type CheckState = 'pass' | 'fail';

/** One check's outcome; `assertions` is the number of elements it compared (C21-05). */
export interface CheckResult {
  result: CheckState;
  assertions: number;
  detail?: string;
}

/** A bite check (`restart-queue-survived`, `overflow-dropped`, …) with its name. */
export interface NamedCheck extends CheckResult {
  name: string;
}

/** The `trip` CLI: in-process `cli.run` in the CLI tier, `node <trip.mjs>` in the driver. */
export type RunCli = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** `trip pull --json`'s object (packages/cli/src/pull.ts). */
export interface PullJson {
  ok: boolean;
  written?: number;
  duplicates?: string[];
  acked?: string[];
  error?: { code?: string; message?: string };
  [key: string]: unknown;
}

export interface PullOutcome {
  code: number;
  json: PullJson;
  stdout: string;
  stderr: string;
}

/** One user's fold in `trip apply-ops --json` (`files` keys are data-dir paths, e.g. `~demo/state/ticks.json`). */
export interface UserFold {
  changed: string[];
  files: Record<string, unknown>;
  diagnostics: {
    applied: number;
    skipped: { count: number; ops: unknown[] };
    quarantined: { count: number };
    unterminated: string[];
  };
  foldedThrough: Record<string, string>;
  machineDevices: string[];
}

/** `trip apply-ops --json`'s object. */
export interface ApplyOpsJson {
  ok: boolean;
  users?: Record<string, UserFold>;
  [key: string]: unknown;
}

export type ProxyName = 'phone' | 'cli';

/** A toxic for toxiproxy's HTTP API (`POST /proxies/<name>/toxics`). */
export interface Toxic {
  type: 'latency' | 'limit_data';
  stream: 'upstream' | 'downstream';
  attributes: Record<string, number>;
}

/**
 * The phone (C21-01): `Live` over a persistent `MqttTransport`, an in-memory outbox and a git
 * flush to `~demo/ops/<PHONE_DEVICE>/2026-10.jsonl` (one commit + push per flush).
 */
export interface Phone {
  readonly device: string;
  /** The transport's `connected`. */
  readonly connected: boolean;
  /** Adds the ops to the outbox and pumps; resolves once each has its PUBACK (rejects on timeout). */
  publish(ops: Op[]): Promise<void>;
  /** Outbox ids the CLI has not acked over `ack`. */
  unacked(): string[];
  /** Resolves true once `unacked()` is empty, false after `timeoutMs`. */
  whenAcked(timeoutMs: number): Promise<boolean>;
  /** Appends every not-yet-flushed outbox op to the phone's own file, commits, pushes `main`. */
  flush(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** `Live.restart()`: reconnects and re-publishes every un-acked op. */
  restart(): Promise<void>;
  /** Milliseconds each `transport.publish` took, in call order (latency bite). */
  publishTimings(): number[];
}

/** One sequence's world (C21-02, C21-04): broker, proxies, bare repo, pairing, phone. */
export interface Harness {
  readonly name: string;
  readonly proxied: boolean;
  /** The temp dirs (broker log, repos), printed and kept on a fail. */
  readonly dirs: string[];
  readonly phone: Phone;
  brokerPid(): number;
  killBroker(signal: 'SIGKILL' | 'SIGTERM'): Promise<void>;
  /** Starts the broker again on the same conf, persistence dir and ports. */
  startBroker(): Promise<void>;
  /** Returns the toxic's name; rejects when `proxied` is false. */
  addToxic(proxy: ProxyName, toxic: Toxic): Promise<string>;
  removeToxic(proxy: ProxyName, name: string): Promise<void>;
  /** Removes every toxic on both proxies (a no-op unproxied). */
  clearToxics(): Promise<void>;
  /** `trip pull --json [--idle-ms n] <cli clone>`; never throws on a non-zero exit. */
  pull(opts?: { idleMs?: number }): Promise<PullOutcome>;
  /** `trip apply-ops --json --at <now>` on a fresh clone of the bare repo's `main`. */
  foldMain(): Promise<ApplyOpsJson>;
  /** The same on the oracle: the seed plus one phone file holding each given op once. */
  foldOracle(published: Op[]): Promise<ApplyOpsJson>;
  /** The id of every op line in every op file of `main` (repeats kept). */
  mainOpIds(): Promise<string[]>;
  /** The id of every line of `main`'s `relayed-*` files (repeats kept). */
  relayedIds(): Promise<string[]>;
  /** The id of every line of the phone's own file on `main` (repeats kept). */
  phoneFileIds(): Promise<string[]>;
  /** Stops broker, proxies and phone; removes the dirs unless `keep`. */
  dispose(keep: boolean): Promise<void>;
}

export interface HarnessOptions {
  name: string;
  cli: RunCli;
  /** false: phone and CLI connect to the broker's websockets listener directly (the CLI-tier baseline). */
  proxy: boolean;
  mosquittoBin: string;
  /** Required when `proxy` is true. */
  toxiproxyBin?: string;
  queueLimit: number;
  autosaveS: number;
  /** `--schema-dir` for the CLI calls that read the deploy-config schema (`pair`, `pull`). */
  schemaDir?: string;
}

export type MakeHarness = (opts: HarnessOptions) => Promise<Harness>;

export interface StepResult {
  kind: StepKind;
  /** Absent for `none`. */
  bite?: NamedCheck;
}

/**
 * A sequence's outcome. `checks` holds the invariant's checks (`<check>-a`, `<check>-b`,
 * `relay-complete`, `phone-file-complete`) and `pull-ok` over every pull of the sequence.
 */
export interface SequenceResult {
  name: string;
  steps: StepResult[];
  published: number;
  relayed: number;
  duplicatesSkipped: number;
  pulls: number;
  checks: Record<string, CheckResult>;
  result: CheckState;
  keptDirs: string[];
}

export interface TallyMeta {
  run: string;
  seed: number;
  randomSequences: number;
  constants: Record<string, number>;
  versions: { mosquitto: string; toxiproxy: string };
  elapsedMs: number;
  budgetMs: number;
  /** 28 for the full suite (`sequence-count`). */
  expectedSequences: number;
}

/**
 * Per fault: `steps` of that fault; `sequences` containing it; `assertions` = its steps' bite
 * assertions plus every `checks` assertion of each sequence containing it (once per sequence);
 * `bites` = its passing bite checks; `failed` = failed sequences containing it.
 */
export interface FaultTally {
  steps: number;
  sequences: number;
  assertions: number;
  bites: number;
  failed: number;
}

export interface SequenceRecord {
  name: string;
  steps: StepKind[];
  published: number;
  relayed: number;
  duplicatesSkipped: number;
  pulls: number;
  /** The sequence's checks plus its bites, each bite name summed over its steps. */
  checks: Record<string, { result: CheckState; assertions: number }>;
  result: CheckState;
}

/** The `--result` JSON (C21-05). `checks` adds `sequence-count`, `counts-nonzero`, `within-budget`. */
export interface SuiteResult {
  suite: 'broker';
  run: string;
  seed: number;
  randomSequences: number;
  constants: Record<string, number>;
  versions: { mosquitto: string; toxiproxy: string };
  elapsedMs: number;
  budgetMs: number;
  faults: Record<Fault, FaultTally>;
  sequences: SequenceRecord[];
  checks: Record<string, CheckState>;
  result: CheckState;
}
