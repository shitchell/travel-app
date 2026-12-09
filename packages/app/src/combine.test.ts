/**
 * The shell's view: core's fold over the bundle's user-root files, its tail and the local outbox
 * (plan v0.1 C11; residue C11-05; design:D84; contract `.ai/reports/c11-contract.md` "combine.ts").
 *
 *   tailText({from, lines}) -> '\n'.repeat(from) + each line + '\n'
 *   combineView({bundle, user, outbox, device, nowMs}) -> {files, diagnostics}
 *
 * The bundle is assembled by core from a synthetic data dir whose state files came from core's own
 * fold of the first op line, so the watermark, clock and ticks are what CI would have written.
 */
import { describe, expect, it } from 'vitest';
import { assembleBundle, foldFiles } from '@trip/core';
import type { Bundle, Op } from '@trip/core';
import { combineView, tailText } from './combine.js';

const USER = '~demo';
const TRIP = '2026-11-harbor-visit';
/** Synthetic device ULIDs. */
const DEV = '01JC000000000000000000DA01';
const OTHER_DEV = '01JC000000000000000000DB01';
const OP_FILE = `ops/${DEV}/2026-11.jsonl`;
const NOW = Date.parse('2026-12-01T00:00:00.000Z');

/** Op ids: 26 symbols, increasing with `n`. */
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;
const hlc = (iso: string, dev: string = DEV): string => `${iso}/0000/${dev}`;

function tick(n: number, task: string, value: boolean, iso: string, dev: string = DEV): Op {
  return {
    v: 1,
    id: id(n),
    dev,
    actor: USER,
    hlc: hlc(iso, dev),
    target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: task } } },
    field: 'done',
    op: 'set',
    value,
  };
}

const line = (op: Op): string => JSON.stringify(op);
const json = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;

const OP1 = tick(1, 'task-a', true, '2026-11-02T10:00:00.000Z');
const OP2 = tick(2, 'task-b', true, '2026-11-03T10:00:00.000Z');

const BASE: Record<string, string> = {
  'travel.json': json({ $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} }),
  'catalog/locations.json': json({
    $schema: 'urn:trip:schema:locations',
    'example.harbor': { name: 'Harbor', tz: 'America/New_York' },
  }),
  'catalog/users.json': json({
    $schema: 'urn:trip:schema:users',
    '~demo': { name: 'Demo', email: 'demo@example.org' },
  }),
  [`~demo/trips/${TRIP}.json`]: json({
    $schema: 'urn:trip:schema:trips',
    [TRIP]: { name: 'Harbor visit', start: '2026-11-06', end: '2026-11-12', legs: [] },
  }),
};

/**
 * A bundle whose `~demo` overlay folded OP1 (line 1 of OP_FILE) and has OP2 (line 2) in its tail:
 * the state files are core's fold of line 1 alone, then line 2 is appended.
 */
function bundleWithTail(): Bundle {
  const folded = foldFiles({ user: USER, nowMs: NOW, files: { [OP_FILE]: `${line(OP1)}\n` } });
  const files: Record<string, string> = { ...BASE };
  for (const [path, doc] of Object.entries(folded.files)) files[`${USER}/${path}`] = json(doc);
  files[`${USER}/${OP_FILE}`] = `${line(OP1)}\n${line(OP2)}\n`;
  return assembleBundle({ files, schema: 1, builtMs: NOW }).bundle;
}

type Obj = Record<string, unknown>;

/** `state/ticks.json`'s `done` for a task of TRIP, or undefined. */
function done(files: Record<string, unknown>, task: string): unknown {
  const ticks = files[`${USER}/state/ticks.json`] as Obj | undefined;
  const trip = ticks?.[TRIP] as Obj | undefined;
  const item = ((trip?.['task'] as Obj | undefined)?.[task] as Obj | undefined)?.['_'] as
    Obj | undefined;
  return (item?.['_'] as Obj | undefined)?.['done'];
}

describe('tailText (C11-05)', () => {
  it('from 0: each line followed by a newline, no blank prefix', () => {
    expect(tailText({ from: 0, lines: ['a', 'b'] })).toBe('a\nb\n');
  });

  it('from n: n blank lines first, standing for the folded lines, then the tail lines', () => {
    expect(tailText({ from: 2, lines: ['x'] })).toBe('\n\nx\n');
  });

  it('the bundle fixture really has a tail from line 1 holding OP2 only', () => {
    const tail = bundleWithTail().overlays[USER]?.tail[`${USER}/${OP_FILE}`];
    expect(tail).toEqual({ from: 1, lines: [line(OP2)] });
    expect(tailText(tail ?? { from: 0, lines: [] })).toBe(`\n${line(OP2)}\n`);
  });
});

describe('combineView: the bundle and its tail (C11-05)', () => {
  it("the tail's ops fold: OP2's tick shows, over the bundle's folded OP1", () => {
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [],
      device: OTHER_DEV,
      nowMs: NOW,
    });
    expect(done(view.files, 'task-a')).toBe(true);
    expect(done(view.files, 'task-b')).toBe(true);
  });

  it('the blank prefix counts toward the watermark: OP2 sits at line 2 and folds, OP1 is not folded again', () => {
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [],
      device: OTHER_DEV,
      nowMs: NOW,
    });
    // Were the prefix dropped, OP2 would be line 1, under the watermark of 1, and never fold.
    expect(done(view.files, 'task-b')).toBe(true);
    expect(view.diagnostics.applied).toBe(1);
    // The blank lines are neither folded nor quarantined.
    expect(view.diagnostics.quarantined.count).toBe(0);
  });

  it("files are keyed by data-dir path and carry the bundle's other files unchanged", () => {
    const bundle = bundleWithTail();
    const view = combineView({ bundle, user: USER, outbox: [], device: OTHER_DEV, nowMs: NOW });
    expect(view.files['catalog/locations.json']).toEqual(bundle.files['catalog/locations.json']);
    expect(view.files['travel.json']).toEqual(bundle.files['travel.json']);
    expect(view.files[`${USER}/trips/${TRIP}.json`]).toEqual(
      bundle.files[`${USER}/trips/${TRIP}.json`],
    );
  });

  it('does not change the bundle it is given', () => {
    const bundle = bundleWithTail();
    const before = structuredClone(bundle);
    combineView({
      bundle,
      user: USER,
      outbox: [tick(3, 'task-c', true, '2026-11-04T10:00:00.000Z')],
      device: DEV,
      nowMs: NOW,
    });
    expect(bundle).toEqual(before);
  });
});

describe('combineView: the outbox (C11-05)', () => {
  it('an outbox op folds as its own device file with no watermark entry', () => {
    const op3 = tick(3, 'task-c', true, '2026-11-04T10:00:00.000Z');
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [op3],
      device: DEV,
      nowMs: NOW,
    });
    expect(done(view.files, 'task-c')).toBe(true);
    expect(view.diagnostics.quarantined.count).toBe(0);
  });

  it('an op both in the tail and in the outbox folds once', () => {
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [OP2],
      device: DEV,
      nowMs: NOW,
    });
    expect(done(view.files, 'task-b')).toBe(true);
    expect(view.diagnostics.applied).toBe(1);
    expect(view.diagnostics.quarantined.count).toBe(0);
  });

  it("an outbox op with a later HLC overrides the bundle's value", () => {
    const later = tick(3, 'task-a', false, '2026-11-05T10:00:00.000Z');
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [later],
      device: DEV,
      nowMs: NOW,
    });
    expect(done(view.files, 'task-a')).toBe(false);
  });

  it("an outbox op with an earlier HLC loses to the bundle's value", () => {
    const earlier = tick(3, 'task-a', false, '2026-11-01T10:00:00.000Z');
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [earlier],
      device: DEV,
      nowMs: NOW,
    });
    expect(done(view.files, 'task-a')).toBe(true);
  });

  it('an outbox op overrides a tail op on the same field when its HLC is later', () => {
    const later = tick(3, 'task-b', false, '2026-11-04T10:00:00.000Z');
    const view = combineView({
      bundle: bundleWithTail(),
      user: USER,
      outbox: [later],
      device: DEV,
      nowMs: NOW,
    });
    expect(done(view.files, 'task-b')).toBe(false);
  });

  it('with no tail and no outbox, the view is the bundle', () => {
    const files: Record<string, string> = { ...BASE };
    const folded = foldFiles({ user: USER, nowMs: NOW, files: { [OP_FILE]: `${line(OP1)}\n` } });
    for (const [path, doc] of Object.entries(folded.files)) files[`${USER}/${path}`] = json(doc);
    files[`${USER}/${OP_FILE}`] = `${line(OP1)}\n`;
    const bundle = assembleBundle({ files, schema: 1, builtMs: NOW }).bundle;
    const view = combineView({ bundle, user: USER, outbox: [], device: DEV, nowMs: NOW });
    expect(view.diagnostics.applied).toBe(0);
    expect(view.files[`${USER}/state/ticks.json`]).toEqual(
      bundle.files[`${USER}/state/ticks.json`],
    );
    expect(done(view.files, 'task-a')).toBe(true);
  });
});
