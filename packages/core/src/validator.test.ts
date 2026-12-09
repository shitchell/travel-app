/**
 * Core's schema pass over the repo's own `schema/` and the shared fixtures (plan v0.1 C1;
 * design:D3, design:D74, residue R3-01). The CLI tests drive the same checks through face A.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createAjv, lintSchemas, validateDocuments } from './validator.js';
import type { DataDocument, SchemaFile } from './validator.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function schemas(): SchemaFile[] {
  const dir = join(ROOT, 'schema');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => ({ file, schema: readJson(join(dir, file)) }));
}

function documents(dir: string): Record<string, DataDocument> {
  const out: Record<string, DataDocument> = {};
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) visit(full);
      else if (e.name.endsWith('.json')) {
        out[relative(dir, full).split(sep).join('/')] = { ok: true, value: readJson(full) };
      }
    }
  };
  visit(dir);
  return out;
}

const fixtureNames = (kind: string): string[] => readdirSync(join(FIXTURES, kind)).sort();

describe("the repo's schema/", () => {
  it('passes the restricted-dialect lint', () => {
    expect(lintSchemas(schemas())).toEqual([]);
  });

  it('compiles every schema with Ajv 2020 in strict mode', () => {
    const ajv = createAjv();
    for (const { schema } of schemas()) ajv.addSchema(schema as object);
    for (const { file, schema } of schemas()) {
      const id = (schema as { $id: string }).$id;
      expect(() => ajv.getSchema(id), file).not.toThrow();
    }
  });
});

describe('validateDocuments over the fixtures', () => {
  it.each(fixtureNames('valid'))('valid/%s: no errors', (name) => {
    const { errors } = validateDocuments(schemas(), documents(join(FIXTURES, 'valid', name)));
    expect(errors).toEqual([]);
  });

  it.each(fixtureNames('invalid'))('invalid/%s: at least one data error', (name) => {
    const { errors } = validateDocuments(schemas(), documents(join(FIXTURES, 'invalid', name)));
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e.check).toBe('data');
  });

  it('warns on an unknown record field, not on an x- one', () => {
    const plain = validateDocuments(
      schemas(),
      documents(join(FIXTURES, 'valid', 'trip-unknown-field')),
    );
    expect(plain.warnings.map((w) => w.path)).toEqual(['/2026-11-harbor-visit/mood']);
    const quiet = validateDocuments(schemas(), documents(join(FIXTURES, 'valid', 'trip-x-field')));
    expect(quiet.warnings).toEqual([]);
  });

  it('warns on data fields named like Object.prototype members (constructor, toString, __proto__)', () => {
    const record: SchemaFile = {
      file: 'record.json',
      schema: {
        $id: 'urn:trip:schema:record',
        type: 'object',
        properties: { $schema: { type: 'string' }, name: { type: 'string' } },
      },
    };
    const value = JSON.parse(
      '{"$schema":"urn:trip:schema:record","name":"a","constructor":1,"toString":2,"__proto__":{"b":3}}',
    ) as unknown;
    const { errors, warnings } = validateDocuments([record], {
      'a.json': { ok: true, value },
    });
    expect(errors).toEqual([]);
    expect(warnings.map((w) => w.path).sort()).toEqual(
      ['/__proto__', '/constructor', '/toString'].sort(),
    );
  });

  describe('time fields take a date, local-datetime or instant shape (design:D54)', () => {
    const calendar = (entry: Record<string, unknown>): Record<string, DataDocument> => ({
      'calendar/2026.json': {
        ok: true,
        value: { $schema: 'urn:trip:schema:calendar', 'harbor-tour': entry },
      },
    });
    const tripTask = (due: unknown): Record<string, DataDocument> => ({
      'trips/2026-11-harbor-visit.json': {
        ok: true,
        value: {
          $schema: 'urn:trip:schema:trips',
          '2026-11-harbor-visit': {
            start: '2026-11-06',
            end: '2026-11-12',
            tasks: [{ id: 'pack', due }],
          },
        },
      },
    });
    const GOOD = [
      '2026-11-09',
      '2026-11-09T14:00',
      '2026-11-09T06:00Z',
      '2026-11-09T06:00:30+08:00',
      '2026-11-09T06:00:00.000Z',
      '2026-11-09T06:00:00.123456789-05:00',
    ];
    // Out of range: hour 24, second 60, month 13, offset +24:00, day 32 (CR2-1).
    const OUT_OF_RANGE = [
      '2026-11-09T24:00',
      '2026-11-09T06:00:60Z',
      '2026-13-01',
      '2026-11-09T06:00+24:00',
      '2026-11-32',
    ];
    const BAD = [
      '2026-11-09 14:00',
      'tomorrow',
      '2026-11-09T14',
      '2026-11-09T06:00:00.Z',
      '',
      ...OUT_OF_RANGE,
    ];

    it.each(GOOD)('calendar at and end %j: no errors', (value) => {
      expect(validateDocuments(schemas(), calendar({ at: value, end: value })).errors).toEqual([]);
    });

    it.each(BAD)('calendar at %j: a data error at /harbor-tour/at', (value) => {
      const { errors } = validateDocuments(schemas(), calendar({ at: value }));
      expect(errors).toEqual([expect.objectContaining({ check: 'data', path: '/harbor-tour/at' })]);
    });

    it('calendar end "2026-11-09 16:00": a data error at /harbor-tour/end', () => {
      const { errors } = validateDocuments(
        schemas(),
        calendar({ at: '2026-11-09T14:00', end: '2026-11-09 16:00' }),
      );
      expect(errors).toEqual([
        expect.objectContaining({ check: 'data', path: '/harbor-tour/end' }),
      ]);
    });

    it.each(GOOD)('a trip Task due %j: no errors', (value) => {
      expect(validateDocuments(schemas(), tripTask(value)).errors).toEqual([]);
    });

    it.each(OUT_OF_RANGE)('a trip Task due %j is a data error', (value) => {
      expect(validateDocuments(schemas(), tripTask(value)).errors.length).toBeGreaterThan(0);
    });

    it('a trip Task due {cel} is still accepted', () => {
      const due = { cel: 'days_before(trip.start, 14)' };
      expect(validateDocuments(schemas(), tripTask(due)).errors).toEqual([]);
    });

    it('a trip Task due "2026-11-09 14:00" is a data error', () => {
      const { errors } = validateDocuments(schemas(), tripTask('2026-11-09 14:00'));
      expect(errors.length).toBeGreaterThan(0);
      for (const e of errors) expect(e).toMatchObject({ check: 'data' });
      expect(errors.map((e) => e.path)).toContain('/2026-11-harbor-visit/tasks/0/due');
    });
  });

  it('reports a file that is not JSON, and a schema that does not compile, as errors', () => {
    const bad: SchemaFile = {
      file: 'broken.json',
      schema: { $id: 'urn:trip:schema:broken', type: 'object', $ref: 'urn:trip:schema:missing' },
    };
    const { errors } = validateDocuments([bad], {
      'a.json': { ok: false, message: 'Unexpected token' },
      'b.json': { ok: true, value: { $schema: 'urn:trip:schema:broken' } },
    });
    expect(errors.map((e) => [e.file, e.path])).toEqual([
      ['a.json', ''],
      ['b.json', '/$schema'],
    ]);
  });
});
