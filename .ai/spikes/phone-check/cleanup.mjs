// The phone check's relay cleanup, run by `kit stop` after the server is gone: ends the two
// fixed sessions, clears the retained bundle, then checks that nothing is left. Every step is
// bounded (10 s). Prints one plain line; logs a `cleanup-relay` event. Exit 0 clean, 1 not.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readPassword, resolveConfig } from './lib/env.mjs';

const cfg = resolveConfig();
const W = cfg.PHONE_CHECK_DIR;
const S = JSON.parse(fs.readFileSync(path.join(W, 'session.json'), 'utf8'));
const PASS = readPassword();
const hex = S.room.split('phone-')[1];
const ids = [`pc-${hex}-host`, `pc-${hex}-phone`];

const secrets = [PASS, cfg.RELAY_URL, S.key].filter((x) => x && x.length >= 4);
const redact = (text) => {
  let s = String(text);
  for (const x of secrets) s = s.split(x).join('<hidden>');
  return s;
};
function record(fields, line) {
  const e = { t: new Date().toISOString(), src: 'laptop', kind: 'cleanup-relay', ...fields, line };
  fs.appendFileSync(path.join(W, 'events.jsonl'), redact(JSON.stringify(e)) + '\n');
  console.log(redact(line));
}

let mqtt;
try {
  mqtt = createRequire(path.join(W, 'deps', 'package.json'))('mqtt');
} catch {
  record(
    { ok: false, error: 'mqtt not installed' },
    "Relay: couldn't clean up (its helper is not installed).",
  );
  process.exit(1);
}
if (!PASS || !cfg.RELAY_URL) {
  record(
    { ok: false, error: 'no relay settings' },
    "Relay: couldn't clean up (no relay settings).",
  );
  process.exit(1);
}

const bounded = (p, what) =>
  Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), 10000)),
  ]);
function connect(opts) {
  return bounded(
    new Promise((resolve, reject) => {
      const c = mqtt.connect(cfg.RELAY_URL, {
        username: cfg.TRIP_MQTT_USER,
        password: PASS,
        reconnectPeriod: 0,
        connectTimeout: 10000,
        clientId: `pc-${crypto.randomBytes(4).toString('hex')}-clean`,
        ...opts,
      });
      c.once('connect', (ack) => resolve({ c, ack }));
      c.once('error', (err) => {
        c.end(true);
        reject(err);
      });
    }),
    'connect',
  );
}
const end = (c) => bounded(new Promise((r) => c.end(false, {}, r)), 'disconnect');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const left = [];
try {
  for (const clientId of ids) {
    const { c } = await connect({ clientId, clean: true });
    await end(c);
  }
  {
    const { c } = await connect({ clean: true });
    await bounded(
      c.publishAsync(`${S.room}/bundle`, Buffer.alloc(0), { qos: 1, retain: true }),
      'clear',
    );
    await end(c);
  }
  for (const clientId of ids) {
    const { c, ack } = await connect({ clientId, clean: false });
    if (ack.sessionPresent)
      left.push(`a kept session (${clientId.endsWith('host') ? 'laptop' : 'phone'})`);
    await end(c);
    const again = await connect({ clientId, clean: true });
    await end(again.c);
  }
  {
    const { c } = await connect({ clean: true });
    let retained = 0;
    c.on('message', (_t, m, pk) => {
      if (pk.retain && m.length) retained += 1;
    });
    await bounded(c.subscribeAsync(`${S.room}/#`, { qos: 0 }), 'subscribe');
    await wait(2000);
    await end(c);
    if (retained) left.push(`${retained} stored message(s)`);
  }
} catch (err) {
  record(
    { ok: false, error: err.message, left },
    `Relay: cleanup stopped part way (${err.message}).`,
  );
  process.exit(1);
}
if (left.length) {
  record({ ok: false, left }, `Relay: still left: ${left.join(', ')}.`);
  process.exit(1);
}
record({ ok: true }, 'Relay: test messages cleared and sessions ended.');
process.exit(0);
