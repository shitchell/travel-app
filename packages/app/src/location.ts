/**
 * The Location Service (chunk 45 S4; DESIGN §16.1-16.4; design:D212): the one browser
 * implementation of the `LocationProvider` seam, and the service that watches the device's
 * position only while `location.enabled` is on, the permission is granted and the page is visible,
 * runs core's `detect` on each fix and opens the check-in sheet when a prompt is due.
 *
 * This file is the only one in the app that touches `navigator.geolocation` (a unit test greps).
 */
import { detect, distanceM, initialDetectState } from '@trip/core';
import type { CheckinCandidate, DetectContext, DetectState, Fix } from '@trip/core';
import type { LocationPermission, LocationProvider, LocationReading } from './platform.js';

// ---------- the browser provider ----------

/** The part of `Geolocation` the provider uses (a fake one in test builds). */
export interface GeolocationLike {
  watchPosition(
    success: (p: PositionLike) => void,
    error?: ((e: { code: number }) => void) | null,
    opts?: PositionOptions,
  ): number;
  clearWatch(id: number): void;
  getCurrentPosition(
    success: (p: PositionLike) => void,
    error?: ((e: { code: number }) => void) | null,
    opts?: PositionOptions,
  ): void;
}

export interface PositionLike {
  coords: { latitude: number; longitude: number; accuracy: number };
}

interface PermissionStatusLike {
  state: string;
  addEventListener?(type: 'change', listener: () => void): void;
}

/** The part of `Permissions` the provider uses. */
export interface PermissionsLike {
  query(desc: { name: 'geolocation' }): Promise<PermissionStatusLike>;
}

export interface LocationParts {
  geolocation?: GeolocationLike | undefined;
  permissions?: PermissionsLike | undefined;
}

/** `GeolocationPositionError.PERMISSION_DENIED`. */
const PERMISSION_DENIED = 1;
const REQUEST_TIMEOUT_MS = 30_000;

function asPermission(state: string): LocationPermission {
  return state === 'granted' || state === 'denied' ? state : 'prompt';
}

function navigatorParts(): LocationParts {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as Partial<Navigator>;
  return {
    geolocation: nav.geolocation,
    permissions: nav.permissions,
  };
}

/** The browser's Geolocation API as a `LocationProvider`; `parts` default to `navigator`'s. */
export function browserLocation(parts: LocationParts = navigatorParts()): LocationProvider {
  const { geolocation: geo, permissions } = parts;
  const status = async (): Promise<PermissionStatusLike | undefined> => {
    if (permissions === undefined) return undefined;
    try {
      return await permissions.query({ name: 'geolocation' });
    } catch {
      return undefined;
    }
  };
  const permissionState = async (): Promise<LocationPermission> => {
    if (geo === undefined) return 'unsupported';
    // No Permissions API: unknown until asked, so "prompt".
    const s = await status();
    return s === undefined ? 'prompt' : asPermission(s.state);
  };
  return {
    watch(onFix, onError, opts) {
      if (geo === undefined) throw new Error('this browser has no geolocation');
      return geo.watchPosition(
        (p) => {
          onFix({ lat: p.coords.latitude, lon: p.coords.longitude, acc_m: p.coords.accuracy });
        },
        (e) => {
          onError(e);
        },
        { enableHighAccuracy: opts.highAccuracy },
      );
    },
    stop(handle) {
      geo?.clearWatch(handle);
    },
    permissionState,
    request() {
      if (geo === undefined) return Promise.resolve('unsupported');
      return new Promise<LocationPermission>((resolve) => {
        // Called at once, inside the tap's gesture: the browser may ask here.
        geo.getCurrentPosition(
          () => {
            resolve('granted');
          },
          (e) => {
            if (e.code === PERMISSION_DENIED) resolve('denied');
            else void permissionState().then(resolve);
          },
          { timeout: REQUEST_TIMEOUT_MS, maximumAge: Infinity },
        );
      });
    },
    onPermissionChange(listener) {
      void status().then((s) => s?.addEventListener?.('change', listener));
    },
  };
}

// ---------- the service ----------

/** One kept fix, for diagnostics: when, how accurate, and the nearest candidate. */
export interface KeptFix extends Fix {
  nearest?: { activity: string; dist_m: number };
}

/** What detection reads from the app's current data (`detect`'s context less the device's own). */
export type LocationContext = Omit<DetectContext, 'nowMs' | 'snoozes'>;

export interface LocationSnapshot {
  enabled: boolean;
  permissionState: LocationPermission;
  watching: boolean;
  watchCount: number;
  fixes: { atMs: number; acc_m: number; nearest?: { activity: string; dist_m: number } }[];
  sheet: null | { activity: string };
}

export interface LocationServiceOptions {
  provider: LocationProvider;
  /** The device's kv (IndexedDB): the snoozes live there. */
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  visibility: {
    visibilityState: DocumentVisibilityState;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
  };
  /** The current data's detection context; undefined with no data (nothing is detected). */
  context: () => LocationContext | undefined;
  /** A prompt is due: open the check-in sheet. */
  onPrompt: (candidate: CheckinCandidate, fix: Fix) => void;
  /** Anything shown changed (permission, watching, fixes, sheet). */
  onChange: () => void;
  /** A fix was kept (chunk 48: the reminder layer checks on each fix). */
  onFix?: (fix: Fix) => void;
}

/** The snoozes' kv key: activity → the instant (ms) "Not now" lasts until. */
export const SNOOZE_KV = 'checkinSnoozes';
const KEPT_FIXES = 20;
const HOUR_MS = 3_600_000;

export class LocationService {
  private readonly o: LocationServiceOptions;
  private enabled = false;
  private highAccuracy = true;
  /** The permission as last read; undefined until the first read. */
  private permission: LocationPermission | undefined;
  private handle: number | undefined;
  private watchCount = 0;
  private fixes: KeptFix[] = [];
  private detectState: DetectState = initialDetectState();
  private snoozes: Record<string, number> = {};
  private sheet: { candidate: CheckinCandidate; fix: Fix } | null = null;

  constructor(o: LocationServiceOptions) {
    this.o = o;
    void o.kv.get(SNOOZE_KV).then(
      (raw) => {
        if (typeof raw !== 'object' || raw === null) return;
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (typeof v === 'number' && !Object.hasOwn(this.snoozes, k)) this.snoozes[k] = v;
        }
      },
      () => undefined,
    );
    o.visibility.addEventListener('visibilitychange', () => {
      if (o.visibility.visibilityState === 'visible') void this.readPermission();
      else this.reconcile();
    });
    o.provider.onPermissionChange(() => {
      void this.readPermission();
    });
    void this.readPermission();
  }

  /** The resolved settings this device runs with (each draw); turning on reads the permission. */
  setSettings(s: { enabled: boolean; highAccuracy: boolean }): void {
    const turnedOn = s.enabled && !this.enabled;
    const accuracyChanged = s.highAccuracy !== this.highAccuracy;
    this.enabled = s.enabled;
    this.highAccuracy = s.highAccuracy;
    if (accuracyChanged) this.stopWatch();
    if (turnedOn) void this.readPermission();
    else this.reconcile();
  }

  /**
   * From a user tap (the Settings toggle turning on): one position read, which makes the browser
   * ask where it hasn't. Its provider call happens before any await.
   */
  request(): Promise<LocationPermission> {
    return this.o.provider.request().then((p) => {
      this.setPermission(p);
      return p;
    });
  }

  /** "Check again" (permission denied): reads the permission again. */
  checkAgain(): Promise<void> {
    return this.readPermission();
  }

  /** The permission as last read (undefined before the first read finished). */
  permissionNow(): LocationPermission | undefined {
    return this.permission;
  }

  /** "Not now": no prompt for the candidate's activity for `checkin.snooze_h` hours; closes. */
  snooze(candidate: CheckinCandidate): Promise<void> {
    const s = this.o.context()?.settingsFor(candidate) ?? {};
    const h = s['checkin.snooze_h'];
    const hours = typeof h === 'number' && Number.isFinite(h) ? h : 4;
    this.snoozes[candidate.activity] = Date.now() + hours * HOUR_MS;
    this.closeSheet();
    return this.o.kv.set(SNOOZE_KV, { ...this.snoozes });
  }

  /** The sheet closed (checked in, "Don't ask", or snoozed): detection runs again. */
  closeSheet(): void {
    if (this.sheet === null) return;
    this.sheet = null;
    this.o.onChange();
  }

  /** The kept fixes, newest last. */
  keptFixes(): readonly KeptFix[] {
    return this.fixes;
  }

  watching(): boolean {
    return this.handle !== undefined;
  }

  enabledNow(): boolean {
    return this.enabled;
  }

  /** The bridge's snapshot; the permission is read live, starting nothing. */
  async current(): Promise<LocationSnapshot> {
    const permissionState = await this.o.provider.permissionState();
    return {
      enabled: this.enabled,
      permissionState,
      watching: this.watching(),
      watchCount: this.watchCount,
      fixes: this.fixes.map((f) => ({
        atMs: f.atMs,
        acc_m: f.acc_m,
        ...(f.nearest === undefined ? {} : { nearest: { ...f.nearest } }),
      })),
      sheet: this.sheet === null ? null : { activity: this.sheet.candidate.activity },
    };
  }

  private async readPermission(): Promise<void> {
    let p: LocationPermission;
    try {
      p = await this.o.provider.permissionState();
    } catch {
      p = 'unsupported';
    }
    this.setPermission(p);
  }

  private setPermission(p: LocationPermission): void {
    const changed = p !== this.permission;
    this.permission = p;
    this.reconcile();
    if (changed) this.o.onChange();
  }

  /** Starts or stops the watch to match the setting, the permission and the page's visibility. */
  private reconcile(): void {
    const want =
      this.enabled &&
      this.permission === 'granted' &&
      this.o.visibility.visibilityState === 'visible';
    if (want && this.handle === undefined) {
      this.watchCount += 1;
      this.handle = this.o.provider.watch(
        (r) => {
          this.onReading(r);
        },
        () => {
          // A denial while watching: read the permission again (it stops the watch).
          void this.readPermission();
        },
        { highAccuracy: this.highAccuracy },
      );
      this.o.onChange();
    } else if (!want && this.handle !== undefined) {
      this.stopWatch();
      this.o.onChange();
    }
  }

  private stopWatch(): void {
    if (this.handle === undefined) return;
    this.o.provider.stop(this.handle);
    this.handle = undefined;
    // A dwell is consecutive fixes: a gap with no readings ends the run (review COR-1).
    this.detectState = initialDetectState();
  }

  private onReading(r: LocationReading): void {
    if (this.handle === undefined) return;
    // The app's clock, which the bridge clock drives in test builds.
    const atMs = Date.now();
    const fix: Fix = { lat: r.lat, lon: r.lon, acc_m: r.acc_m, atMs };
    const ctx = this.o.context();
    const kept: KeptFix = { ...fix };
    if (ctx !== undefined) {
      let best: { activity: string; dist_m: number } | undefined;
      for (const c of ctx.candidates) {
        const d = distanceM(fix, c.geo);
        if (best === undefined || d < best.dist_m) best = { activity: c.activity, dist_m: d };
      }
      if (best !== undefined) kept.nearest = best;
    }
    this.fixes = [...this.fixes, kept].slice(-KEPT_FIXES);
    if (ctx !== undefined && this.sheet === null) {
      const out = detect(this.detectState, fix, { ...ctx, nowMs: atMs, snoozes: this.snoozes });
      this.detectState = out.state;
      if (out.prompt !== undefined) {
        this.sheet = { candidate: out.prompt, fix };
        this.o.onPrompt(out.prompt, fix);
      }
    }
    this.o.onChange();
    this.o.onFix?.(fix);
  }
}
