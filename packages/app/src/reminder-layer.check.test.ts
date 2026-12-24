/**
 * Chunk 48 review round 1 (plan-v0.2 C27; DESIGN §14.1 "How the location half fires", Layers
 * "In-app"; design:D238, D242): the reminder layer's checks over real core data, a small trip
 * with a time-only Task (ferry, reminds 15:45Z) and a time-and-location one (laundry, reminds
 * 17:45Z, a 150 m circle).
 *
 * Contract this file pins (`packages/app/src/reminder-layer.ts`):
 * - A time-and-location reminder decided `passed` (its time came while the app was open and the
 *   user elsewhere) stays passed: reaching the target later neither notifies it nor lists it.
 * - With no stored check (first open, cleared storage) or a clock that moved backwards, a
 *   time-and-location reminder whose time has passed counts as unchecked: `missed`, never notified.
 * - A Dismiss made while a check awaits `notify()` survives that check.
 * - Review round 2 (design:D243): a reminder that fired (notified or not) is decided: a backwards
 *   clock never turns it missed, and it stays listed after the user leaves the target, until it
 *   is dismissed from the banner.
 * - `reminderLabel(load, '<trip>.<task>', opts)` gives the Task's own text and the trip's name.
 */
import { load, memorySource } from '@trip/core';
import type { LoadOk } from '@trip/core';
import { meta } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { REMINDERS_KV, ReminderLayer, reminderLabel } from './reminder-layer.js';

const TRIP = '2026-11-harbor-visit';
const FERRY = `${TRIP}.ferry.2026-11-06T16:00`;
const LAUNDRY = `${TRIP}.laundry.2026-11-06T18:00`;
const AWAY = { lat: 10, lon: -40 };
const AT_LAUNDRY = { lat: 10.05, lon: -40 };
const at = (hhmm: string): number => Date.parse(`2026-11-06T${hhmm}:00.000Z`);

async function data(): Promise<LoadOk> {
  const res = await load({
    builtin: meta.manifest,
    mounts: [
      {
        root: '/catalog',
        source: memorySource({
          'locations.json': {
            $schema: 'urn:trip:schema:locations',
            'example.harbor': {
              name: 'Harbor',
              tz: 'America/New_York',
              geo: { lat: 10, lon: -40 },
            },
          },
        }),
      },
      {
        root: '/~demo',
        source: memorySource({
          [`trips/${TRIP}.json`]: {
            $schema: 'urn:trip:schema:trips',
            [TRIP]: {
              name: 'Harbor visit',
              start: '2026-11-06',
              end: '2026-11-12',
              legs: [{ location: 'example.harbor', from: '2026-11-06', to: '2026-11-12' }],
              tasks: [
                { id: 'ferry', text: 'Confirm ferry tickets', due: '2026-11-06T16:00Z' },
                {
                  id: 'laundry',
                  text: 'Collect laundry',
                  due: '2026-11-06T18:00Z',
                  remind_near: { geo: { lat: 10.05, lon: -40, radius_m: 150 } },
                },
              ],
            },
          },
        }),
      },
    ],
  });
  if (!res.ok) throw new Error(`fixture does not load: ${JSON.stringify(res)}`);
  return res;
}

interface Rig {
  layer: ReminderLayer;
  notified: string[];
  store: Map<string, unknown>;
  set(now: number, where: { lat: number; lon: number } | null): void;
}

async function rig(stored: unknown, notify?: (tag: string) => Promise<boolean>): Promise<Rig> {
  const loaded = await data();
  const store = new Map<string, unknown>();
  if (stored !== undefined) store.set(REMINDERS_KV, stored);
  const notified: string[] = [];
  let nowMs = 0;
  let location: { lat: number; lon: number } | null = null;
  const layer = new ReminderLayer({
    kv: {
      get: (k) => Promise.resolve(store.get(k)),
      set: (k, v) => {
        store.set(k, structuredClone(v));
        return Promise.resolve();
      },
    },
    input: () => ({
      load: loaded,
      deviceZone: 'UTC',
      location,
      settings: {},
      builtinTasks: meta.tasks,
    }),
    notify: async ({ tag }) => {
      notified.push(tag);
      return notify === undefined ? true : notify(tag);
    },
    onChange: () => undefined,
    now: () => nowMs,
  });
  return {
    layer,
    notified,
    store,
    set(now, where) {
      nowMs = now;
      location = where;
    },
  };
}

const ids = (layer: ReminderLayer): string[] => layer.dueItems().map((i) => i.id);

describe('F1: a passed time-and-location reminder stays passed', () => {
  it('reaching the target after it passed neither notifies it nor lists it', async () => {
    const r = await rig({ lastCheckMs: at('17:43'), notified: [], missed: [], dismissed: [] });
    r.set(at('17:44'), AWAY);
    await r.layer.check();
    r.set(at('17:46'), AWAY);
    await r.layer.check();
    expect(ids(r.layer)).not.toContain(LAUNDRY);
    r.set(at('17:47'), AT_LAUNDRY);
    await r.layer.check();
    expect(r.notified).not.toContain(LAUNDRY);
    expect(ids(r.layer)).not.toContain(LAUNDRY);
    // And across a reload (a new layer on the same kv).
    const stored = r.store.get(REMINDERS_KV);
    const again = await rig(stored);
    again.set(at('17:48'), AT_LAUNDRY);
    await again.layer.check();
    expect(again.notified).not.toContain(LAUNDRY);
    expect(ids(again.layer)).not.toContain(LAUNDRY);
  });

  it('inside the target when its time comes, it still fires once', async () => {
    const r = await rig({ lastCheckMs: at('17:43'), notified: [], missed: [], dismissed: [] });
    r.set(at('17:44'), AT_LAUNDRY);
    await r.layer.check();
    r.set(at('17:46'), AT_LAUNDRY);
    await r.layer.check();
    expect(r.notified.filter((t) => t === LAUNDRY)).toHaveLength(1);
  });
});

describe('F3: no stored check, or a clock moved backwards, means unchecked', () => {
  it('first open after its time, elsewhere: missed, not notified', async () => {
    const r = await rig(undefined);
    r.set(at('17:50'), AWAY);
    await r.layer.check();
    expect(r.layer.dueItems().find((i) => i.id === LAUNDRY)).toMatchObject({ missed: true });
    expect(r.notified).not.toContain(LAUNDRY);
  });

  it('first open after its time, inside the target: still missed, not notified', async () => {
    const r = await rig(undefined);
    r.set(at('17:50'), AT_LAUNDRY);
    await r.layer.check();
    expect(r.layer.dueItems().find((i) => i.id === LAUNDRY)).toMatchObject({ missed: true });
    expect(r.notified).not.toContain(LAUNDRY);
  });

  it('a clock that moved backwards: missed', async () => {
    const r = await rig({ lastCheckMs: at('20:00'), notified: [], missed: [], dismissed: [] });
    r.set(at('17:50'), AWAY);
    await r.layer.check();
    expect(r.layer.dueItems().find((i) => i.id === LAUNDRY)).toMatchObject({ missed: true });
  });

  it('first open before its time: nothing missed, and it fires later when there', async () => {
    const r = await rig(undefined);
    r.set(at('17:44'), AT_LAUNDRY);
    await r.layer.check();
    expect(ids(r.layer)).not.toContain(LAUNDRY);
    r.set(at('17:46'), AT_LAUNDRY);
    await r.layer.check();
    expect(r.notified).toContain(LAUNDRY);
  });
});

describe('F6: a Dismiss during a check survives it', () => {
  it('dismissed while notify() is pending, it stays dismissed after the check', async () => {
    let release: (v: boolean) => void = () => undefined;
    let asked: () => void = () => undefined;
    const notifyAsked = new Promise<void>((res) => {
      asked = res;
    });
    const r = await rig(undefined, () => {
      asked();
      return new Promise<boolean>((res) => {
        release = res;
      });
    });
    r.set(at('17:50'), AWAY);
    const check = r.layer.check();
    await notifyAsked;
    expect(r.notified).toEqual([FERRY]);
    await r.layer.dismiss(LAUNDRY);
    release(true);
    await check;
    expect(r.layer.bannerItems().map((i) => i.id)).toEqual([FERRY]);
    expect(r.store.get(REMINDERS_KV)).toMatchObject({ dismissed: [LAUNDRY], notified: [FERRY] });
  });
});

describe('R2-C1: a backwards clock never turns a notified reminder missed', () => {
  it('notified at its time, then the clock moves back 1 ms: not missed', async () => {
    const r = await rig({ lastCheckMs: at('17:43'), notified: [], missed: [], dismissed: [] });
    r.set(at('17:44'), AT_LAUNDRY);
    await r.layer.check();
    r.set(at('17:46'), AT_LAUNDRY);
    await r.layer.check();
    expect(r.notified).toContain(LAUNDRY);
    r.set(at('17:46') - 1, AWAY);
    await r.layer.check();
    expect(r.layer.dueItems().find((i) => i.id === LAUNDRY)?.missed).not.toBe(true);
    expect(
      r.layer
        .bannerItems()
        .filter((i) => i.missed)
        .map((i) => i.id),
    ).not.toContain(LAUNDRY);
    expect(r.store.get(REMINDERS_KV)).not.toMatchObject({ missed: [LAUNDRY] });
  });
});

describe('R2-C2: a reminder that fired stays listed until dismissed', () => {
  it('fired in-app without a notification, the user leaves: still listed, until dismissed', async () => {
    const r = await rig({ lastCheckMs: at('17:43'), notified: [], missed: [], dismissed: [] }, () =>
      Promise.resolve(false),
    );
    r.set(at('17:44'), AT_LAUNDRY);
    await r.layer.check();
    r.set(at('17:46'), AT_LAUNDRY);
    await r.layer.check();
    expect(r.layer.bannerItems().map((i) => i.id)).toContain(LAUNDRY);
    r.set(at('17:47'), AWAY);
    await r.layer.check();
    expect(ids(r.layer)).toContain(LAUNDRY);
    expect(r.layer.bannerItems().find((i) => i.id === LAUNDRY)).toMatchObject({ missed: false });
    // And across a reload.
    const again = await rig(r.store.get(REMINDERS_KV), () => Promise.resolve(false));
    again.set(at('17:48'), AWAY);
    await again.layer.check();
    expect(again.layer.bannerItems().map((i) => i.id)).toContain(LAUNDRY);
    await again.layer.dismiss(LAUNDRY);
    again.set(at('17:49'), AWAY);
    await again.layer.check();
    expect(again.layer.bannerItems().map((i) => i.id)).not.toContain(LAUNDRY);
  });

  it('notified, then the user leaves: still listed, until dismissed', async () => {
    const r = await rig({ lastCheckMs: at('17:43'), notified: [], missed: [], dismissed: [] });
    r.set(at('17:44'), AT_LAUNDRY);
    await r.layer.check();
    r.set(at('17:46'), AT_LAUNDRY);
    await r.layer.check();
    r.set(at('17:47'), AWAY);
    await r.layer.check();
    expect(r.layer.bannerItems().map((i) => i.id)).toContain(LAUNDRY);
    await r.layer.dismiss(LAUNDRY);
    r.set(at('17:48'), AWAY);
    await r.layer.check();
    expect(r.layer.bannerItems().map((i) => i.id)).not.toContain(LAUNDRY);
    expect(r.notified.filter((t) => t === LAUNDRY)).toHaveLength(1);
  });
});

describe("UX-03/UX-04: the item's text and trip name", () => {
  it('a due item carries the trip name', async () => {
    const r = await rig(undefined);
    r.set(at('17:50'), AWAY);
    await r.layer.check();
    expect(r.layer.dueItems().find((i) => i.id === FERRY)).toMatchObject({
      title: 'Confirm ferry tickets',
      tripName: 'Harbor visit',
    });
  });

  it("reminderLabel: the Task's own text and the trip's name, never the raw id", async () => {
    const loaded = await data();
    const opts = { nowMs: at('17:50'), deviceZone: 'UTC', builtinTasks: meta.tasks };
    expect(reminderLabel(loaded, `${TRIP}.laundry`, opts)).toEqual({
      title: 'Collect laundry',
      tripName: 'Harbor visit',
    });
    expect(reminderLabel(loaded, `${TRIP}.gone`, opts)).toEqual({
      title: 'gone',
      tripName: 'Harbor visit',
    });
  });
});
