/**
 * The page's side of search (chunk 47): posts the docs to the worker once per folded bundle and
 * asks it per query. Where no `Worker` exists (the unit tests' DOM), or the worker fails to
 * start, the same index runs in-thread.
 */
import {
  buildIndex,
  query,
  type SearchDoc,
  type SearchReply,
  type SearchRequest,
} from './index-core.js';

export interface SearchClient {
  docs: ReadonlyMap<string, SearchDoc>;
  search(q: string): Promise<SearchDoc[]>;
}

/** How long a query waits on the worker before it is answered in-thread (C26-COR-05). */
export const QUERY_TIMEOUT_MS = 3000;

function startWorker(): Worker | undefined {
  if (typeof Worker === 'undefined') return undefined;
  try {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    // A worker that fails after construction (its script fails to load) is dropped for good:
    // every later query runs in-thread rather than waiting on a dead worker (C26-COR-05).
    w.addEventListener('error', () => {
      if (worker === w) worker = undefined;
    });
    return w;
  } catch {
    return undefined;
  }
}

let worker: Worker | undefined | null = null;
/** Query numbers, shared by every client of the one worker. */
let seq = 0;

export function searchClient(list: readonly SearchDoc[]): SearchClient {
  const docs = new Map(list.map((d) => [d.id, d]));
  const pick = (ids: string[]): SearchDoc[] =>
    ids.map((id) => docs.get(id)).filter((d): d is SearchDoc => d !== undefined);
  if (worker === null) worker = startWorker();
  const w = worker;
  let local: ReturnType<typeof buildIndex> | undefined;
  /** The in-thread search; it never throws (an index that can't be built finds nothing). */
  const inThread = (q: string): SearchDoc[] => {
    try {
      return pick(query((local ??= buildIndex(list)), q));
    } catch {
      return [];
    }
  };
  if (w === undefined) return { docs, search: (q) => Promise.resolve(inThread(q)) };
  w.postMessage({ type: 'index', docs: [...list] } satisfies SearchRequest);
  return {
    docs,
    search(q) {
      if (worker !== w) return Promise.resolve(inThread(q));
      const mine = ++seq;
      return new Promise((resolve) => {
        const settle = (ids: string[] | undefined): void => {
          clearTimeout(timer);
          w.removeEventListener('message', done);
          w.removeEventListener('error', failed);
          resolve(ids === undefined ? inThread(q) : pick(ids));
        };
        const done = (e: MessageEvent<SearchReply>): void => {
          if (e.data.seq !== mine) return;
          settle(e.data.error === undefined ? e.data.ids : undefined);
        };
        const failed = (): void => {
          settle(undefined);
        };
        const timer = setTimeout(failed, QUERY_TIMEOUT_MS);
        w.addEventListener('message', done);
        w.addEventListener('error', failed);
        w.postMessage({ type: 'query', seq: mine, q } satisfies SearchRequest);
      });
    },
  };
}
