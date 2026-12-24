/**
 * Search's documents (chunk 47, spec call 10): every record of the loaded collections (no markdown
 * notes, DESIGN §21 phase 2), and each trip's inline Tasks by their text. Machine collections
 * (`ops`, …) are not the user's records and are left out.
 */
import { MACHINE_COLLECTIONS, displayName } from '../names.js';
import type { SearchDoc } from './index-core.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The string leaves of `v`, keys `skip` left out at the top (depth-limited). */
function words(v: unknown, skip: readonly string[] = [], depth = 0): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'number') return [];
  if (depth > 4) return [];
  if (Array.isArray(v)) return v.flatMap((x) => words(x, [], depth + 1));
  if (!isObj(v)) return [];
  return Object.entries(v)
    .filter(([k]) => !skip.includes(k) && !k.startsWith('$'))
    .flatMap(([, x]) => words(x, [], depth + 1));
}

export function searchDocs(
  collections: readonly string[],
  records: (c: string) => Obj,
): SearchDoc[] {
  const out: SearchDoc[] = [];
  // Doc ids are unique (MiniSearch throws on a repeat): a trip may list two Tasks with one id
  // (resolve's `task-duplicate-id` is a warning), so a repeat takes its list index as a suffix.
  const seen = new Set<string>();
  for (const collection of collections) {
    if (MACHINE_COLLECTIONS.includes(collection)) continue;
    for (const [id, rec] of Object.entries(records(collection))) {
      if (id.startsWith('$') || !isObj(rec)) continue;
      const title = displayName(rec) ?? id;
      // A trip's Tasks are their own results, not words of the trip.
      const skip = collection === 'trips' ? ['tasks'] : [];
      out.push({
        id: `${collection}/${id}`,
        kind: 'record',
        collection,
        record: id,
        title,
        text: [id, ...words(rec, skip)].join(' '),
      });
      if (collection !== 'trips' || !Array.isArray(rec['tasks'])) continue;
      rec['tasks'].forEach((task: unknown, i) => {
        if (!isObj(task) || typeof task['text'] !== 'string' || task['text'] === '') return;
        const tid = typeof task['id'] === 'string' ? task['id'] : String(i);
        let docId = `trips/${id}#task/${tid}`;
        if (seen.has(docId)) docId = `${docId}@${String(i)}`;
        seen.add(docId);
        out.push({
          id: docId,
          kind: 'task',
          collection,
          record: id,
          title: task['text'],
          text: words(task, ['text']).join(' '),
          trip: title,
        });
      });
    }
  }
  return out;
}
