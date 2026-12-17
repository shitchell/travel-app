/**
 * What `trip push` and `trip pull` share (plan v0.2 C20; DESIGN §12.3, §12.4; spec H5, H10): the
 * failure envelope, the pairing and device reads, and the transport they connect with. No output
 * here carries the room key or the relay pass.
 */
import { MqttTransport } from '@trip/core';
import type { JoinCode, JoinCodeRelay } from '@trip/core';
import { DeviceError, mintDevice, readDevice, writeDevice } from './device.js';
import { loadPairing } from './join.js';
import type { PairIo } from './pair.js';

export interface RelayRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Exit 1: `{ok: false, error: {code, message, …}}` with `--json`, else `trip: <message>` on stderr. */
export function relayFailure(
  json: boolean,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): RelayRunResult {
  if (json) {
    const error = { code, message, ...extra };
    return { code: 1, stdout: `${JSON.stringify({ ok: false, error }, null, 2)}\n`, stderr: '' };
  }
  return { code: 1, stdout: '', stderr: `trip: ${message}\n` };
}

export interface RelaySession {
  code: JoinCode;
  relay: JoinCodeRelay;
  topics: { bundle: string; ops: string; ack: string };
  /** The CLI's device ULID (`device.json`; minted and written on first use). */
  device: string;
}

/**
 * The pairing (H10) and the CLI's device, or the failure to print. `schemaDir` is `--schema-dir`
 * (absent: the schema beside the CLI's source).
 */
export function relaySession(
  json: boolean,
  configDir: string,
  nowMs: number,
  schemaDir?: string,
): RelaySession | RelayRunResult {
  const pairing = loadPairing(configDir, schemaDir);
  if (!pairing.ok) return relayFailure(json, pairing.code, pairing.message);
  let device: string;
  try {
    let state = readDevice(configDir);
    if (state === undefined) {
      state = mintDevice(nowMs);
      writeDevice(configDir, state);
    }
    device = state.device;
  } catch (err) {
    if (err instanceof DeviceError) return relayFailure(json, 'bad-device', err.message);
    throw err;
  }
  return { code: pairing.code, relay: pairing.relay, topics: pairing.topics, device };
}

/**
 * Connects to the relay. Rejects with a message free of credentials.
 *
 * - `'persistent'` (the default; `trip pull`'s drain): the CLI's subscriber session (H5: clientId
 *   fixed per pairing, so the broker queues ops for it while the CLI is away).
 * - `'ephemeral'` (`trip push`, and `trip pull`'s ack; C20-COR-1, a deviation from H5's "the same
 *   clientId for push and pull"): core's one-shot publisher session (its own clientId, clean, no
 *   expiry), which subscribes nothing, so no queued op can reach it and hold back the PUBACK of
 *   what it publishes. Its clientId carries a per-run random suffix (C20R2-COR-2), so overlapping
 *   runs don't take over each other's session. Reconnecting is off (`reconnectPeriod: 0`): a
 *   connection that drops before the PUBACK fails the publish (core rejects every in-flight
 *   publish on the close; mqtt.js alone would keep it waiting forever, C20R2-COR-1) instead of
 *   waiting for a broker that may never come back.
 */
export async function connectRelay(
  io: PairIo,
  session: RelaySession,
  kind: 'persistent' | 'ephemeral' = 'persistent',
): Promise<MqttTransport> {
  if (io.mqttConnect === undefined) throw new Error('no relay connection in this run');
  const transport = new MqttTransport({
    connect: io.mqttConnect,
    device: session.device,
    ...(kind === 'ephemeral' ? { session: 'ephemeral', reconnectPeriod: 0 } : {}),
  });
  await transport.connect(session.code.room, { key: session.code.key, creds: session.relay });
  return transport;
}

/** An error's message with the relay pass and room key masked, should a library echo either. */
export function safeMessage(err: unknown, session: RelaySession): string {
  let text = err instanceof Error ? err.message : String(err);
  for (const secret of [session.relay.pass, session.code.key]) {
    if (secret !== '') text = text.split(secret).join('***');
  }
  return text;
}
