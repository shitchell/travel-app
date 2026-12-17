/**
 * The test broker helper, `tests/support/mosquitto.ts` (plan v0.2 C20; spec H11; DESIGN §12.1).
 * It runs a byte-identical copy of the broker binary (H11a: outside the packaged binary's
 * AppArmor profile) on its own free ports with its own config and persistence; a missing binary
 * is a failure, never a skip (BUILD 5.4; CI installs it, D2-23).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOSQUITTO_BIN, startMosquitto } from '../../../tests/support/mosquitto.js';

const accepts = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => {
      s.destroy();
      resolve(false);
    });
  });

describe('tests/support/mosquitto.ts (H11)', () => {
  it('the broker binary is MOSQUITTO_BIN, else mosquitto on PATH, else /usr/sbin/mosquitto, and it exists', () => {
    const override = process.env['MOSQUITTO_BIN'];
    if (override !== undefined) expect(MOSQUITTO_BIN).toBe(override);
    else expect(MOSQUITTO_BIN).toMatch(/\/mosquitto$/);
    expect(existsSync(MOSQUITTO_BIN), `${MOSQUITTO_BIN} must be installed`).toBe(true);
  });

  it('runs a byte-identical copy of the binary from its own temp dir, not the packaged path (H11a)', async () => {
    const broker = await startMosquitto();
    try {
      expect(dirname(broker.bin)).toBe(broker.dir);
      expect(broker.bin).not.toBe(MOSQUITTO_BIN);
      expect(readFileSync(broker.bin).equals(readFileSync(MOSQUITTO_BIN))).toBe(true);
      expect(statSync(broker.bin).mode & 0o111).not.toBe(0);
    } finally {
      await broker.stop();
    }
  });

  it('starts a broker with an MQTT and a websockets listener on 127.0.0.1, both accepting', async () => {
    const broker = await startMosquitto();
    try {
      expect(broker.mqttUrl).toBe(`mqtt://127.0.0.1:${String(broker.port)}`);
      expect(broker.wsUrl).toBe(`ws://127.0.0.1:${String(broker.wsPort)}`);
      expect(broker.port).not.toBe(broker.wsPort);
      expect(broker.port).not.toBe(1883);
      expect(await accepts(broker.port)).toBe(true);
      expect(await accepts(broker.wsPort)).toBe(true);
    } finally {
      await broker.stop();
    }
  });

  it('writes its own config: persistence in its temp dir, anonymous access, websockets', async () => {
    const broker = await startMosquitto();
    try {
      const conf = readFileSync(join(broker.dir, 'mosquitto.conf'), 'utf8');
      expect(conf).toContain(`listener ${String(broker.port)} 127.0.0.1`);
      expect(conf).toContain(`listener ${String(broker.wsPort)} 127.0.0.1`);
      expect(conf).toMatch(/^protocol websockets$/m);
      expect(conf).toMatch(/^allow_anonymous true$/m);
      expect(conf).toMatch(/^persistence true$/m);
      expect(conf).toContain(`persistence_location ${broker.dir}/`);
    } finally {
      await broker.stop();
    }
  });

  it('two brokers run side by side on different ports', async () => {
    const a = await startMosquitto();
    const b = await startMosquitto();
    try {
      expect(new Set([a.port, a.wsPort, b.port, b.wsPort]).size).toBe(4);
    } finally {
      await a.stop();
      await b.stop();
    }
  });

  it('stop() kills the broker (its port stops accepting) and removes its dir', async () => {
    const broker = await startMosquitto();
    await broker.stop();
    expect(await accepts(broker.port)).toBe(false);
    expect(existsSync(broker.dir)).toBe(false);
  });

  it('a missing binary throws (a failure, never a skip), naming the binary', async () => {
    await expect(startMosquitto({ bin: '/nonexistent/mosquitto' })).rejects.toThrow(
      /\/nonexistent\/mosquitto is missing/,
    );
  });
});
