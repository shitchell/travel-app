/**
 * The Location Service and its browser provider (chunk 45 S4; DESIGN §16.1): it watches only with
 * the setting on, the permission granted and the page visible; each fix is stamped with the app's
 * clock and runs detection; and nothing else in the app touches `navigator.geolocation`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeGeolocation } from '@trip/test-bridge';
import type { CheckinCandidate } from '@trip/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationService, browserLocation } from './location.js';
import type { LocationContext } from './location.js';

const SRC = dirname(fileURLToPath(import.meta.url));
const MIN = 60_000;
const T0 = Date.parse('2026-11-08T15:00:00.000Z');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

/** Any read of a `.geolocation` member, however the navigator is named (review COR-6). */
const GEOLOCATION = /\.\s*geolocation\b/;
/** The files allowed to read it: the service and the test bridge. */
const ALLOWED = (rel: string): boolean => rel === 'location.ts' || /(^|\/)test-bridge/.test(rel);

describe('navigator.geolocation is read only in location.ts (S4)', () => {
  it('location.ts itself matches the pattern (positive control)', () => {
    expect(GEOLOCATION.test(readFileSync(join(SRC, 'location.ts'), 'utf8'))).toBe(true);
  });

  it('no other app source names it', () => {
    const offenders = sources(SRC)
      .filter((p) => !ALLOWED(relative(SRC, p)))
      .filter((p) => GEOLOCATION.test(readFileSync(p, 'utf8')))
      .map((p) => relative(SRC, p));
    expect(offenders).toEqual([]);
  });
});

const LOOKOUT: CheckinCandidate = {
  activity: 'example.lookout',
  trip: 'trip-a',
  kind: 'optional',
  geo: { lat: 10, lon: -40, radius_m: 150 },
};
const INSIDE = { lat: 10.0005, lon: -40, acc_m: 20 };
const OUTSIDE = { lat: 10.01, lon: -40, acc_m: 20 };

function context(): LocationContext {
  return {
    candidates: [LOOKOUT],
    settingsFor: () => ({}),
    deviceZone: 'UTC',
    user: 'ana',
    visits: [],
    dontAsk: [],
  };
}

function harness() {
  const geo = fakeGeolocation();
  const store = new Map<string, unknown>();
  const listeners: (() => void)[] = [];
  const visibility = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (_t: 'visibilitychange', l: () => void) => {
      listeners.push(l);
    },
  };
  const prompts: string[] = [];
  const svc = new LocationService({
    provider: browserLocation(geo),
    kv: {
      get: (k) => Promise.resolve(store.get(k)),
      set: (k, v) => {
        store.set(k, v);
        return Promise.resolve();
      },
    },
    visibility,
    context,
    onPrompt: (c) => prompts.push(c.activity),
    onChange: () => undefined,
  });
  const hide = (state: DocumentVisibilityState): void => {
    visibility.visibilityState = state;
    for (const l of listeners) l();
  };
  return { geo, svc, prompts, hide, store };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('LocationService (S4)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('granted but the setting off: never watches', async () => {
    const { geo, svc } = harness();
    geo.setPermission('granted');
    svc.setSettings({ enabled: false, highAccuracy: true });
    await settle();
    geo.setLocation(INSIDE);
    expect(await svc.current()).toMatchObject({ watching: false, watchCount: 0, fixes: [] });
  });

  it('setting on with the permission at prompt: no watch until request(), then one', async () => {
    const { svc } = harness();
    svc.setSettings({ enabled: true, highAccuracy: true });
    await settle();
    expect(await svc.current()).toMatchObject({ permissionState: 'prompt', watchCount: 0 });
    await svc.request();
    expect(await svc.current()).toMatchObject({
      permissionState: 'granted',
      watching: true,
      watchCount: 1,
    });
  });

  it('denied: request() says so and nothing watches; checkAgain() after allowing starts it', async () => {
    const { geo, svc } = harness();
    geo.setPermission('denied');
    svc.setSettings({ enabled: true, highAccuracy: true });
    expect(await svc.request()).toBe('denied');
    expect(svc.watching()).toBe(false);
    geo.setPermission('granted');
    await svc.checkAgain();
    expect(svc.watching()).toBe(true);
  });

  it('stops when the page is hidden and when the setting turns off', async () => {
    const { geo, svc, hide } = harness();
    geo.setPermission('granted');
    svc.setSettings({ enabled: true, highAccuracy: true });
    await settle();
    expect(svc.watching()).toBe(true);
    hide('hidden');
    expect(svc.watching()).toBe(false);
    hide('visible');
    await settle();
    expect(svc.watching()).toBe(true);
    svc.setSettings({ enabled: false, highAccuracy: true });
    expect(svc.watching()).toBe(false);
    geo.setLocation(INSIDE);
    expect(svc.keptFixes()).toHaveLength(0);
  });

  it('stamps fixes with the app clock, keeps the nearest candidate and prompts after the dwell; Not now snoozes', async () => {
    const { geo, svc, prompts, store } = harness();
    geo.setPermission('granted');
    svc.setSettings({ enabled: true, highAccuracy: true });
    await settle();
    geo.setLocation(OUTSIDE);
    vi.setSystemTime(T0 + MIN);
    geo.setLocation(INSIDE);
    vi.setSystemTime(T0 + 6 * MIN);
    geo.setLocation(INSIDE);
    expect(prompts).toEqual(['example.lookout']);
    const snap = await svc.current();
    expect(snap.sheet).toEqual({ activity: 'example.lookout' });
    expect(snap.fixes.at(-1)).toMatchObject({ atMs: T0 + 6 * MIN, acc_m: 20 });
    expect(snap.fixes.at(-1)?.nearest?.activity).toBe('example.lookout');
    await svc.snooze(LOOKOUT);
    expect((await svc.current()).sheet).toBeNull();
    expect(store.get('checkinSnoozes')).toEqual({ 'example.lookout': T0 + 6 * MIN + 4 * 60 * MIN });
  });

  it('a stopped watch resets the dwell: one fix after a hidden gap starts a new run (review COR-1)', async () => {
    const { geo, svc, prompts, hide } = harness();
    geo.setPermission('granted');
    svc.setSettings({ enabled: true, highAccuracy: true });
    await settle();
    geo.setLocation(INSIDE);
    hide('hidden');
    vi.setSystemTime(T0 + 6 * 60 * MIN);
    hide('visible');
    await settle();
    expect(svc.watching()).toBe(true);
    geo.setLocation(INSIDE);
    expect(prompts).toEqual([]);
    // The dwell counts again from the fix after the gap.
    vi.setSystemTime(T0 + 6 * 60 * MIN + 6 * MIN);
    geo.setLocation(INSIDE);
    expect(prompts).toEqual(['example.lookout']);
  });

  it('keeps the last 20 fixes', async () => {
    const { geo, svc } = harness();
    geo.setPermission('granted');
    svc.setSettings({ enabled: true, highAccuracy: true });
    await settle();
    for (let i = 0; i < 25; i++) geo.setLocation(OUTSIDE);
    expect(svc.keptFixes()).toHaveLength(20);
  });
});
