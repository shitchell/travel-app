/**
 * The CLI's device state (residue C8-05; DESIGN §11.4 "CLI state in ~/.config/trip/", §13.1;
 * design:D10, design:D122): `<config dir>/device.json`, `{device, lastId, lastHlc}`, per install,
 * never read from or adopted out of a data dir.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isUlid, nextUlid, parseHlc } from '@trip/core';

export interface DeviceState {
  device: string;
  lastId: string | null;
  lastHlc: string | null;
}

/** A `device.json` that can't be used (exit 1); it is never overwritten. */
export class DeviceError extends Error {}

export const DEVICE_FILE = 'device.json';

/** `--config-dir`, else `$XDG_CONFIG_HOME/trip`, else `~/.config/trip` (C8-05). */
export function configDirFor(option: string | undefined): string {
  if (option !== undefined) return option;
  const xdg = process.env['XDG_CONFIG_HOME'];
  if (xdg !== undefined && xdg !== '') return join(xdg, 'trip');
  return join(homedir(), '.config', 'trip');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The device state in `dir`, or `undefined` when there is no `device.json` yet. A file that is
 * not JSON or has no valid `device` ULID throws `DeviceError`. A `lastId` or `lastHlc` that
 * doesn't parse is read as absent: the op files still bound the next id (C8-05).
 */
export function readDevice(dir: string): DeviceState | undefined {
  const path = join(dir, DEVICE_FILE);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return undefined;
    throw new DeviceError(
      `${path} can't be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text) as unknown;
  } catch (err) {
    throw new DeviceError(
      `${path} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const device = isObject(doc) ? doc['device'] : undefined;
  if (typeof device !== 'string' || !isUlid(device)) {
    throw new DeviceError(`${path} has no valid device ULID`);
  }
  const lastId = isObject(doc) ? doc['lastId'] : undefined;
  const lastHlc = isObject(doc) ? doc['lastHlc'] : undefined;
  return {
    device,
    lastId: typeof lastId === 'string' && isUlid(lastId) ? lastId : null,
    lastHlc: typeof lastHlc === 'string' && parseHlc(lastHlc) !== null ? lastHlc : null,
  };
}

/** A fresh device state: a new ULID, nothing written yet (C8-05). */
export function mintDevice(nowMs: number): DeviceState {
  return { device: nextUlid(null, nowMs), lastId: null, lastHlc: null };
}

/** Writes `device.json` (mode 0600, the directory 0700 when created). */
export function writeDevice(dir: string, state: DeviceState): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, DEVICE_FILE), `${JSON.stringify(state)}\n`, { mode: 0o600 });
}
