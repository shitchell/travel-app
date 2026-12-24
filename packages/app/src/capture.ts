/**
 * Capture's serialisation (chunk 47 spec call 8; C26-COR-03). Each capture reads the data afresh
 * and enqueues its `set` on one promise chain, so a second capture into the same trip sees the
 * first one's op (the read includes the outbox) instead of a stale list that last-writer-wins
 * would let replace it.
 */

export interface SerialCaptureDeps<T> {
  /** A fresh read of the data, the outbox's ops included. */
  read(): Promise<T>;
  /** The intent to enqueue for adding `activity` to `trip` on `data`, or undefined for none. */
  plan(data: T, trip: string, activity: string): unknown;
  enqueue(intent: unknown): Promise<unknown>;
}

/** A capture function whose calls run one at a time, in call order, each on a fresh read. */
export function serialCapture<T>(
  deps: SerialCaptureDeps<T>,
): (trip: string, activity: string) => Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  return (trip, activity) => {
    const run = chain.then(async () => {
      const intent = deps.plan(await deps.read(), trip, activity);
      if (intent !== undefined) await deps.enqueue(intent);
    });
    // A failed capture doesn't stop the next one.
    chain = run.catch(() => undefined);
    return run;
  };
}
