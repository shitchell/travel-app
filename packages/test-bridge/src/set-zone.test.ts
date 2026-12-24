/**
 * Face B's `world.setZone(zone)` (chunk 49, plan-v0.2 C28 "C28 adds" it; spec
 * `.ai/reports/49-sealed-queue-spec.md` call 13; `.ai/testing-strategy.md` §1 face B).
 *
 * Contract this file pins (`packages/test-bridge/src/index.ts`):
 *
 *   ZONE_MESSAGE = 'trip:set-zone'          // posted to the service worker: {type, zone}
 *   setZoneOverride(scope: object, zone: string | null): void   // null clears it
 *   zoneOverride(scope: object): string | undefined             // what the app's deviceZone() reads
 *   AppHooks gains `zoneCheck?: () => Promise<unknown>`: the app's own zone check (the one it runs
 *     on open and on visibility), which replaces the sealed queue and re-posts the digest
 *   WorldCalls gains setZone(zone: string): Promise<void>:
 *     - rejects, changing nothing, unless `zone` is an IANA zone Intl accepts;
 *     - sets the override on the page (`zoneOverride(win) === zone`);
 *     - forwards it to the registration's active service worker as the clock is
 *       (`{type: ZONE_MESSAGE, zone}` with a reply port), resolving once it answers;
 *     - then runs the app's zoneCheck hook, the override already in effect.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as bridgeModule from './index.js';
import { installBridge } from './index.js';
import type { AppHooks, BridgeHost } from './index.js';

type Obj = Record<string, unknown>;

function exported(name: string): unknown {
  const v = (bridgeModule as unknown as Obj)[name];
  if (v === undefined) throw new Error(`@trip/test-bridge does not export ${name} yet`);
  return v;
}
const zoneOverride = (scope: object): string | undefined =>
  (exported('zoneOverride') as (s: object) => string | undefined)(scope);

interface Posted {
  message: unknown;
  ports: readonly MessagePort[];
}

/** A window whose service worker registration has an active worker that records and answers. */
function win(opts: { worker?: boolean; answer?: boolean } = {}): {
  host: BridgeHost;
  posted: Posted[];
} {
  const posted: Posted[] = [];
  const worker = {
    postMessage(message: unknown, ports: MessagePort[] = []) {
      posted.push({ message, ports });
      if (opts.answer !== false) ports[0]?.postMessage('zone-set');
    },
  };
  const container = {
    controller: null,
    getRegistration: () => Promise.resolve(opts.worker === false ? undefined : { active: worker }),
  } as unknown as ServiceWorkerContainer;
  return {
    posted,
    host: { Date, indexedDB: {} as IDBFactory, navigator: { serviceWorker: container } },
  };
}

function hooks(zoneCheck: () => Promise<unknown>): AppHooks {
  return {
    token: { set: () => Promise.resolve(), get: () => Promise.resolve(null) },
    source: { set: () => Promise.resolve(), get: () => Promise.resolve(null) },
    outbox: { enqueue: () => Promise.resolve(null) },
    state: {
      ready: () => Promise.resolve(),
      device: () => Promise.resolve(null),
      outbox: () => Promise.resolve([]),
      diagnostics: () => Promise.resolve(null),
      transport: () => Promise.resolve({ lock: 'none' as const, connected: false }),
      bundle: () => Promise.resolve(null),
      resolvedTrip: () => Promise.resolve(null),
      settings: { resolve: () => Promise.resolve(null) },
    },
    sync: { flush: () => Promise.resolve(null) },
    layout: {
      instances: () => Promise.resolve([]),
      source: () => Promise.resolve('default' as const),
      builtinPages: () => Promise.resolve([]),
    },
    widgets: { list: () => Promise.resolve([]) },
    zoneCheck,
  };
}

type SetZone = (zone: string) => Promise<void>;
function setZoneOf(bridge: { world: unknown }): SetZone {
  const fn = (bridge.world as Obj)['setZone'];
  if (typeof fn !== 'function') throw new Error('world.setZone does not exist yet');
  return fn as SetZone;
}

const scopes: object[] = [];
afterEach(() => {
  const clear = (bridgeModule as unknown as Obj)['setZoneOverride'];
  if (typeof clear === 'function')
    for (const s of scopes.splice(0)) (clear as (s: object, z: null) => void)(s, null);
});

describe('the zone override (call 13)', () => {
  it("ZONE_MESSAGE is 'trip:set-zone'", () => {
    expect(exported('ZONE_MESSAGE')).toBe('trip:set-zone');
  });

  it('setZoneOverride sets what zoneOverride reads, per scope; null clears it', () => {
    const set = exported('setZoneOverride') as (s: object, z: string | null) => void;
    const a = {};
    const b = {};
    scopes.push(a, b);
    set(a, 'Asia/Tokyo');
    expect(zoneOverride(a)).toBe('Asia/Tokyo');
    expect(zoneOverride(b)).toBeUndefined();
    set(a, null);
    expect(zoneOverride(a)).toBeUndefined();
  });
});

describe('world.setZone(zone) (call 13)', () => {
  it("sets the page's zone override", async () => {
    const w = win();
    scopes.push(w.host);
    await setZoneOf(installBridge(w.host))('Asia/Tokyo');
    expect(zoneOverride(w.host)).toBe('Asia/Tokyo');
  });

  it('forwards {type: ZONE_MESSAGE, zone} to the active service worker, with a reply port', async () => {
    const w = win();
    scopes.push(w.host);
    await setZoneOf(installBridge(w.host))('America/New_York');
    expect(w.posted.map((p) => p.message)).toEqual([
      { type: 'trip:set-zone', zone: 'America/New_York' },
    ]);
    expect(w.posted[0]?.ports).toHaveLength(1);
  });

  it('waits for the service worker to answer before resolving', async () => {
    const w = win({ answer: false });
    scopes.push(w.host);
    let settled = false;
    void setZoneOf(installBridge(w.host))('Asia/Tokyo').then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(w.posted).toHaveLength(1);
    expect(settled).toBe(false);
  });

  it("runs the app's zone check once, with the override already in effect", async () => {
    const w = win();
    scopes.push(w.host);
    const seenZones: (string | undefined)[] = [];
    const check = (): Promise<unknown> => {
      seenZones.push(zoneOverride(w.host));
      return Promise.resolve();
    };
    await setZoneOf(installBridge(w.host, hooks(check)))('Asia/Kolkata');
    expect(seenZones).toEqual(['Asia/Kolkata']);
  });

  it('with no active service worker: still sets the override and runs the zone check', async () => {
    const w = win({ worker: false });
    scopes.push(w.host);
    let checks = 0;
    await setZoneOf(
      installBridge(
        w.host,
        hooks(() => Promise.resolve((checks += 1))),
      ),
    )('Europe/Lisbon');
    expect(zoneOverride(w.host)).toBe('Europe/Lisbon');
    expect(checks).toBe(1);
  });

  it.each(['Not/AZone', '', 'utc+5'])(
    'rejects %j, changing nothing and telling no one',
    async (zone) => {
      const w = win();
      scopes.push(w.host);
      let checks = 0;
      const setZone = setZoneOf(
        installBridge(
          w.host,
          hooks(() => Promise.resolve((checks += 1))),
        ),
      );
      await expect(setZone(zone)).rejects.toThrow();
      expect(zoneOverride(w.host)).toBeUndefined();
      expect(w.posted).toEqual([]);
      expect(checks).toBe(0);
    },
  );
});
