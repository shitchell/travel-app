/**
 * Layout as data through the one layer stack (DESIGN §15.2, §15.5, §8; design:D142, design:D143,
 * design:D144, design:D156; spec-gate digest `.ai/c13-spec.md` L4, L5, S7, W6, GAP-L3, GAP-S4,
 * GAP-SF1).
 *
 * A layout document: `{pages: {<pageId>: {title?, widgets: [{id, w, props?}]}}, tabs?, menu?}`.
 * `resolveLayout` §8-merges each stored level over the built-in one, lowest first, a widget's
 * `widgets@.<id>` position field read as one `widgets@` entry; when the result fails
 * `validateLayout` (or the merge refuses a level) the built-in default is used, source
 * `fallback`. `#/safe` ignores every stored level (source `safe`).
 *
 * Pure, no `node:` imports: the app runs it too (`travel-app:P24`).
 */
import { MergeError, merge } from './merge.js';
import type { IdentityLookup, MergeNotice } from './merge.js';
import { fromPointer, isObject, isPosition } from './registry.js';

type Obj = Record<string, unknown>;

/** The stored levels a layout change can come from, lowest first (DESIGN §15.5). */
const LAYOUT_LEVELS = ['catalog', 'user', 'trip', 'device'] as const;
export type LayoutLevel = (typeof LAYOUT_LEVELS)[number];

/** Members of a stored layout file that are not layout. */
const NOT_LAYOUT: ReadonlySet<string> = new Set(['$schema', 'v']);

/** A widget's position field: `widgets@.<id>` (GAP-S4). */
const POSITION_PREFIX = 'widgets@.';

export interface LayoutProblem {
  /**
   * `bad-layout`, `no-pages`, `bad-page`, `bad-instance`, `missing-id`, `duplicate-id`,
   * `unknown-page`, or a merge refusal's code (`reorder-cycle`, `bad-position`, …).
   */
  code: string;
  message: string;
  page?: string;
  id?: string;
  /** A JSON pointer: into the merged layout, or into the stored level (`level` says which). */
  path?: string;
  level?: LayoutLevel;
}

/** One widget instance, as `layout.instances()` reports it (GAP-L3). */
export interface LayoutInstance {
  page: string;
  id: string;
  w: string;
  props: Obj;
  /** Its `after`/`before` anchor is gone, so it was placed last (design:D144). */
  stale?: true;
}

/** A merge notice from one stored level (`missing-target`, `missing-anchor`). */
export interface LayoutNotice extends MergeNotice {
  level: LayoutLevel;
}

export interface ResolveLayoutInput {
  builtin: Obj;
  levels?: Partial<Record<LayoutLevel, Obj>>;
  safe?: boolean;
}

export interface ResolvedLayout {
  layout: Obj;
  source: 'default' | 'stored' | 'safe' | 'fallback';
  instances: LayoutInstance[];
  problems: LayoutProblem[];
  notices: LayoutNotice[];
}

/** Every page's widget list is identified by `id` (design:D144); nothing else is. */
const identity: IdentityLookup = (path) =>
  path.length === 3 && path[0] === 'pages' && path[2] === 'widgets' ? ['id'] : undefined;

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** The problems that make a layout unusable; `[]` for a valid one (L4). */
export function validateLayout(doc: unknown): LayoutProblem[] {
  if (!isObject(doc)) return [{ code: 'bad-layout', message: 'a layout is an object' }];
  const problems: LayoutProblem[] = [];
  const { pages } = doc;
  if (pages !== undefined && !isObject(pages)) {
    problems.push({ code: 'no-pages', path: '/pages', message: 'pages is not an object' });
  } else if (pages === undefined || Object.keys(pages).length === 0) {
    problems.push({ code: 'no-pages', path: '/pages', message: 'the layout has no pages' });
  }
  const pageIds = isObject(pages) ? Object.keys(pages) : [];
  for (const page of pageIds) {
    const body = (pages as Obj)[page];
    const at = `/pages/${page}`;
    if (!isObject(body)) {
      problems.push({ code: 'bad-page', page, path: at, message: `page ${page} is not an object` });
      continue;
    }
    if (body['title'] !== undefined && typeof body['title'] !== 'string') {
      problems.push({ code: 'bad-page', page, path: `${at}/title`, message: 'title is a string' });
    }
    const { widgets } = body;
    if (!Array.isArray(widgets)) {
      problems.push({
        code: 'bad-page',
        page,
        path: `${at}/widgets`,
        message: `page ${page}'s widgets is not a list`,
      });
      continue;
    }
    const seen = new Set<string>();
    widgets.forEach((inst: unknown, i) => {
      const where = `${at}/widgets/${String(i)}`;
      if (!isObject(inst)) {
        problems.push({ code: 'bad-instance', page, path: where, message: 'not an object' });
        return;
      }
      const { id, w, props } = inst;
      if (!nonEmpty(id)) {
        problems.push({
          code: 'missing-id',
          page,
          path: where,
          message: `an instance on page ${page} has no id`,
        });
      } else if (seen.has(id)) {
        problems.push({
          code: 'duplicate-id',
          page,
          id,
          path: where,
          message: `two instances on page ${page} share the id ${id}`,
        });
      } else seen.add(id);
      if (!nonEmpty(w)) {
        problems.push({
          code: 'bad-instance',
          page,
          path: `${where}/w`,
          message: 'an instance names its widget type in w',
        });
      }
      if (props !== undefined && !isObject(props)) {
        problems.push({
          code: 'bad-instance',
          page,
          path: `${where}/props`,
          message: 'props is an object',
        });
      }
    });
  }
  for (const list of ['tabs', 'menu'] as const) {
    const entries = doc[list];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) {
      problems.push({ code: 'bad-layout', path: `/${list}`, message: `${list} is a list` });
      continue;
    }
    entries.forEach((page: unknown, i) => {
      if (typeof page === 'string' && pageIds.includes(page)) return;
      problems.push({
        code: 'unknown-page',
        page: typeof page === 'string' ? page : JSON.stringify(page),
        path: `/${list}/${String(i)}`,
        message: `${list} names ${JSON.stringify(page)}, which is not a page`,
      });
    });
  }
  return problems;
}

/** Every page's instances, pages in order, each in render order (GAP-L3). */
export function layoutInstances(doc: unknown, stale?: ReadonlySet<string>): LayoutInstance[] {
  const out: LayoutInstance[] = [];
  const pages = isObject(doc) ? doc['pages'] : undefined;
  if (!isObject(pages)) return out;
  for (const [page, body] of Object.entries(pages)) {
    const widgets = isObject(body) ? body['widgets'] : undefined;
    if (!Array.isArray(widgets)) continue;
    for (const inst of widgets) {
      if (!isObject(inst) || typeof inst['id'] !== 'string' || typeof inst['w'] !== 'string') {
        continue;
      }
      const props = isObject(inst['props']) ? structuredClone(inst['props']) : {};
      const one: LayoutInstance = { page, id: inst['id'], w: inst['w'], props };
      if (stale?.has(staleKey(page, inst['id'])) === true) one.stale = true;
      out.push(one);
    }
  }
  return out;
}

const staleKey = (page: string, id: string): string => JSON.stringify([page, id]);

/** A stored level without `$schema` and `v`; `undefined` when nothing else is left. */
function content(level: Obj): Obj | undefined {
  const out: Obj = {};
  for (const [k, v] of Object.entries(level)) if (!NOT_LAYOUT.has(k)) out[k] = v;
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * A level with each page's `widgets@.<id>` fields read as `widgets@` entries `{id, …position}`
 * (GAP-S4), after any `widgets@` list the page holds; the reorder operands, by page, for
 * attributing `missing-anchor` notices.
 */
function expandPositions(level: Obj): { layer: Obj; operands: Map<string, unknown[]> } {
  const operands = new Map<string, unknown[]>();
  const pages = level['pages'];
  if (!isObject(pages)) return { layer: level, operands };
  const outPages: Obj = {};
  for (const [page, body] of Object.entries(pages)) {
    if (!isObject(body)) {
      outPages[page] = body;
      continue;
    }
    const out: Obj = {};
    const given = body['widgets@'];
    const moves: unknown[] = Array.isArray(given) ? [...(given as unknown[])] : [];
    let positional = false;
    for (const [k, v] of Object.entries(body)) {
      if (k.startsWith(POSITION_PREFIX)) {
        const id = k.slice(POSITION_PREFIX.length);
        // A malformed position is left for the merge to refuse (bad-position), like a widgets@ one.
        moves.push(isPosition(v) && id !== '' ? { id, ...(v as Obj) } : { id, position: v });
        positional = true;
      } else if (k !== 'widgets@') out[k] = v;
    }
    if (positional || Object.hasOwn(body, 'widgets@')) out['widgets@'] = moves;
    operands.set(page, moves);
    outPages[page] = out;
  }
  return { layer: { ...level, pages: outPages }, operands };
}

/** The (page, id) a `missing-anchor` notice from a page's `widgets@` operand is about. */
function noticeTarget(
  notice: MergeNotice,
  operands: ReadonlyMap<string, unknown[]>,
): { page: string; id: string } | undefined {
  const parts = fromPointer(notice.path);
  const [root, page, key, index] = parts;
  if (parts.length !== 4 || root !== 'pages' || key !== 'widgets@' || page === undefined) {
    return undefined;
  }
  const entry = operands.get(page)?.[Number(index)];
  return isObject(entry) && typeof entry['id'] === 'string' ? { page, id: entry['id'] } : undefined;
}

/** The resolved layout: built-in, then each stored level §8-merged, lowest first (S7). */
export function resolveLayout(input: ResolveLayoutInput): ResolvedLayout {
  const builtin = (isObject(input.builtin) ? content(input.builtin) : undefined) ?? {};
  const fallback = (source: ResolvedLayout['source'], problems: LayoutProblem[]) => ({
    layout: structuredClone(builtin),
    source,
    instances: layoutInstances(builtin),
    problems,
    notices: [] as LayoutNotice[],
  });
  if (input.safe === true) return fallback('safe', []);

  let acc: unknown = builtin;
  let stored = false;
  const notices: LayoutNotice[] = [];
  const stale = new Set<string>();
  for (const level of LAYOUT_LEVELS) {
    const given = input.levels?.[level];
    if (given === undefined) continue;
    if (!isObject(given)) {
      return fallback('fallback', [
        { code: 'bad-layout', level, path: '', message: `the ${level} layout is not an object` },
      ]);
    }
    const raw = content(given);
    if (raw === undefined) continue;
    stored = true;
    const { layer, operands } = expandPositions(raw);
    const levelNotices: MergeNotice[] = [];
    try {
      acc = merge(acc, layer, { identity, onNotice: (n) => levelNotices.push(n) });
    } catch (e) {
      if (!(e instanceof MergeError)) throw e;
      return fallback('fallback', [{ code: e.code, level, path: e.path, message: e.message }]);
    }
    const noticed = new Set<string>();
    const missing = new Set<string>();
    for (const n of levelNotices) {
      notices.push({ ...n, level });
      const target = noticeTarget(n, operands);
      if (target === undefined) continue;
      noticed.add(staleKey(target.page, target.id));
      if (n.code === 'missing-anchor') missing.add(staleKey(target.page, target.id));
    }
    // This level's move of an item that resolved without a notice clears an earlier stale mark.
    for (const [page, moves] of operands) {
      for (const m of moves) {
        if (!isObject(m) || typeof m['id'] !== 'string') continue;
        const key = staleKey(page, m['id']);
        if (!noticed.has(key)) stale.delete(key);
      }
    }
    for (const key of missing) stale.add(key);
  }
  if (!stored) return fallback('default', []);
  const problems = validateLayout(acc);
  if (problems.length > 0) return fallback('fallback', problems);
  const layout = acc as Obj;
  // A later level's move of the item clears an earlier missing anchor only by moving it again
  // (without a notice); an instance that is no longer on its page is simply not reported.
  return {
    layout,
    source: 'stored',
    instances: layoutInstances(layout, stale),
    problems: [],
    notices,
  };
}
