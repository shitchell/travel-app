/**
 * device-view.ts (chunk 49, C28 call 11): the digest's "today" from local data, and the settings
 * snapshot the page writes for the service worker.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load, memorySource } from '@trip/core';
import type { LoadOk } from '@trip/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { digestTodayOf, readSnapshot } from './device-view.js';

type Obj = Record<string, unknown>;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Obj;
const TRIP = '2026-11-harbor-visit';
const ZONE = 'Asia/Kolkata';

function tasks(pills8: Obj = {}): Obj[] {
  return [
    { id: 'ferry', text: 'Confirm ferry tickets', due: '2026-11-06T14:00' },
    {
      id: 'pills',
      text: 'Take pills',
      repeat: 'FREQ=DAILY;BYHOUR=20',
      overrides: {
        '2026-11-06T20:00': { skip: true },
        '2026-11-07T20:00': { at: '2026-11-07T21:30', text: 'Take pills late' },
        ...pills8,
      },
    },
    { id: 'stretch', text: 'Stretch', repeat: 'FREQ=DAILY;BYHOUR=9' },
    { id: 'sim', text: 'Buy a SIM', remind_near: { location: 'example.market' } },
  ];
}

async function fixtureLoad(opts: { pills8?: Obj; tickPills8?: boolean } = {}): Promise<LoadOk> {
  const ticks: Obj = {
    task: {
      stretch: { _: { '2026-11-07T09:00': { done: true } } },
      ...(opts.tickPills8 === true ? { pills: { _: { '2026-11-08T20:00': { done: true } } } } : {}),
    },
  };
  const catalog = {
    'locations.json': {
      $schema: 'urn:trip:schema:locations',
      'example.harbor': { name: 'Harbor', tz: 'Asia/Kolkata', geo: { lat: 10, lon: -40 } },
      'example.market': {
        name: 'Market',
        tz: 'Asia/Kolkata',
        geo: { lat: 20, lon: 20, radius_m: 300 },
      },
    },
  };
  const user = {
    [`trips/${TRIP}.json`]: {
      $schema: 'urn:trip:schema:trips',
      [TRIP]: {
        name: 'Harbor visit',
        start: '2026-11-06',
        end: '2026-11-08',
        legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-08' }],
        tasks: tasks(opts.pills8),
      },
    },
    'state/ticks.json': { $schema: 'urn:trip:schema:ticks', [TRIP]: ticks },
  };
  const res = await load({
    builtin: readJson('defaults/manifest.json'),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      { root: '/~demo', source: memorySource(user) },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

let base: LoadOk;
let ticked: LoadOk;
beforeAll(async () => {
  base = await fixtureLoad();
  ticked = await fixtureLoad({ tickPills8: true });
});

const at = (day: number): number => Date.UTC(2026, 10, day, 2);

describe("digestTodayOf: today's reminders in the device zone (call 11)", () => {
  it('counts the unticked reminders whose time falls on today, titled by their Task', () => {
    const today = digestTodayOf(base, { nowMs: at(8), deviceZone: ZONE, settings: {} });
    expect(today).toEqual({ count: 2, titles: ['Stretch', 'Take pills'] });
  });

  it('leaves out a ticked occurrence', () => {
    const today = digestTodayOf(ticked, { nowMs: at(8), deviceZone: ZONE, settings: {} });
    expect(today).toEqual({ count: 1, titles: ['Stretch'] });
  });

  it("reads today as the device zone's date", () => {
    // 02:00 UTC on the 7th is still the 6th in Honolulu: the ferry and the 7th's stretch fall then.
    const today = digestTodayOf(base, {
      nowMs: at(7),
      deviceZone: 'Pacific/Honolulu',
      settings: {},
    });
    expect(today).toEqual({ count: 2, titles: ['Stretch', 'Confirm ferry tickets'] });
  });
});

describe('readSnapshot: the settings snapshot the service worker reads', () => {
  it('reads settings and the home zone', () => {
    const snap = readSnapshot({
      settings: { 'reminders.layers.sealed': true },
      homeTz: 'Europe/Lisbon',
    });
    expect(snap).toEqual({
      settings: { 'reminders.layers.sealed': true },
      homeTz: 'Europe/Lisbon',
    });
  });

  it('is null with none stored or a malformed one', () => {
    expect(readSnapshot(undefined)).toBeNull();
    expect(readSnapshot({ settings: [] })).toBeNull();
    expect(readSnapshot('x')).toBeNull();
  });
});
