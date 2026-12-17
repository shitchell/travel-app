/**
 * The diagnostics page's pure rules (plan v0.1 C15 acceptance; DESIGN §21 phase 1, §10 "Outbox
 * durability", §11.4, §13.1, §13.3; design:D86, design:D109; residue R4-12). `diagnosticsOf`
 * builds what face B `state.diagnostics()` returns and the page shows; `expiryWarning` is the
 * 14-day rule. The journey `tests/e2e/journeys/diagnostics.yaml` checks the same through the app.
 *
 * The rule's day: `expires` is a date (`YYYY-MM-DD`, DESIGN §11.4); the warning shows from 00:00
 * UTC 14 days before it, and stays once the date has passed.
 */
import { describe, expect, it } from 'vitest';
import {
  EXPIRY_WARNING_DAYS,
  diagnosticsOf,
  diagnosticsRows,
  type DiagnosticsInput,
  expiryWarning,
} from './diagnostics.js';

const at = (iso: string): number => Date.parse(iso);

/** An outbox record as `state.outbox()` lists it. */
const rec = (id: string, delivered: boolean): { op: { id: string }; delivered: boolean } => ({
  op: { id },
  delivered,
});

const BASE = {
  persisted: true,
  outbox: [],
  quarantine: [],
  skippedMachineOps: 0,
  lastSync: null,
  tokenExpires: null,
  authFailed: false,
  nowMs: at('2026-06-01T09:00:00.000Z'),
};

describe('expiryWarning: the token expiry warning from 14 days before (DESIGN §11.4; design:D109)', () => {
  it('the window is 14 days', () => {
    expect(EXPIRY_WARNING_DAYS).toBe(14);
  });

  it('no warning one millisecond before the 14-day edge', () => {
    expect(expiryWarning('2026-06-30', at('2026-06-15T23:59:59.999Z'))).toBe(false);
  });

  it('a warning exactly 14 days before the expiry date', () => {
    expect(expiryWarning('2026-06-30', at('2026-06-16T00:00:00.000Z'))).toBe(true);
  });

  it('a warning on the expiry date itself', () => {
    expect(expiryWarning('2026-06-30', at('2026-06-30T12:00:00.000Z'))).toBe(true);
  });

  it('a warning once the token has expired', () => {
    expect(expiryWarning('2026-06-30', at('2026-08-01T00:00:00.000Z'))).toBe(true);
  });

  it('no warning when the payload has no expiry (expires: null)', () => {
    expect(expiryWarning(null, at('2026-06-16T00:00:00.000Z'))).toBe(false);
  });

  it('no warning far from the expiry', () => {
    expect(expiryWarning('2027-01-31', at('2026-06-16T00:00:00.000Z'))).toBe(false);
  });
});

describe('diagnosticsOf: the seven fields', () => {
  it('persist state: whether storage is persisted, as stored (DESIGN §10 "Outbox durability")', () => {
    expect(diagnosticsOf({ ...BASE, persisted: true }).persisted).toBe(true);
    expect(diagnosticsOf({ ...BASE, persisted: false }).persisted).toBe(false);
    expect(diagnosticsOf({ ...BASE, persisted: null }).persisted).toBeNull();
  });

  it('unsynced ops: an empty outbox has none', () => {
    expect(diagnosticsOf(BASE).unsynced).toBe(0);
  });

  it('unsynced ops: one per undelivered op, so each offline edit adds one', () => {
    expect(diagnosticsOf({ ...BASE, outbox: [rec('a', false)] }).unsynced).toBe(1);
    expect(diagnosticsOf({ ...BASE, outbox: [rec('a', false), rec('b', false)] }).unsynced).toBe(2);
  });

  it('unsynced ops: back to zero once the flush has delivered them (delivered, not yet retired)', () => {
    const d = diagnosticsOf({ ...BASE, outbox: [rec('a', true), rec('b', true)] });
    expect(d.unsynced).toBe(0);
    expect(d.quarantined).toBe(0);
  });

  it('a delivered op CI quarantined counts as quarantined, not unsynced (DESIGN §13.1)', () => {
    const d = diagnosticsOf({
      ...BASE,
      outbox: [rec('a', true), rec('q', true), rec('b', false)],
      quarantine: ['q'],
    });
    expect(d.quarantined).toBe(1);
    expect(d.unsynced).toBe(1);
  });

  it("quarantined ops: ids in the bundle's quarantine list that are not this outbox's are not counted", () => {
    const d = diagnosticsOf({ ...BASE, outbox: [rec('a', true)], quarantine: ['other-device-op'] });
    expect(d.quarantined).toBe(0);
  });

  it('last sync: the last successful flush, or null before any', () => {
    expect(diagnosticsOf(BASE).lastSync).toBeNull();
    expect(diagnosticsOf({ ...BASE, lastSync: '2026-06-16T00:00:00.000Z' }).lastSync).toBe(
      '2026-06-16T00:00:00.000Z',
    );
  });

  it("token expiry: the paired payload's expires, with the 14-day warning on the given clock", () => {
    const near = diagnosticsOf({
      ...BASE,
      tokenExpires: '2026-06-30',
      nowMs: at('2026-06-16T00:00:00.000Z'),
    });
    expect([near.tokenExpires, near.tokenExpiryWarning]).toEqual(['2026-06-30', true]);
    const far = diagnosticsOf({
      ...BASE,
      tokenExpires: '2026-06-30',
      nowMs: at('2026-06-15T23:59:59.999Z'),
    });
    expect([far.tokenExpires, far.tokenExpiryWarning]).toEqual(['2026-06-30', false]);
  });

  it('token expiry: expires null shows no expiry and no warning', () => {
    const d = diagnosticsOf({ ...BASE, tokenExpires: null });
    expect([d.tokenExpires, d.tokenExpiryWarning]).toEqual([null, false]);
  });

  it('dropped messages: 0, with no live transport configured in v0.1 (residue R4-12)', () => {
    const d = diagnosticsOf(BASE);
    expect([d.droppedMessages, d.transport]).toEqual([0, null]);
  });

  it("skipped machine ops: the bundle's count of machine-made ops skipped on set fields (DESIGN §13.3)", () => {
    expect(diagnosticsOf({ ...BASE, skippedMachineOps: 3 }).skippedMachineOps).toBe(3);
  });

  it('the whole shape face B returns, and nothing else', () => {
    expect(
      diagnosticsOf({
        ...BASE,
        persisted: false,
        outbox: [rec('a', false), rec('q', true)],
        quarantine: ['q'],
        skippedMachineOps: 1,
        lastSync: '2026-06-16T00:00:00.000Z',
        tokenExpires: '2026-06-30',
        authFailed: true,
        nowMs: at('2026-06-16T00:00:00.000Z'),
      }),
    ).toEqual({
      persisted: false,
      unsynced: 1,
      quarantined: 1,
      lastSync: '2026-06-16T00:00:00.000Z',
      tokenExpires: '2026-06-30',
      tokenExpiryWarning: true,
      droppedMessages: 0,
      transport: null,
      skippedMachineOps: 1,
      authFailed: true,
      staleTicks: [],
      push: null,
    });
  });

  it('stale ticks (plan-v0.2 C18; SQ7-08): passed through, none when omitted', () => {
    const tick = {
      trip: 't',
      type: 'task' as const,
      id: 'x',
      instance: '_',
      occurrence: '_' as const,
    };
    expect(diagnosticsOf({ ...BASE, staleTicks: [tick] }).staleTicks).toEqual([tick]);
    expect(diagnosticsOf(BASE).staleTicks).toEqual([]);
  });
});

describe('diagnosticsRows: the token expires row', () => {
  const row = (tokenExpires: string | null, now: string): string | undefined => {
    const nowMs = at(now);
    const rows = diagnosticsRows(diagnosticsOf({ ...BASE, tokenExpires, nowMs }), nowMs);
    // Chunk 31 B2 renames the label ("Access token expires"); the row is the token expiry one.
    return rows.find(([label]) => /token expires/i.test(label))?.[1];
  };

  it('E7-1: a null expiry (not known, e.g. a raw github_pat_ token) reads "Unknown", not "No expiry"', () => {
    expect(row(null, '2026-06-01T09:00:00.000Z')).toBe('Unknown');
  });

  it('more than 14 days out: the date alone', () => {
    expect(row('2026-06-30', '2026-06-01T09:00:00.000Z')).toBe('2026-06-30');
  });

  it('within 14 days, up to the end of the expiry date: "(expires soon)"', () => {
    expect(row('2026-06-30', '2026-06-16T00:00:00.000Z')).toBe('2026-06-30 (expires soon)');
    expect(row('2026-06-30', '2026-06-30T23:59:59.999Z')).toBe('2026-06-30 (expires soon)');
  });

  it('once the expiry date has passed: "(expired)", not "(expires soon)"', () => {
    expect(row('2026-06-30', '2026-07-01T00:00:00.000Z')).toBe('2026-06-30 (expired)');
    expect(row('2026-06-30', '2027-01-01T00:00:00.000Z')).toBe('2026-06-30 (expired)');
  });
});

/**
 * Chunk 31 B2 (issue item 8; spec `.ai/reports/31-post-v01-polish/spec.md` B2): every row reads
 * in plain words. None of "ops", "outbox", "quarantine" or "machine" shows, in any case, in any
 * label or value; the persistent-storage answer says what it means. Exact words are the
 * implementer's.
 */
describe('B2: diagnosticsRows read in plain words', () => {
  const JARGON = [/\bops?\b/i, /outbox/i, /quarantin/i, /machine/i];
  const nowMs = at('2026-06-16T00:00:00.000Z');
  const STATES = {
    'persisted, all counts non-zero, expiry soon': {
      ...BASE,
      persisted: true,
      outbox: [rec('a', false), rec('q', true)],
      quarantine: ['q'],
      skippedMachineOps: 2,
      lastSync: '2026-06-15T08:00:00.000Z',
      tokenExpires: '2026-06-30',
      nowMs,
    },
    'not persisted, expired token': {
      ...BASE,
      persisted: false,
      tokenExpires: '2026-06-01',
      nowMs,
    },
    'no persist answer yet, nothing synced, no expiry': { ...BASE, persisted: null, nowMs },
  };
  const rowsFor = (input: DiagnosticsInput): [string, string][] =>
    diagnosticsRows(diagnosticsOf(input), input.nowMs);
  const persistRow = (persisted: boolean | null): string => {
    const rows = rowsFor({ ...BASE, persisted, nowMs });
    // The first row is the persistent-storage one, as today.
    return rows[0]?.[1] ?? '';
  };

  it.each(Object.entries(STATES))(
    'no label or value says ops, outbox, quarantine or machine (%s)',
    (_, input) => {
      for (const [label, value] of rowsFor(input)) {
        for (const word of JARGON) {
          expect(label, `label ${label}`).not.toMatch(word);
          expect(value, `value of ${label}`).not.toMatch(word);
        }
      }
    },
  );

  it('still seven rows, one per field', () => {
    expect(rowsFor(STATES['persisted, all counts non-zero, expiry soon'])).toHaveLength(7);
  });

  it('persisted: the value starts "Yes" and goes on to say what that means', () => {
    const v = persistRow(true);
    expect(v).toMatch(/^Yes\b/);
    expect(v.replace(/^Yes\W*/, '').split(/\s+/).length).toBeGreaterThan(2);
  });

  it('not persisted: the value starts "No" and goes on to say what that means', () => {
    const v = persistRow(false);
    expect(v).toMatch(/^No\b/);
    expect(v.replace(/^No\W*/, '').split(/\s+/).length).toBeGreaterThan(2);
  });

  it('the Yes and No explanations differ', () => {
    expect(persistRow(true).replace(/^Yes/, '')).not.toBe(persistRow(false).replace(/^No/, ''));
  });

  it('no persist answer yet: the value stays "Unknown"', () => {
    expect(persistRow(null)).toBe('Unknown');
  });

  it('the dropped-messages row keeps its no-live-transport note', () => {
    const values = rowsFor(STATES['persisted, all counts non-zero, expiry soon']).map(([, v]) => v);
    expect(values.some((v) => /^0\b/.test(v) && /transport/i.test(v))).toBe(true);
  });

  it('the counts still show: changes waiting 1, set aside 1, skipped 2', () => {
    const values = rowsFor(STATES['persisted, all counts non-zero, expiry soon']).map(([, v]) => v);
    expect(values.slice(1, 3)).toEqual(['1', '1']);
    expect(values[6]).toBe('2');
  });
});

/*
 * Plan v0.2 C20, spec H3: a live-transport message that fails to open or parse is dropped and
 * counted, and the diagnostics "dropped messages" counter replaces the "0, no transport" text once
 * a transport exists. The interface these tests fix: `DiagnosticsInput.transport`, the live
 * transport's count (`{droppedMessages: n}`), or null / omitted when there is none (as today).
 */
describe('C20 H3: the dropped-messages counter once a live transport exists', () => {
  const NO_TRANSPORT_NOTE = /no live transport/i;
  const withTransport = (droppedMessages: number): DiagnosticsInput => ({
    ...BASE,
    transport: { droppedMessages },
  });
  const droppedRow = (input: DiagnosticsInput): string => {
    const row = diagnosticsRows(diagnosticsOf(input), input.nowMs).find(([label]) =>
      /dropped/i.test(label),
    );
    if (row === undefined) throw new Error('no dropped-messages row');
    return row[1];
  };

  it("diagnosticsOf reports the transport's dropped count", () => {
    expect(diagnosticsOf(withTransport(3)).droppedMessages).toBe(3);
  });

  it('diagnosticsOf reports a transport (not null) when one exists, even with none dropped', () => {
    expect(diagnosticsOf(withTransport(0)).transport).not.toBeNull();
  });

  it('the row shows the count alone, without the no-transport note', () => {
    expect(droppedRow(withTransport(3))).toBe('3');
  });

  it('zero dropped with a transport reads "0", not "0 (no live transport is configured)"', () => {
    const v = droppedRow(withTransport(0));
    expect(v).toBe('0');
    expect(v).not.toMatch(NO_TRANSPORT_NOTE);
  });

  it('with no transport (null or omitted) the row keeps its no-transport note, as today', () => {
    const none = { ...BASE, transport: null } as unknown as DiagnosticsInput;
    for (const input of [BASE, none]) {
      expect(diagnosticsOf(input).droppedMessages).toBe(0);
      expect(diagnosticsOf(input).transport).toBeNull();
      expect(droppedRow(input)).toMatch(NO_TRANSPORT_NOTE);
    }
  });

  it('still seven rows with a transport', () => {
    const input = withTransport(2);
    expect(diagnosticsRows(diagnosticsOf(input), input.nowMs)).toHaveLength(7);
  });
});

/**
 * C20-SEC-3: a stored relay code whose host the runtime allowlist no longer admits isn't connected;
 * the dropped-messages row says why instead of a bare count.
 */
describe('C20 SEC-3: a refused stored join code shows in diagnostics', () => {
  const REASON = 'host relay.example.org is not on the allowlist';
  const input: DiagnosticsInput = {
    ...BASE,
    transport: { droppedMessages: 0, refused: REASON },
  };

  it('diagnosticsOf keeps the refusal', () => {
    expect(diagnosticsOf(input).transport).toEqual({ droppedMessages: 0, refused: REASON });
  });

  it('the dropped-messages row names the refusal, still seven rows', () => {
    const rows = diagnosticsRows(diagnosticsOf(input), input.nowMs);
    expect(rows).toHaveLength(7);
    const row = rows.find(([label]) => /dropped/i.test(label));
    expect(row?.[1]).toBe(`0 (live transport refused: ${REASON})`);
  });

  it('a transport without a refusal has no refused key', () => {
    const d = diagnosticsOf({ ...BASE, transport: { droppedMessages: 1 } });
    expect(d.transport).toEqual({ droppedMessages: 1 });
  });
});

/**
 * C22b: the Doorbell's state on the diagnostics page (plan v0.2 C22b; residue C22b-15, C22b-16,
 * C22b-22, C22b-24). `DiagnosticsInput.push?: {status: {state, reason?}, sub: string | null} |
 * null` (the Doorbell's status and kv `pushSub`); `Diagnostics.push` is `{state, reason?, sub}` with
 * `sub` shortened, or null without push; the page gains a "Push" row whose value is
 * `doorbellStatusText`'s wording plus the shortened `sub`. Never the token or the endpoint: the
 * input has neither, and the full `sub` (a hash of the endpoint) is cut.
 */
describe('C22b: the Push row', () => {
  const SUB_ID = 'q3Jv8Kd1mZ0pX7aLw2eRt5yUi9oPs4dFg6hJk8lZx1c';
  const withPush = (
    status: { state: string; reason?: string },
    sub: string | null = SUB_ID,
  ): DiagnosticsInput => ({ ...BASE, push: { status, sub } }) as unknown as DiagnosticsInput;
  const pushRow = (input: DiagnosticsInput): [string, string] | undefined =>
    diagnosticsRows(diagnosticsOf(input), input.nowMs).find(
      ([label]) => label === 'Push notifications',
    );

  it('no push given (null or omitted): diagnosticsOf has push null and there is no Push row', () => {
    const none = { ...BASE, push: null } as unknown as DiagnosticsInput;
    for (const input of [BASE, none]) {
      expect((diagnosticsOf(input) as unknown as { push: unknown }).push).toBeNull();
      expect(pushRow(input)).toBeUndefined();
    }
  });

  it('with push: an eighth row, labelled Push notifications (C22b round 1, UX-06), after the seven', () => {
    const input = withPush({ state: 'on' });
    const rows = diagnosticsRows(diagnosticsOf(input), input.nowMs);
    expect(rows).toHaveLength(8);
    expect(rows[7]?.[0]).toBe('Push notifications');
  });

  it('diagnosticsOf keeps the state and reason, and a shortened sub (a prefix, 6 to 12 characters)', () => {
    const d = diagnosticsOf(withPush({ state: 'error', reason: 'unauthorized' })) as unknown as {
      push: { state: string; reason?: string; sub: string };
    };
    expect(d.push.state).toBe('error');
    expect(d.push.reason).toBe('unauthorized');
    expect(SUB_ID.startsWith(d.push.sub.replace(/…$/, ''))).toBe(true);
    expect(d.push.sub.replace(/…$/, '').length).toBeGreaterThanOrEqual(6);
    expect(d.push.sub.replace(/…$/, '').length).toBeLessThanOrEqual(12);
  });

  it('the row shows the shortened sub, never the full one', () => {
    const value = pushRow(withPush({ state: 'on' }))?.[1] ?? '';
    expect(value).toContain(SUB_ID.slice(0, 6));
    expect(value).not.toContain(SUB_ID);
  });

  it('a 401 from the sender reads as re-pair needed', () => {
    expect(pushRow(withPush({ state: 'error', reason: 'unauthorized' }))?.[1]).toMatch(/re-pair/i);
  });

  it('blocked by the browser reads as blocked', () => {
    expect(pushRow(withPush({ state: 'denied' }, null))?.[1]).toMatch(/blocked/i);
  });

  it('no sub yet (off): the row still shows the state', () => {
    const value = pushRow(withPush({ state: 'off' }, null))?.[1] ?? '';
    expect(value.trim()).not.toBe('');
    expect(value).not.toMatch(/null|undefined/);
  });
});
