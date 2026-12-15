/**
 * The diagnostics page's pure rules (plan v0.1 C15; DESIGN §21 phase 1, §10 "Outbox durability",
 * §11.4, §13.1, §13.3; design:D86, design:D109; residue R4-12): what face B
 * `state.diagnostics()` returns and the page `#/p/diagnostics` shows.
 */
import type { StaleTick } from '@trip/core';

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
}

export interface Diagnostics {
  persisted: boolean | null;
  unsynced: number;
  quarantined: number;
  lastSync: string | null;
  tokenExpires: string | null;
  tokenExpiryWarning: boolean;
  droppedMessages: number;
  /** The live transport; none in v0.1 (residue R4-12). */
  transport: null;
  skippedMachineOps: number;
  authFailed: boolean;
  /** Ticks without an occurrence on recurring Tasks: they tick nothing (SQ7-08). */
  staleTicks: StaleTick[];
}

/**
 * The fields: unsynced counts undelivered ops; quarantined counts this outbox's delivered ops the
 * bundle lists as quarantined (DESIGN §13.1); dropped messages are 0 with no transport (R4-12).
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
    droppedMessages: 0,
    transport: null,
    skippedMachineOps: input.skippedMachineOps,
    authFailed: input.authFailed,
    staleTicks: [...(input.staleTicks ?? [])],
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
  return [
    ['Saved on this device for good', persisted],
    ['Changes waiting to sync', String(d.unsynced)],
    ["Changes set aside (couldn't apply)", String(d.quarantined)],
    ['Last synced', d.lastSync ?? 'Never'],
    ['Access token expires', expires],
    // No live transport in v0.1 (residue R4-12), so the count always says so.
    ['Dropped live messages', `${String(d.droppedMessages)} (no live transport is configured)`],
    ['Skipped system changes', String(d.skippedMachineOps)],
  ];
}
