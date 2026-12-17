/**
 * `trip push [--json] [--config-dir <dir>] [--schema-dir <dir>] <data dir>` (plan v0.2 C20; DESIGN §12.3 "trip push",
 * §10 bundle size; residue R7-02's MQTT half, deviation D2-22; spec H3, H10).
 *
 * Publishes the latest `bundle`-branch commit (CI's build, never a local `trip build`) as the
 * room's retained MQTT bundle: `git fetch origin bundle`, then `git show origin/bundle:bundle.json`
 * in the data checkout. Over the budget on the padded size (`paddedSize(bytes) >
 * BUNDLE_FAIL_BYTES`) it refuses with `bundle-too-large` (the same error object as `trip build`)
 * before connecting, so git and MQTT agree on the verdict. Otherwise the parsed bundle is the
 * `msg`, published retained at QoS 1 on the bundle topic; the output is `{ok, version, bytes,
 * paddedBytes, topic, notify}`.
 *
 * Then the "data updated" notify (C22b; DESIGN-v25 §14.1; residue C22b-04..06): with
 * `config.json`'s `push.senderUrl` set, every successful publish POSTs `v1/notify` with the
 * operator credential from `push-operator.json` (no "changed?" check: the sender coalesces), and
 * `notify` is the sender's `{sent, coalesced}`; the text form adds one line. Without
 * `push.senderUrl`, `notify` is null and nothing more is said. A notify that fails exits 1 after
 * the publish (`push-operator` for the file, `notify-error` for the sender), saying the bundle was
 * published; `--json` prints `{ok: false, error, published: {version, bytes, paddedBytes, topic}}`.
 * No output carries the operator credential (C22b-22).
 *
 * It connects with the ephemeral publisher session, never `trip pull`'s persistent one
 * (C20-COR-1): ops queued for that session would reach no handler here, hold their PUBACKs, and
 * with them mqtt.js's incoming queue, so the bundle's own PUBACK would never be read.
 */
import { resolve } from 'node:path';
import { BUNDLE_FAIL_BYTES, paddedSize } from '@trip/core';
import { configDirFor } from './device.js';
import { readPushConfig } from './join.js';
import { notifySender, pushFailureText } from './push-client.js';
import { readPushOperator } from './push-operator.js';
import { UsageError } from './options.js';
import type { PairIo } from './pair.js';
import {
  connectRelay,
  relayFailure,
  relaySession,
  safeMessage,
  type RelayRunResult,
} from './relay-cli.js';

export interface PushOptions {
  configDir: string;
  /** `--schema-dir`: where the deploy-config schema is read from; absent: `DEFAULT_SCHEMA_DIR`. */
  schemaDir?: string;
  dataDir: string;
}

export function parsePushOptions(args: readonly string[]): PushOptions {
  let configDir: string | undefined;
  let schemaDir: string | undefined;
  let dataDir: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--config-dir' || arg === '--schema-dir') {
      const value = args[i + 1];
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      if (arg === '--config-dir') configDir = value;
      else schemaDir = value;
      i++;
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError('bad-option', `unknown option ${arg}`);
    if (dataDir !== undefined) throw new UsageError('bad-option', `unexpected argument ${arg}`);
    dataDir = arg;
  }
  if (dataDir === undefined) {
    throw new UsageError('missing-target', 'push needs a data dir (a checkout of the data repo)');
  }
  return {
    configDir: configDirFor(configDir),
    ...(schemaDir === undefined ? {} : { schemaDir: resolve(schemaDir) }),
    dataDir: resolve(dataDir),
  };
}

export async function push(json: boolean, io: PairIo, opts: PushOptions): Promise<RelayRunResult> {
  const session = relaySession(json, opts.configDir, Date.now(), opts.schemaDir);
  if (!('device' in session)) return session;
  const git = io.git;
  if (git === undefined) return relayFailure(json, 'no-git', 'no git in this run');

  const fetched = await git(opts.dataDir, ['fetch', '-q', 'origin', 'bundle']);
  if (fetched.code !== 0) {
    return relayFailure(
      json,
      'no-bundle',
      `can't fetch origin's bundle branch in ${opts.dataDir}: ${fetched.stderr.trim()}`,
    );
  }
  const shown = await git(opts.dataDir, ['show', 'origin/bundle:bundle.json']);
  if (shown.code !== 0) {
    return relayFailure(
      json,
      'no-bundle',
      `origin's bundle branch has no bundle.json: ${shown.stderr.trim()}`,
    );
  }
  const text = shown.stdout;
  const bytes = Buffer.byteLength(text);
  const paddedBytes = paddedSize(bytes);
  if (paddedBytes > BUNDLE_FAIL_BYTES) {
    const limit = BUNDLE_FAIL_BYTES;
    return relayFailure(
      json,
      'bundle-too-large',
      `the bundle is ${String(bytes)} bytes, ${String(paddedBytes)} padded for the relay, over ` +
        `the ${String(limit)}-byte limit`,
      { bytes, limit, paddedBytes },
    );
  }
  let bundle: unknown;
  try {
    bundle = JSON.parse(text) as unknown;
  } catch {
    return relayFailure(json, 'bad-bundle', "origin's bundle.json is not JSON");
  }
  const version =
    typeof bundle === 'object' && bundle !== null
      ? (bundle as Record<string, unknown>)['version']
      : undefined;
  if (typeof version !== 'string') {
    return relayFailure(json, 'bad-bundle', "origin's bundle.json has no version");
  }

  // Read before publishing (loadPairing has already checked config.json), used after.
  const pushConfig = readPushConfig(opts.configDir, opts.schemaDir);
  if (!pushConfig.ok) return relayFailure(json, pushConfig.code, pushConfig.message);
  const senderUrl = pushConfig.push?.senderUrl;

  try {
    const transport = await connectRelay(io, session, 'ephemeral');
    try {
      await transport.publish('bundle', bundle, { retain: true });
    } finally {
      transport.disconnect();
    }
  } catch (err) {
    return relayFailure(json, 'relay-error', `the relay refused: ${safeMessage(err, session)}`);
  }

  const published = { version, bytes, paddedBytes, topic: session.topics.bundle };
  const publishedLine = `published bundle ${version} (${String(bytes)} bytes, ${String(paddedBytes)} padded) retained on ${published.topic}\n`;
  /** The notify failed after the publish: exit 1, saying the bundle went out. */
  const notifyFailure = (code: string, cause: string): RelayRunResult => {
    const message = `the bundle ${version} was published, but the push sender was not notified: ${cause}`;
    if (json) {
      const doc = { ok: false, error: { code, message }, published };
      return { code: 1, stdout: `${JSON.stringify(doc, null, 2)}\n`, stderr: '' };
    }
    return { code: 1, stdout: publishedLine, stderr: `trip: ${message}\n` };
  };

  let notify: { sent: number; coalesced: boolean } | null = null;
  if (senderUrl !== undefined) {
    const operator = readPushOperator(opts.configDir);
    if (!operator.ok) return notifyFailure('push-operator', operator.reason);
    const res = await notifySender(io.fetch, { senderUrl, credential: operator.token });
    if (!res.ok) return notifyFailure('notify-error', pushFailureText(res));
    notify = res.value;
  }

  const out = { ok: true, ...published, notify };
  if (json) return { code: 0, stdout: `${JSON.stringify(out, null, 2)}\n`, stderr: '' };
  const notifyLine =
    notify === null
      ? ''
      : notify.coalesced
        ? 'notified the push sender: coalesced with a recent notify\n'
        : `notified the push sender: sent to ${String(notify.sent)} device(s)\n`;
  return { code: 0, stdout: publishedLine + notifyLine, stderr: '' };
}
