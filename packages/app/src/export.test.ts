/**
 * Export outbox: the last-resort file (plan v0.1 C11; DESIGN §21 phase 1; design:D86; residue
 * C11-08; contract `.ai/reports/c11-contract.md` "export.ts").
 *
 *   exportOutbox({device, actor, records, nowMs}) -> {fileName, text}
 *
 * `fileName` is `trip-outbox-<device>-<UTC time, digits only>.json`; `text` is
 * `{kind: 'trip-outbox', v: 1, exportedAt, device, actor, ops}` pretty-printed with a trailing
 * newline, `ops` being every op the outbox still holds (unsynced, and delivered but not yet
 * retired), verbatim, in id order.
 */
import { describe, expect, it } from 'vitest';
import type { Op } from '@trip/core';
import { exportOutbox } from './export.js';

const USER = '~demo';
const DEV = '01JC000000000000000000DA01';
const NOW = Date.parse('2026-12-09T10:20:30.456Z');

const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

function op(n: number, extra: Record<string, unknown> = {}): Op {
  return {
    v: 1,
    id: id(n),
    dev: DEV,
    actor: USER,
    hlc: `2026-12-09T10:00:${String(n).padStart(2, '0')}.000Z/0000/${DEV}`,
    target: {
      collection: 'state/ticks',
      key: { trip: '2026-11-harbor-visit', item: { type: 'task', id: `task-${String(n)}` } },
    },
    field: 'done',
    op: 'set',
    value: n % 2 === 0,
    ...extra,
  };
}

interface Exported {
  fileName: string;
  text: string;
}

const RECORDS = [
  { op: op(3), delivered: false },
  { op: op(1, { base: false }), delivered: true },
  { op: op(2, { extra: { kept: ['as', 'is'] } }), delivered: false },
];

const exported = (records = RECORDS): Exported =>
  exportOutbox({ device: DEV, actor: USER, records, nowMs: NOW });

describe('exportOutbox: the file (C11-08)', () => {
  it('the name is trip-outbox-<device>-<UTC time as digits>.json', () => {
    const { fileName } = exported();
    expect(fileName).toMatch(new RegExp(`^trip-outbox-${DEV}-\\d+\\.json$`));
    // The digits are the UTC time, from the year down to at least the second.
    const digits = fileName.slice(`trip-outbox-${DEV}-`.length, -'.json'.length);
    expect(digits.startsWith('20261209102030')).toBe(true);
  });

  it('the text is the envelope pretty-printed, with one trailing newline', () => {
    const { text } = exported();
    const doc = JSON.parse(text) as unknown;
    expect(text).toBe(`${JSON.stringify(doc, null, 2)}\n`);
  });

  it('the envelope: kind trip-outbox, v 1, exportedAt, device and actor', () => {
    const doc = JSON.parse(exported().text) as Record<string, unknown>;
    expect(doc['kind']).toBe('trip-outbox');
    expect(doc['v']).toBe(1);
    expect(doc['exportedAt']).toBe(new Date(NOW).toISOString());
    expect(doc['device']).toBe(DEV);
    expect(doc['actor']).toBe(USER);
    expect(Object.keys(doc).sort()).toEqual(['actor', 'device', 'exportedAt', 'kind', 'ops', 'v']);
  });
});

describe('exportOutbox: the ops (C11-08)', () => {
  it('holds every op it is given, delivered or not, in id order', () => {
    const doc = JSON.parse(exported().text) as { ops: Op[] };
    expect(doc.ops.map((o) => o.id)).toEqual([id(1), id(2), id(3)]);
  });

  it('each op is verbatim: unknown members and base kept, nothing added', () => {
    const doc = JSON.parse(exported().text) as { ops: Op[] };
    expect(doc.ops).toEqual([
      op(1, { base: false }),
      op(2, { extra: { kept: ['as', 'is'] } }),
      op(3),
    ]);
  });

  it('an empty outbox exports an empty ops list', () => {
    const doc = JSON.parse(exported([]).text) as { ops: Op[] };
    expect(doc.ops).toEqual([]);
  });

  it('does not change the records it is given', () => {
    const records = structuredClone(RECORDS);
    exported(records);
    expect(records).toEqual(RECORDS);
  });
});
