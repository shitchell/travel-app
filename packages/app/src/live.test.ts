import { describe, expect, it } from 'vitest';
import type { JoinCode, TransportChannel, TransportHandler } from '@trip/core';
import { Live, TRANSPORT_LOCK, ackIds, relayCreds } from './live.js';
import type { LiveDeps, LiveLocks, LiveTransport } from './live.js';

const RELAY = { url: 'ws://relay.example.org', user: 'u', pass: 'p' };
const CODE: JoinCode = { v: 1, relay: RELAY, room: 'room', key: 'key' };

class FakeTransport implements LiveTransport {
  connected = false;
  dropped = 0;
  published: unknown[] = [];
  handlers = new Map<TransportChannel, TransportHandler>();
  connect(): Promise<void> {
    this.connected = true;
    return Promise.resolve();
  }
  publish(_c: TransportChannel, msg: unknown): Promise<void> {
    this.published.push(msg);
    return Promise.resolve();
  }
  on(c: TransportChannel, cb: TransportHandler): () => void {
    this.handlers.set(c, cb);
    return () => undefined;
  }
  disconnect(): void {
    this.connected = false;
  }
}

/** A one-holder lock: a steal aborts the holder; a non-steal request waits. */
class FakeLocks implements LiveLocks {
  holder: { reject: (e: Error) => void } | undefined;
  queue: (() => void)[] = [];
  names: string[] = [];
  request(
    name: string,
    opts: { signal?: AbortSignal; steal?: boolean },
    cb: () => Promise<void>,
  ): Promise<unknown> {
    this.names.push(name);
    return new Promise((resolve, reject) => {
      const grant = (): void => {
        this.holder = { reject };
        void cb().then(resolve);
      };
      if (opts.steal === true) {
        this.holder?.reject(new DOMException('stolen', 'AbortError'));
        grant();
      } else if (this.holder === undefined) grant();
      else {
        this.queue.push(grant);
        opts.signal?.addEventListener('abort', () => {
          this.queue = this.queue.filter((g) => g !== grant);
          reject(new DOMException('aborted', 'AbortError'));
        });
      }
    });
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function deps(over: Partial<LiveDeps> = {}): LiveDeps & { transports: FakeTransport[] } {
  const transports: FakeTransport[] = [];
  return {
    transports,
    locks: undefined,
    visibility: undefined,
    joinCode: () => Promise.resolve(CODE),
    topicRoot: () => Promise.resolve(undefined),
    device: () => Promise.resolve('01DEVICE'),
    makeTransport: () => {
      const t = new FakeTransport();
      transports.push(t);
      return Promise.resolve(t);
    },
    onBundle: () => Promise.resolve(),
    unacked: () => Promise.resolve([{ id: 'op-1' } as never]),
    acked: () => Promise.resolve(),
    ...over,
  };
}

describe('Live', () => {
  it('starts no transport without a relay block', async () => {
    const d = deps({ joinCode: () => Promise.resolve({ v: 1, room: 'room', key: 'key' }) });
    const live = new Live(d);
    await live.start();
    expect(live.state()).toEqual({ lock: 'none', connected: false });
    expect(d.transports).toHaveLength(0);
  });

  it('without Web Locks connects with lock none and publishes the un-acked ops once', async () => {
    const d = deps();
    const live = new Live(d);
    await live.start();
    await tick();
    expect(live.state()).toEqual({ lock: 'none', connected: true });
    await live.pump();
    expect(d.transports[0]?.published).toEqual([{ id: 'op-1' }]);
  });

  it('holds trip-mqtt, and losing it to a steal disconnects and waits again', async () => {
    const locks = new FakeLocks();
    const live = new Live(deps({ locks }));
    await live.start();
    await tick();
    expect(locks.names).toEqual([TRANSPORT_LOCK]);
    expect(live.state()).toEqual({ lock: 'held', connected: true });
    const other = new Live(deps({ locks }));
    await other.start();
    expect(other.state().lock).toBe('waiting');
    // `other` steals as if it became visible.
    (other as unknown as { request(l: LiveLocks, s: boolean): void }).request(locks, true);
    await tick();
    await tick();
    expect(other.state()).toEqual({ lock: 'held', connected: true });
    expect(live.state()).toEqual({ lock: 'waiting', connected: false });
  });

  it('acks pass only well-formed id lists on', () => {
    expect(ackIds({ ids: ['a'] })).toEqual(['a']);
    expect(ackIds({ ids: [1] })).toBeNull();
    expect(ackIds(null)).toBeNull();
  });

  it("the code's topic root wins over the config's", () => {
    expect(relayCreds(RELAY, 'cfg')).toEqual({ ...RELAY, topicRoot: 'cfg' });
    expect(relayCreds({ ...RELAY, topicRoot: 'own' }, 'cfg').topicRoot).toBe('own');
  });
});
