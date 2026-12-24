import { describe, expect, it, vi } from 'vitest';
import {
  datesChanged,
  downloadedNotice,
  hasCalendarItems,
  handOver,
  icsFileName,
  planExport,
  readExportState,
} from './calendar-export.js';

const D1 = { start: '2026-11-06', end: '2026-11-12' };
const D2 = { start: '2026-11-08', end: '2026-11-14' };

describe('the per-trip export record', () => {
  it('reads leniently: a malformed entry is dropped', () => {
    expect(readExportState(undefined)).toEqual({});
    expect(
      readExportState({
        a: { ...D1, sequence: 2 },
        b: { ...D1, sequence: -1 },
        c: { start: 1, end: '2026-11-12', sequence: 0 },
        d: 'x',
      }),
    ).toEqual({ a: { ...D1, sequence: 2 } });
  });

  it('flags a changed start or end only after an export', () => {
    expect(datesChanged({}, 't', D2)).toBe(false);
    const state = { t: { ...D1, sequence: 0 } };
    expect(datesChanged(state, 't', D1)).toBe(false);
    expect(datesChanged(state, 't', D2)).toBe(true);
    expect(datesChanged(state, 't', { ...D1, end: '2026-11-13' })).toBe(true);
  });

  it('a first export records the dates at SEQUENCE 0', () => {
    expect(planExport({}, 't', D1, 'trip')).toEqual({
      sequence: 0,
      next: { t: { ...D1, sequence: 0 } },
    });
  });

  it('UX-07: an item export (a Task, an event) of a trip never exported records nothing', () => {
    const plan = planExport({}, 't', D1, 'item');
    expect(plan).toEqual({ sequence: 0, next: {} });
    expect(datesChanged(plan.next, 't', D2)).toBe(false);
  });

  it('an item export of an exported trip keeps its SEQUENCE and the record', () => {
    const state = { t: { ...D1, sequence: 2 } };
    const plan = planExport(state, 't', D2, 'item');
    expect(plan.sequence).toBe(2);
    expect(plan.next).toBe(state);
  });

  it('a plain export keeps SEQUENCE and the record (the prompt stays)', () => {
    const state = { t: { ...D1, sequence: 3 } };
    const plan = planExport(state, 't', D2, 'trip');
    expect(plan.sequence).toBe(3);
    expect(plan.next).toBe(state);
  });

  it('a re-export bumps SEQUENCE and takes the new dates', () => {
    const state = { t: { ...D1, sequence: 0 }, u: { ...D2, sequence: 5 } };
    const plan = planExport(state, 't', D2, 'reexport');
    expect(plan.sequence).toBe(1);
    expect(plan.next).toEqual({ t: { ...D2, sequence: 1 }, u: { ...D2, sequence: 5 } });
    expect(datesChanged(plan.next, 't', D2)).toBe(false);
  });
});

describe('icsFileName', () => {
  it('names the trip, or the trip and the Task', () => {
    expect(icsFileName('2026-11-harbor-visit')).toBe('2026-11-harbor-visit.ics');
    expect(icsFileName('trip', 'ferry')).toBe('trip.ferry.ics');
    expect(icsFileName('a b/c', 'x')).toBe('a-b-c.x.ics');
  });
});

describe('handOver', () => {
  const file = { name: 't.ics', text: 'BEGIN:VCALENDAR\r\n' };

  it('downloads when there is no share sheet', async () => {
    const download = vi.fn();
    expect(await handOver(file, { download })).toBe('downloaded');
    expect(download).toHaveBeenCalledWith('t.ics', file.text, 'text/calendar');
  });

  it('shares the file when the platform can share files', async () => {
    const download = vi.fn();
    const share = vi.fn(() => Promise.resolve());
    expect(await handOver(file, { share, canShare: () => true, download })).toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
    const data = share.mock.calls[0] as unknown as [ShareData];
    expect(data[0].files?.[0]?.name).toBe('t.ics');
    expect(download).not.toHaveBeenCalled();
  });

  it('downloads when files cannot be shared, or the share fails', async () => {
    const download = vi.fn();
    const share = vi.fn(() => Promise.resolve());
    expect(await handOver(file, { share, canShare: () => false, download })).toBe('downloaded');
    expect(share).not.toHaveBeenCalled();
    const failing = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
    expect(await handOver(file, { share: failing, canShare: () => true, download })).toBe(
      'downloaded',
    );
    expect(download).toHaveBeenCalledTimes(2);
  });

  it('hands nothing over when the user dismisses the share sheet', async () => {
    const download = vi.fn();
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const share = vi.fn(() => Promise.reject(abort));
    expect(await handOver(file, { share, canShare: () => true, download })).toBe(false);
    expect(download).not.toHaveBeenCalled();
  });
});

describe('downloadedNotice (UX-08)', () => {
  it('names the file and says to open it', () => {
    expect(downloadedNotice('trip.ferry.ics')).toBe(
      'Downloaded trip.ferry.ics: open it to add it to your calendar',
    );
  });
});

describe('whether a whole-trip export holds an item (DESIGN §14.2 Mapping)', () => {
  const trip = (over: {
    events?: string[];
    tasks?: Record<string, unknown>[];
    optional?: unknown;
  }) => ({
    trip: over.optional === undefined ? {} : { optional_activities: over.optional },
    derived: { events: over.events ?? [], tasks: over.tasks ?? [] },
  });
  const due = { type: 'date', wall: '2026-11-06', instant: '2026-11-06T00:00:00Z' };

  it('is false for a trip with no events and no Tasks', () => {
    expect(hasCalendarItems(trip({}), {})).toBe(false);
  });

  it('is false when every Task has neither due nor repeat', () => {
    expect(hasCalendarItems(trip({ tasks: [{ id: 'a' }, { id: 'b', due: null }] }), {})).toBe(
      false,
    );
  });

  it('is true for a Scheduled Activity, a Task with due, a Task with repeat', () => {
    expect(hasCalendarItems(trip({ events: ['ferry'] }), {})).toBe(true);
    expect(hasCalendarItems(trip({ tasks: [{ id: 'a', due }] }), {})).toBe(true);
    expect(hasCalendarItems(trip({ tasks: [{ id: 'a', repeat: 'FREQ=DAILY' }] }), {})).toBe(true);
  });

  it('counts an optional Activity only when it has its own at', () => {
    const acts = { museum: { name: 'Museum' }, tour: { at: '2026-11-07T10:00' } };
    expect(hasCalendarItems(trip({ optional: ['museum', 'nope'] }), acts)).toBe(false);
    expect(hasCalendarItems(trip({ optional: [{ activity: 'tour' }] }), acts)).toBe(true);
  });
});
