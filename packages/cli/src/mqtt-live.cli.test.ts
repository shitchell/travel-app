/**
 * `MqttTransport` against a real local Mosquitto (plan v0.2 C20 Acceptance; DESIGN §12.5's
 * named test, §12.3 "Broker queueing prerequisites"; spike 4; spec H5-H7, H11).
 *
 * Core's `MqttTransport` with mqtt.js's `connect` injected (H1), as the CLI passes it, on the
 * broker's websockets listener (the relay URL a join code may carry is ws(s)/http(s) only).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as core from '@trip/core';
import { startMosquitto, type Mosquitto } from '../../../tests/support/mosquitto.js';
import { sleep } from '../../../tests/support/relay.js';

type Channel = 'bundle' | 'ops' | 'ack';
interface TransportLike {
  connect(room: string, opts: { key: string; creds?: unknown }): Promise<void>;
  publish(channel: Channel, msg: unknown, opts?: { retain?: boolean }): Promise<void>;
  on(channel: Channel, cb: (msg: unknown) => void): () => void;
  disconnect(): void;
  readonly dropped: number;
}
type Ctor = new (opts: { connect: unknown; device: string }) => TransportLike;

const mqttConnect = async (): Promise<unknown> => (await import('mqtt')).connect;

async function transport(device: string): Promise<TransportLike> {
  const C = (core as unknown as { MqttTransport?: Ctor }).MqttTransport;
  if (C === undefined) throw new Error('@trip/core does not export MqttTransport yet');
  return new C({ connect: await mqttConnect(), device });
}

const PHONE = '01JC000000000000000000PA01';
const CLI = '01JC000000000000000000C11A';
const randomB64 = (n: number): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString('base64url');

let broker: Mosquitto;
beforeAll(async () => {
  broker = await startMosquitto();
});
afterAll(async () => {
  await broker.stop();
});

const relay = (): { url: string; user: string; pass: string } => ({
  url: broker.wsUrl,
  user: 'example-relay-user',
  pass: 'example-relay-pass',
});

async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(25);
}

const op = (n: number): Record<string, unknown> => ({
  v: 1,
  id: `01JE${String(n).padStart(22, '0')}`,
  dev: PHONE,
  actor: '~demo',
  field: 'done',
  value: true,
});

describe('MqttTransport on a real Mosquitto (H7: DESIGN §12.5 named test)', () => {
  it('a queued op reaches a handler registered right after connect() resolves', async () => {
    const room = randomB64(16);
    const key = randomB64(32);
    // The CLI's first run makes its persistent session (and its ops subscription), then leaves.
    const first = await transport(CLI);
    await first.connect(room, { key, creds: relay() });
    first.on('ops', () => undefined);
    await sleep(300);
    first.disconnect();
    await sleep(300);

    // The phone publishes while the CLI is offline: the broker queues it for the CLI's session.
    const phone = await transport(PHONE);
    await phone.connect(room, { key, creds: relay() });
    await phone.publish('ops', op(1));
    await phone.publish('ops', op(2));
    phone.disconnect();
    await sleep(200);

    // The CLI comes back; the broker sends the queue with CONNACK, before SUBACK.
    const again = await transport(CLI);
    await again.connect(room, { key, creds: relay() });
    const got: unknown[] = [];
    again.on('ops', (m) => got.push(m));
    await until(() => got.length >= 2);
    again.disconnect();
    expect(got).toEqual([op(1), op(2)]);
  }, 30_000);

  it('a retained bundle reaches a client that connects after it was published', async () => {
    const room = randomB64(16);
    const key = randomB64(32);
    const bundle = { format: 1, version: 'v-example', files: {}, overlays: {} };
    const cli = await transport(CLI);
    await cli.connect(room, { key, creds: relay() });
    await cli.publish('bundle', bundle, { retain: true });
    cli.disconnect();
    await sleep(200);
    const phone = await transport(PHONE);
    await phone.connect(room, { key, creds: relay() });
    const got: unknown[] = [];
    phone.on('bundle', (m) => got.push(m));
    await until(() => got.length >= 1);
    phone.disconnect();
    expect(got[0]).toEqual(bundle);
  }, 30_000);

  it('a live op between two connected clients arrives as the object published', async () => {
    const room = randomB64(16);
    const key = randomB64(32);
    const cli = await transport(CLI);
    await cli.connect(room, { key, creds: relay() });
    const got: unknown[] = [];
    cli.on('ops', (m) => got.push(m));
    await sleep(300);
    const phone = await transport(PHONE);
    await phone.connect(room, { key, creds: relay() });
    await phone.publish('ops', op(9));
    await until(() => got.length >= 1);
    phone.disconnect();
    cli.disconnect();
    expect(got).toEqual([op(9)]);
  }, 30_000);

  it('a receiver with another key drops and counts the op instead of delivering it', async () => {
    const room = randomB64(16);
    const cli = await transport(CLI);
    await cli.connect(room, { key: randomB64(32), creds: relay() });
    const got: unknown[] = [];
    cli.on('ops', (m) => got.push(m));
    await sleep(300);
    const phone = await transport(PHONE);
    await phone.connect(room, { key: randomB64(32), creds: relay() });
    await phone.publish('ops', op(3));
    await until(() => cli.dropped >= 1);
    phone.disconnect();
    cli.disconnect();
    expect(got).toEqual([]);
    expect(cli.dropped).toBe(1);
  }, 30_000);
});

describe('MqttTransport on a real Mosquitto: a withheld PUBACK leaves the connection reading (C20R2-COR-3)', () => {
  it('after an op with no handler (off()), the same connection still reads its own PUBACKs and raises no error', async () => {
    const room = randomB64(16);
    const key = randomB64(32);
    const { connect } = await import('mqtt');
    const errors: unknown[] = [];
    const watched = (url: string, opts: never): unknown => {
      const client = connect(url, opts);
      client.on('error', (err) => errors.push(err));
      return client;
    };
    const C = (core as unknown as { MqttTransport?: Ctor }).MqttTransport;
    if (C === undefined) throw new Error('@trip/core does not export MqttTransport yet');
    const cli = new C({ connect: watched, device: CLI });
    await cli.connect(room, { key, creds: relay() });
    const got: unknown[] = [];
    const off = cli.on('ops', (m) => got.push(m));
    await sleep(300);
    off();

    const phone = await transport(PHONE);
    await phone.connect(room, { key, creds: relay() });
    await phone.publish('ops', op(1));
    await sleep(300);

    // The held op was the connection's last incoming packet; this publish's PUBACK comes after it.
    const outcome = await Promise.race([
      cli.publish('ack', { ids: ['x'] }).then(() => 'acked'),
      sleep(3000).then(() => 'stalled'),
    ]);
    cli.disconnect();
    phone.disconnect();
    expect(got).toEqual([]);
    expect(outcome).toBe('acked');
    expect(errors).toEqual([]);
  }, 20_000);
});
