/**
 * The live layer (plan v0.2 C20 part B; DESIGN §12.3 item 2, §12.5; spec H3, H4, H13, H15;
 * residue 36 B-1, B-2, B-4, B-6): one browsing context of the origin holds the Web Lock
 * `trip-mqtt` and the MQTT connection; it hands each retained bundle to the held-bundle decision,
 * publishes each outbox op on `ops` and drops acked ids from its re-publish set.
 *
 * - Start: only with a stored join code that has a `relay` block whose hosts the runtime allowlist
 *   still admits (as pairing checks them; a refusal is kept for diagnostics); a non-steal lock request
 *   (`waiting`). A `visibilitychange` to visible while not holding aborts that request and asks
 *   again with `{steal: true}`. Losing a held lock to a steal disconnects at once and queues a
 *   non-steal request: no reconnect until the lock is held again. No Web Locks: connect, lock
 *   `none` (the outbox's fallback). Each request has a token: a replaced request's grant or
 *   loss changes nothing (two quick steals).
 * - Each lock grant gets a fresh transport; its handlers are registered once `connect()`
 *   resolves (B-1; the transport buffers until then, H7). The app never subscribes to `ops`.
 * - Ops (B-4): every op not acked and not yet published by this transport goes out, on connect
 *   and after each enqueue; so a reconnect (a new grant, a reload, or mqtt.js reconnecting on its
 *   own) publishes every un-acked op again (H15).
 */
import { checkJoinCodeHosts } from '@trip/core';
import type {
  AllowlistEntry,
  JoinCode,
  JoinCodeRelay,
  Op,
  TransportChannel,
  TransportHandler,
} from '@trip/core';

/** The Web Lock the context owning the MQTT connection holds (H13), beside `FLUSH_LOCK`. */
export const TRANSPORT_LOCK = 'trip-mqtt';

export type LiveLock = 'held' | 'waiting' | 'none';

/** The part of core's `MqttTransport` the live layer uses. */
export interface LiveTransport {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  publish(channel: TransportChannel, msg: unknown, opts?: { retain?: boolean }): Promise<void>;
  on(channel: TransportChannel, cb: TransportHandler): () => void;
  disconnect(): void;
  /** Fires on each automatic reconnect after `connect()` resolved; returns the unregister. */
  onConnect?(cb: () => void): () => void;
  readonly dropped: number;
  readonly connected: boolean;
}

export interface LiveLocks {
  request(
    name: string,
    options: { signal?: AbortSignal; steal?: boolean },
    callback: () => Promise<void>,
  ): Promise<unknown>;
}

export interface LiveVisibility {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface LiveDeps {
  /** `navigator.locks`, or undefined without Web Locks. */
  locks: LiveLocks | undefined;
  /** The document (its `visibilitychange`), or undefined. */
  visibility: LiveVisibility | undefined;
  joinCode(): Promise<JoinCode | null>;
  /** The config's relay topic root (the code's own wins over it; B-5). */
  topicRoot(): Promise<string | undefined>;
  device(): Promise<string>;
  /** A fresh transport (the app: `import('mqtt')`, then `new MqttTransport`). */
  makeTransport(device: string): Promise<LiveTransport>;
  /** A message on `bundle`: the held-bundle decision (H14). */
  onBundle(msg: unknown): Promise<void>;
  /** The outbox ops not acked by the relay, in id order. */
  unacked(): Promise<Op[]>;
  /** Records ids an `ack` named (they leave the re-publish set; retirement is unchanged, H4). */
  acked(ids: string[]): Promise<void>;
  /** The runtime allowlist: the stored code's hosts are checked against it again at start. */
  allowlist(): Promise<readonly AllowlistEntry[]>;
  /** The wait before trying a failed connect again while holding the lock (ms). */
  retryMs?: number;
}

/** The ids of an `ack` message `{ids: string[]}`, or null when it isn't one. */
export function ackIds(msg: unknown): string[] | null {
  if (typeof msg !== 'object' || msg === null) return null;
  const ids = (msg as { ids?: unknown }).ids;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return null;
  return ids;
}

/** The creds `connect` gets: the code's relay, with the config's topic root when it has none. */
export function relayCreds(relay: JoinCodeRelay, topicRoot: string | undefined): JoinCodeRelay {
  return relay.topicRoot !== undefined || topicRoot === undefined ? relay : { ...relay, topicRoot };
}

export class Live {
  /** Bumped by `stop()`: a lock grant or connect from before it is stale. */
  private epoch = 0;
  /** Bumped whenever the current transport is let go: a connect loop from before it ends. */
  private grant = 0;
  private lock: LiveLock = 'none';
  private code: (JoinCode & { relay: JoinCodeRelay }) | undefined;
  private transport: LiveTransport | undefined;
  /** Ids this transport has published (B-4); a fresh transport starts empty. */
  private published = new Set<string>();
  private release: (() => void) | undefined;
  private pendingAbort: AbortController | undefined;
  private listening = false;
  private droppedBefore = 0;
  private pumping: Promise<void> = Promise.resolve();
  /** The current lock request's token: an older request's grant or loss is ignored. */
  private token = 0;
  /** Why the stored code was refused at start (its hosts not on the allowlist), if it was. */
  private refused: string | undefined;

  constructor(private readonly deps: LiveDeps) {}

  /** Face B `state.transport()` (H14). */
  state(): { lock: LiveLock; connected: boolean } {
    return { lock: this.lock, connected: this.transport?.connected === true };
  }

  /** Whether a relay join code is in use (diagnostics shows a transport). */
  get active(): boolean {
    return this.code !== undefined;
  }

  /** Why the stored join code was refused at start (no connection), or undefined. */
  refusal(): string | undefined {
    return this.refused;
  }

  /** Messages dropped by this page's transports so far (H3, B-6); 0 before one starts. */
  dropped(): number {
    return this.droppedBefore + (this.transport?.dropped ?? 0);
  }

  /** Starts from the stored join code; nothing without a relay block. */
  async start(): Promise<void> {
    const epoch = this.epoch;
    const code = await this.deps.joinCode();
    if (epoch !== this.epoch || this.code !== undefined) return;
    if (code?.relay === undefined) return;
    const check = checkJoinCodeHosts(code, await this.deps.allowlist());
    // A stop, or another start, while the allowlist loaded (`active`: TS keeps the narrowing above).
    if (epoch !== this.epoch || this.active) return;
    if (!check.ok) {
      this.refused = check.reason;
      return;
    }
    this.code = { ...code, relay: code.relay };
    const { locks, visibility } = this.deps;
    if (!this.listening && visibility !== undefined) {
      this.listening = true;
      visibility.addEventListener('visibilitychange', () => {
        this.onVisible();
      });
    }
    if (locks === undefined) {
      void this.connectLoop();
      return;
    }
    this.request(locks, false);
  }

  /** Lets go of everything: the lock, a pending request, the connection. */
  stop(): void {
    this.epoch++;
    this.code = undefined;
    this.refused = undefined;
    this.pendingAbort?.abort();
    this.pendingAbort = undefined;
    this.release?.();
    this.release = undefined;
    this.drop();
    this.lock = 'none';
  }

  /** Re-pairing replaced the join code: start again from the stored one (H15). */
  restart(): Promise<void> {
    this.stop();
    return this.start();
  }

  /** Publishes every op not acked and not yet published by the current transport (B-4). */
  pump(): Promise<void> {
    const run = this.pumping.then(() => this.pumpNow());
    this.pumping = run.catch(() => undefined);
    return this.pumping;
  }

  private async pumpNow(): Promise<void> {
    const t = this.transport;
    if (t?.connected !== true) return;
    const published = this.published;
    for (const op of await this.deps.unacked()) {
      if (t !== this.transport) return;
      if (published.has(op.id)) continue;
      await t.publish('ops', op);
      published.add(op.id);
    }
  }

  private onVisible(): void {
    const locks = this.deps.locks;
    if (locks === undefined || this.code === undefined || this.lock === 'held') return;
    if (this.deps.visibility?.visibilityState !== 'visible') return;
    this.request(locks, true);
  }

  private request(locks: LiveLocks, steal: boolean): void {
    const epoch = this.epoch;
    const token = ++this.token;
    // One request at a time: a steal replaces the pending one (an aborted pending one is ignored).
    this.pendingAbort?.abort();
    const ctl = steal ? undefined : new AbortController();
    this.pendingAbort = ctl;
    this.lock = 'waiting';
    let held = false;
    locks
      .request(TRANSPORT_LOCK, ctl === undefined ? { steal: true } : { signal: ctl.signal }, () => {
        if (epoch !== this.epoch || token !== this.token) return Promise.resolve();
        held = true;
        if (this.pendingAbort === ctl) this.pendingAbort = undefined;
        this.lock = 'held';
        const released = new Promise<void>((resolve) => {
          this.release = resolve;
        });
        void this.connectLoop();
        return released;
      })
      .catch(() => {
        // An abort of a request still pending (ours, replaced or stopped) changes nothing.
        // So does the loss of one a later request (a second steal) replaced.
        if (!held || epoch !== this.epoch || token !== this.token) return;
        // The held lock was stolen: disconnect now, and wait for the lock again.
        this.release = undefined;
        this.drop();
        this.request(locks, false);
      });
  }

  /** Lets the current transport go and ends any connect loop. */
  private drop(): void {
    this.grant++;
    this.letGo();
  }

  /** Disconnects the current transport, keeping its dropped count. */
  private letGo(): void {
    const t = this.transport;
    this.transport = undefined;
    if (t !== undefined) {
      this.droppedBefore += t.dropped;
      t.disconnect();
    }
  }

  /** Connects a fresh transport, trying again after a failure while the grant lasts. */
  private async connectLoop(): Promise<void> {
    const grant = ++this.grant;
    // A transport from an older grant goes now (a replaced request's connection).
    this.letGo();
    const code = this.code;
    if (code === undefined) return;
    while (grant === this.grant) {
      try {
        const device = await this.deps.device();
        const creds = relayCreds(code.relay, await this.deps.topicRoot());
        const t = await this.deps.makeTransport(device);
        if (grant !== this.grant) return;
        this.transport = t;
        this.published = new Set();
        await t.connect(code.room, { key: code.key, creds });
        if (grant !== this.grant) return;
        t.on('bundle', (msg) => this.deps.onBundle(msg));
        t.on('ack', async (msg) => {
          const ids = ackIds(msg);
          if (ids !== null) await this.deps.acked(ids);
        });
        // mqtt.js reconnected on its own: every un-acked op goes again, even ones this transport
        // published before the drop (they may not have reached the broker; H15).
        t.onConnect?.(() => {
          if (t !== this.transport) return;
          this.published = new Set();
          void this.pump();
        });
        await this.pump();
        return;
      } catch {
        if (grant !== this.grant) return;
        this.letGo();
        await new Promise((resolve) => setTimeout(resolve, this.deps.retryMs ?? 5_000));
      }
    }
  }
}
