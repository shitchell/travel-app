/**
 * The diagnostics page's pure rules (plan v0.1 C15; DESIGN §21 phase 1, §10 "Outbox durability",
 * §11.4, §13.1, §13.3; design:D86, design:D109; residue R4-12): what face B
 * `state.diagnostics()` returns and the page `#/p/diagnostics` shows.
 */
import type { StaleTick } from '@trip/core';
import { doorbellStatusText } from './platform.js';
import type { DoorbellStatus } from './platform.js';

/** The token expiry warning shows from this many days before the expiry date (DESIGN §11.4). */
export const EXPIRY_WARNING_DAYS = 14;

const DAY_MS = 86_400_000;

/**
 * Whether the token's expiry is near: from 00:00 UTC `EXPIRY_WARNING_DAYS` days before the
 * `expires` date (`YYYY-MM-DD`), and on once it has passed. No warning with no expiry (`null`) or
 * a date that doesn't parse.
 */
export function expiryWarning(expires: string | null, nowMs: number): boolean {
  if (expires === null) return false;
  const at = Date.parse(`${expires}T00:00:00.000Z`);
  if (Number.isNaN(at)) return false;
  return nowMs >= at - EXPIRY_WARNING_DAYS * DAY_MS;
}

/**
 * Whether the token has expired: from 00:00 UTC the day after the `expires` date (the date has
 * passed). Never with no expiry (`null`) or a date that doesn't parse.
 */
export function tokenExpired(expires: string | null, nowMs: number): boolean {
  if (expires === null) return false;
  const at = Date.parse(`${expires}T00:00:00.000Z`);
  if (Number.isNaN(at)) return false;
  return nowMs >= at + DAY_MS;
}

export interface DiagnosticsInput {
  /** Whether storage is persisted, as the last `persist()` answered; null before any answer. */
  persisted: boolean | null;
  /** The outbox's records not yet retired. */
  outbox: readonly { op: { id: string }; delivered: boolean }[];
  /** The op ids the current bundle's overlay lists as quarantined. */
  quarantine: readonly string[];
  /** The current bundle's skipped machine-op count (per fold, DESIGN §13.3). */
  skippedMachineOps: number;
  /** The ISO instant of the last successful flush, or null before any. */
  lastSync: string | null;
  /** The paired payload's `expires`. */
  tokenExpires: string | null;
  /** Whether GitHub refused the token (401) since the last pairing. */
  authFailed: boolean;
  nowMs: number;
  /** Ticks without an occurrence on recurring Tasks (plan-v0.2 C18; SQ7-08); none if omitted. */
  staleTicks?: readonly StaleTick[];
  /**
   * The live transport's count of messages dropped (failed to open or parse; C20 H3, B-6), or
   * null / omitted when there is none.
   */
  transport?: DiagnosticsTransport | null;
  /**
   * The Doorbell's status and kv `pushSub` (C22b-15), or null / omitted when the stored join code
   * has no push block. Never the token or the endpoint.
   */
  push?: { status: DoorbellStatus; sub: string | null } | null;
}

/** How many characters of the sender's subscription id diagnostics shows (C22b-15, C22b-22). */
export const PUSH_SUB_PREFIX = 8;

/** The push row's fields: the Doorbell's state (and reason) and a shortened `sub`. */
export interface DiagnosticsPush extends DoorbellStatus {
  /** The first `PUSH_SUB_PREFIX` characters of the sender's id, then `…`; null with none. */
  sub: string | null;
}

/** The live transport as diagnostics reads it (C20 H3). */
export interface DiagnosticsTransport {
  droppedMessages: number;
  /** Why the stored join code wasn't connected (its host off the runtime allowlist; C20-SEC-3). */
  refused?: string;
}

export interface Diagnostics {
  persisted: boolean | null;
  unsynced: number;
  quarantined: number;
  lastSync: string | null;
  tokenExpires: string | null;
  tokenExpiryWarning: boolean;
  droppedMessages: number;
  /** The live transport, or null when there is none (residue R4-12; C20 H3). */
  transport: DiagnosticsTransport | null;
  skippedMachineOps: number;
  authFailed: boolean;
  /** Ticks without an occurrence on recurring Tasks: they tick nothing (SQ7-08). */
  staleTicks: StaleTick[];
  /** The Doorbell, or null when the stored join code has no push block (C22b-15). */
  push: DiagnosticsPush | null;
}

function pushOf(push: DiagnosticsInput['push']): DiagnosticsPush | null {
  if (push == null) return null;
  const sub = push.sub === null ? null : `${push.sub.slice(0, PUSH_SUB_PREFIX)}…`;
  return push.status.reason === undefined
    ? { state: push.status.state, sub }
    : { state: push.status.state, reason: push.status.reason, sub };
}

/**
 * The fields: unsynced counts undelivered ops; quarantined counts this outbox's delivered ops the
 * bundle lists as quarantined (DESIGN §13.1); dropped messages are the live transport's count, 0 with none (R4-12; C20 H3).
 */
export function diagnosticsOf(input: DiagnosticsInput): Diagnostics {
  const quarantine = new Set(input.quarantine);
  return {
    persisted: input.persisted,
    unsynced: input.outbox.filter((r) => !r.delivered).length,
    quarantined: input.outbox.filter((r) => r.delivered && quarantine.has(r.op.id)).length,
    lastSync: input.lastSync,
    tokenExpires: input.tokenExpires,
    tokenExpiryWarning: expiryWarning(input.tokenExpires, input.nowMs),
    droppedMessages: input.transport?.droppedMessages ?? 0,
    transport:
      input.transport == null
        ? null
        : input.transport.refused === undefined
          ? { droppedMessages: input.transport.droppedMessages }
          : { droppedMessages: input.transport.droppedMessages, refused: input.transport.refused },
    skippedMachineOps: input.skippedMachineOps,
    authFailed: input.authFailed,
    staleTicks: [...(input.staleTicks ?? [])],
    push: pushOf(input.push),
  };
}

/**
 * The page's rows, `[label, value]`, in order; each row's accessible name is `label value`. The
 * token row says "(expired)" once the expiry date has passed at `nowMs`, else "(expires soon)"
 * while the warning shows.
 */
export function diagnosticsRows(d: Diagnostics, nowMs: number): [string, string][] {
  // Plain words (chunk 31 B2): what the browser's persistent-storage answer means for the user.
  const persisted =
    d.persisted === null
      ? 'Unknown'
      : d.persisted
        ? "Yes: the browser won't clear your unsynced changes"
        : 'No: the browser may clear unsynced changes when space runs low';
  const expires =
    d.tokenExpires === null
      ? 'Unknown'
      : tokenExpired(d.tokenExpires, nowMs)
        ? `${d.tokenExpires} (expired)`
        : d.tokenExpiryWarning
          ? `${d.tokenExpires} (expires soon)`
          : d.tokenExpires;
  const rows: [string, string][] = [
    ['Saved on this device for good', persisted],
    ['Changes waiting to sync', String(d.unsynced)],
    ["Changes set aside (couldn't apply)", String(d.quarantined)],
    ['Last synced', d.lastSync ?? 'Never'],
    ['Access token expires', expires],
    // With no live transport (residue R4-12) the count says so; with one, the count alone (C20 H3);
    // with a stored code refused at start, why (C20-SEC-3).
    [
      'Dropped live messages',
      d.transport === null
        ? `${String(d.droppedMessages)} (no live transport is configured)`
        : d.transport.refused === undefined
          ? String(d.droppedMessages)
          : `${String(d.droppedMessages)} (live transport refused: ${d.transport.refused})`,
    ],
    ['Skipped system changes', String(d.skippedMachineOps)],
  ];
  // C22b-15: the Doorbell's words and the shortened subscription id, only with a push block.
  if (d.push !== null) {
    const text = doorbellStatusText(d.push);
    rows.push([
      'Push notifications',
      d.push.sub === null ? text : `${text} (subscription ${d.push.sub})`,
    ]);
  }
  return rows;
}
