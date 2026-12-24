/// <reference lib="webworker" />
/**
 * The search worker (DESIGN §10: MiniSearch in a Web Worker): keeps the index off the page's
 * thread; built from the docs the page posts, answered per query.
 */
import {
  buildIndex,
  query,
  type SearchIndex,
  type SearchReply,
  type SearchRequest,
} from './index-core.js';

let index: SearchIndex | undefined;

self.onmessage = (e: MessageEvent<SearchRequest>): void => {
  const m = e.data;
  if (m.type === 'index') {
    index = buildIndex(m.docs);
    return;
  }
  const reply: SearchReply = { seq: m.seq, ids: index === undefined ? [] : query(index, m.q) };
  self.postMessage(reply);
};
