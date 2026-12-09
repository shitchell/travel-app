/**
 * The importer seam's pure helpers (plan v0.1 C9; residue C9-02, C9-03, C9-04; contract
 * `.ai/reports/c9-contract.md` A1): `checkImportResult`, `importPathProblem`, `stampImportOps` and
 * `importOpFiles`, exported from `@trip/core`. Expected ops, HLCs and file names are written by
 * hand; the fold is called only to show stamped ops fold as an importer's (C7-02).
 */
import { describe, expect, it } from 'vitest';
import type { ImportOpIntent } from './import.js';
import type { Op } from './index.js';
import * as core from './index.js';
import {
  checkImportResult,
  foldFiles,
  importOpFiles,
  importPathProblem,
  isUlid,
  parseHlc,
  stampImportOps,
  ulidTime,
} from './index.js';

const DEV = '01JC000000000000000000MA01';
const USER = '~demo';
const TRIP = '2026-11-demo-trip';
const AT = '2026-11-01T00:00:00.000Z';
const AT_MS = Date.parse(AT);
const LIMIT = 512 * 1024;
/** One backslash, kept out of the paths' text so they read as written. */
const BS = '\\';

const KEY = { trip: TRIP, role: 'example.lamp', model: 'example.lamp.small', instance: '_' };
const rating = (
  dimension: string,
  v: number,
  key: Record<string, unknown> = KEY,
): ImportOpIntent => ({
  target: { collection: `ratings/${dimension}`, key },
  field: 'v',
  op: 'set',
  value: v,
});

/** The op's device id. */
const deviceOf = (o: Op): unknown => {
  const { dev } = o;
  return dev;
};

describe('@trip/core exports the import helpers (contract A1)', () => {
  it('checkImportResult, importPathProblem, stampImportOps and importOpFiles are functions', () => {
    const exported = core as unknown as Record<string, unknown>;
    for (const name of [
      'checkImportResult',
      'importPathProblem',
      'stampImportOps',
      'importOpFiles',
    ]) {
      expect(typeof exported[name], name).toBe('function');
    }
  });
});

// ---------- checkImportResult ----------

describe("checkImportResult: an ImportResult's shape (C9-02, C9-03)", () => {
  const good = {
    files: {
      'catalog/roles.json': { $schema: 'urn:trip:schema:roles' },
      '~demo/notes/example.md': '# Example\n',
    },
    ops: [
      rating('usage', 4),
      { target: { collection: 'ratings/usage', key: KEY }, field: 'v', op: 'unset' },
    ],
  };

  it('a good result: ok true, the result itself', () => {
    expect(checkImportResult(good)).toEqual({ ok: true, result: good });
  });

  it('empty files and no ops: ok', () => {
    expect(checkImportResult({ files: {}, ops: [] })).toEqual({
      ok: true,
      result: { files: {}, ops: [] },
    });
  });

  it('a set with a null value is a set with a value: ok', () => {
    const value = { files: {}, ops: [{ ...rating('usage', 1), value: null }] };
    expect(checkImportResult(value).ok).toBe(true);
  });

  const one = rating('usage', 4);
  const setWithoutValue = { target: one.target, field: one.field, op: one.op };
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'files'],
    ['an array', []],
    ['no files', { ops: [] }],
    ['no ops', { files: {} }],
    ['files an array', { files: [], ops: [] }],
    ['files null', { files: null, ops: [] }],
    ['files a string', { files: 'catalog/roles.json', ops: [] }],
    ['ops an object', { files: {}, ops: {} }],
    ['ops null', { files: {}, ops: null }],
    ['an op that is null', { files: {}, ops: [null] }],
    ['an op that is a string', { files: {}, ops: ['set'] }],
    ['an op with no target', { files: {}, ops: [{ field: 'v', op: 'set', value: 1 }] }],
    [
      'a target collection that is not a string',
      { files: {}, ops: [{ ...one, target: { collection: 3, key: KEY } }] },
    ],
    ['a target with no collection', { files: {}, ops: [{ ...one, target: { key: KEY } }] }],
    [
      'a target key that is an array',
      { files: {}, ops: [{ ...one, target: { collection: 'ratings/usage', key: [] } }] },
    ],
    [
      'a target key that is null',
      { files: {}, ops: [{ ...one, target: { collection: 'ratings/usage', key: null } }] },
    ],
    [
      'a target key that is a string',
      { files: {}, ops: [{ ...one, target: { collection: 'ratings/usage', key: 'k' } }] },
    ],
    ['a field that is not a string', { files: {}, ops: [{ ...one, field: 1 }] }],
    ['no field', { files: {}, ops: [{ target: one.target, op: 'set', value: 1 }] }],
    ['op neither set nor unset', { files: {}, ops: [{ ...one, op: 'append' }] }],
    ['a set without a value', { files: {}, ops: [setWithoutValue] }],
    ['an unset with a value', { files: {}, ops: [{ ...one, op: 'unset' }] }],
    ['an extra top-level key', { files: {}, ops: [], extra: true }],
    ['a good op then a bad one', { files: {}, ops: [one, { ...one, op: 'merge' }] }],
  ])('%s: ok false with a message', (_label, value) => {
    const res = checkImportResult(value);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(typeof res.message).toBe('string');
    expect(res.message.length).toBeGreaterThan(0);
  });
});

// ---------- importPathProblem ----------

describe('importPathProblem: which file paths an import may write (C9-03)', () => {
  it.each([
    'travel.json',
    'catalog/roles.json',
    'catalog/nested/deeper/file.json',
    'catalog/state/example.json',
    'catalog/ops/example.json',
    '~demo/roles.json',
    '~demo/trips/2026-11-demo-trip.json',
    '~demo/notes/example-import.md',
    '~user/roles.json',
    '~name/notes/example.md',
    '~demo/ops-notes/example.md',
    '~demo/statement.json',
    '~demo/notes/ops/example.md',
  ])('%s: allowed (undefined)', (path) => {
    expect(importPathProblem(path)).toBeUndefined();
  });

  it.each([
    ['absolute', '/catalog/roles.json'],
    ['absolute travel.json', '/travel.json'],
    ['a backslash', `catalog${BS}roles.json`],
    ['a backslash inside an overlay', `~demo/notes${BS}example.md`],
    ['an empty segment', 'catalog//roles.json'],
    ['a trailing slash', 'catalog/'],
    ['a trailing slash under an overlay', '~demo/notes/'],
    ['the empty path', ''],
    ['a . segment', 'catalog/./roles.json'],
    ['a leading . segment', './travel.json'],
    ['a .. segment', '~demo/../catalog/roles.json'],
    ['a .. that leaves the data dir', '../outside.json'],
    ['.. alone', '..'],
    ['outside travel.json, catalog/ and the overlays', 'notes/example.md'],
    ['a look-alike of travel.json', 'catalog-travel.json'],
    ['a look-alike of catalog', 'catalogue/roles.json'],
    ['catalog itself, not under it', 'catalog'],
    ['an overlay itself, not under it', '~demo'],
    ['an overlay with no name', '~/roles.json'],
    ['an overlay name with a capital', '~Demo/roles.json'],
    ['an overlay name starting with a dash', '~-demo/roles.json'],
    ['under ~*/ops/', '~demo/ops/01JC000000000000000000MA01/import-2026-11.jsonl'],
    ['directly under ~*/ops/', '~demo/ops/example.json'],
    ['under ~*/ops/ of another overlay', '~user/ops/example.jsonl'],
    ['under ~*/state/', '~demo/state/clock.json'],
    ['under ~*/state/, nested', '~demo/state/deeper/example.json'],
  ])('%s (%s): refused with a reason', (_label, path) => {
    const reason = importPathProblem(path);
    expect(typeof reason).toBe('string');
    expect((reason ?? '').length).toBeGreaterThan(0);
  });
});

// ---------- stampImportOps ----------

describe('stampImportOps: the CLI stamps the parts an adapter leaves out (C9-04)', () => {
  const stamp = (intents: ImportOpIntent[], atMs = AT_MS): Op[] =>
    stampImportOps(intents, { dev: DEV, actor: USER, atMs });

  it('no intents: no ops', () => {
    expect(stamp([])).toEqual([]);
  });

  it('a set: v 1, id, the device, the actor, the HLC, then the intent, in exactly that key order', () => {
    const [o] = stamp([rating('usage', 4)]);
    if (o === undefined) throw new Error('no op');
    expect(Object.keys(o)).toEqual([
      'v',
      'id',
      'dev',
      'actor',
      'hlc',
      'target',
      'field',
      'op',
      'value',
    ]);
    expect(o.v).toBe(1);
    expect(deviceOf(o)).toBe(DEV);
    expect(o.actor).toBe(USER);
    expect(o.target).toEqual({ collection: 'ratings/usage', key: KEY });
    expect(o.field).toBe('v');
    expect(o.op).toBe('set');
    expect(o.value).toBe(4);
  });

  it('an unset: the same keys without value', () => {
    const [o] = stamp([
      { target: { collection: 'ratings/usage', key: KEY }, field: 'v', op: 'unset' },
    ]);
    if (o === undefined) throw new Error('no op');
    expect(Object.keys(o)).toEqual(['v', 'id', 'dev', 'actor', 'hlc', 'target', 'field', 'op']);
    expect(o.op).toBe('unset');
  });

  it('no op carries base (a machine op fills only unset fields)', () => {
    const ops = stamp([rating('usage', 4), rating('importance', 2)]);
    expect(ops).toHaveLength(2);
    for (const o of ops) expect(Object.keys(o)).not.toContain('base');
  });

  it('ids are ULIDs at the given time, strictly increasing', () => {
    const ops = stamp([
      rating('usage', 1),
      rating('usage', 2),
      rating('usage', 3),
      rating('importance', 4),
    ]);
    expect(ops).toHaveLength(4);
    for (const o of ops) {
      expect(isUlid(o.id), o.id).toBe(true);
      expect(ulidTime(o.id)).toBe(AT_MS);
    }
    for (let i = 1; i < ops.length; i++) {
      const [a, b] = [ops[i - 1]?.id ?? '', ops[i]?.id ?? ''];
      expect(b > a, `${b} > ${a}`).toBe(true);
    }
  });

  it('HLCs tick from the given time: counter 0, 1, 2 at that ms, all with the device', () => {
    const ops = stamp([rating('usage', 1), rating('usage', 2), rating('importance', 3)]);
    expect(ops.map((o) => o.hlc)).toEqual([
      `${AT}/0000/${DEV}`,
      `${AT}/0001/${DEV}`,
      `${AT}/0002/${DEV}`,
    ]);
    for (const o of ops) expect(parseHlc(o.hlc)?.dev).toBe(DEV);
  });

  it('another time stamps another time', () => {
    const at = '2027-01-15T08:30:00.250Z';
    const [o] = stamp([rating('usage', 1)], Date.parse(at));
    expect(o?.hlc).toBe(`${at}/0000/${DEV}`);
    expect(ulidTime(o?.id ?? '')).toBe(Date.parse(at));
  });

  it('the ops keep the intents in order', () => {
    const intents = [
      rating('usage', 5),
      rating('importance', 0),
      rating('usage', 3, { ...KEY, instance: '2' }),
    ];
    const ops = stamp(intents);
    expect(
      ops.map((o) => ({ target: o.target, field: o.field, op: o.op, value: o.value })),
    ).toEqual(intents);
  });

  it('stamped ops in an import file fold as an importer device: all applied, values in the tables', () => {
    const ops = stamp([
      rating('usage', 4),
      rating('importance', 2),
      rating('usage', 3, { ...KEY, instance: '2' }),
    ]);
    const files: Record<string, string> = {};
    for (const f of importOpFiles(ops)) files[`ops/${DEV}/${f.name}`] = `${f.lines.join('\n')}\n`;
    const folded = foldFiles({ user: USER, nowMs: AT_MS, files });
    expect(folded.machineDevices).toEqual([DEV]);
    expect(folded.diagnostics.applied).toBe(3);
    expect(folded.diagnostics.quarantined.count).toBe(0);
    expect(folded.files['ratings/usage.json']).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [TRIP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 4 }, '2': { v: 3 } } } },
    });
    expect(folded.files['ratings/importance.json']).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [TRIP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 2 } } } },
    });
  });
});

// ---------- importOpFiles ----------

/** A hand-written op at `iso` and `counter`, whose value is `value`. */
function opAt(n: number, iso: string, value: unknown, counter = 0): Op {
  return {
    v: 1,
    id: `01JB${String(n).padStart(22, '0')}`,
    dev: DEV,
    actor: USER,
    hlc: `${iso}/${String(counter).padStart(4, '0')}/${DEV}`,
    target: { collection: 'ratings/usage', key: KEY },
    field: 'v',
    op: 'set',
    value,
  };
}

const lineBytes = (o: Op): number => Buffer.byteLength(JSON.stringify(o), 'utf8');
const fileBytes = (lines: string[]): number => Buffer.byteLength(`${lines.join('\n')}\n`, 'utf8');

describe('importOpFiles: the import file names and lines (C9-04; C8-06 rolling)', () => {
  it('no ops: no files', () => {
    expect(importOpFiles([])).toEqual([]);
  });

  it('a few ops: one file import-<yyyy-mm>.jsonl, one JSON.stringify line per op, in order', () => {
    const ops = [opAt(1, AT, 4), opAt(2, AT, 2, 1), opAt(3, AT, 5, 2)];
    expect(importOpFiles(ops)).toEqual([
      { name: 'import-2026-11.jsonl', lines: ops.map((o) => JSON.stringify(o)) },
    ]);
  });

  it('the month is the UTC month of the first op: 2026-11-30T23:59:59.999Z is 2026-11', () => {
    const files = importOpFiles([opAt(1, '2026-11-30T23:59:59.999Z', 1)]);
    expect(files.map((f) => f.name)).toEqual(['import-2026-11.jsonl']);
  });

  it('the month is the UTC month of the first op: 2026-12-01T00:30:00.000Z is 2026-12', () => {
    const files = importOpFiles([opAt(1, '2026-12-01T00:30:00.000Z', 1)]);
    expect(files.map((f) => f.name)).toEqual(['import-2026-12.jsonl']);
  });

  it('a year boundary: 2027-01-01T00:00:00.000Z is 2027-01', () => {
    const files = importOpFiles([opAt(1, '2027-01-01T00:00:00.000Z', 1)]);
    expect(files.map((f) => f.name)).toEqual(['import-2027-01.jsonl']);
  });

  it("later ops in another month stay in the first op's file", () => {
    const ops = [opAt(1, '2026-11-30T23:59:59.999Z', 1), opAt(2, '2026-12-01T00:00:00.000Z', 2)];
    expect(importOpFiles(ops)).toEqual([
      { name: 'import-2026-11.jsonl', lines: ops.map((o) => JSON.stringify(o)) },
    ]);
  });

  /** Two ops whose one-file bytes (lines, '\n' between, one trailing '\n') total `total`. */
  function pair(total: number): [Op, Op] {
    const second = opAt(2, AT, 3, 1);
    const pad = total - 2 - lineBytes(second) - lineBytes(opAt(1, AT, ''));
    return [opAt(1, AT, 'x'.repeat(pad)), second];
  }

  it('one byte under 512 KB: both ops stay in one file', () => {
    const ops = pair(LIMIT - 1);
    const files = importOpFiles(ops);
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe('import-2026-11.jsonl');
    expect(fileBytes(files[0]?.lines ?? [])).toBe(LIMIT - 1);
  });

  it('exactly 512 KB: the second op rolls to import-<yyyy-mm>.1.jsonl', () => {
    const ops = pair(LIMIT);
    expect(fileBytes(ops.map((o) => JSON.stringify(o)))).toBe(LIMIT);
    expect(importOpFiles(ops)).toEqual([
      { name: 'import-2026-11.jsonl', lines: [JSON.stringify(ops[0])] },
      { name: 'import-2026-11.1.jsonl', lines: [JSON.stringify(ops[1])] },
    ]);
  });

  it('the limit counts UTF-8 bytes, not characters: one two-byte character tips it over', () => {
    const [first, second] = pair(LIMIT - 1);
    const value = String(first.value);
    const wide = { ...first, value: `${value.slice(0, -1)}é` };
    expect(JSON.stringify(wide).length).toBe(JSON.stringify(first).length);
    expect(fileBytes([JSON.stringify(wide), JSON.stringify(second)])).toBe(LIMIT);
    const files = importOpFiles([wide, second]);
    expect(files.map((f) => f.name)).toEqual(['import-2026-11.jsonl', 'import-2026-11.1.jsonl']);
    expect(files[0]?.lines).toEqual([JSON.stringify(wide)]);
  });

  it('three large ops: .jsonl, .1.jsonl, .2.jsonl, each under 512 KB, the lines in order', () => {
    const big = 'x'.repeat(300_000);
    const ops = [opAt(1, AT, big), opAt(2, AT, big, 1), opAt(3, AT, big, 2)];
    const files = importOpFiles(ops);
    expect(files.map((f) => f.name)).toEqual([
      'import-2026-11.jsonl',
      'import-2026-11.1.jsonl',
      'import-2026-11.2.jsonl',
    ]);
    for (const f of files) expect(fileBytes(f.lines)).toBeLessThan(LIMIT);
    expect(files.flatMap((f) => f.lines)).toEqual(ops.map((o) => JSON.stringify(o)));
  });

  it('many small ops fill each file before rolling: none reaches 512 KB, none is empty', () => {
    const ops = Array.from({ length: 4000 }, (_, i) => opAt(i + 1, AT, 'y'.repeat(200), i));
    const files = importOpFiles(ops);
    expect(files.length).toBeGreaterThan(1);
    expect(files[0]?.name).toBe('import-2026-11.jsonl');
    files.slice(1).forEach((f, i) => {
      expect(f.name).toBe(`import-2026-11.${String(i + 1)}.jsonl`);
    });
    for (const f of files) {
      expect(f.lines.length).toBeGreaterThan(0);
      expect(fileBytes(f.lines)).toBeLessThan(LIMIT);
    }
    // Each file but the last is full: its next op's line would have reached the limit.
    for (let i = 0; i + 1 < files.length; i++) {
      const lines = files[i]?.lines ?? [];
      const next = files[i + 1]?.lines[0] ?? '';
      expect(fileBytes([...lines, next])).toBeGreaterThanOrEqual(LIMIT);
    }
    expect(files.flatMap((f) => f.lines)).toEqual(ops.map((o) => JSON.stringify(o)));
  });
});
