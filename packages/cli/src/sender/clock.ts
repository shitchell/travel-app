/**
 * The push sender's clock, injected so test mode only swaps it (plan v0.2 C22a; residue C22a-07,
 * C22a-08; R7P-03 "no separate code path").
 *
 * The delivery loop asks a clock for `now()` and for one wake-up at an instant (`wakeAt`). The
 * real clock is `Date.now()` and a `setTimeout`; the manual clock starts at the real time, never
 * moves on its own, and is moved by `set` (the `v1/test/clock` route); a wake-up already due
 * fires on the next tick, a later one only when the loop is stepped through it.
 */

export interface SenderClock {
  now: () => number;
  /** Calls `fn` once at `atMs` (or soon after); a later call replaces the earlier wake-up. */
  wakeAt: (atMs: number, fn: () => void) => void;
  /** Cancels the pending wake-up. */
  stop: () => void;
}

export interface ManualClock extends SenderClock {
  set: (ms: number) => void;
}

/** setTimeout's longest delay; a later wake-up wakes early, finds nothing due and re-arms. */
const MAX_DELAY_MS = 2 ** 31 - 1;

export function realClock(): SenderClock {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    now: () => Date.now(),
    wakeAt: (atMs, fn) => {
      stop();
      const delay = Math.min(Math.max(0, atMs - Date.now()), MAX_DELAY_MS);
      timer = setTimeout(() => {
        timer = undefined;
        fn();
      }, delay);
    },
    stop,
  };
}

export function manualClock(startMs: number = Date.now()): ManualClock {
  let nowMs = startMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    now: () => nowMs,
    set: (ms) => {
      nowMs = ms;
    },
    wakeAt: (atMs, fn) => {
      stop();
      if (atMs > nowMs) return;
      timer = setTimeout(() => {
        timer = undefined;
        fn();
      }, 0);
    },
    stop,
  };
}
