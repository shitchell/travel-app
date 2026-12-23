/**
 * Chunk 26 Part B, names not ids (`.ai/reports/26-look-layout-spec.md` B1, B2): one name index
 * over the folded data, and the label a collection id shows as.
 *
 * Assumed module: `packages/app/src/names.ts`, exporting
 * - `buildNameIndex(data: Record<collection, Record<id, record>>)` returning
 *   - `name(id, field?)`: the record's `name`, else `title`, else the id itself;
 *   - `target(id, field?)`: `{ collection, id, name }` of the named record the id points at, or
 *     undefined when no record with a name or title has that id;
 * - `collectionLabel(id, labels?)`: the registered label when `labels` has one, else the id with
 *   `-`/`.`/`_` as spaces and a capital first letter.
 * `field` is the field the id sits in (`role`, `model`, …): it says which collection wins.
 */
import { describe, expect, it } from 'vitest';
import { buildNameIndex, collectionLabel } from './names.js';

type Data = Record<string, Record<string, unknown>>;

describe('the name index (B1)', () => {
  it("an id names its record's `name`", () => {
    const idx = buildNameIndex({ models: { 'generic.bag.backpack': { name: 'Backpack' } } });
    expect(idx.name('generic.bag.backpack')).toBe('Backpack');
  });

  it('a record without `name` is named by its `title`', () => {
    const idx = buildNameIndex({ trips: { 'x-trip': { title: 'Coast walk' } } });
    expect(idx.name('x-trip')).toBe('Coast walk');
  });

  it('`name` wins over `title`', () => {
    const idx = buildNameIndex({ trips: { 'x-trip': { name: 'Named', title: 'Titled' } } });
    expect(idx.name('x-trip')).toBe('Named');
  });

  it('an empty or non-string `name` falls through to `title`', () => {
    const idx = buildNameIndex({
      a: { one: { name: '', title: 'One title' }, two: { name: 7, title: 'Two title' } },
    });
    expect(idx.name('one')).toBe('One title');
    expect(idx.name('two')).toBe('Two title');
  });

  it('a record with no name and no title keeps its id, and is no link target', () => {
    const idx = buildNameIndex({ owned: { 'generic.bag.backpack#1': { model: 'm' } } });
    expect(idx.name('generic.bag.backpack#1')).toBe('generic.bag.backpack#1');
    expect(idx.target('generic.bag.backpack#1')).toBeUndefined();
  });

  it('an id no record has is shown as itself, and is no link target', () => {
    const idx = buildNameIndex({ models: { m: { name: 'M' } } });
    expect(idx.name('nowhere')).toBe('nowhere');
    expect(idx.target('nowhere')).toBeUndefined();
  });

  it('a named record is a link target naming its collection, id and name', () => {
    const idx = buildNameIndex({ locations: { 'example.coast': { name: 'The coast' } } });
    expect(idx.target('example.coast')).toEqual({
      collection: 'locations',
      id: 'example.coast',
      name: 'The coast',
    });
  });

  // One id in every collection a field can point at, plus one that sorts before them all.
  const shared = (): Data => {
    const data: Data = { aaa: { x: { name: 'from aaa' } } };
    for (const c of ['roles', 'models', 'kits', 'trips', 'locations', 'users']) {
      data[c] = { x: { name: `from ${c}` } };
    }
    return data;
  };

  it.each([
    ['role', 'roles'],
    ['model', 'models'],
    ['kit', 'kits'],
    ['trip', 'trips'],
    ['location', 'locations'],
    ['user', 'users'],
  ])('an id in several collections, in field `%s`, names the %s record', (field, collection) => {
    const idx = buildNameIndex(shared());
    expect(idx.name('x', field)).toBe(`from ${collection}`);
    expect(idx.target('x', field)).toEqual({ collection, id: 'x', name: `from ${collection}` });
  });

  it('an id in several collections with no field naming one: the first collection in sorted order', () => {
    // Insertion order puts `zeta` first; sorted order puts `alpha` first.
    const idx = buildNameIndex({
      zeta: { x: { name: 'from zeta' } },
      alpha: { x: { name: 'from alpha' } },
    });
    expect(idx.name('x')).toBe('from alpha');
    expect(idx.name('x', 'note')).toBe('from alpha');
    expect(idx.target('x')?.collection).toBe('alpha');
  });

  it('a field naming a collection that lacks the id: the first collection in sorted order that has it', () => {
    const idx = buildNameIndex({
      zeta: { x: { name: 'from zeta' } },
      beta: { x: { name: 'from beta' } },
    });
    expect(idx.name('x', 'role')).toBe('from beta');
  });

  it('a nameless record in the hinted collection does not hide a named one elsewhere', () => {
    const idx = buildNameIndex({ roles: { x: {} }, models: { x: { name: 'Model X' } } });
    expect(idx.name('x')).toBe('Model X');
  });
});

describe('the name index falls back to `text` and names owned items by model (UX-7)', () => {
  it('a record with no name or title is named by its `text`', () => {
    const idx = buildNameIndex({ tasks: { 'task-keys': { text: 'Leave the keys' } } });
    expect(idx.name('task-keys')).toBe('Leave the keys');
    expect(idx.record('tasks', 'task-keys')).toBe('Leave the keys');
  });

  it('an owned item is named "<model name> #<n>"', () => {
    const idx = buildNameIndex({
      models: { 'generic.bag.backpack': { name: 'Backpack' } },
      owned: { 'generic.bag.backpack#1': { model: 'generic.bag.backpack' } },
    });
    expect(idx.record('owned', 'generic.bag.backpack#1')).toBe('Backpack #1');
  });

  it('record() is undefined for a nameless record or another collection', () => {
    const idx = buildNameIndex({ models: { m: {} }, roles: { r: { name: 'R' } } });
    expect(idx.record('models', 'm')).toBeUndefined();
    expect(idx.record('models', 'r')).toBeUndefined();
  });
});

describe('collection labels (B2)', () => {
  it.each([
    ['phrase-categories', 'Phrase categories'],
    ['rating-dimensions', 'Rating dimensions'],
    ['models', 'Models'],
    ['a.b_c-d', 'A b c d'],
  ])('%j with no registered label reads %j', (id, label) => {
    expect(collectionLabel(id)).toBe(label);
  });

  it("a collection's registered label wins", () => {
    expect(collectionLabel('phrase-categories', { 'phrase-categories': 'Phrases' })).toBe(
      'Phrases',
    );
  });

  it('the check-in collection reads "Check-in preferences" (review UX-08)', () => {
    expect(collectionLabel('checkin-state')).toBe('Check-in preferences');
  });

  it('a registered label for another collection does not apply', () => {
    expect(collectionLabel('rating-dimensions', { 'phrase-categories': 'Phrases' })).toBe(
      'Rating dimensions',
    );
  });
});
