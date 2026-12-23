/**
 * Chunk 46 S1 (`.ai/reports/46-first-run-spec.md`; DESIGN §15.5, §15.9, §5.5; design:D164):
 * `calendar.home_tz`, registered from `defaults/settings/calendar.json` and wired into the
 * resolver's time context.
 *
 * - The stock registry (core-plugins) holds `calendar.home_tz`: a string, no default (unset), tier
 *   basic, levels built-in, catalog and user, section "Notifications & calendar", label "Home time
 *   zone", a one-line description.
 * - A user-level write is checked as an IANA zone the runtime's `Intl` accepts
 *   (`validateSettingsChange`), and refused at the trip and device levels.
 * - `resolveOne(loaded, tripId, nowMs, homeTz?)` hands `homeTz` to core's resolver beside
 *   `deviceZone`, so `zoneFor`'s step 4 (`homeTz`) applies; with none, no `homeTz` is passed.
 */
import {
  buildSettingsStack,
  loadPlugins,
  resolveSetting,
  validateSettingsChange,
} from '@trip/core';
import type { LoadResult, SettingsRegistry } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsPages } from './settings-pages.js';
import { resolveOne } from './view.js';

const resolveTrip = vi.hoisted(() => vi.fn());

vi.mock('@trip/core', async (original) => {
  const real = await original<typeof import('@trip/core')>();
  return {
    ...real,
    resolveTrip: (...args: Parameters<typeof real.resolveTrip>) => {
      resolveTrip(...args);
      return { id: args[1] };
    },
  };
});

const KEY = 'calendar.home_tz';

const stock = (): SettingsRegistry =>
  loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings;

describe('calendar.home_tz is registered (S1)', () => {
  it('is a string setting, tier basic, labelled "Home time zone", with a one-line description', () => {
    const decl = stock().get(KEY);
    expect(decl).toBeDefined();
    expect(decl?.type).toBe('string');
    expect(decl?.tier).toBe('basic');
    expect(decl?.label).toBe('Home time zone');
    expect(typeof decl?.description).toBe('string');
    expect((decl?.description ?? '').trim()).not.toBe('');
    expect(decl?.description ?? '').not.toContain('\n');
  });

  it('takes the levels built-in, catalog and user only (DESIGN §15.5)', () => {
    expect(stock().get(KEY)?.levels).toEqual(['built-in', 'catalog', 'user']);
  });

  it('is in the section "Notifications & calendar" (§15.9), so its generated page lists it', () => {
    const registry = stock();
    expect(registry.get(KEY)?.section).toBe('Notifications & calendar');
    const page = settingsPages(registry).find((p) => p.section === 'Notifications & calendar');
    expect(page?.rows.map((r) => r.key)).toContain(KEY);
  });

  it('has no default: with nothing set it resolves to no value; a user-level value wins', () => {
    const registry = stock();
    const bare = resolveSetting(buildSettingsStack({ registry }), KEY);
    expect(bare).toBeDefined();
    expect(bare?.value).toBeUndefined();
    const set = resolveSetting(
      buildSettingsStack({ registry, levels: { user: { [KEY]: 'Asia/Tokyo' } } }),
      KEY,
    );
    expect(set).toMatchObject({ key: KEY, value: 'Asia/Tokyo', layer: 'user' });
  });
});

describe('calendar.home_tz writes are checked as IANA zones (S1)', () => {
  it('accepts a zone Intl knows at the user level', () => {
    for (const zone of ['Asia/Tokyo', 'Europe/Lisbon', 'America/New_York', 'UTC']) {
      expect(validateSettingsChange(stock(), 'user', { [KEY]: zone }), zone).toEqual([]);
    }
  });

  it('refuses a string that is not a zone Intl knows, naming the key', () => {
    for (const bad of ['Not/AZone', 'Tokyo', '', 'Asia/Tokyo ']) {
      const problems = validateSettingsChange(stock(), 'user', { [KEY]: bad });
      expect(problems, JSON.stringify(bad)).toHaveLength(1);
      expect(problems[0]?.key).toBe(KEY);
      expect(problems[0]?.code).not.toBe('unknown-key');
    }
  });

  it('refuses a non-string value', () => {
    const problems = validateSettingsChange(stock(), 'user', { [KEY]: 9 });
    expect(problems.map((p) => p.code)).toEqual(['wrong-type']);
  });

  it('refuses a write at the trip or device level (levels stop at user)', () => {
    for (const level of ['trip', 'device'] as const) {
      const problems = validateSettingsChange(stock(), level, { [KEY]: 'Asia/Tokyo' });
      expect(
        problems.map((p) => p.code),
        level,
      ).toEqual(['level-not-allowed']);
    }
  });
});

describe("resolveOne passes the resolved home zone as the resolver's homeTz (S1 wiring)", () => {
  const loaded = { ok: true } as unknown as Extract<LoadResult, { ok: true }>;

  beforeEach(() => {
    resolveTrip.mockClear();
  });

  it('hands homeTz beside deviceZone when calendar.home_tz is set', () => {
    resolveOne(loaded, 'trip-1', 1_000, 'Asia/Tokyo');
    expect(resolveTrip).toHaveBeenCalledTimes(1);
    const [input, id] = resolveTrip.mock.calls[0] as [Record<string, unknown>, string];
    expect(id).toBe('trip-1');
    expect(input['homeTz']).toBe('Asia/Tokyo');
    expect(input['deviceZone']).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(input['nowMs']).toBe(1_000);
  });

  it('passes no homeTz when calendar.home_tz is unset (the device zone stays the fallback)', () => {
    resolveOne(loaded, 'trip-1', 1_000, undefined);
    const [input] = resolveTrip.mock.calls[0] as [Record<string, unknown>];
    expect(input['homeTz']).toBeUndefined();
  });
});
