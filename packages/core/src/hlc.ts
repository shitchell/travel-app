/**
 * Hybrid logical clocks (DESIGN §13.1 "HLC timestamps"; residue C7-10, C7-01).
 *
 * Text form, from §13.1's example: `<ISO-8601 UTC with ms>/<counter, 4 digits>/<device ULID>`,
 * e.g. `2026-11-23T08:14:03.120Z/0003/01JD2Y8V7K0000000000000000`. Order: time, then counter, then
 * device id (string order); the fold breaks a remaining tie by op id (C7-10).
 *
 * Pure, no `node:` imports: the app runs it too (`travel-app:P24`).
 */

/**
 * The clock-skew bound (residue C7-01, R-01; `design:D128`): an op whose HLC time is more than
 * this far ahead of the folding clock is quarantined `clock-skew`; exactly at it, it applies.
 * `hlcObserve` ignores a remote HLC past it. The one place the value is written.
 */
export const CLOCK_SKEW_BOUND_MS = 86_400_000;

export interface Hlc {
  ms: number;
  counter: number;
  dev: string;
}

const COUNTER_MAX = 9999;
const HLC_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\/(\d{4})\/([^/]+)$/;

/** The parts of an HLC, or null when `text` is not `<ISO ms Z>/<4 digits>/<dev>` (C7-10). */
export function parseHlc(text: string): Hlc | null {
  if (typeof text !== 'string') return null;
  const m = HLC_RE.exec(text);
  if (m === null) return null;
  const [, iso = '', counter = '', dev = ''] = m;
  const ms = Date.parse(iso);
  // Rejects dates Date.parse would roll over or refuse (month 13, day 31 of a 30-day month).
  if (Number.isNaN(ms) || new Date(ms).toISOString() !== iso) return null;
  return { ms, counter: Number(counter), dev };
}

/** The text form of an HLC (C7-10). */
export function formatHlc(h: Hlc): string {
  const { ms, counter, dev } = h;
  return `${new Date(ms).toISOString()}/${String(counter).padStart(4, '0')}/${dev}`;
}

function parseOrThrow(text: string): Hlc {
  const h = parseHlc(text);
  if (h === null) throw new Error(`not an HLC: ${JSON.stringify(text)}`);
  return h;
}

function compareParsed(a: Hlc, b: Hlc): number {
  if (a.ms !== b.ms) return a.ms - b.ms;
  if (a.counter !== b.counter) return a.counter - b.counter;
  const { dev: left } = a;
  const { dev: right } = b;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** <0, 0 or >0 by (ms, counter, device) (C7-10). Throws on an unparseable HLC. */
export function compareHlc(a: string, b: string): number {
  return compareParsed(parseOrThrow(a), parseOrThrow(b));
}

/** Moves a counter past 9999 into the next millisecond, so the counter stays 4 digits. */
function settle(ms: number, counter: number, dev: string): string {
  return counter > COUNTER_MAX
    ? formatHlc({ ms: ms + 1, counter: 0, dev })
    : formatHlc({ ms, counter, dev });
}

/**
 * The next local HLC (C7-10): ms = max(wall clock, last's ms); the counter is last's + 1 on a
 * tie, else 0. Always compares greater than `last`, never behind the wall clock.
 */
export function hlcTick(last: string | null, nowMs: number, dev: string): string {
  const before = last === null ? null : parseHlc(last);
  if (before === null || nowMs > before.ms) return formatHlc({ ms: nowMs, counter: 0, dev });
  return settle(before.ms, before.counter + 1, dev);
}

/**
 * The local HLC after seeing a remote one (C7-10): a tick past both `last` and `remote`. A remote
 * that doesn't parse, or is more than CLOCK_SKEW_BOUND_MS ahead of the wall clock (C7-01), is
 * ignored, so a fast clock can't drag this device's clock ahead: the result is `hlcTick`'s.
 */
export function hlcObserve(
  last: string | null,
  remote: string,
  nowMs: number,
  dev: string,
): string {
  const theirs = parseHlc(remote);
  if (theirs === null || theirs.ms - nowMs > CLOCK_SKEW_BOUND_MS) return hlcTick(last, nowMs, dev);
  const before = last === null ? null : parseHlc(last);
  const seen = before === null ? [theirs] : [before, theirs];
  const ms = Math.max(nowMs, ...seen.map((h) => h.ms));
  const tied = seen.filter((h) => h.ms === ms).map((h) => h.counter);
  if (tied.length === 0) return formatHlc({ ms, counter: 0, dev });
  return settle(ms, Math.max(...tied) + 1, dev);
}
