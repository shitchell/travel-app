/**
 * Chunk 45 S5, S6: the check-in sheet's pure helpers: the device-offset instant, the Add visit
 * sheet's instant, and the record page's revisit line.
 */
import { describe, expect, it } from 'vitest';
import { localInstant, visitInstant, visitSummary } from './checkin-ui.js';

describe('localInstant (S5: now as an instant with the device offset)', () => {
  it('names the same instant, written with an offset', () => {
    const ms = Date.parse('2026-11-08T15:06:00.123Z');
    const at = localInstant(ms);
    expect(at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
    expect(Date.parse(at)).toBe(ms);
  });
});

describe('visitInstant (S6: a date, an optional time, in the device zone)', () => {
  const now = new Date(2026, 10, 8, 9, 30).getTime();
  it('a date and a time: that wall clock in the device zone', () => {
    const at = visitInstant('2026-11-05', '18:45', now);
    expect(at?.slice(0, 16)).toBe('2026-11-05T18:45');
    expect(Date.parse(at ?? '')).toBe(new Date(2026, 10, 5, 18, 45).getTime());
  });
  it('today with no time: now', () => {
    expect(Date.parse(visitInstant('2026-11-08', '', now) ?? '')).toBe(now);
  });
  it('another day with no time: noon', () => {
    expect(visitInstant('2026-11-01', '', now)?.slice(0, 16)).toBe('2026-11-01T12:00');
  });
  it('a malformed date or time: undefined', () => {
    expect(visitInstant('', '', now)).toBeUndefined();
    expect(visitInstant('2026-11-01', '7pm', now)).toBeUndefined();
  });
});

describe('visitSummary (S6: the revisit line)', () => {
  it('none: "Not visited yet"', () => {
    expect(visitSummary({ a: { activity: 'other', at: '2026-11-01T10:00:00Z' } }, 'x')).toBe(
      'Not visited yet',
    );
  });
  it('one and several, with the latest visit date', () => {
    const one = { a: { activity: 'x', at: '2026-11-08T10:06:00.000-05:00' } };
    expect(visitSummary(one, 'x')).toBe('Visited 1 time · last 2026-11-08');
    const two = { ...one, b: { activity: 'x', at: '2026-10-01T09:00:00+02:00' } };
    expect(visitSummary(two, 'x')).toBe('Visited 2 times · last 2026-11-08');
  });
});
