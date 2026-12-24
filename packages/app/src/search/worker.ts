/// <reference lib="webworker" />
/**
 * The search worker (DESIGN §10: MiniSearch in a Web Worker): keeps the index off the page's
 * thread; built from the docs the page posts, answered per query. An index that fails to build
 * (C26-COR-04) is reported on each query's reply, so the page searches in-thread instead.
 */
import {
  buildIndex,
  query,
  type SearchIndex,
  type SearchReply,
  type SearchRequest,
} from './index-core.js';

let index: SearchIndex | undefined;
let failure: string | undefined;

self.onmessage = (e: MessageEvent<SearchRequest>): void => {
  const m = e.data;
  if (m.type === 'index') {
    index = undefined;
    failure = undefined;
    try {
      index = buildIndex(m.docs);
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    return;
  }
  let reply: SearchReply;
  try {
    reply =
      failure !== undefined
        ? { seq: m.seq, ids: [], error: failure }
        : { seq: m.seq, ids: index === undefined ? [] : query(index, m.q) };
  } catch (err) {
    reply = { seq: m.seq, ids: [], error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};
