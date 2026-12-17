/**
 * `MqttTransport` (plan v0.2 C20; DESIGN §12.5, §12.3 "Broker queueing prerequisites"; spike 4;
 * design:D112, design:D118; spec `.ai/reports/36-mqtt-live-layer-spec.md` H1-H3, H5-H7).
 *
 *   new MqttTransport({ connect, device })      connect = mqtt.js's `connect`, injected (H1)
 *   transport.connect(room, { key, creds })     key = the join code's base64url key (H2);
 *                                               creds = the join code's relay block
 *                                               {url, topicRoot?, user, pass}
 *   transport.publish(channel, msg, { retain? }) / on(channel, cb) -> off / disconnect()
 *   transport.dropped                           messages that failed to open or parse (H3)
 *   SESSION_EXPIRY_SECONDS = 2592000            (H6)
 *   MAX_PACKET_BYTES                            the advertised MQTT 5 maximumPacketSize (H6;
 *                                               C20-SEC-4)
 *   new MqttTransport({ ..., session: 'ephemeral' })   a throwaway session for `trip push`
 *                                               (C20-COR-1), clientId <persistent>-e<8 random hex>
 *                                               per connect (C20R2-COR-2)
 *   reconnectPeriod: 0, then a close              every in-flight and later publish rejects
 *                                               (C20R2-COR-1)
 *   transport.onConnect(cb) -> off              each mqtt.js reconnect (C20-COR-4)
 *   PUBACK (H8; C20-COR-3)                      only once a handler took the message, or it was
 *                                               dropped as undecryptable; never after disconnect().
 *                                               A withheld one calls handleMessage's cb with an
 *                                               error, so mqtt.js reads on (C20R2-COR-3)
 *
 * mqtt.js is replaced here by a fake `connect` returning an EventEmitter client that records the
 * options, subscriptions, publishes and `end`. The fake broker delivers a persistent session's
 * queued messages right after CONNACK, before any SUBACK, as Mosquitto does (spike 4): only a
 * transport whose message handler is attached before it connects sees them (H7). H7's named test
 * against the real Mosquitto is `packages/cli/src/mqtt-live.cli.test.ts`.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

// ---------- the module under test, read loosely so a missing export fails each test by name ----------

type Channel = 'bundle' | 'ops' | 'ack';
interface TransportLike {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  publish(channel: Channel, msg: unknown, opts?: { retain?: boolean }): Promise<void>;
  on(channel: Channel, cb: (msg: unknown) => unknown): () => void;
  disconnect(): void;
  readonly dropped: number;
}
type MqttTransportCtor = new (opts: {
  connect: unknown;
  device: string;
  session?: 'persistent' | 'ephemeral';
  reconnectPeriod?: number;
}) => TransportLike & { onConnect(cb: () => void): () => void };

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const MqttTransport = (): MqttTransportCtor => exported('MqttTransport') as MqttTransportCtor;
type Crypt = (key: string, topic: string, bytes: Uint8Array) => Promise<Uint8Array>;
const sealPayload: Crypt = (k, t, b) => (exported('sealPayload') as Crypt)(k, t, b);
const openPayload: Crypt = (k, t, b) => (exported('openPayload') as Crypt)(k, t, b);
const paddedSize = (n: number): number => (exported('paddedSize') as (b: number) => number)(n);

// ---------- fixtures ----------

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64url');
const OTHER_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 200 - i)).toString('base64url');
const ROOM = Buffer.from(Array.from({ length: 16 }, (_, i) => i + 17)).toString('base64url');
const OTHER_ROOM = Buffer.from(Array.from({ length: 16 }, (_, i) => i + 90)).toString('base64url');
const DEVICE = '01JC000000000000000000C10A';
const CREDS = { url: 'wss://relay.example.org/mqtt', user: 'example-user', pass: 'example-pass' };
const TOPICS = {
  bundle: `trip/${ROOM}/bundle`,
  ops: `trip/${ROOM}/ops`,
  ack: `trip/${ROOM}/ack`,
};
const sha8 = (room: string): string => createHash('sha256').update(room).digest('hex').slice(0, 8);

const op = (n: number): Record<string, unknown> => ({
  v: 1,
  id: `01JE${String(n).padStart(22, '0')}`,
  field: 'done',
  value: true,
});
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const sealed = async (topic: string, msg: unknown, key = KEY): Promise<Buffer> =>
  Buffer.from(await sealPayload(key, topic, utf8(JSON.stringify(msg))));

const tick = (ms = 0): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// ---------- a fake mqtt.js ----------

interface Published {
  topic: string;
  payload: Buffer;
  opts: { qos?: number; retain?: boolean };
}
interface Subscribed {
  topic: string;
  qos: number | undefined;
}

/** What one fake broker connection saw. */
interface FakeConn {
  url: string;
  opts: Record<string, unknown>;
  client: FakeClient;
  /** Whether a `message` listener was attached when CONNACK went out. */
  handlerAtConnack: boolean;
  subscribed: Subscribed[];
  published: Published[];
  ended: boolean;
  /** `end()`'s force argument, the last time it was called. */
  endForced: boolean | undefined;
}

type Cb = ((err: Error | null, result?: unknown) => void) | undefined;
const lastCb = (args: unknown[]): Cb => {
  const last = args[args.length - 1];
  return typeof last === 'function' ? (last as Cb) : undefined;
};

class FakeClient extends EventEmitter {
  connected = false;
  /** When set, a publish is recorded but never called back (no PUBACK reaches the client). */
  withholdPuback = false;
  constructor(
    private readonly conn: () => FakeConn,
    private readonly queued: { topic: string; payload: Buffer }[],
  ) {
    super();
  }

  /** CONNACK, then the session's queued messages at once, before any SUBACK (spike 4). */
  start(): void {
    setTimeout(() => {
      this.conn().handlerAtConnack = this.listenerCount('message') > 0;
      this.connected = true;
      this.emit('connect', { cmd: 'connack', sessionPresent: true, returnCode: 0 });
      for (const q of this.queued) this.deliver(q.topic, q.payload);
    }, 0);
  }

  /** mqtt.js's `manualConnect` path. */
  connect(): this {
    this.start();
    return this;
  }

  deliver(topic: string, payload: Buffer): void {
    this.emit('message', topic, payload, { topic, payload, qos: 1, cmd: 'publish' });
  }

  /**
   * mqtt.js's QoS 1 path: `message`, then `handleMessage(packet, cb)`, whose callback sends the
   * PUBACK. Returns what the callback saw so far.
   */
  deliverQos1(topic: string, payload: Buffer): { acks: (Error | null | undefined)[] } {
    const packet = { topic, payload, qos: 1, cmd: 'publish' };
    const seen: { acks: (Error | null | undefined)[] } = { acks: [] };
    this.emit('message', topic, payload, packet);
    const hm = (this as { handleMessage?: (p: unknown, cb: (e?: Error | null) => void) => void })
      .handleMessage;
    if (hm === undefined) throw new Error('fake mqtt: the transport set no handleMessage');
    hm(packet, (err) => seen.acks.push(err));
    return seen;
  }

  private record(spec: unknown, opts: unknown): { topic: string; qos: number }[] {
    const qosOf = (o: unknown): number | undefined =>
      typeof o === 'object' && o !== null ? (o as { qos?: number }).qos : undefined;
    const list: Subscribed[] = [];
    if (typeof spec === 'string') list.push({ topic: spec, qos: qosOf(opts) });
    else if (Array.isArray(spec))
      for (const t of spec) list.push({ topic: t as string, qos: qosOf(opts) });
    else if (typeof spec === 'object' && spec !== null) {
      for (const [t, o] of Object.entries(spec))
        list.push({ topic: t, qos: qosOf(o) ?? qosOf(opts) });
    }
    this.conn().subscribed.push(...list);
    return list.map((s) => ({ topic: s.topic, qos: s.qos ?? 0 }));
  }

  subscribe(spec: unknown, ...rest: unknown[]): this {
    const granted = this.record(spec, typeof rest[0] === 'function' ? undefined : rest[0]);
    const cb = lastCb(rest);
    // SUBACK comes after the queued messages.
    setTimeout(() => cb?.(null, granted), 5);
    return this;
  }

  subscribeAsync(spec: unknown, opts?: unknown): Promise<unknown> {
    const granted = this.record(spec, opts);
    return tick(5).then(() => granted);
  }

  unsubscribe(...args: unknown[]): this {
    const cb = lastCb(args);
    setTimeout(() => cb?.(null), 0);
    return this;
  }

  unsubscribeAsync(): Promise<void> {
    return tick(0);
  }

  publish(topic: string, payload: unknown, ...rest: unknown[]): this {
    const opts = (
      typeof rest[0] === 'object' && rest[0] !== null ? rest[0] : {}
    ) as Published['opts'];
    this.conn().published.push({ topic, payload: Buffer.from(payload as Uint8Array), opts });
    const cb = lastCb(rest);
    if (!this.withholdPuback) setTimeout(() => cb?.(null), 0);
    return this;
  }

  publishAsync(topic: string, payload: unknown, opts: Published['opts'] = {}): Promise<void> {
    this.conn().published.push({ topic, payload: Buffer.from(payload as Uint8Array), opts });
    return tick(0);
  }

  end(...args: unknown[]): this {
    this.conn().ended = true;
    this.conn().endForced = typeof args[0] === 'boolean' ? args[0] : undefined;
    this.connected = false;
    const cb = lastCb(args);
    setTimeout(() => cb?.(null), 0);
    return this;
  }

  endAsync(): Promise<void> {
    this.conn().ended = true;
    this.connected = false;
    return tick(0);
  }
}

/** A fake mqtt.js `connect`; `queued` is what the broker holds for the session. */
function fakeMqtt(queued: { topic: string; payload: Buffer }[] = []): {
  connect: (url: string, opts?: Record<string, unknown>) => FakeClient;
  conns: FakeConn[];
} {
  const conns: FakeConn[] = [];
  const connect = (url: string, opts: Record<string, unknown> = {}): FakeClient => {
    const holder: { conn?: FakeConn } = {};
    const client = new FakeClient(() => {
      if (holder.conn === undefined) throw new Error('fake mqtt: no connection');
      return holder.conn;
    }, queued);
    const conn: FakeConn = {
      url,
      opts,
      client,
      handlerAtConnack: false,
      subscribed: [],
      published: [],
      ended: false,
      endForced: undefined,
    };
    holder.conn = conn;
    conns.push(conn);
    if (opts['manualConnect'] !== true) client.start();
    return client;
  };
  return { connect, conns };
}

const only = (conns: FakeConn[]): FakeConn => {
  expect(conns).toHaveLength(1);
  const c = conns[0];
  if (c === undefined) throw new Error('no connection');
  return c;
};

async function connected(
  queued: { topic: string; payload: Buffer }[] = [],
  creds: Record<string, unknown> = CREDS,
): Promise<{ t: TransportLike; conn: FakeConn; conns: FakeConn[] }> {
  const fake = fakeMqtt(queued);
  const Ctor = MqttTransport();
  const t = new Ctor({ connect: fake.connect, device: DEVICE });
  await t.connect(ROOM, { key: KEY, creds });
  return { t, conn: only(fake.conns), conns: fake.conns };
}

// ---------- tests ----------

describe('MqttTransport: exports (H1, H6)', () => {
  it('core exports the MqttTransport class and SESSION_EXPIRY_SECONDS = 2592000 (30 days)', () => {
    expect(typeof MqttTransport()).toBe('function');
    expect(exported('SESSION_EXPIRY_SECONDS')).toBe(2592000);
  });
});

describe('MqttTransport: connect options, the queueing prerequisites (H5, H6; DESIGN §12.3)', () => {
  it('connects to the relay url with MQTT 5, clean: false and a non-zero sessionExpiryInterval', async () => {
    const { conn } = await connected();
    expect(conn.url).toBe(CREDS.url);
    expect(conn.opts['protocolVersion']).toBe(5);
    expect(conn.opts['clean']).toBe(false);
    const props = conn.opts['properties'] as { sessionExpiryInterval?: number } | undefined;
    expect(props?.sessionExpiryInterval).toBe(2592000);
  });

  it('the clientId is trip-<device ulid>-<first 8 hex of SHA-256(room)>', async () => {
    const { conn } = await connected();
    expect(conn.opts['clientId']).toBe(`trip-${DEVICE}-${sha8(ROOM)}`);
  });

  it('the clientId is fixed across runs of one pairing and rotates with the room (re-pairing)', async () => {
    const a = fakeMqtt();
    const b = fakeMqtt();
    const c = fakeMqtt();
    const Ctor = MqttTransport();
    await new Ctor({ connect: a.connect, device: DEVICE }).connect(ROOM, {
      key: KEY,
      creds: CREDS,
    });
    await new Ctor({ connect: b.connect, device: DEVICE }).connect(ROOM, {
      key: KEY,
      creds: CREDS,
    });
    await new Ctor({ connect: c.connect, device: DEVICE }).connect(OTHER_ROOM, {
      key: KEY,
      creds: CREDS,
    });
    const idA = only(a.conns).opts['clientId'];
    expect(only(b.conns).opts['clientId']).toBe(idA);
    expect(only(c.conns).opts['clientId']).not.toBe(idA);
    expect(only(c.conns).opts['clientId']).toBe(`trip-${DEVICE}-${sha8(OTHER_ROOM)}`);
  });

  it('passes the relay user and pass as the MQTT username and password', async () => {
    const { conn } = await connected();
    expect(conn.opts['username']).toBe(CREDS.user);
    expect(conn.opts['password']).toBe(CREDS.pass);
  });

  it('subscribes to the room topic for a channel at QoS 1, and every subscription is QoS 1', async () => {
    const { t, conn } = await connected();
    t.on('ops', () => undefined);
    await tick(20);
    expect(conn.subscribed.map((s) => s.topic)).toContain(TOPICS.ops);
    expect(conn.subscribed.length).toBeGreaterThan(0);
    for (const s of conn.subscribed) expect(s.qos, s.topic).toBe(1);
  });

  it("takes the topics from the relay block's topicRoot when it has one", async () => {
    const { t, conn } = await connected([], { ...CREDS, topicRoot: 'example-root' });
    t.on('ops', () => undefined);
    await t.publish('ops', op(1));
    await tick(20);
    expect(conn.subscribed.map((s) => s.topic)).toContain(`example-root/${ROOM}/ops`);
    expect(conn.published[0]?.topic).toBe(`example-root/${ROOM}/ops`);
  });
});

describe('MqttTransport: the connect()-then-on() order (H7; DESIGN §12.5; spike 4)', () => {
  it('its message handler is attached before the broker sends CONNACK', async () => {
    const { conn } = await connected();
    expect(conn.handlerAtConnack).toBe(true);
  });

  it('queued ops delivered with CONNACK, before SUBACK, reach a handler registered right after connect() resolves, in order', async () => {
    const queued = [
      { topic: TOPICS.ops, payload: await sealed(TOPICS.ops, op(1)) },
      { topic: TOPICS.ops, payload: await sealed(TOPICS.ops, op(2)) },
      { topic: TOPICS.ops, payload: await sealed(TOPICS.ops, op(3)) },
    ];
    const { t } = await connected(queued);
    const got: unknown[] = [];
    t.on('ops', (m) => got.push(m));
    await tick(20);
    expect(got).toEqual([op(1), op(2), op(3)]);
  });

  it('buffers per channel: a queued bundle waits for on("bundle") and never reaches the ops handler', async () => {
    const bundle = { format: 1, version: 'v-example', files: {} };
    const queued = [
      { topic: TOPICS.bundle, payload: await sealed(TOPICS.bundle, bundle) },
      { topic: TOPICS.ops, payload: await sealed(TOPICS.ops, op(1)) },
    ];
    const { t } = await connected(queued);
    const ops: unknown[] = [];
    const bundles: unknown[] = [];
    t.on('ops', (m) => ops.push(m));
    await tick(20);
    expect(ops).toEqual([op(1)]);
    expect(bundles).toEqual([]);
    t.on('bundle', (m) => bundles.push(m));
    await tick(20);
    expect(bundles).toEqual([bundle]);
    expect(ops).toEqual([op(1)]);
  });

  it('after the first on(), live messages go straight to the handler, after the replayed ones', async () => {
    const { t, conn } = await connected([
      { topic: TOPICS.ops, payload: await sealed(TOPICS.ops, op(1)) },
    ]);
    const got: unknown[] = [];
    t.on('ops', (m) => got.push(m));
    await tick(10);
    conn.client.deliver(TOPICS.ops, await sealed(TOPICS.ops, op(2)));
    await tick(20);
    expect(got).toEqual([op(1), op(2)]);
  });

  it('the function on() returns unregisters the handler', async () => {
    const { t, conn } = await connected();
    const got: unknown[] = [];
    const off = t.on('ops', (m) => got.push(m));
    conn.client.deliver(TOPICS.ops, await sealed(TOPICS.ops, op(1)));
    await tick(20);
    off();
    conn.client.deliver(TOPICS.ops, await sealed(TOPICS.ops, op(2)));
    await tick(20);
    expect(got).toEqual([op(1)]);
  });
});

describe('MqttTransport: the wire (H3; DESIGN §12.4, §12.5, §10 padding steps)', () => {
  it('publish("ops") sends sealed UTF-8 JSON on the ops topic at QoS 1, not retained, padded to its step', async () => {
    const { t, conn } = await connected();
    await t.publish('ops', op(7));
    const p = conn.published[0];
    expect(p?.topic).toBe(TOPICS.ops);
    expect(p?.opts.qos).toBe(1);
    expect(p?.opts.retain ?? false).toBe(false);
    const plain = JSON.stringify(op(7));
    expect(p?.payload.length).toBe(paddedSize(utf8(plain).length));
    const opened = await openPayload(KEY, TOPICS.ops, new Uint8Array(p?.payload ?? []));
    expect(JSON.parse(new TextDecoder().decode(opened))).toEqual(op(7));
  });

  it('publish("bundle", msg, {retain: true}) sends the sealed bundle retained at QoS 1 on the bundle topic', async () => {
    const { t, conn } = await connected();
    const bundle = {
      format: 1,
      version: 'v-example',
      files: { 'a.json': { x: 'y'.repeat(3000) } },
    };
    await t.publish('bundle', bundle, { retain: true });
    const p = conn.published[0];
    expect(p?.topic).toBe(TOPICS.bundle);
    expect(p?.opts.qos).toBe(1);
    expect(p?.opts.retain).toBe(true);
    expect(p?.payload.length).toBe(paddedSize(utf8(JSON.stringify(bundle)).length));
    const opened = await openPayload(KEY, TOPICS.bundle, new Uint8Array(p?.payload ?? []));
    expect(JSON.parse(new TextDecoder().decode(opened))).toEqual(bundle);
  });

  it('publish("ack") sends {ids} on the ack topic at QoS 1', async () => {
    const { t, conn } = await connected();
    await t.publish('ack', { ids: ['01JE0000000000000000000001'] });
    const p = conn.published[0];
    expect(p?.topic).toBe(TOPICS.ack);
    expect(p?.opts.qos).toBe(1);
    const opened = await openPayload(KEY, TOPICS.ack, new Uint8Array(p?.payload ?? []));
    expect(JSON.parse(new TextDecoder().decode(opened))).toEqual({
      ids: ['01JE0000000000000000000001'],
    });
  });

  it('a received message opens and parses to the object that was published', async () => {
    const { t, conn } = await connected();
    const got: unknown[] = [];
    t.on('ack', (m) => got.push(m));
    conn.client.deliver(TOPICS.ack, await sealed(TOPICS.ack, { ids: ['x'] }));
    await tick(20);
    expect(got).toEqual([{ ids: ['x'] }]);
  });

  it('drops and counts what fails to open or parse: garbage, the wrong key, another topic, non-JSON', async () => {
    const { t, conn } = await connected();
    const got: unknown[] = [];
    t.on('ops', (m) => got.push(m));
    expect(t.dropped).toBe(0);
    conn.client.deliver(TOPICS.ops, Buffer.from('not a sealed payload at all, just bytes'));
    conn.client.deliver(TOPICS.ops, await sealed(TOPICS.ops, op(1), OTHER_KEY));
    // Sealed for the bundle topic, replayed on ops: the topic is the associated data.
    conn.client.deliver(TOPICS.ops, await sealed(TOPICS.bundle, op(2)));
    conn.client.deliver(
      TOPICS.ops,
      Buffer.from(await sealPayload(KEY, TOPICS.ops, utf8('{not json'))),
    );
    conn.client.deliver(TOPICS.ops, await sealed(TOPICS.ops, op(3)));
    await tick(50);
    expect(got).toEqual([op(3)]);
    expect(t.dropped).toBe(4);
  });

  it("ignores a message on another room's topic", async () => {
    const { t, conn } = await connected();
    const got: unknown[] = [];
    t.on('ops', (m) => got.push(m));
    const other = `trip/${OTHER_ROOM}/ops`;
    conn.client.deliver(other, await sealed(other, op(1)));
    await tick(20);
    expect(got).toEqual([]);
  });
});

describe('MqttTransport: disconnect', () => {
  it('disconnect() ends the mqtt client', async () => {
    const { t, conn } = await connected();
    t.disconnect();
    await tick(10);
    expect(conn.ended).toBe(true);
  });
});

describe('MqttTransport: maximumPacketSize (H6; C20-SEC-4)', () => {
  it('advertises MAX_PACKET_BYTES as MQTT 5 maximumPacketSize: room for the biggest bundle the budget lets through, not much more', async () => {
    const { conn } = await connected();
    const max = exported('MAX_PACKET_BYTES') as number;
    const fail = exported('BUNDLE_FAIL_BYTES') as number;
    const overhead = exported('WIRE_OVERHEAD') as number;
    const props = conn.opts['properties'] as { maximumPacketSize?: number } | undefined;
    expect(props?.maximumPacketSize).toBe(max);
    expect(max).toBeGreaterThan(fail + overhead);
    expect(max).toBeLessThan(fail + 65536);
    // The largest padded bundle `trip push` lets through is BUNDLE_FAIL_BYTES on the wire.
    expect(paddedSize(fail - 32)).toBeLessThanOrEqual(max);
  });
});

describe('MqttTransport: session modes (H5, H6; C20-COR-1)', () => {
  it("session: 'persistent' (the default) keeps clean: false, the 30-day expiry and the plain clientId", async () => {
    const fake = fakeMqtt();
    await new (MqttTransport())({
      connect: fake.connect,
      device: DEVICE,
      session: 'persistent',
    }).connect(ROOM, { key: KEY, creds: CREDS });
    const conn = only(fake.conns);
    expect(conn.opts['clientId']).toBe(`trip-${DEVICE}-${sha8(ROOM)}`);
    expect(conn.opts['clean']).toBe(false);
    const props = conn.opts['properties'] as { sessionExpiryInterval?: number } | undefined;
    expect(props?.sessionExpiryInterval).toBe(2592000);
  });

  it("session: 'ephemeral' connects as <clientId>-e<8 random hex> with clean: true and sessionExpiryInterval 0", async () => {
    const fake = fakeMqtt();
    await new (MqttTransport())({
      connect: fake.connect,
      device: DEVICE,
      session: 'ephemeral',
    }).connect(ROOM, { key: KEY, creds: CREDS });
    const conn = only(fake.conns);
    expect(conn.opts['clientId']).toMatch(
      new RegExp(`^trip-${DEVICE}-${sha8(ROOM)}-e[0-9a-f]{8}$`),
    );
    expect(conn.opts['clean']).toBe(true);
    expect(conn.opts['protocolVersion']).toBe(5);
    const props = conn.opts['properties'] as
      { sessionExpiryInterval?: number; maximumPacketSize?: number } | undefined;
    expect(props?.sessionExpiryInterval).toBe(0);
    expect(props?.maximumPacketSize).toBe(exported('MAX_PACKET_BYTES'));
  });

  it('two ephemeral sessions of one pairing get different clientIds, so overlapping runs never take over each other (C20R2-COR-2)', async () => {
    const fake = fakeMqtt();
    const ids = new Set<unknown>();
    for (let i = 0; i < 4; i++) {
      await new (MqttTransport())({
        connect: fake.connect,
        device: DEVICE,
        session: 'ephemeral',
      }).connect(ROOM, { key: KEY, creds: CREDS });
    }
    for (const c of fake.conns) ids.add(c.opts['clientId']);
    expect(ids.size).toBe(4);
    expect(ids.has(`trip-${DEVICE}-${sha8(ROOM)}`)).toBe(false);
  });
});

describe('MqttTransport: a close with reconnecting off fails what is in flight (C20R2-COR-1)', () => {
  async function ephemeral(): Promise<{ t: TransportLike; conn: FakeConn }> {
    const fake = fakeMqtt();
    const t = new (MqttTransport())({
      connect: fake.connect,
      device: DEVICE,
      session: 'ephemeral',
      reconnectPeriod: 0,
    });
    await t.connect(ROOM, { key: KEY, creds: CREDS });
    return { t, conn: only(fake.conns) };
  }

  it('a close after the PUBLISH and before its PUBACK rejects the publish and force-ends the client', async () => {
    const { t, conn } = await ephemeral();
    conn.client.withholdPuback = true;
    const outcome = t.publish('bundle', { version: 'v-example' }, { retain: true }).then(
      () => 'resolved',
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    await tick(10);
    expect(conn.published).toHaveLength(1);
    conn.client.connected = false;
    conn.client.emit('close');
    const result = await Promise.race([outcome, tick(200).then(() => 'still pending')]);
    expect(result).toMatch(/closed before the broker acknowledged/);
    expect(conn.ended).toBe(true);
    expect(conn.endForced).toBe(true);
  });

  it('a publish after such a close rejects at once', async () => {
    const { t, conn } = await ephemeral();
    conn.client.emit('close');
    await expect(t.publish('ack', { ids: ['x'] })).rejects.toThrow(/closed before the broker/);
    expect(conn.published).toEqual([]);
  });

  it('with reconnecting on (the default), a close leaves an in-flight publish to mqtt.js', async () => {
    const { t, conn } = await connected();
    conn.client.withholdPuback = true;
    let settled = false;
    void t.publish('ops', op(1)).then(
      () => (settled = true),
      () => (settled = true),
    );
    await tick(10);
    conn.client.emit('close');
    await tick(50);
    expect(settled).toBe(false);
    expect(conn.ended).toBe(false);
  });
});

describe('MqttTransport: onConnect, each reconnect (C20-COR-4)', () => {
  it("calls the callback on each mqtt.js 'connect' after the one that resolved connect(), until off()", async () => {
    const fake = fakeMqtt();
    const t = new (MqttTransport())({ connect: fake.connect, device: DEVICE });
    await t.connect(ROOM, { key: KEY, creds: CREDS });
    const conn = only(fake.conns);
    let calls = 0;
    const off = t.onConnect(() => {
      calls++;
    });
    expect(calls).toBe(0);
    conn.client.emit('connect', { cmd: 'connack', sessionPresent: true, returnCode: 0 });
    expect(calls).toBe(1);
    conn.client.emit('connect', { cmd: 'connack', sessionPresent: true, returnCode: 0 });
    expect(calls).toBe(2);
    off();
    conn.client.emit('connect', { cmd: 'connack', sessionPresent: true, returnCode: 0 });
    expect(calls).toBe(2);
  });

  it('a callback registered before connect() is not called for the first connect', async () => {
    const fake = fakeMqtt();
    const t = new (MqttTransport())({ connect: fake.connect, device: DEVICE });
    let calls = 0;
    t.onConnect(() => {
      calls++;
    });
    await t.connect(ROOM, { key: KEY, creds: CREDS });
    await tick(10);
    expect(calls).toBe(0);
    only(fake.conns).client.emit('connect', { cmd: 'connack', returnCode: 0 });
    expect(calls).toBe(1);
  });
});

/**
 * No PUBACK, but the callback ran (C20R2-COR-3): mqtt.js's QoS 1 path sends the PUBACK only on a
 * callback without an error, and moves to the connection's next packet on either.
 */
function expectWithheld(acks: (Error | null | undefined)[]): void {
  expect(acks).toHaveLength(1);
  expect(acks[0]).toBeInstanceOf(Error);
}

describe('MqttTransport: the PUBACK goes only for a message a handler took (H8; C20-COR-3)', () => {
  it('a message a handler took is acknowledged once the handler settles', async () => {
    const { t, conn } = await connected();
    let release: () => void = () => undefined;
    t.on('ops', () => new Promise<void>((resolve) => (release = resolve)));
    const seen = conn.client.deliverQos1(TOPICS.ops, await sealed(TOPICS.ops, op(1)));
    await tick(20);
    expect(seen.acks).toEqual([]);
    release();
    await tick(10);
    expect(seen.acks).toEqual([undefined]);
  });

  it('an undecryptable or unparseable message is acknowledged and counted (H3)', async () => {
    const { t, conn } = await connected();
    t.on('ops', () => undefined);
    const garbage = conn.client.deliverQos1(TOPICS.ops, Buffer.from('just bytes'));
    const notJson = conn.client.deliverQos1(
      TOPICS.ops,
      Buffer.from(await sealPayload(KEY, TOPICS.ops, utf8('{not json'))),
    );
    await tick(30);
    expect(garbage.acks).toEqual([undefined]);
    expect(notJson.acks).toEqual([undefined]);
    expect(t.dropped).toBe(2);
  });

  it('disconnect() force-closes the client (end(true)), so nothing in flight is acknowledged', async () => {
    const { t, conn } = await connected();
    t.disconnect();
    expect(conn.ended).toBe(true);
    expect(conn.endForced).toBe(true);
  });

  it('a message still being opened at disconnect() reaches no handler and is never acknowledged', async () => {
    const { t, conn } = await connected();
    const got: unknown[] = [];
    t.on('ops', (m) => got.push(m));
    const seen = conn.client.deliverQos1(TOPICS.ops, await sealed(TOPICS.ops, op(1)));
    t.disconnect();
    await tick(30);
    expect(got).toEqual([]);
    expectWithheld(seen.acks);
  });

  it('a message arriving after disconnect() reaches no handler and is never acknowledged', async () => {
    const { t, conn } = await connected();
    const got: unknown[] = [];
    t.on('ops', (m) => got.push(m));
    t.disconnect();
    const seen = conn.client.deliverQos1(TOPICS.ops, await sealed(TOPICS.ops, op(1)));
    await tick(30);
    expect(got).toEqual([]);
    expectWithheld(seen.acks);
  });

  it('a message on a channel whose handlers were all removed (off()) is never acknowledged', async () => {
    const { t, conn } = await connected();
    const off = t.on('ops', () => undefined);
    const first = conn.client.deliverQos1(TOPICS.ops, await sealed(TOPICS.ops, op(1)));
    await tick(20);
    expect(first.acks).toEqual([undefined]);
    off();
    const second = conn.client.deliverQos1(TOPICS.ops, await sealed(TOPICS.ops, op(2)));
    await tick(30);
    expectWithheld(second.acks);
  });

  it('a buffered message (no on() yet) is acknowledged only once its channel gets a handler', async () => {
    const { t, conn } = await connected();
    const seen = conn.client.deliverQos1(TOPICS.ack, await sealed(TOPICS.ack, { ids: ['x'] }));
    await tick(20);
    expect(seen.acks).toEqual([]);
    t.on('ack', () => undefined);
    await tick(20);
    expect(seen.acks).toEqual([undefined]);
  });
});
