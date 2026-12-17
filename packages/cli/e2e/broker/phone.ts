/**
 * The broker suite's phone (plan v0.2 C21; BUILD §4.5; DESIGN §11.4, §12.3, §13.1; spec C21-01,
 * C21-11): the app's own `Live` (`packages/app/src/live.ts`, no Web Locks and no document, so it
 * connects with lock `none`) over core's `MqttTransport` in its persistent session, with mqtt.js's
 * default reconnect, as the app runs it. Around it:
 *
 * - an in-memory outbox: `unacked()` is the outbox ops the CLI hasn't acked over `ack`;
 * - a git flush modelling §11.4's one PUT per flush: the not-yet-flushed ops are appended to
 *   `~demo/ops/<device>/2026-10.jsonl` in the phone's own clone, committed and pushed to `main`,
 *   after `git pull --rebase` on a rejection (5 attempts);
 * - each `transport.publish` timed (the latency bite), and the ids whose publish got a PUBACK.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { MqttTransport, toOrigin } from '@trip/core';
import type { JoinCode, JoinCodeRelay, TransportChannel } from '@trip/core';
import { connect as mqttConnect } from 'mqtt';
import { Live, type LiveTransport } from '../../../app/src/live.js';
import { CHILD_TIMEOUT_MS } from './suite.js';
import type { Op, Phone } from './types.js';

const run = promisify(execFile);

/** Attempts at pushing a flush (a rejection is followed by `git pull --rebase`). */
export const FLUSH_ATTEMPTS = 5;
/** How long `publish` waits for every op's PUBACK. */
export const PUBLISH_WAIT_MS = 60_000;
/** How long `start`/`restart` wait for the connection. */
export const CONNECT_WAIT_MS = 15_000;
/** `Live`'s wait before trying a failed connect again (the app's default is 5 s). */
export const PHONE_RETRY_MS = 500;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}

export interface PhoneOptions {
  device: string;
  /** The pairing's room and key, with the relay block pointing at the phone's link. */
  room: string;
  key: string;
  relay: JoinCodeRelay;
  /** The phone's clone of the data repo (its `origin` is the bare repo). */
  clone: string;
  /** The file the flush appends to, relative to `clone`. */
  opsFile: string;
  /** The env every git command runs with (the test git env, C21-11). */
  gitEnv: NodeJS.ProcessEnv;
}

class SuitePhone implements Phone {
  readonly device: string;
  private readonly outbox: Op[] = [];
  private readonly ackedIds = new Set<string>();
  private readonly flushedIds = new Set<string>();
  /** Ids with at least one publish that got its PUBACK. */
  private readonly delivered = new Set<string>();
  private readonly timings: number[] = [];
  private readonly live: Live;

  constructor(private readonly opts: PhoneOptions) {
    this.device = opts.device;
    const code: JoinCode = { v: 1, room: opts.room, key: opts.key, relay: opts.relay };
    const allowlist = [{ origin: toOrigin(opts.relay.url, 'relay.url'), key: 'relay.url' }];
    this.live = new Live({
      locks: undefined,
      visibility: undefined,
      joinCode: () => Promise.resolve(code),
      topicRoot: () => Promise.resolve(undefined),
      device: () => Promise.resolve(this.device),
      makeTransport: (device) => Promise.resolve(this.wrap(device)),
      onBundle: () => Promise.resolve(),
      unacked: () => Promise.resolve(this.outbox.filter((op) => !this.ackedIds.has(op.id))),
      acked: (ids) => {
        for (const id of ids) this.ackedIds.add(id);
        return Promise.resolve();
      },
      allowlist: () => Promise.resolve(allowlist),
      retryMs: PHONE_RETRY_MS,
    });
  }

  /** A fresh persistent `MqttTransport`, its `publish` timed. */
  private wrap(device: string): LiveTransport {
    const t = new MqttTransport({ connect: mqttConnect, device });
    const timings = this.timings;
    const delivered = this.delivered;
    const wrapped: LiveTransport = {
      connect: (room, o) => t.connect(room, o),
      publish: async (channel: TransportChannel, msg: unknown, o?: { retain?: boolean }) => {
        const t0 = performance.now();
        await t.publish(channel, msg, o);
        timings.push(Math.round(performance.now() - t0));
        const id = (msg as { id?: unknown }).id;
        if (channel === 'ops' && typeof id === 'string') delivered.add(id);
      },
      on: (channel, cb) => t.on(channel, cb),
      disconnect: () => {
        t.disconnect();
      },
      onConnect: (cb) => t.onConnect(cb),
      get dropped() {
        return t.dropped;
      },
      get connected() {
        return t.connected;
      },
    };
    return wrapped;
  }

  get connected(): boolean {
    return this.live.state().connected;
  }

  async publish(ops: Op[]): Promise<void> {
    this.outbox.push(...ops);
    void this.live.pump();
    const ids = ops.map((o) => o.id);
    const ok = await waitFor(() => ids.every((id) => this.delivered.has(id)), PUBLISH_WAIT_MS);
    if (!ok) {
      const missing = ids.filter((id) => !this.delivered.has(id));
      throw new Error(
        `phone: no PUBACK within ${String(PUBLISH_WAIT_MS)} ms for ${missing.join(',')}`,
      );
    }
  }

  unacked(): string[] {
    return this.outbox.filter((op) => !this.ackedIds.has(op.id)).map((op) => op.id);
  }

  whenAcked(timeoutMs: number): Promise<boolean> {
    return waitFor(() => this.unacked().length === 0, timeoutMs);
  }

  private git(...args: string[]): Promise<{ stdout: string; stderr: string }> {
    return run('git', args, {
      cwd: this.opts.clone,
      env: this.opts.gitEnv,
      timeout: CHILD_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
  }

  async flush(): Promise<void> {
    const ops = this.outbox.filter((op) => !this.flushedIds.has(op.id));
    if (ops.length === 0) return;
    const file = join(this.opts.clone, this.opts.opsFile);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, ops.map((op) => `${JSON.stringify(op)}\n`).join(''));
    await this.git('add', '--', this.opts.opsFile);
    await this.git(
      'commit',
      '-q',
      '--no-verify',
      '-m',
      `chore(ops): phone flush of ${String(ops.length)} op(s)`,
    );
    let last: unknown;
    for (let attempt = 0; attempt < FLUSH_ATTEMPTS; attempt++) {
      try {
        await this.git('push', '-q', '--no-verify', 'origin', 'HEAD:main');
        for (const op of ops) this.flushedIds.add(op.id);
        return;
      } catch (err) {
        last = err;
        await this.git('pull', '-q', '--rebase', 'origin', 'main');
      }
    }
    throw new Error(`phone: flush push failed ${String(FLUSH_ATTEMPTS)} times: ${String(last)}`);
  }

  /** Starts `Live` and waits until it is connected and has published every un-acked op. */
  async start(): Promise<void> {
    await this.live.start();
    await this.settle();
  }

  stop(): Promise<void> {
    this.live.stop();
    return Promise.resolve();
  }

  async restart(): Promise<void> {
    await this.live.restart();
    await this.settle();
  }

  private async settle(): Promise<void> {
    if (!(await waitFor(() => this.connected, CONNECT_WAIT_MS))) {
      throw new Error(`phone: not connected within ${String(CONNECT_WAIT_MS)} ms`);
    }
    await this.live.pump();
  }

  publishTimings(): number[] {
    return [...this.timings];
  }
}

export function makePhone(opts: PhoneOptions): Phone {
  return new SuitePhone(opts);
}
