/**
 * The `Transport` interface and its in-memory fake (plan v0.2 C20; DESIGN §12.5, §21 phase 1
 * "a fake `Source` and `Transport`"; design:D118; spec `.ai/reports/36-mqtt-live-layer-spec.md` H1).
 *
 *   const broker = new FakeBroker();
 *   const t = new FakeTransport({ broker, clientId });
 *   await t.connect(room, { key }); t.publish(channel, msg, { retain? }); t.on(channel, cb) -> off
 *   t.disconnect();
 *
 * Two fakes on one broker see each other. The broker keeps semantics close to Mosquitto's for the
 * cases the tests need: the retained bundle per room (the latest replaces the earlier), a queue per
 * clientId for a session that connected before and is offline now (QoS 1, persistent session),
 * nothing queued for a clientId that never connected, rooms isolated. Like `MqttTransport`, a
 * fake buffers what arrives per channel until the first `on()` for that channel (H7).
 */
import { describe, expect, it } from 'vitest';
import type { Transport, TransportChannel } from './index.js';
import * as core from './index.js';

interface FakeBrokerLike {
  readonly __brand?: never;
}
type FakeTransportCtor = new (opts: { broker: FakeBrokerLike; clientId: string }) => Transport;

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const newBroker = (): FakeBrokerLike => {
  const Ctor = exported('FakeBroker') as new () => FakeBrokerLike;
  return new Ctor();
};
const fake = (broker: FakeBrokerLike, clientId: string): Transport => {
  const Ctor = exported('FakeTransport') as FakeTransportCtor;
  return new Ctor({ broker, clientId });
};

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64url');
const ROOM = 'room-a';
const OTHER_ROOM = 'room-b';
const op = (n: number): Record<string, unknown> => ({ v: 1, id: `op-${String(n)}` });

const tick = (ms = 0): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function collect(t: Transport, channel: TransportChannel): unknown[] {
  const got: unknown[] = [];
  t.on(channel, (m) => got.push(m));
  return got;
}

describe('FakeTransport (H1): two fakes on one broker', () => {
  it('an op published by one reaches the other, as an equal object', async () => {
    const broker = newBroker();
    const phone = fake(broker, 'phone');
    const cli = fake(broker, 'cli');
    await phone.connect(ROOM, { key: KEY });
    await cli.connect(ROOM, { key: KEY });
    const got = collect(cli, 'ops');
    await phone.publish('ops', op(1));
    await tick();
    expect(got).toEqual([op(1)]);
  });

  it('rooms are isolated: an op in another room is not delivered', async () => {
    const broker = newBroker();
    const phone = fake(broker, 'phone');
    const cli = fake(broker, 'cli');
    await phone.connect(OTHER_ROOM, { key: KEY });
    await cli.connect(ROOM, { key: KEY });
    const got = collect(cli, 'ops');
    await phone.publish('ops', op(1));
    await tick();
    expect(got).toEqual([]);
  });

  it('channels are separate: an ack is not delivered to an ops handler', async () => {
    const broker = newBroker();
    const a = fake(broker, 'a');
    const b = fake(broker, 'b');
    await a.connect(ROOM, { key: KEY });
    await b.connect(ROOM, { key: KEY });
    const ops = collect(b, 'ops');
    const acks = collect(b, 'ack');
    await a.publish('ack', { ids: ['op-1'] });
    await tick();
    expect(ops).toEqual([]);
    expect(acks).toEqual([{ ids: ['op-1'] }]);
  });

  it('on() returns a function that unregisters the handler', async () => {
    const broker = newBroker();
    const a = fake(broker, 'a');
    const b = fake(broker, 'b');
    await a.connect(ROOM, { key: KEY });
    await b.connect(ROOM, { key: KEY });
    const got: unknown[] = [];
    const off = b.on('ops', (m) => got.push(m));
    await a.publish('ops', op(1));
    await tick();
    off();
    await a.publish('ops', op(2));
    await tick();
    expect(got).toEqual([op(1)]);
  });
});

describe('FakeTransport (H1): the retained bundle', () => {
  it('a retained bundle reaches a client that connects later', async () => {
    const broker = newBroker();
    const cli = fake(broker, 'cli');
    await cli.connect(ROOM, { key: KEY });
    await cli.publish('bundle', { version: 'v1' }, { retain: true });
    cli.disconnect();
    const phone = fake(broker, 'phone');
    await phone.connect(ROOM, { key: KEY });
    const got = collect(phone, 'bundle');
    await tick();
    expect(got).toEqual([{ version: 'v1' }]);
  });

  it('a later retained bundle replaces the earlier one', async () => {
    const broker = newBroker();
    const cli = fake(broker, 'cli');
    await cli.connect(ROOM, { key: KEY });
    await cli.publish('bundle', { version: 'v1' }, { retain: true });
    await cli.publish('bundle', { version: 'v2' }, { retain: true });
    const phone = fake(broker, 'phone');
    await phone.connect(ROOM, { key: KEY });
    const got = collect(phone, 'bundle');
    await tick();
    expect(got).toEqual([{ version: 'v2' }]);
  });

  it('a message published without retain does not reach a client that connects later for the first time', async () => {
    const broker = newBroker();
    const phone = fake(broker, 'phone');
    await phone.connect(ROOM, { key: KEY });
    await phone.publish('ops', op(1));
    await phone.publish('bundle', { version: 'v1' });
    const cli = fake(broker, 'cli');
    await cli.connect(ROOM, { key: KEY });
    const ops = collect(cli, 'ops');
    const bundles = collect(cli, 'bundle');
    await tick();
    expect(ops).toEqual([]);
    expect(bundles).toEqual([]);
  });
});

describe('FakeTransport (H1, H7): the per-clientId queue of a persistent session', () => {
  it('ops published while a known clientId is offline reach it, in order, on a handler registered after it reconnects', async () => {
    const broker = newBroker();
    const first = fake(broker, 'cli');
    await first.connect(ROOM, { key: KEY });
    first.disconnect();
    const phone = fake(broker, 'phone');
    await phone.connect(ROOM, { key: KEY });
    await phone.publish('ops', op(1));
    await phone.publish('ops', op(2));
    const again = fake(broker, 'cli');
    await again.connect(ROOM, { key: KEY });
    await tick();
    const got = collect(again, 'ops');
    await tick();
    expect(got).toEqual([op(1), op(2)]);
  });

  it('the queue is per clientId: another clientId that never connected gets none of it', async () => {
    const broker = newBroker();
    const cli = fake(broker, 'cli');
    await cli.connect(ROOM, { key: KEY });
    cli.disconnect();
    const phone = fake(broker, 'phone');
    await phone.connect(ROOM, { key: KEY });
    await phone.publish('ops', op(1));
    const stranger = fake(broker, 'stranger');
    await stranger.connect(ROOM, { key: KEY });
    const got = collect(stranger, 'ops');
    await tick();
    expect(got).toEqual([]);
  });

  it('a drained queue is not delivered twice', async () => {
    const broker = newBroker();
    const first = fake(broker, 'cli');
    await first.connect(ROOM, { key: KEY });
    first.disconnect();
    const phone = fake(broker, 'phone');
    await phone.connect(ROOM, { key: KEY });
    await phone.publish('ops', op(1));
    const second = fake(broker, 'cli');
    await second.connect(ROOM, { key: KEY });
    const got2 = collect(second, 'ops');
    await tick();
    second.disconnect();
    const third = fake(broker, 'cli');
    await third.connect(ROOM, { key: KEY });
    const got3 = collect(third, 'ops');
    await tick();
    expect(got2).toEqual([op(1)]);
    expect(got3).toEqual([]);
  });
});
