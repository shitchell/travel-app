/**
 * The live layer's `Transport` (plan v0.2 C20; DESIGN §12.5; design:D118) and an in-memory fake of
 * it (§21 phase 1 "a fake `Source` and `Transport`"). Browser-safe: no `node:` imports.
 *
 * One deviation from §12.5's literal signature: `connect` takes the join code's base64url room key
 * as a string, not a `CryptoKey` (spec H2): room crypto imports it per call, non-extractable.
 *
 * `FakeBroker` keeps semantics close to Mosquitto's for unit tests: one retained message per room
 * and channel (the latest replaces the earlier), a queue per clientId for a session that connected
 * before and is offline now (QoS 1, persistent session; a connected session counts as subscribed
 * to its room's channels), nothing queued for a clientId that never connected, rooms isolated. A
 * publisher doesn't get its own messages back. Messages travel as JSON text, so a receiver gets an
 * equal object, never the sender's; a receiver with another key drops and counts it, as
 * `MqttTransport` does. Like `MqttTransport`, a `FakeTransport` buffers what arrives per channel
 * until the first `on()` for that channel, then replays it in order.
 */

export type TransportChannel = 'bundle' | 'ops' | 'ack';

export const TRANSPORT_CHANNELS: readonly TransportChannel[] = ['bundle', 'ops', 'ack'];

/**
 * A message handler. §12.5 types it `void`; its return is typed `unknown` so that any handler
 * fits, and one that returns a promise holds the message's acknowledgement until the promise
 * settles (`MqttTransport`: the broker gets the PUBACK only after it; spec H8). Other return
 * values are ignored.
 */
export type TransportHandler = (msg: unknown) => unknown;

/** DESIGN §12.5's `Transport`, with the room key as the join code's string (H2). */
export interface Transport {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  publish(channel: TransportChannel, msg: unknown, opts?: { retain?: boolean }): Promise<void>;
  on(channel: TransportChannel, cb: TransportHandler): () => void;
  onPresence?(cb: (peers: readonly string[]) => void): () => void;
  disconnect(): void;
}

/**
 * Per-channel delivery shared by both transports: buffers until the first `on()` for a channel,
 * then replays in order; after that a message goes to the channel's handlers as it arrives (none
 * left after an `off()`: it is discarded, and `deliver` resolves `false`, so `MqttTransport`
 * withholds its PUBACK and the broker re-sends it only to the session's next connection, after a
 * reconnect or the next run; C20-COR-3).
 */
export class ChannelInbox {
  private readonly handlers = new Map<TransportChannel, Set<TransportHandler>>();
  private readonly buffered = new Map<
    TransportChannel,
    { msg: unknown; settle: (err?: Error, reached?: boolean) => void }[]
  >();
  private readonly opened = new Set<TransportChannel>();
  /** Per channel, the delivery in progress: deliveries run one at a time, in arrival order. */
  private readonly chains = new Map<TransportChannel, Promise<void>>();

  /**
   * Delivers `msg` (or buffers it until the channel's first `on()`); resolves once every handler
   * that got it has settled, to whether any handler got it (`false`: none left after an `off()`),
   * and rejects when one threw.
   */
  deliver(channel: TransportChannel, msg: unknown): Promise<boolean> {
    if (!this.opened.has(channel)) {
      return new Promise((resolve, reject) => {
        const list = this.buffered.get(channel) ?? [];
        list.push({
          msg,
          settle: (err, reached = false) => {
            if (err === undefined) resolve(reached);
            else reject(err);
          },
        });
        this.buffered.set(channel, list);
      });
    }
    return this.enqueue(channel, msg);
  }

  private enqueue(channel: TransportChannel, msg: unknown): Promise<boolean> {
    const run = (this.chains.get(channel) ?? Promise.resolve()).then(async () => {
      const handlers = [...(this.handlers.get(channel) ?? [])];
      for (const h of handlers) {
        const result = h(msg);
        if (result instanceof Promise) await result;
      }
      return handlers.length > 0;
    });
    this.chains.set(
      channel,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  /** Registers `cb`; the first registration for a channel replays its buffer, in order. */
  on(channel: TransportChannel, cb: TransportHandler): () => void {
    const set = this.handlers.get(channel) ?? new Set<TransportHandler>();
    set.add(cb);
    this.handlers.set(channel, set);
    if (!this.opened.has(channel)) {
      this.opened.add(channel);
      const list = this.buffered.get(channel) ?? [];
      this.buffered.delete(channel);
      for (const item of list) {
        this.enqueue(channel, item.msg).then(
          (reached) => {
            item.settle(undefined, reached);
          },
          (err: unknown) => {
            item.settle(err instanceof Error ? err : new Error('a handler failed'));
          },
        );
      }
    }
    return () => {
      set.delete(cb);
    };
  }
}

interface FakeSession {
  room: string;
  key: string;
  transport: FakeTransport | undefined;
  queue: { channel: TransportChannel; text: string; key: string }[];
}

/** The fake broker two or more `FakeTransport`s share (see the header). */
export class FakeBroker {
  private readonly retained = new Map<string, { text: string; key: string }>();
  private readonly sessions = new Map<string, FakeSession>();

  /** @internal */
  attach(clientId: string, room: string, key: string, transport: FakeTransport): void {
    const known = this.sessions.get(clientId);
    const session: FakeSession =
      known !== undefined && known.room === room
        ? { ...known, key, transport }
        : { room, key, transport, queue: [] };
    this.sessions.set(clientId, session);
    for (const channel of ['bundle'] as const) {
      const kept = this.retained.get(`${room}\n${channel}`);
      if (kept !== undefined) transport.receive(channel, kept.text, kept.key);
    }
    const queue = session.queue.splice(0);
    for (const q of queue) transport.receive(q.channel, q.text, q.key);
  }

  /** @internal */
  detach(clientId: string, transport: FakeTransport): void {
    const session = this.sessions.get(clientId);
    if (session?.transport === transport) session.transport = undefined;
  }

  /** @internal */
  publish(
    fromClientId: string,
    room: string,
    key: string,
    channel: TransportChannel,
    text: string,
    retain: boolean,
  ): void {
    if (retain) this.retained.set(`${room}\n${channel}`, { text, key });
    for (const [clientId, session] of this.sessions) {
      if (clientId === fromClientId || session.room !== room) continue;
      if (session.transport !== undefined) session.transport.receive(channel, text, key);
      else session.queue.push({ channel, text, key });
    }
  }
}

/** An in-memory `Transport` on a {@link FakeBroker} (see the header). */
export class FakeTransport implements Transport {
  private readonly broker: FakeBroker;
  private readonly clientId: string;
  private readonly inbox = new ChannelInbox();
  private joined: { room: string; key: string } | undefined;
  private droppedCount = 0;

  constructor(opts: { broker: FakeBroker; clientId: string }) {
    this.broker = opts.broker;
    this.clientId = opts.clientId;
  }

  /** Messages that came with another key or didn't parse. */
  get dropped(): number {
    return this.droppedCount;
  }

  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void> {
    this.joined = { room, key: opts.key };
    this.broker.attach(this.clientId, room, opts.key, this);
    return Promise.resolve();
  }

  publish(channel: TransportChannel, msg: unknown, opts: { retain?: boolean } = {}): Promise<void> {
    const joined = this.joined;
    if (joined === undefined) return Promise.reject(new Error('FakeTransport: not connected'));
    const text = JSON.stringify(msg);
    this.broker.publish(
      this.clientId,
      joined.room,
      joined.key,
      channel,
      text,
      opts.retain === true,
    );
    return Promise.resolve();
  }

  on(channel: TransportChannel, cb: TransportHandler): () => void {
    return this.inbox.on(channel, cb);
  }

  disconnect(): void {
    this.broker.detach(this.clientId, this);
    this.joined = undefined;
  }

  /** @internal The broker's delivery: asynchronous, as over a network. */
  receive(channel: TransportChannel, text: string, key: string): void {
    const own = this.joined?.key;
    let msg: unknown;
    try {
      if (key !== own) throw new Error('another key');
      msg = JSON.parse(text);
    } catch {
      this.droppedCount++;
      return;
    }
    void Promise.resolve().then(() => this.inbox.deliver(channel, msg));
  }
}
