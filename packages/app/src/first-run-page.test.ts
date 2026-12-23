/**
 * Chunk 46 S2 (`.ai/reports/46-first-run-spec.md`; DESIGN §15.7; design:D164): the first-run
 * page's pure parts, in `./first-run.ts`. The page itself is proven in
 * tests/e2e/first-run-page.spec.ts.
 *
 *   FIRST_RUN_PAGE = 'first-run', FIRST_RUN_HASH = '#/p/first-run'
 *   afterPairingHash(firstRun)          → where the pairing screen's `finish` goes: the first-run
 *                                         route unless the device kv `firstRun` is 'done', else '#/'
 *   homeTzPrefill(resolved, deviceZone) → the field's prefill: the resolved `calendar.home_tz`
 *                                         when it is a set string, else the device zone
 *   firstRunActions({apply, setKv, go}) → {done(field), skip()}
 *     - `apply(intents)` is the app's `applySettings` (one batch; resolves to its problems)
 *     - `done({value, edited, resolved})`: `calendar.home_tz` is written at user level as `value`
 *       only when no level (catalog, trip, user) resolves it (`resolved` false) or the field was
 *       edited, so an untouched Done never pins a catalog or trip value at user level; an
 *       invalid zone (one `Intl` refuses) is refused inline: `{ok: false, error}` and no write, no
 *       `firstRun`, no navigation. Otherwise `setKv('firstRun', 'done')`, then `go('#/')`, and
 *       `{ok: true}`. A batch `apply` refuses is refused the same way.
 *     - `skip()`: no setting written, `setKv('firstRun', 'done')`, `go('#/')`.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  FIRST_RUN_HASH,
  FIRST_RUN_PAGE,
  afterPairingHash,
  firstRunActions,
  homeTzPrefill,
} from './first-run.js';
import type { SettingIntent } from './settings-raw.js';

const KEY = 'calendar.home_tz';
const USER_SETTINGS = { collection: 'settings', key: { file: 'user' } };

/** Spies for the page's three effects, recording their order. */
function deps(problems: string[] = []) {
  const order: string[] = [];
  const apply = vi.fn<(intents: SettingIntent[]) => Promise<string[]>>(() => {
    order.push('apply');
    return Promise.resolve(problems);
  });
  const setKv = vi.fn((key: string, value: unknown) => {
    order.push(`setKv ${key}=${String(value)}`);
    return Promise.resolve();
  });
  const go = vi.fn((hash: string) => {
    order.push(`go ${hash}`);
  });
  return { apply, setKv, go, order };
}

/** Every intent any `apply` call carried. */
const applied = (apply: ReturnType<typeof deps>['apply']): SettingIntent[] =>
  apply.mock.calls.flatMap(([intents]) => intents);

const homeTzWrites = (apply: ReturnType<typeof deps>['apply']): SettingIntent[] =>
  applied(apply).filter((i) => i.field === KEY);

describe('the first-run route (S2)', () => {
  it('is the host-built page "first-run" at #/p/first-run', () => {
    expect(FIRST_RUN_PAGE).toBe('first-run');
    expect(FIRST_RUN_HASH).toBe('#/p/first-run');
  });

  it('pairing finish goes to the first-run page while kv firstRun is unset', () => {
    expect(afterPairingHash(undefined)).toBe('#/p/first-run');
    expect(afterPairingHash(null)).toBe('#/p/first-run');
  });

  it("pairing finish goes to #/ once kv firstRun is 'done'", () => {
    expect(afterPairingHash('done')).toBe('#/');
  });

  it("any other firstRun value than 'done' still shows the page", () => {
    expect(afterPairingHash(true)).toBe('#/p/first-run');
    expect(afterPairingHash('skipped')).toBe('#/p/first-run');
  });
});

describe('the home time zone prefill (S2 step 4)', () => {
  it('is the resolved calendar.home_tz when set', () => {
    expect(homeTzPrefill('Asia/Tokyo', 'Europe/Lisbon')).toBe('Asia/Tokyo');
  });

  it('is the device zone when calendar.home_tz is unset', () => {
    expect(homeTzPrefill(undefined, 'Europe/Lisbon')).toBe('Europe/Lisbon');
    expect(homeTzPrefill(null, 'Europe/Lisbon')).toBe('Europe/Lisbon');
    expect(homeTzPrefill('', 'Europe/Lisbon')).toBe('Europe/Lisbon');
  });
});

describe('Done: the write rule (S2; "only when it\'s unset", design:D164)', () => {
  it('unset, unedited, valid prefill: writes the prefill at user level, then firstRun done, then #/', async () => {
    const d = deps();
    const res = await firstRunActions(d).done({
      value: 'Asia/Tokyo',
      edited: false,
      resolved: false,
    });
    expect(res).toEqual({ ok: true });
    expect(homeTzWrites(d.apply)).toEqual([
      { target: USER_SETTINGS, field: KEY, op: 'set', value: 'Asia/Tokyo' },
    ]);
    expect(d.order).toEqual(['apply', 'setKv firstRun=done', 'go #/']);
  });

  it('unset, edited, valid: writes the edited value', async () => {
    const d = deps();
    const res = await firstRunActions(d).done({
      value: 'Europe/Lisbon',
      edited: true,
      resolved: false,
    });
    expect(res).toEqual({ ok: true });
    expect(homeTzWrites(d.apply).map((i) => i.value)).toEqual(['Europe/Lisbon']);
    expect(d.go).toHaveBeenCalledWith('#/');
  });

  it('set at some level, unedited: writes no calendar.home_tz, still marks done and goes to #/', async () => {
    const d = deps();
    const res = await firstRunActions(d).done({
      value: 'Asia/Tokyo',
      edited: false,
      resolved: true,
    });
    expect(res).toEqual({ ok: true });
    expect(homeTzWrites(d.apply)).toEqual([]);
    expect(d.setKv).toHaveBeenCalledWith('firstRun', 'done');
    expect(d.go).toHaveBeenCalledWith('#/');
  });

  it('set at some level, edited, valid: writes the edited value', async () => {
    const d = deps();
    const res = await firstRunActions(d).done({
      value: 'America/New_York',
      edited: true,
      resolved: true,
    });
    expect(res).toEqual({ ok: true });
    expect(homeTzWrites(d.apply)).toEqual([
      { target: USER_SETTINGS, field: KEY, op: 'set', value: 'America/New_York' },
    ]);
  });

  for (const [label, field] of [
    ['unset, unedited', { value: 'Not/AZone', edited: false, resolved: false }],
    ['unset, edited', { value: 'Mars/Olympus', edited: true, resolved: false }],
    ['set, edited', { value: 'Tokyo', edited: true, resolved: true }],
    ['unset, edited to empty', { value: '', edited: true, resolved: false }],
  ] as const) {
    it(`${label}, invalid zone: refused inline; no write, no firstRun, no navigation`, async () => {
      const d = deps();
      const res = await firstRunActions(d).done(field);
      expect(res.ok).toBe(false);
      expect(!res.ok ? res.error.trim() : '').not.toBe('');
      expect(homeTzWrites(d.apply)).toEqual([]);
      expect(d.setKv).not.toHaveBeenCalled();
      expect(d.go).not.toHaveBeenCalled();
    });
  }

  it('a batch applySettings refuses: refused inline the same way (no firstRun, no navigation)', async () => {
    const d = deps(['calendar.home_tz: refused']);
    const res = await firstRunActions(d).done({
      value: 'Asia/Tokyo',
      edited: true,
      resolved: false,
    });
    expect(res.ok).toBe(false);
    expect(d.setKv).not.toHaveBeenCalled();
    expect(d.go).not.toHaveBeenCalled();
  });

  it('writes in one applySettings batch', async () => {
    const d = deps();
    await firstRunActions(d).done({ value: 'Asia/Tokyo', edited: false, resolved: false });
    expect(d.apply).toHaveBeenCalledTimes(1);
  });
});

describe('Skip setup (S2)', () => {
  it('writes no setting, marks firstRun done, then goes to #/', async () => {
    const d = deps();
    await firstRunActions(d).skip();
    expect(applied(d.apply)).toEqual([]);
    expect(d.order.filter((o) => o !== 'apply')).toEqual(['setKv firstRun=done', 'go #/']);
  });
});
