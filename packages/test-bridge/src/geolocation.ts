/**
 * The fake geolocation test builds install (chunk 45 S7): the app's location provider reads it in
 * place of `navigator.geolocation` and `navigator.permissions`, and the bridge's
 * `world.setLocation` / `world.setLocationPermission` drive it. It sends no permission `change`
 * event, so the app's "Check again" path is what reads a changed permission.
 */

export type FakePermission = 'granted' | 'prompt' | 'denied';

export interface FakeReading {
  lat: number;
  lon: number;
  acc_m: number;
}

interface Position {
  coords: { latitude: number; longitude: number; accuracy: number };
  timestamp: number;
}

type Success = (p: Position) => void;
type Failure = ((e: { code: number; message: string }) => void) | null | undefined;

/** `GeolocationPositionError.PERMISSION_DENIED`. */
const PERMISSION_DENIED = 1;

export interface FakeGeolocation {
  geolocation: {
    watchPosition(success: Success, error?: Failure): number;
    clearWatch(id: number): void;
    getCurrentPosition(success: Success, error?: Failure): void;
  };
  permissions: {
    query(desc: { name: string }): Promise<{
      state: FakePermission;
      addEventListener(type: 'change', listener: () => void): void;
    }>;
  };
  /** Delivers one reading to every active watch (none while the permission isn't granted). */
  setLocation(reading: FakeReading): void;
  /** Sets the permission; under `prompt`, a `getCurrentPosition` acts as a person accepting. */
  setPermission(state: FakePermission): void;
}

function isPermission(v: unknown): v is FakePermission {
  return v === 'granted' || v === 'prompt' || v === 'denied';
}

function checkReading(r: unknown): FakeReading {
  const o = (typeof r === 'object' && r !== null ? r : {}) as Record<string, unknown>;
  const { lat, lon, acc_m } = o;
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof acc_m !== 'number') {
    throw new Error('setLocation needs {lat, lon, acc_m} numbers');
  }
  return { lat, lon, acc_m };
}

/** A fake geolocation; `now` is the page clock (the bridge's frozen one). */
export function fakeGeolocation(now: () => number = () => Date.now()): FakeGeolocation {
  let permission: FakePermission = 'prompt';
  let last: FakeReading = { lat: 0, lon: 0, acc_m: 0 };
  let nextId = 1;
  const watches = new Map<number, { success: Success; error: Failure }>();
  const position = (r: FakeReading): Position => ({
    coords: { latitude: r.lat, longitude: r.lon, accuracy: r.acc_m },
    timestamp: now(),
  });
  const denied = (error: Failure): void => {
    error?.({ code: PERMISSION_DENIED, message: 'User denied Geolocation' });
  };
  return {
    geolocation: {
      watchPosition(success, error) {
        const id = nextId++;
        watches.set(id, { success, error });
        if (permission === 'denied') denied(error);
        return id;
      },
      clearWatch(id) {
        watches.delete(id);
      },
      getCurrentPosition(success, error) {
        if (permission === 'prompt') permission = 'granted';
        const p = permission;
        const reading = last;
        queueMicrotask(() => {
          if (p === 'granted') success(position(reading));
          else denied(error);
        });
      },
    },
    permissions: {
      query(desc) {
        if (desc.name !== 'geolocation') return Promise.reject(new TypeError('not geolocation'));
        return Promise.resolve({
          state: permission,
          addEventListener() {
            // No change events: the app reads a changed permission on "Check again".
          },
        });
      },
    },
    setLocation(reading) {
      last = checkReading(reading);
      if (permission !== 'granted') return;
      for (const w of [...watches.values()]) w.success(position(last));
    },
    setPermission(state) {
      if (!isPermission(state)) throw new Error(`not a permission state: ${String(state)}`);
      permission = state;
    },
  };
}
