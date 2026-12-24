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

function startWorker(): Worker | undefined {
  if (typeof Worker === 'undefined') return undefined;
  try {
    return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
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
  const inThread = (q: string): SearchDoc[] => pick(query((local ??= buildIndex(list)), q));
  if (w === undefined) return { docs, search: (q) => Promise.resolve(inThread(q)) };
  w.postMessage({ type: 'index', docs: [...list] } satisfies SearchRequest);
  return {
    docs,
    search(q) {
      const mine = ++seq;
      return new Promise((resolve) => {
        const done = (e: MessageEvent<SearchReply>): void => {
          if (e.data.seq !== mine) return;
          w.removeEventListener('message', done);
          w.removeEventListener('error', failed);
          resolve(pick(e.data.ids));
        };
        const failed = (): void => {
          w.removeEventListener('message', done);
          w.removeEventListener('error', failed);
          resolve(inThread(q));
        };
        w.addEventListener('message', done);
        w.addEventListener('error', failed);
        w.postMessage({ type: 'query', seq: mine, q } satisfies SearchRequest);
      });
    },
  };
}
