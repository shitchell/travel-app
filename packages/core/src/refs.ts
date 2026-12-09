/**
 * The references pass (DESIGN §9 pass 2; residue C3-08): every string a collection's schema marks
 * with `x-ref: <collection>` must name a record of that collection in the loaded data. Each value
 * naming none is a `refs` finding at its JSON Pointer in the record's file. The walk is the one
 * the CEL-types check shares (`schema-walk.ts`). Browser-safe.
 */
import type { LoadOk } from './loader.js';
import { collectMarked } from './schema-walk.js';
import type { Finding, SchemaFile } from './validator.js';

/** The dangling references in a successful load. */
export function findDanglingRefs(
  loaded: LoadOk,
  schemas: readonly SchemaFile[],
  manifest: unknown,
): Finding[] {
  const out: Finding[] = [];
  for (const ref of collectMarked(loaded, schemas, manifest, 'x-ref')) {
    const targets = loaded.collections[ref.mark];
    if (targets !== undefined && Object.hasOwn(targets, ref.value)) continue;
    out.push({
      check: 'refs',
      code: 'dangling-ref',
      file: ref.file,
      path: ref.path,
      message:
        targets === undefined
          ? `refers to ${ref.mark} ${ref.value}, but no ${ref.mark} collection is registered`
          : `refers to ${ref.mark} ${ref.value}, which is not in ${ref.mark}`,
    });
  }
  return out;
}
