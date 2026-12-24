/**
 * Chunk 48 (plan-v0.2 C27, half B; DESIGN §14.1 "How the location half fires", Layers "In-app",
 * "occurrence id as its tag"; design:D236; residue C27-03): the in-app reminder layer's pure
 * helpers. `dueReminders` (core) is stateless; these decide what the app does with its output.
 *
 * Contract this file pins (`packages/app/src/reminder-layer.ts`):
 * - `OPEN_GAP_MS = 120_000`: a gap between two checks longer than this counts as the app closed.
 * - `lastOpenFor(prevCheckMs: number | null | undefined, nowMs: number): number | undefined` →
 *   the `lastOpenMs` to hand `dueReminders`. `prevCheckMs` is the previous check's clock (the
 *   stored record, which survives a reload). No record → `-Infinity` (closed since forever: every
 *   time-and-location reminder whose time passed is unchecked, so missed; design:D242). The clock
 *   moved backwards (`nowMs < prevCheckMs`) → `-Infinity`, as no record. A gap of at most
 *   `OPEN_GAP_MS` → `undefined` (open throughout). A gap over it → `prevCheckMs` (closed over
 *   `(prevCheckMs, nowMs]`).
 * - `toNotify(due: readonly DueReminder[], notified: ReadonlySet<string>): DueReminder[]` → the
 *   reminders to raise as notifications now, in input order: state `fire` and id not in
 *   `notified`. `missed` reminders go to the banner, never to a notification; `passed` and
 *   `pending` go nowhere.
 */
import type { DueReminder } from '@trip/core';
import { describe, expect, it } from 'vitest';
import { OPEN_GAP_MS, lastOpenFor, toNotify } from './reminder-layer.js';

const T = Date.parse('2026-11-06T17:40:00.000Z');

describe('lastOpenFor: the 120 s gap rule', () => {
  it('OPEN_GAP_MS is 120 s', () => {
    expect(OPEN_GAP_MS).toBe(120_000);
  });

  it('with no previous check (first open, cleared storage) it is -Infinity: all unchecked', () => {
    expect(lastOpenFor(undefined, T)).toBe(Number.NEGATIVE_INFINITY);
    expect(lastOpenFor(null, T)).toBe(Number.NEGATIVE_INFINITY);
  });

  it('a 30 s gap (the periodic check) counts as open throughout: undefined', () => {
    expect(lastOpenFor(T - 30_000, T)).toBeUndefined();
  });

  it('a gap of exactly 120 s still counts as open: undefined', () => {
    expect(lastOpenFor(T - 120_000, T)).toBeUndefined();
  });

  it('a gap just over 120 s counts as closed: last-open is the previous check', () => {
    expect(lastOpenFor(T - 120_001, T)).toBe(T - 120_001);
  });

  it('a long gap (closed overnight, or a reopen after a reload) gives the previous check', () => {
    const prev = T - 10 * 3_600_000;
    expect(lastOpenFor(prev, T)).toBe(prev);
  });

  it('the same instant twice (a frozen clock) counts as open: undefined', () => {
    expect(lastOpenFor(T, T)).toBeUndefined();
  });

  it('a clock moving backwards counts as no record: -Infinity, even by 1 ms', () => {
    expect(lastOpenFor(T + 1, T)).toBe(Number.NEGATIVE_INFINITY);
    expect(lastOpenFor(T + 3_600_000, T)).toBe(Number.NEGATIVE_INFINITY);
  });
});

function rem(
  id: string,
  state: DueReminder['state'],
  kind: DueReminder['kind'] = 'time',
): DueReminder {
  return {
    id,
    occurrence: id.split('.').slice(2).join('.'),
    kind,
    remindAt: kind === 'location' ? null : '2026-11-06T15:45:00.000Z',
    near: null,
    state,
  };
}

const FERRY = '2026-11-harbor-visit.ferry.2026-11-06T16:00';
const PLANTS = '2026-11-harbor-visit.plants.2026-11-07T11:00';
const MAP = '2026-11-harbor-visit.map._';
const LAUNDRY = '2026-11-harbor-visit.laundry.2026-11-06T18:00';
const BIKES = '2026-11-harbor-visit.bikes.2026-11-09T08:00';

describe('toNotify: only fire, only once', () => {
  it('a fire reminder not yet notified is raised', () => {
    expect(toNotify([rem(FERRY, 'fire')], new Set()).map((r) => r.id)).toEqual([FERRY]);
  });

  it('a fire reminder already notified is not raised again', () => {
    expect(toNotify([rem(FERRY, 'fire')], new Set([FERRY]))).toEqual([]);
  });

  it('a missed reminder is never a notification (it goes to the banner)', () => {
    expect(toNotify([rem(LAUNDRY, 'missed', 'both')], new Set())).toEqual([]);
  });

  it('pending and passed reminders are not notifications', () => {
    expect(toNotify([rem(BIKES, 'pending'), rem(LAUNDRY, 'passed', 'both')], new Set())).toEqual(
      [],
    );
  });

  it('a location-only reminder that fires is raised', () => {
    expect(toNotify([rem(MAP, 'fire', 'location')], new Set()).map((r) => r.id)).toEqual([MAP]);
  });

  it('a mixed list keeps only the un-notified fire ones, in input order', () => {
    const due = [
      rem(FERRY, 'fire'),
      rem(PLANTS, 'fire'),
      rem(MAP, 'pending', 'location'),
      rem(LAUNDRY, 'missed', 'both'),
      rem(BIKES, 'fire'),
    ];
    expect(toNotify(due, new Set([PLANTS])).map((r) => r.id)).toEqual([FERRY, BIKES]);
  });

  it('notified ids are matched whole: another occurrence of the same Task is still raised', () => {
    const other = '2026-11-harbor-visit.plants.2026-11-08T11:00';
    expect(toNotify([rem(other, 'fire')], new Set([PLANTS])).map((r) => r.id)).toEqual([other]);
  });
});
