/**
 * The emulator's location, played as `adb emu geo fix` (plan v0.2 C25b; spec S7): pure helpers
 * the `location-checkin` item uses, tested in `tests/device/device-suite-items.bats`.
 */

const EARTH_M = 6_371_000;
const M_PER_DEG_LAT = (Math.PI * EARTH_M) / 180;

/** `adb emu geo fix`'s argv for a point: longitude first, then latitude (the console's order). */
export function geoFixArgs({ lat, lon }) {
  return ['emu', 'geo', 'fix', String(lon), String(lat)];
}

/**
 * The fixes of a walk due south into `target`, from `fromM` metres north of it to the target
 * itself, `steps` points evenly spaced (at least 2), each nearer than the one before.
 */
export function geoRoute(target, { fromM = 1_000, steps = 8 } = {}) {
  const n = Math.max(2, Math.floor(steps));
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = fromM * (1 - i / (n - 1));
    out.push({ lat: round(target.lat + d / M_PER_DEG_LAT), lon: target.lon });
  }
  return out;
}

/** `offsetM` metres north of `point` (a fix that moves a little but stays at the place). */
export function northOf(point, offsetM) {
  return { lat: round(point.lat + offsetM / M_PER_DEG_LAT), lon: point.lon };
}

const round = (x) => Math.round(x * 1e7) / 1e7;
