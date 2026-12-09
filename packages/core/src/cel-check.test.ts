/**
 * The CEL-types check (DESIGN §7, §9; design:D57, design:D58, design:D67, design:D68; residue
 * C5-09, C5-10, C5-11; test-results/c5/contract.md "cel-check.ts"). Every string at a schema node
 * marked `x-cel: <accepted types>` is type-checked; findings are check `cel`, codes `cel-type`,
 * `cel-result-type`, `unknown-dialect`, and the warnings `cel-zone-ambiguous` and
 * `cel-duration-over-date`, each at its JSON Pointer in the file that holds it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { celWarnings, findCelFindings } from './cel-check.js';
import type { Evaluator } from './cel.js';
import { REGISTERED_X_KEYWORDS } from './keywords.js';
import { load, memorySource } from './index.js';
import type { Finding, SchemaFile } from './index.js';
import { createAjv, lintSchemas } from './validator.js';

const TIME_TYPES = 'LocalDate|LocalDateTime|google.protobuf.Timestamp';
const OPERATOR_KEY = '^([+][a-z_]+|[a-z_]+[+*@=-])$';

const MANIFEST = {
  $schema: 'urn:trip:schema:manifest',
  schema: 1,
  collections: {
    trips: { paths: ['trips/*.json'], schema: 'urn:trip:schema:trips', roots: ['user'] },
    tasks: {
      paths: ['tasks.json'],
      schema: 'urn:trip:schema:tasks',
      roots: ['catalog', 'user'],
      behaviors: ['merge'],
    },
  },
};

/** The shapes of schema/trips.json and schema/tasks.json, marked as C5-10 marks them. */
const SCHEMAS: SchemaFile[] = [
  {
    file: 'trips.json',
    schema: {
      $id: 'urn:trip:schema:trips',
      type: 'object',
      additionalProperties: { $ref: '#/$defs/trip' },
      $defs: {
        trip: {
          type: 'object',
          properties: {
            start: { type: 'string' },
            end: { type: 'string' },
            tasks: { type: ['array', 'null'], items: { $ref: '#/$defs/task' } },
          },
          patternProperties: { [OPERATOR_KEY]: true },
        },
        task: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            text: { anyOf: [{ type: 'string' }, { $ref: '#/$defs/celString' }] },
            due: { anyOf: [{ type: 'string' }, { $ref: '#/$defs/celTime' }] },
          },
        },
        celTime: {
          type: 'object',
          properties: { cel: { type: 'string', 'x-cel': TIME_TYPES } },
          required: ['cel'],
        },
        celString: {
          type: 'object',
          properties: { cel: { type: 'string', 'x-cel': 'string' } },
          required: ['cel'],
        },
      },
    },
  },
  {
    file: 'tasks.json',
    schema: {
      $id: 'urn:trip:schema:tasks',
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: {
          due: {
            type: 'object',
            properties: { cel: { type: 'string', 'x-cel': TIME_TYPES } },
          },
          when: { type: 'string', 'x-cel': 'bool' },
        },
      },
    },
  },
];

const TRIP_FILE = '~demo/trips/2026-11-trip.json';
const TASKS_FILE = 'catalog/tasks.json';

function tripFile(trip: Record<string, unknown>): Record<string, unknown> {
  return {
    'trips/2026-11-trip.json': {
      $schema: 'urn:trip:schema:trips',
      '2026-11-trip': { start: '2026-11-06', end: '2026-11-20', ...trip },
    },
  };
}

function tasksFile(records: Record<string, unknown>): Record<string, unknown> {
  return { 'tasks.json': { $schema: 'urn:trip:schema:tasks', ...records } };
}

async function check(
  files: { catalog?: Record<string, unknown>; demo?: Record<string, unknown> },
  opts: { manifest?: unknown; schemas?: readonly SchemaFile[]; builtin?: unknown } = {},
): Promise<{ errors: Finding[]; warnings: Finding[] }> {
  const res = await load({
    builtin: opts.builtin ?? MANIFEST,
    ...(opts.manifest === undefined ? {} : { manifest: opts.manifest }),
    mounts: [
      { root: '/catalog', source: memorySource(files.catalog ?? {}) },
      { root: '/~demo', source: memorySource(files.demo ?? {}) },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return findCelFindings(res, opts.schemas ?? SCHEMAS, res.manifest);
}

const tripDue = (cel: string) => ({ demo: tripFile({ tasks: [{ id: 'pack', due: { cel } }] }) });
const templateWhen = (when: string) => ({ catalog: tasksFile({ pack: { when } }) });

describe('a well-typed expression gives no finding', () => {
  it.each([
    ['a LocalDate due', 'days_before(trip.start, 14)'],
    ['a timestamp due', 'instant(trip.start)'],
    ['a dyn due (accepted for any field)', 'role.due'],
  ])('%s', async (_label, cel) => {
    const found = await check(tripDue(cel));
    expect(found.errors).toEqual([]);
    expect(found.warnings).toEqual([]);
  });

  it('a string at a node with no x-cel is not checked (a literal due, a plain text)', async () => {
    const found = await check({
      demo: tripFile({ tasks: [{ id: 'pack', due: '2026-10-23', text: 'days_before(' }] }),
    });
    expect(found.errors).toEqual([]);
    expect(found.warnings).toEqual([]);
  });
});

describe('cel-type: the expression does not parse or type-check', () => {
  it("days_before(trip.start, '14'): one error at the due's cel pointer", async () => {
    const found = await check(tripDue("days_before(trip.start, '14')"));
    expect(found.errors).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-type',
        file: TRIP_FILE,
        path: '/2026-11-trip/tasks/0/due/cel',
      }),
    ]);
    expect(found.errors[0]?.message).toContain('days_before');
  });

  it('a parse error is a cel-type error', async () => {
    const found = await check(tripDue('days_before('));
    expect(found.errors).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-type',
        path: '/2026-11-trip/tasks/0/due/cel',
      }),
    ]);
  });

  it('an undeclared variable in a when is a cel-type error', async () => {
    const found = await check(templateWhen('nope == 1'));
    expect(found.errors).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-type',
        file: TASKS_FILE,
        path: '/pack/when',
      }),
    ]);
  });
});

describe('cel-result-type: valid, but a type the field does not accept', () => {
  it('a string due: the message names the result type and the accepted ones', async () => {
    const found = await check(tripDue('trip.name'));
    expect(found.errors).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-result-type',
        file: TRIP_FILE,
        path: '/2026-11-trip/tasks/0/due/cel',
      }),
    ]);
    const message = found.errors[0]?.message ?? '';
    expect(message).toContain('string');
    expect(message).toContain('LocalDate');
    expect(message).toContain('google.protobuf.Timestamp');
  });

  it('a bool text where the field takes a string', async () => {
    const found = await check({
      demo: tripFile({ tasks: [{ id: 'pack', text: { cel: '1 == 1' } }] }),
    });
    expect(found.errors).toEqual([
      expect.objectContaining({ code: 'cel-result-type', path: '/2026-11-trip/tasks/0/text/cel' }),
    ]);
  });

  it('a string when where the field takes a bool', async () => {
    const found = await check(templateWhen('trip.name'));
    expect(found.errors).toEqual([
      expect.objectContaining({ code: 'cel-result-type', file: TASKS_FILE, path: '/pack/when' }),
    ]);
  });
});

describe('the walk: merge-operator keys and per-layer files', () => {
  it('a CEL string under tasks+ is checked at /<tripId>/tasks+/<i>/due/cel', async () => {
    const found = await check({
      demo: tripFile({
        'tasks+': [{ id: 'extra', due: { cel: "days_before(trip.start, '14')" } }],
      }),
    });
    expect(found.errors).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-type',
        file: TRIP_FILE,
        path: '/2026-11-trip/tasks+/0/due/cel',
      }),
    ]);
  });

  it("an overlay layer's bad expression is reported on the overlay file only", async () => {
    const found = await check({
      catalog: tasksFile({ pack: { when: 'true' } }),
      demo: tasksFile({ pack: { when: 'trip.name' } }),
    });
    expect(found.errors).toEqual([
      expect.objectContaining({
        code: 'cel-result-type',
        file: '~demo/tasks.json',
        path: '/pack/when',
      }),
    ]);
  });

  it("a catalog layer's bad expression is reported on the catalog file, under a good overlay", async () => {
    const found = await check({
      catalog: tasksFile({ pack: { when: 'trip.name' } }),
      demo: tasksFile({ pack: { when: 'true' } }),
    });
    expect(found.errors).toEqual([
      expect.objectContaining({ code: 'cel-result-type', file: TASKS_FILE, path: '/pack/when' }),
    ]);
  });
});

describe('warnings (design:D57, design:D58; residue C5-11)', () => {
  it('a date() literal is cel-zone-ambiguous, a warning only', async () => {
    const found = await check(templateWhen("trip.start == date('2026-11-06')"));
    expect(found.errors).toEqual([]);
    expect(found.warnings).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-zone-ambiguous',
        file: TASKS_FILE,
        path: '/pack/when',
      }),
    ]);
  });

  it('instant(<LocalDate>) - duration(...) is cel-duration-over-date, a warning only', async () => {
    const found = await check(templateWhen("instant(trip.start) - duration('336h') < now"));
    expect(found.errors).toEqual([]);
    expect(found.warnings).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'cel-duration-over-date',
        file: TASKS_FILE,
        path: '/pack/when',
      }),
    ]);
  });

  it('duration(...) + instant(<LocalDate>), operands the other way round, warns too', async () => {
    const found = await check(templateWhen("duration('1h') + instant(trip.start) > now"));
    expect(found.warnings).toEqual([
      expect.objectContaining({ code: 'cel-duration-over-date', path: '/pack/when' }),
    ]);
  });

  it('duration arithmetic on a timestamp that is not instant(<LocalDate>) does not warn', async () => {
    const found = await check(templateWhen("now - duration('1h') < now"));
    expect(found.errors).toEqual([]);
    expect(found.warnings).toEqual([]);
  });

  it.each([
    ['a field (row.day)', 'date(row.day) < today'],
    ['a string field (trip.name)', 'date(trip.name) < today'],
  ])(
    'date() of a non-literal, %s, is cel-zone-ambiguous: date() takes only literals',
    async (_label, when) => {
      const found = await check(templateWhen(when));
      expect(found.errors).toEqual([]);
      expect(found.warnings).toEqual([
        expect.objectContaining({ code: 'cel-zone-ambiguous', path: '/pack/when' }),
      ]);
      expect(found.warnings[0]?.message).toContain('only literals');
    },
  );

  it('instant(<dyn date field>) + duration(...) warns: a Leg from is a date at runtime', async () => {
    const found = await check(templateWhen("instant(trip.legs[0].from) + duration('24h') < now"));
    expect(found.warnings).toEqual([
      expect.objectContaining({ code: 'cel-duration-over-date', path: '/pack/when' }),
    ]);
  });

  it('instant(<macro variable>) - duration(...) warns: its type is unknown out of context', async () => {
    const found = await check(
      templateWhen("[trip.start, trip.end].exists(d, instant(d) - duration('336h') < now)"),
    );
    expect(found.warnings).toEqual([
      expect.objectContaining({ code: 'cel-duration-over-date', path: '/pack/when' }),
    ]);
  });

  it('instant(<timestamp>) - duration(...) does not warn (a cel-type error only)', async () => {
    const found = await check(templateWhen("instant(now) - duration('1h') < now"));
    expect(found.errors).toEqual([expect.objectContaining({ code: 'cel-type' })]);
    expect(found.warnings).toEqual([]);
  });

  it('instant(<LocalDateTime>) - duration(...) does not warn; LocalDate, dyn and unknown do', () => {
    // No CEL_TABLE source is typed LocalDateTime on its own, so a stub evaluator types the
    // argument `x` for the warning rule.
    const typed = (type: string | undefined, valid = true): Evaluator => ({
      dialect: 'cel@1',
      check: (expr) =>
        expr === 'x' ? { valid, ...(type === undefined ? {} : { type }) } : { valid: true },
      evaluate: () => undefined,
    });
    const codes = (ev: Evaluator): string[] =>
      celWarnings(ev, "instant(x) - duration('1h') < now").map((w) => w.code);
    expect(codes(typed('LocalDateTime'))).toEqual([]);
    expect(codes(typed('google.protobuf.Timestamp'))).toEqual([]);
    expect(codes(typed('LocalDate'))).toEqual(['cel-duration-over-date']);
    expect(codes(typed('dyn'))).toEqual(['cel-duration-over-date']);
    expect(codes(typed(undefined, false))).toEqual(['cel-duration-over-date']);
  });

  it('calendar-day arithmetic with no date() literal does not warn', async () => {
    const found = await check(templateWhen('days_before(trip.start, 14) < now'));
    expect(found.errors).toEqual([]);
    expect(found.warnings).toEqual([]);
  });
});

describe('the manifest expr dialect (design:D67; residue C5-13)', () => {
  const travel = (expr: string) => ({ $schema: 'urn:trip:schema:manifest', schema: 1, expr });

  it('an unknown dialect is one unknown-dialect error at travel.json#/expr; nothing is checked', async () => {
    const found = await check(tripDue("days_before(trip.start, '14')"), {
      manifest: travel('cel@2'),
    });
    expect(found.errors).toEqual([
      expect.objectContaining({
        check: 'cel',
        code: 'unknown-dialect',
        file: 'travel.json',
        path: '/expr',
      }),
    ]);
  });

  it('expr cel@1 checks expressions as no expr does', async () => {
    const found = await check(tripDue("days_before(trip.start, '14')"), {
      manifest: travel('cel@1'),
    });
    expect(found.errors).toEqual([expect.objectContaining({ code: 'cel-type' })]);
  });
});

describe('x-cel is a registered schema keyword (residue R3-03, C5-10)', () => {
  const schema = (value: unknown): SchemaFile => ({
    file: 'example.json',
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'urn:trip:schema:example',
      type: 'object',
      properties: { a: { type: 'string', 'x-cel': value } },
    },
  });

  it('REGISTERED_X_KEYWORDS lists x-cel', () => {
    expect(REGISTERED_X_KEYWORDS).toContain('x-cel');
  });

  it.each(['bool', 'string', 'int|double', TIME_TYPES])('lintSchemas accepts x-cel %j', (value) => {
    expect(lintSchemas([schema(value)])).toEqual([]);
  });

  it.each([
    ['a number', 7],
    ['an empty string', ''],
    ['a trailing bar', 'bool|'],
    ['a leading bar', '|bool'],
    ['a doubled bar', 'bool||int'],
    ['a space', 'bool int'],
    ['a leading digit', '1bool'],
  ])('lintSchemas rejects x-cel as %s, at its pointer', (_label, value) => {
    expect(lintSchemas([schema(value)])).toEqual([
      expect.objectContaining({
        check: 'dialect',
        file: 'example.json',
        path: '/properties/a/x-cel',
      }),
    ]);
  });

  it('Ajv compiles a schema carrying x-cel', () => {
    expect(() => createAjv().compile({ type: 'string', 'x-cel': 'bool' })).not.toThrow();
  });
});

describe("the repo's schemas mark each CEL field with its result types (residue C5-10)", () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const schemaDir = join(ROOT, 'schema');
  const repoSchemas: SchemaFile[] = readdirSync(schemaDir)
    .filter((f) => f.endsWith('.json'))
    .map((file) => ({
      file,
      schema: JSON.parse(readFileSync(join(schemaDir, file), 'utf8')) as unknown,
    }));
  const builtin = JSON.parse(
    readFileSync(join(ROOT, 'defaults', 'manifest.json'), 'utf8'),
  ) as unknown;

  /** One record per marked site, with the expression each kind of site gets. */
  function data(e: { time: string; text: string; bool: string; num: string }) {
    return {
      catalog: {
        'tasks.json': {
          $schema: 'urn:trip:schema:tasks',
          pack: { due: { cel: e.time }, text: { cel: e.text }, when: e.bool },
        },
        'activities.json': {
          $schema: 'urn:trip:schema:activities',
          museum: { when: e.bool },
        },
        'kits.json': {
          $schema: 'urn:trip:schema:kits',
          basics: {
            items: [
              { role: 'charger', qty: e.num, when: e.bool },
              { kit: 'travel', when: e.bool },
            ],
          },
        },
        'relations.json': {
          $schema: 'urn:trip:schema:relations',
          'requires.warmth': {
            type: 'requires',
            from: { role: 'charger', qty: e.num },
            to: { cap: 'cap.insulation_clo', min: { cel: e.num } },
            when: e.bool,
          },
        },
      },
      demo: {
        'trips/2026-11-trip.json': {
          $schema: 'urn:trip:schema:trips',
          '2026-11-trip': {
            start: '2026-11-06',
            end: '2026-11-20',
            tasks: [{ id: 'pack', due: { cel: e.time }, text: { cel: e.text } }],
          },
        },
        'calendar/2026.json': {
          $schema: 'urn:trip:schema:calendar',
          'harbor-tour': { at: '2026-11-09T09:00', when: e.bool },
        },
      },
    };
  }

  it('wrong result types at every marked site: one cel-result-type error each', async () => {
    const found = await check(
      data({ time: 'trip.name', text: '1 == 1', bool: 'trip.name', num: 'trip.name' }),
      { builtin, schemas: repoSchemas },
    );
    const where = found.errors.map((f) => `${f.code ?? ''} ${f.file}#${f.path}`).sort();
    expect(where).toEqual(
      [
        `${TASKS_FILE}#/pack/due/cel`,
        `${TASKS_FILE}#/pack/text/cel`,
        `${TASKS_FILE}#/pack/when`,
        'catalog/activities.json#/museum/when',
        'catalog/kits.json#/basics/items/0/qty',
        'catalog/kits.json#/basics/items/0/when',
        'catalog/kits.json#/basics/items/1/when',
        'catalog/relations.json#/requires.warmth/from/qty',
        'catalog/relations.json#/requires.warmth/to/min/cel',
        'catalog/relations.json#/requires.warmth/when',
        `${TRIP_FILE}#/2026-11-trip/tasks/0/due/cel`,
        `${TRIP_FILE}#/2026-11-trip/tasks/0/text/cel`,
        '~demo/calendar/2026.json#/harbor-tour/when',
      ]
        .map((w) => `cel-result-type ${w}`)
        .sort(),
    );
  });

  it.each([
    ['an int', '2'],
    ['a double', '1.5'],
  ])('the right result types at every marked site (numbers as %s): no finding', async (_l, num) => {
    const found = await check(
      data({ time: 'days_before(trip.start, 14)', text: 'trip.name', bool: 'true', num }),
      { builtin, schemas: repoSchemas },
    );
    expect(found.errors).toEqual([]);
  });
});
