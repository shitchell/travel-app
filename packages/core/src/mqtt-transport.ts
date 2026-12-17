/**
 * `MqttTransport`: the `Transport` over an MQTT broker (plan v0.2 C20; DESIGN §12.5, §12.3
 * "Broker queueing prerequisites", §12.4; spike 4; design:D112, design:D118; spec H1-H3, H5-H8).
 * Browser-safe: no `node:` imports, and no dependency on `mqtt` itself: the caller injects mqtt.js's
 * `connect` (H1; the app passes `(await import('mqtt')).connect`, the CLI a static import).
 *
 * - Session (H5, H6): clientId `trip-<device>-<first 8 hex of SHA-256(room)>` (fixed across runs
 *   of one pairing, rotated by re-pairing), MQTT 5, `clean: false`, a non-zero
 *   `sessionExpiryInterval` ({@link SESSION_EXPIRY_SECONDS}; the broker's
 *   `persistent_client_expiration` caps it), QoS 1 subscriptions and publishes. Drop any one and
 *   the broker queues nothing.
 * - Order (H7): the message handler is attached before the client connects (`manualConnect`), so
 *   a persistent session's queue, which the broker sends with CONNACK and before any SUBACK, is
 *   caught; what arrives is buffered per channel until the first `on()` for it, then replayed in
 *   order. `on()` subscribes the channel's topic.
 * - Wire (H3): `publish` sends `sealPayload(key, topic, UTF-8 JSON of msg)` (padded, then AES-GCM
 *   bound to the topic); a received message is `openPayload`ed and `JSON.parse`d. One that fails
 *   either is dropped and counted in {@link MqttTransport.dropped}. A message on a topic outside
 *   the room is ignored.
 * - Acknowledgement (H8): a QoS 1 message's PUBACK goes only after every handler it reached has
 *   settled (mqtt.js's `handleMessage` hook, which holds the PUBACK until its callback), so a
 *   handler that writes the message to disk before resolving never lets the broker forget a
 *   message it hasn't stored. A buffered message holds its PUBACK until its channel's first `on()`;
 *   a handler that throws withholds it.
 */
import { sha256Hex } from './bundle.js';
import { roomTopics } from './join-code.js';
import type { JoinCodeRelay } from './join-code.js';
import { openPayload, sealPayload } from './room-crypto.js';
import { ChannelInbox, TRANSPORT_CHANNELS } from './transport.js';
import type { Transport, TransportChannel, TransportHandler } from './transport.js';

/** The MQTT 5 session expiry the client asks for: 30 days (H6). */
export const SESSION_EXPIRY_SECONDS = 2592000;

type Callback = (err?: Error | null) => void;

/** The part of an mqtt.js `MqttClient` the transport uses. */
export interface MqttClientLike {
  on(event: string, listener: (...args: never[]) => void): unknown;
  removeListener?(event: string, listener: (...args: never[]) => void): unknown;
  connect(): unknown;
  subscribe(topic: string, opts: { qos: 1 }, cb: (err: Error | null) => void): unknown;
  publish(
    topic: string,
    payload: Uint8Array,
    opts: { qos: 1; retain: boolean },
    cb: (err?: Error) => void,
  ): unknown;
  end(force?: boolean, cb?: () => void): unknown;
  handleMessage?: (packet: unknown, cb: Callback) => void;
}

/**
 * mqtt.js's `connect`, as injected. Typed to accept mqtt.js's own signature; the transport calls it
 * with the options above and treats what it returns as an {@link MqttClientLike}.
 */
export type MqttConnect = (url: string, opts: never) => unknown;

export interface MqttTransportOptions {
  connect: MqttConnect;
  /** This device's ULID (the CLI's `device.json`, the app's device id). */
  device: string;
  /** mqtt.js's `reconnectPeriod` (ms); 0 turns reconnecting off (H13). Default: mqtt.js's. */
  reconnectPeriod?: number;
}

const DROP = Symbol('drop');

function isRelay(value: unknown): value is JoinCodeRelay {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r['url'] === 'string' && typeof r['user'] === 'string' && typeof r['pass'] === 'string'
  );
}

/** `trip-<device>-<first 8 hex of SHA-256(room)>` (H5). */
export function mqttClientId(device: string, room: string): string {
  return `trip-${device}-${sha256Hex(room).slice(0, 8)}`;
}

export class MqttTransport implements Transport {
  private readonly connectFn: MqttConnect;
  private readonly device: string;
  private readonly reconnectPeriod: number | undefined;
  private readonly inbox = new ChannelInbox();
  private client: MqttClientLike | undefined;
  private key = '';
  private topics: Record<TransportChannel, string> | undefined;
  private closed = false;
  private droppedCount = 0;
  /** Opens run one at a time, so messages reach the inbox in arrival order. */
  private opening: Promise<unknown> = Promise.resolve();
  /** Each received packet's handling, which its PUBACK waits for. */
  private readonly pending = new Map<unknown, Promise<void>>();
  private readonly subscriptions = new Map<TransportChannel, Promise<void>>();

  constructor(opts: MqttTransportOptions) {
    this.connectFn = opts.connect;
    this.device = opts.device;
    this.reconnectPeriod = opts.reconnectPeriod;
  }

  /** Messages on the room's topics that failed to open or parse (H3; the app's diagnostics). */
  get dropped(): number {
    return this.droppedCount;
  }

  /** Whether the client is connected now. */
  get connected(): boolean {
    return (this.client as { connected?: boolean } | undefined)?.connected === true;
  }

  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void> {
    const creds = opts.creds;
    if (!isRelay(creds)) {
      return Promise.reject(
        new Error('MqttTransport: creds must be a relay block {url, user, pass}'),
      );
    }
    this.key = opts.key;
    this.topics = roomTopics({ relay: creds, room });
    this.closed = false;
    const options = {
      clientId: mqttClientId(this.device, room),
      clean: false,
      protocolVersion: 5,
      properties: { sessionExpiryInterval: SESSION_EXPIRY_SECONDS },
      username: creds.user,
      password: creds.pass,
      manualConnect: true,
      ...(this.reconnectPeriod === undefined ? {} : { reconnectPeriod: this.reconnectPeriod }),
    };
    const client = (this.connectFn as unknown as (u: string, o: object) => MqttClientLike)(
      creds.url,
      options,
    );
    this.client = client;
    // Before the client connects (H7): the session's queue arrives with CONNACK.
    client.on('message', (topic: string, payload: Uint8Array, packet: unknown) => {
      this.received(topic, payload, packet);
    });
    client.handleMessage = (packet, cb) => {
      const done = this.pending.get(packet);
      this.pending.delete(packet);
      if (done === undefined) {
        cb();
        return;
      }
      done.then(
        () => {
          cb();
        },
        (err: unknown) => {
          cb(err instanceof Error ? err : new Error(String(err)));
        },
      );
    };
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (why: string) => (err?: unknown) => {
        if (settled) return;
        settled = true;
        client.end(true);
        reject(err instanceof Error ? err : new Error(`MqttTransport: ${why}`));
      };
      client.on('connect', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      client.on('error', fail('connection error'));
      client.on('close', fail('the connection closed before the broker accepted it'));
      client.connect();
    });
  }

  private received(topic: string, payload: Uint8Array, packet: unknown): void {
    const topics = this.topics;
    const channel = TRANSPORT_CHANNELS.find((c) => topics?.[c] === topic);
    if (channel === undefined) return;
    const key = this.key;
    const opened = this.opening.then(async () => {
      try {
        const bytes = await openPayload(key, topic, Uint8Array.from(payload));
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
      } catch {
        this.droppedCount++;
        return DROP;
      }
    });
    this.opening = opened;
    const done = opened.then((msg) =>
      msg === DROP || this.closed ? undefined : this.inbox.deliver(channel, msg),
    );
    // Never an unhandled rejection: handleMessage (or nothing, for a fake client) takes it.
    done.catch(() => undefined);
    this.pending.set(packet, done);
  }

  async publish(
    channel: TransportChannel,
    msg: unknown,
    opts: { retain?: boolean } = {},
  ): Promise<void> {
    const client = this.client;
    const topic = this.topics?.[channel];
    if (client === undefined || topic === undefined) {
      throw new Error('MqttTransport: publish before connect');
    }
    const wire = await sealPayload(this.key, topic, new TextEncoder().encode(JSON.stringify(msg)));
    await new Promise<void>((resolve, reject) => {
      client.publish(topic, wire, { qos: 1, retain: opts.retain === true }, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  on(channel: TransportChannel, cb: TransportHandler): () => void {
    const off = this.inbox.on(channel, cb);
    const client = this.client;
    const topic = this.topics?.[channel];
    if (client !== undefined && topic !== undefined && !this.subscriptions.has(channel)) {
      this.subscriptions.set(
        channel,
        new Promise((resolve, reject) => {
          client.subscribe(topic, { qos: 1 }, (err) => {
            if (err) reject(err);
            else resolve();
          });
        }),
      );
    }
    return off;
  }

  /** Resolves once the broker has acknowledged every subscription `on()` asked for so far. */
  async subscribed(): Promise<void> {
    await Promise.all(this.subscriptions.values());
  }

  disconnect(): void {
    this.closed = true;
    this.client?.end();
  }
}
