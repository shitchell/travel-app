/**
 * Search's index (chunk 47, spec call 10; DESIGN §10 "Search"): MiniSearch over the documents
 * `docs.ts` builds. Shared by the worker (`worker.ts`, the app's path) and the in-thread fallback
 * (where no `Worker` exists, e.g. the unit tests), so both rank alike.
 */
import MiniSearch from 'minisearch';

/** One searchable thing: a collection record, or a trip's inline Task. */
export interface SearchDoc {
  /**
   * `<collection>/<record id>`, or `trips/<trip>#task/<task id or index>` (a repeated Task id
   * gets `@<index>` after it).
   */
  id: string;
  kind: 'record' | 'task';
  collection: string;
  /** The record's id (a Task's: its trip's). */
  record: string;
  /** What the result is named by: the record's display name, a Task's text. */
  title: string;
  /** The other words of the record. */
  text: string;
  /** A Task's trip's name. */
  trip?: string;
}

/** The query defaults (a hypothesis, recorded in the chunk report): prefix and light fuzziness. */
export const SEARCH_OPTIONS = { prefix: true, fuzzy: 0.2, boost: { title: 2 }, combineWith: 'AND' };

/** The most results a query returns. */
export const MAX_HITS = 50;

export type SearchIndex = MiniSearch<SearchDoc>;

export function buildIndex(docs: readonly SearchDoc[]): SearchIndex {
  const index = new MiniSearch<SearchDoc>({ fields: ['title', 'text'], idField: 'id' });
  index.addAll(docs);
  return index;
}

/** The ids of the docs matching `q`, best first (none for a blank query). */
export function query(index: SearchIndex, q: string): string[] {
  if (q.trim() === '') return [];
  return index
    .search(q, SEARCH_OPTIONS as Parameters<SearchIndex['search']>[1])
    .slice(0, MAX_HITS)
    .map((r) => String(r['id']));
}

/** Worker messages: index a set of docs, or run a query against the last set. */
export type SearchRequest =
  { type: 'index'; docs: SearchDoc[] } | { type: 'query'; seq: number; q: string };
export interface SearchReply {
  seq: number;
  ids: string[];
  /** Set when the worker could not build its index: the page then searches in-thread. */
  error?: string;
}
