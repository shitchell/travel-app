/**
 * The restricted dialect's fixed format list (residue R3-02: `date`, `time`, `date-time`, `uri`)
 * and each format's check, added to Ajv by `addFormat` until `ajv-formats` lands (residue R3-05).
 * Cases follow spike 3's probes (`.ai/spikes/3-installed-pwa.md` §3: both validators reject
 * 2026-02-30, 2026-2-3, relative and space-containing URIs, and accept mailto: and urn:).
 */
import { describe, expect, it } from 'vitest';
import { FORMATS } from './formats.js';

function check(name: string, value: string): boolean {
  const fn = (FORMATS as Record<string, ((v: string) => boolean) | undefined>)[name];
  if (fn === undefined) throw new Error(`no format ${name}`);
  return fn(value);
}

describe('FORMATS: the list', () => {
  it('holds exactly date, date-time, time and uri', () => {
    expect(Object.keys(FORMATS).sort()).toEqual(['date', 'date-time', 'time', 'uri']);
  });
});

describe('FORMATS.date (RFC 3339 full-date)', () => {
  it.each(['2026-02-28', '2028-02-29', '2026-12-31', '2026-01-01'])('accepts %s', (v) => {
    expect(check('date', v)).toBe(true);
  });

  it.each([
    ['2026-02-30', 'a day past the end of the month'],
    ['2027-02-29', 'day 29 of month 2 in a common year'],
    ['2026-04-31', 'day 31 of a 30-day month'],
    ['2026-13-01', 'month 13'],
    ['2026-00-10', 'month 0'],
    ['2026-01-00', 'day 0'],
    ['2026-2-3', 'unpadded month and day'],
    ['20260228', 'no separators'],
    ['2026-02-28T00:00:00Z', 'a date-time'],
    ['', 'empty'],
  ])('rejects %s (%s)', (v) => {
    expect(check('date', v)).toBe(false);
  });
});

describe('FORMATS.time (RFC 3339 full-time, with its zone)', () => {
  it.each(['12:00:00Z', '23:59:59+05:30', '00:00:00-08:00', '08:15:30.250Z'])('accepts %s', (v) => {
    expect(check('time', v)).toBe(true);
  });

  it.each([
    ['24:00:00Z', 'hour 24'],
    ['12:60:00Z', 'minute 60'],
    ['12:00Z', 'no seconds'],
    ['12:00:00', 'no zone'],
    ['12:00:00+24:00', 'offset hour 24'],
    ['noon', 'not a time'],
  ])('rejects %s (%s)', (v) => {
    expect(check('time', v)).toBe(false);
  });
});

describe('FORMATS["date-time"] (RFC 3339 date-time, with its zone)', () => {
  it.each([
    '2026-02-28T12:00:00Z',
    '2026-02-28T12:00:00+09:00',
    '2026-02-28T12:00:00.5-05:00',
    '2028-02-29T23:59:59Z',
  ])('accepts %s', (v) => {
    expect(check('date-time', v)).toBe(true);
  });

  it.each([
    ['2026-02-28T12:00:00', 'no zone'],
    ['2026-02-30T12:00:00Z', 'an impossible date'],
    ['2026-02-28T25:00:00Z', 'hour 25'],
    ['2026-02-28', 'a date only'],
    ['2026-2-28T12:00:00Z', 'unpadded month'],
  ])('rejects %s (%s)', (v) => {
    expect(check('date-time', v)).toBe(false);
  });
});

describe('FORMATS.uri (absolute URI, RFC 3986)', () => {
  it.each([
    'https://example.org/',
    'https://example.org/path?q=1#part',
    'mailto:traveller-1@example.org',
    'urn:trip:schema:trips',
  ])('accepts %s', (v) => {
    expect(check('uri', v)).toBe(true);
  });

  it.each([
    ['/relative/path', 'a relative reference'],
    ['path/only', 'a relative path'],
    ['https://example.org/a b', 'a space'],
    ['', 'empty'],
  ])('rejects %s (%s)', (v) => {
    expect(check('uri', v)).toBe(false);
  });
});
