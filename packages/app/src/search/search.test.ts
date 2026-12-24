/**
 * Search's docs and client under failure (chunk 47 review: C26-COR-04, C26-COR-05): a trip with two
 * Tasks of one id still indexes, and a worker that dies after it starts, or never answers, leaves
 * queries answered in-thread rather than hanging.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchDocs } from './docs.js';
import { buildIndex, query } from './index-core.js';

type Obj = Record<string, unknown>;

const TRIPS: Obj = {
  harbor: {
    name: 'Harbor visit',
    tasks: [
      { id: 'tickets', text: 'Confirm ferry tickets' },
      { id: 'tickets', text: 'Print ferry tickets' },
      { text: 'Pay harbor fees' },
    ],
  },
};
const records = (c: string): Obj => (c === 'trips' ? TRIPS : {});

describe('C26-COR-04: a repeated Task id gives unique doc ids', () => {
  it('both Tasks are docs, with distinct ids, and the index builds and finds each', () => {
    const docs = searchDocs(['trips'], records);
    const ids = docs.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    const index = buildIndex(docs);
    const titles = (q: string): string[] =>
      query(index, q).map((id) => docs.find((d) => d.id === id)?.title ?? '');
    expect(titles('confirm')).toEqual(['Confirm ferry tickets']);
    expect(titles('print')).toEqual(['Print ferry tickets']);
  });
});

/** A Worker that starts, takes messages and never answers: `fail()` fires its `error`. */
class SilentWorker extends EventTarget {
  static last: SilentWorker | undefined;
  posted: unknown[] = [];
  constructor() {
    super();
    SilentWorker.last = this;
  }
  postMessage(m: unknown): void {
    this.posted.push(m);
  }
  fail(): void {
    this.dispatchEvent(new Event('error'));
  }
}

async function freshClient(): Promise<typeof import('./client.js')> {
  vi.resetModules();
  vi.stubGlobal('Worker', SilentWorker);
  return import('./client.js');
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('C26-COR-05: a dead or silent worker does not leave queries hanging', () => {
  it('after the worker errors with no query waiting, later queries run in-thread', async () => {
    const { searchClient } = await freshClient();
    const client = searchClient(searchDocs(['trips'], records));
    SilentWorker.last?.fail();
    const hits = await client.search('harbor fees');
    expect(hits.map((d) => d.title)).toEqual(['Pay harbor fees']);
    // A client made after the failure does not post to the dead worker.
    const before = SilentWorker.last?.posted.length;
    await searchClient(searchDocs(['trips'], records)).search('confirm');
    expect(SilentWorker.last?.posted.length).toBe(before);
  });

  it('a query the worker never answers settles in-thread after the timeout', async () => {
    vi.useFakeTimers();
    const { searchClient, QUERY_TIMEOUT_MS } = await freshClient();
    const pending = searchClient(searchDocs(['trips'], records)).search('confirm');
    await vi.advanceTimersByTimeAsync(QUERY_TIMEOUT_MS);
    expect((await pending).map((d) => d.title)).toEqual(['Confirm ferry tickets']);
  });

  it('a worker reply carrying an error is answered in-thread', async () => {
    const { searchClient } = await freshClient();
    const client = searchClient(searchDocs(['trips'], records));
    const w = SilentWorker.last;
    const pending = client.search('print');
    const q = w?.posted.at(-1) as { seq: number };
    w?.dispatchEvent(new MessageEvent('message', { data: { seq: q.seq, ids: [], error: 'x' } }));
    expect((await pending).map((d) => d.title)).toEqual(['Print ferry tickets']);
  });
});
