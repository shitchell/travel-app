/**
 * The restricted dialect's fixed format list (residue R3-02: `date`, `time`, `date-time`, `uri`),
 * checked by `ajv-formats`' full-mode definitions that `createAjv` adds (residue R3-11;
 * design:D98). Every case goes through a `createAjv()`-compiled `{type: 'string', format}`
 * schema, so it tests what `trip validate` and the standalone bundle run, not a hand-written
 * check. Cases keep spike 3's probes (`.ai/spikes/3-installed-pwa.md` §3: reject 2026-02-30,
 * 2027-02-29, 2026-2-3, relative and space-containing URIs; accept mailto: and urn:) and pin
 * `ajv-formats`' own behaviour: a zone is required (as RFC 3339 requires too), and, where it differs
 * from RFC 3339's strictest reading, `date-time` takes a space or a lower-case `t` separator.
 */
import standaloneCode from 'ajv/dist/standalone/index.js';
import { describe, expect, it } from 'vitest';
import * as formatsModule from './formats.js';
import { FORMAT_NAMES } from './formats.js';
import { createAjv } from './validator.js';

function check(format: string, value: string): boolean {
  const validate = createAjv().compile({ type: 'string', format });
  return validate(value);
}

describe('FORMAT_NAMES: the one list the dialect lint and createAjv read', () => {
  it('holds exactly date, date-time, time and uri', () => {
    expect([...FORMAT_NAMES].sort()).toEqual(['date', 'date-time', 'time', 'uri']);
    expect(FORMAT_NAMES).toHaveLength(4);
  });

  it('the hand-written FORMATS checks are gone from the module', () => {
    expect('FORMATS' in formatsModule).toBe(false);
  });
});

describe('createAjv: where the formats come from', () => {
  it('standalone code for a format schema requires ajv-formats/dist/formats', () => {
    const ajv = createAjv({ code: { source: true, esm: true } });
    const validate = ajv.compile({ type: 'string', format: 'date' });
    const source = standaloneCode(ajv, validate);
    expect(source).toContain('require("ajv-formats/dist/formats")');
  });

  it.each(['email', 'hostname', 'uuid', 'iso-time', 'uri-reference'])(
    'a format outside the four (%s) is unknown to strict mode and fails to compile',
    (format) => {
      expect(() => createAjv().compile({ type: 'string', format })).toThrow(/unknown format/);
    },
  );
});

describe('date (RFC 3339 full-date, via ajv-formats)', () => {
  it.each(['2026-02-28', '2028-02-29', '2026-12-31', '2026-01-01'])('accepts %s', (v) => {
    expect(check('date', v)).toBe(true);
  });

  it.each([
    ['2026-02-30', 'a day past the end of the month (spike 3)'],
    ['2027-02-29', 'day 29 of month 2 in a common year (spike 3)'],
    ['2026-04-31', 'day 31 of a 30-day month'],
    ['2026-13-01', 'month 13'],
    ['2026-00-10', 'month 0'],
    ['2026-01-00', 'day 0'],
    ['2026-2-3', 'unpadded month and day (spike 3)'],
    ['20260228', 'no separators'],
    ['2026-02-28T00:00:00Z', 'a date-time'],
    ['', 'empty'],
  ])('rejects %s (%s)', (v) => {
    expect(check('date', v)).toBe(false);
  });
});

describe('time (RFC 3339 full-time, zone required, via ajv-formats)', () => {
  it.each(['12:00:00Z', '12:00:00z', '23:59:59+05:30', '00:00:00-08:00', '08:15:30.250Z'])(
    'accepts %s',
    (v) => {
      expect(check('time', v)).toBe(true);
    },
  );

  it.each([
    ['12:00:00', 'no zone'],
    ['24:00:00Z', 'hour 24'],
    ['12:60:00Z', 'minute 60'],
    ['12:00Z', 'no seconds'],
    ['12:00:00+24:00', 'offset hour 24'],
    ['noon', 'not a time'],
  ])('rejects %s (%s)', (v) => {
    expect(check('time', v)).toBe(false);
  });
});

describe('date-time (RFC 3339 date-time, zone required, via ajv-formats)', () => {
  it.each([
    '2026-02-28T12:00:00Z',
    '2026-02-28T12:00:00+09:00',
    '2026-02-28T12:00:00.5-05:00',
    '2028-02-29T23:59:59Z',
  ])('accepts %s', (v) => {
    expect(check('date-time', v)).toBe(true);
  });

  it('accepts a space as the date/time separator (ajv-formats)', () => {
    expect(check('date-time', '2026-02-28 12:00:00Z')).toBe(true);
  });

  it('accepts a lower-case t as the date/time separator (ajv-formats)', () => {
    expect(check('date-time', '2026-02-28t12:00:00Z')).toBe(true);
  });

  it.each([
    ['2026-02-28T12:00:00', 'no zone'],
    ['2026-02-28 12:00:00', 'a space separator and no zone'],
    ['2026-02-30T12:00:00Z', 'an impossible date'],
    ['2026-02-28T25:00:00Z', 'hour 25'],
    ['2026-02-28', 'a date only'],
    ['2026-2-28T12:00:00Z', 'unpadded month'],
  ])('rejects %s (%s)', (v) => {
    expect(check('date-time', v)).toBe(false);
  });
});

describe('uri (absolute URI, RFC 3986, via ajv-formats)', () => {
  it.each([
    'https://example.org/',
    'https://example.org/path?q=1#part',
    'mailto:traveller-1@example.org',
    'urn:trip:schema:trips',
  ])('accepts %s', (v) => {
    expect(check('uri', v)).toBe(true);
  });

  it.each([
    ['/relative/path', 'a relative reference (spike 3)'],
    ['path/only', 'a relative path'],
    ['https://example.org/a b', 'a space (spike 3)'],
    ['', 'empty'],
  ])('rejects %s (%s)', (v) => {
    expect(check('uri', v)).toBe(false);
  });
});
