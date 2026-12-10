/**
 * Layout as data through the one layer stack (DESIGN §15.2, §15.5, §8; design:D142, design:D143,
 * design:D144, design:D156; spec-gate digest `.ai/c13-spec.md` L4, L5, S7, W6, GAP-L3, GAP-S4,
 * GAP-SF1).
 *
 * A layout document is the `layouts` collection's records: `{pages: {<pageId>: {title, widgets:
 * [{id, w, props?}]}}, tabs, menu}`. Each stored level is §8-merged over the built-in one, lowest
 * first (built-in, catalog, user, trip, device). `resolveLayout` reports which source won:
 * `default` (nothing stored), `stored`, `safe` (GAP-SF1) or `fallback` (the merged layout failed
 * validation, so the built-in default is used). Fixtures are by hand.
 */
import { describe, expect, it } from 'vitest';
import { layoutInstances, resolveLayout, validateLayout } from './layout.js';

type Obj = Record<string, unknown>;

function builtin(): Obj {
  return {
    pages: {
      home: {
        title: 'Home',
        widgets: [
          { id: 'a', w: 'Stack', props: { gap: 1 } },
          { id: 'b', w: 'CollectionIndex', props: { limit: 3, compact: true } },
          { id: 'c', w: 'Banner' },
        ],
      },
      trips: { title: 'Trips', widgets: [{ id: 't', w: 'TripList', props: {} }] },
    },
    tabs: ['home', 'trips'],
    menu: ['home', 'trips'],
  };
}

const DEFAULT_INSTANCES = [
  { page: 'home', id: 'a', w: 'Stack', props: { gap: 1 } },
  { page: 'home', id: 'b', w: 'CollectionIndex', props: { limit: 3, compact: true } },
  { page: 'home', id: 'c', w: 'Banner', props: {} },
  { page: 'trips', id: 't', w: 'TripList', props: {} },
];

const ids = (r: { instances: { page: string; id: string }[] }, page: string): string[] =>
  r.instances.filter((i) => i.page === page).map((i) => i.id);

describe('layoutInstances (GAP-L3)', () => {
  it('lists every page in order, each instance in render order, as {page, id, w, props}', () => {
    expect(layoutInstances(builtin())).toEqual(DEFAULT_INSTANCES);
  });

  it('an unknown widget type is kept with its props (W4: a placeholder renders it)', () => {
    const doc = builtin();
    (doc['pages'] as Obj)['x'] = {
      title: 'X',
      widgets: [{ id: 'q', w: 'NoSuchWidget', props: { keep: [1, 2] } }],
    };
    expect(validateLayout(doc)).toEqual([]);
    expect(layoutInstances(doc)).toContainEqual({
      page: 'x',
      id: 'q',
      w: 'NoSuchWidget',
      props: { keep: [1, 2] },
    });
  });
});

describe('validateLayout (design:D144: stable ids; L4)', () => {
  it('the fixture default validates', () => {
    expect(validateLayout(builtin())).toEqual([]);
  });

  it('an instance with no id: missing-id, naming the page', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['trips'] as Obj)['widgets'] = [{ w: 'TripList' }];
    expect(validateLayout(doc)).toContainEqual(
      expect.objectContaining({ code: 'missing-id', page: 'trips' }),
    );
  });

  it('an instance with an empty-string id: missing-id', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['trips'] as Obj)['widgets'] = [{ id: '', w: 'TripList' }];
    expect(validateLayout(doc).map((p) => p.code)).toContain('missing-id');
  });

  it('two instances with one id on a page: duplicate-id, naming the page and the id', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['home'] as Obj)['widgets'] = [
      { id: 'a', w: 'Stack' },
      { id: 'a', w: 'Banner' },
    ];
    expect(validateLayout(doc)).toContainEqual(
      expect.objectContaining({ code: 'duplicate-id', page: 'home', id: 'a' }),
    );
  });

  it('one id on two different pages is allowed (ids are unique per page)', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['trips'] as Obj)['widgets'] = [{ id: 'a', w: 'TripList' }];
    expect(validateLayout(doc)).toEqual([]);
  });

  it('an instance with no widget type: bad-instance', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['trips'] as Obj)['widgets'] = [{ id: 't' }];
    expect(validateLayout(doc).map((p) => p.code)).toContain('bad-instance');
  });

  it('props that are not an object: bad-instance', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['trips'] as Obj)['widgets'] = [{ id: 't', w: 'TripList', props: 5 }];
    expect(validateLayout(doc).map((p) => p.code)).toContain('bad-instance');
  });

  it('a page whose widgets is not a list: bad-page', () => {
    const doc = builtin();
    ((doc['pages'] as Obj)['trips'] as Obj)['widgets'] = { t: {} };
    expect(validateLayout(doc).map((p) => p.code)).toContain('bad-page');
  });

  it('no pages at all: no-pages', () => {
    expect(validateLayout({ tabs: [], menu: [] }).map((p) => p.code)).toContain('no-pages');
  });

  it('a tab or menu entry naming no page: unknown-page', () => {
    const doc = builtin();
    doc['tabs'] = ['home', 'ghost'];
    expect(validateLayout(doc)).toContainEqual(
      expect.objectContaining({ code: 'unknown-page', page: 'ghost' }),
    );
  });
});

describe('resolveLayout: the built-in default and the stack (S7; GAP-L3)', () => {
  it('nothing stored: the default, source "default"', () => {
    const r = resolveLayout({ builtin: builtin() });
    expect(r.source).toBe('default');
    expect(r.instances).toEqual(DEFAULT_INSTANCES);
    expect(r.problems).toEqual([]);
  });

  it('stored levels holding only $schema and v count as nothing stored', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { $schema: 'urn:trip:schema:layouts', v: 1 } },
    });
    expect(r.source).toBe('default');
    expect(r.instances).toEqual(DEFAULT_INSTANCES);
  });

  it('a per-instance patch (key*) merges its props, keeping the rest: source "stored"', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets*': [{ id: 'b', props: { limit: 9 } }] } } } },
    });
    expect(r.source).toBe('stored');
    expect(r.instances.find((i) => i.id === 'b')?.props).toEqual({ limit: 9, compact: true });
    expect(ids(r, 'home')).toEqual(['a', 'b', 'c']);
  });

  it('levels merge lowest first: user over catalog, device over trip', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        device: { pages: { home: { title: 'D' } } },
        catalog: { pages: { home: { title: 'C' }, trips: { title: 'C2' } } },
        user: { pages: { trips: { title: 'U' } } },
        trip: { pages: { home: { title: 'T' } } },
      },
    });
    const pages = r.layout['pages'] as Record<string, Obj>;
    expect(pages['home']?.['title']).toBe('D');
    expect(pages['trips']?.['title']).toBe('U');
  });

  it('key@ reorder in a user layout moves the instance (L5)', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets@': [{ id: 'a', after: 'c' }] } } } },
    });
    expect(ids(r, 'home')).toEqual(['b', 'c', 'a']);
    expect(r.source).toBe('stored');
  });

  it('a widgets@.<id> position field moves that instance (GAP-S4)', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets@.c': { first: true } } } } },
    });
    expect(ids(r, 'home')).toEqual(['c', 'a', 'b']);
  });

  it('position fields for two different widgets both apply (concurrent reorders survive)', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        user: { pages: { home: { 'widgets@.c': { first: true }, 'widgets@.a': { last: true } } } },
      },
    });
    expect(ids(r, 'home')).toEqual(['c', 'b', 'a']);
  });

  it('a missing anchor places the instance last and marks it stale; the layout is still used', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets@': [{ id: 'a', after: 'gone' }] } } } },
    });
    expect(r.source).toBe('stored');
    expect(ids(r, 'home')).toEqual(['b', 'c', 'a']);
    expect(r.instances.find((i) => i.id === 'a')?.stale).toBe(true);
    expect(r.instances.find((i) => i.id === 'b')?.stale).toBeUndefined();
  });

  it("a later level's valid move of the instance clears an earlier missing anchor's stale mark", () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        catalog: { pages: { home: { 'widgets@.a': { after: 'gone' } } } },
        user: { pages: { home: { 'widgets@.a': { first: true } } } },
      },
    });
    expect(r.source).toBe('stored');
    expect(ids(r, 'home')).toEqual(['a', 'b', 'c']);
    expect(r.instances.find((i) => i.id === 'a')?.stale).toBeUndefined();
  });

  it("a later level's move of another instance leaves the stale mark", () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        catalog: { pages: { home: { 'widgets@.a': { after: 'gone' } } } },
        user: { pages: { home: { 'widgets@.c': { first: true } } } },
      },
    });
    expect(r.instances.find((i) => i.id === 'a')?.stale).toBe(true);
  });

  it('a stored change whose target is gone is reported, never silently dropped', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets@.gone': { first: true } } } } },
    });
    expect(r.source).toBe('stored');
    expect(ids(r, 'home')).toEqual(['a', 'b', 'c']);
    expect(r.notices).toContainEqual(expect.objectContaining({ code: 'missing-target' }));
  });

  it('the resolved layout carries no widgets@.<id> fields of its own', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets@.c': { first: true } } } } },
    });
    expect(Object.keys((r.layout['pages'] as Record<string, Obj>)['home'] ?? {})).not.toContain(
      'widgets@.c',
    );
  });

  it('never mutates its inputs', () => {
    const base = builtin();
    const user = { pages: { home: { 'widgets@.c': { first: true } } } };
    const before = JSON.stringify([base, user]);
    resolveLayout({ builtin: base, levels: { user } });
    expect(JSON.stringify([base, user])).toBe(before);
  });
});

describe('resolveLayout: a layout that fails validation falls back (W6; design:D142)', () => {
  it('a duplicate instance id from a stored layout: the built-in default, source "fallback"', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        user: {
          pages: {
            home: {
              widgets: [
                { id: 'z', w: 'Banner' },
                { id: 'z', w: 'Stack' },
              ],
            },
          },
        },
      },
    });
    expect(r.source).toBe('fallback');
    expect(r.instances).toEqual(DEFAULT_INSTANCES);
    expect(r.problems).toContainEqual(expect.objectContaining({ code: 'duplicate-id' }));
  });

  it('a key@ cycle: reorder-cycle, fallback to the default', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: { user: { pages: { home: { 'widgets@': [{ id: 'a', after: 'a' }] } } } },
    });
    expect(r.source).toBe('fallback');
    expect(r.instances).toEqual(DEFAULT_INSTANCES);
    expect(r.problems).toContainEqual(expect.objectContaining({ code: 'reorder-cycle' }));
  });

  it('a schema-shaped failure (pages not an object): fallback to the default', () => {
    const r = resolveLayout({ builtin: builtin(), levels: { user: { pages: 5 } } });
    expect(r.source).toBe('fallback');
    expect(r.instances).toEqual(DEFAULT_INSTANCES);
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it('one invalid level falls the whole stack back to built-in, a valid catalog level included', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        catalog: { pages: { home: { title: 'Catalog home' } } },
        user: { pages: { home: { widgets: [{ w: 'Banner' }] } } },
      },
    });
    expect(r.source).toBe('fallback');
    expect((r.layout['pages'] as Record<string, Obj>)['home']?.['title']).toBe('Home');
  });
});

describe('resolveLayout: safe mode (GAP-SF1)', () => {
  it('ignores every stored level: the default instances, source "safe"', () => {
    const r = resolveLayout({
      builtin: builtin(),
      levels: {
        catalog: { pages: { home: { title: 'C' } } },
        user: { pages: { home: { 'widgets@.c': { first: true } } } },
        device: { pages: 5 },
      },
      safe: true,
    });
    expect(r.source).toBe('safe');
    expect(r.instances).toEqual(DEFAULT_INSTANCES);
    expect(r.problems).toEqual([]);
  });
});
