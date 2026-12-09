/**
 * `trip demo`: the synthetic demo dataset (plan v0.1 C0; design:D196; `travel-app:R16`). Before
 * C1's schemas exist, the dataset is this JSON. It is a pure function of the seed and the instant
 * it is computed for (residue R4-02): its trips' dates are relative to that instant, so a fixed
 * `--at` and `--seed` give byte-identical output.
 */

export interface DemoUser {
  id: string;
  name: string;
  email: string;
}

export interface DemoLeg {
  id: string;
  name: string;
  zone: string;
  start: string;
  end: string;
}

export interface DemoTrip {
  id: string;
  name: string;
  start: string;
  end: string;
  legs: DemoLeg[];
}

export interface DemoDataset {
  dataset: 'demo';
  seed: number;
  at: string;
  mount: '~demo';
  users: DemoUser[];
  trips: DemoTrip[];
}

const DAY_MS = 86_400_000;

/** Stops a seed picks from: a place name and its zone. Synthetic names, real zone ids. */
const STOPS: readonly { name: string; zone: string }[] = [
  { name: 'Harbor', zone: 'America/New_York' },
  { name: 'Summit', zone: 'America/Los_Angeles' },
  { name: 'Island', zone: 'Asia/Tokyo' },
  { name: 'Coast', zone: 'America/Los_Angeles' },
  { name: 'Lakes', zone: 'America/New_York' },
  { name: 'Garden', zone: 'Asia/Tokyo' },
];

const TRIP_NAMES = ['weekend', 'getaway', 'visit', 'break'] as const;

/** A small seeded generator (mulberry32): the same seed always gives the same sequence. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T {
  const item = items[Math.floor(next() * items.length)];
  if (item === undefined) throw new Error('pick from an empty list');
  return item;
}

/** An integer in [min, max]. */
function between(next: () => number, min: number, max: number): number {
  return min + Math.floor(next() * (max - min + 1));
}

/** The YYYY-MM-DD date `days` after the UTC date `day0` (ms at UTC midnight). */
function dateAt(day0: number, days: number): string {
  return new Date(day0 + days * DAY_MS).toISOString().slice(0, 10);
}

/** The demo dataset for `seed` as of the instant `atMs`. */
export function demoDataset(seed: number, atMs: number): DemoDataset {
  const next = generator(seed);
  const at = new Date(atMs);
  const day0 = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());

  // The upcoming trip: starts strictly after the --at date, in one zone.
  const upStop = pick(next, STOPS);
  const upStart = between(next, 7, 30);
  const upEnd = upStart + between(next, 2, 6);
  const upcoming: DemoTrip = {
    id: 'trip-upcoming',
    name: `${upStop.name} ${pick(next, TRIP_NAMES)}`,
    start: dateAt(day0, upStart),
    end: dateAt(day0, upEnd),
    legs: [
      {
        id: 'leg-upcoming-1',
        name: upStop.name,
        zone: upStop.zone,
        start: dateAt(day0, upStart),
        end: dateAt(day0, upEnd),
      },
    ],
  };

  // The multi-zone trip: already past, its legs in at least two zones.
  const first = pick(next, STOPS);
  const second = pick(
    next,
    STOPS.filter((s) => s.zone !== first.zone),
  );
  const third = pick(next, STOPS);
  const multiStart = -between(next, 40, 90);
  const legs: DemoLeg[] = [];
  let day = multiStart;
  [first, second, third].forEach((stop, i) => {
    const length = between(next, 2, 5);
    legs.push({
      id: `leg-multi-zone-${String(i + 1)}`,
      name: stop.name,
      zone: stop.zone,
      start: dateAt(day0, day),
      end: dateAt(day0, day + length),
    });
    day += length;
  });
  const multi: DemoTrip = {
    id: 'trip-multi-zone',
    name: `${first.name} to ${third.name} tour`,
    start: dateAt(day0, multiStart),
    end: dateAt(day0, day),
    legs,
  };

  return {
    dataset: 'demo',
    seed,
    at: at.toISOString(),
    mount: '~demo',
    users: [
      { id: 'user-1', name: 'Demo Traveller One', email: 'traveller-1@example.org' },
      { id: 'user-2', name: 'Demo Traveller Two', email: 'traveller-2@example.org' },
    ],
    trips: [upcoming, multi],
  };
}

/** The `$schema` a data file of collection `name` declares (DESIGN §2.5; schema/<name>.json). */
function schemaId(name: string): string {
  return `urn:trip:schema:${name}`;
}

/** A stop's location ID: a lowercase dot path under `example` (DESIGN §2.2). */
function locationId(stopName: string): string {
  return `example.${stopName.toLowerCase()}`;
}

/**
 * The demo as DESIGN-shaped data files, path to JSON, each declaring its `$schema` (residue
 * R3-04): one `~demo/trips/<id>.json` per trip (IDs `YYYY-MM-slug`, legs `{location, from, to}`),
 * `catalog/locations.json` carrying each stop's zone as `tz`, and `catalog/users.json` (IDs
 * `~name`), plus a `travel.json` at schema 1 (residue C3-03). It projects `demoDataset(seed, atMs)`, so the same seed and instant give the same
 * files, and leaves `trip demo --json` in C0's shape.
 */
export function demoFiles(seed: number, atMs: number): Record<string, unknown> {
  const doc = demoDataset(seed, atMs);
  const files: Record<string, unknown> = {};

  // The data manifest at the app's schema version, adding no collections (residue C3-03).
  files['travel.json'] = { $schema: schemaId('manifest'), schema: 1, collections: {} };

  const locations = new Map<string, { name: string; tz: string }>();
  for (const trip of doc.trips) {
    for (const leg of trip.legs)
      locations.set(locationId(leg.name), { name: leg.name, tz: leg.zone });
  }
  files['catalog/locations.json'] = {
    $schema: schemaId('locations'),
    ...Object.fromEntries([...locations.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
  };

  files['catalog/users.json'] = {
    $schema: schemaId('users'),
    ...Object.fromEntries(doc.users.map((u) => [`~${u.id}`, { name: u.name, email: u.email }])),
  };

  for (const trip of doc.trips) {
    const id = `${trip.start.slice(0, 7)}-${trip.id.replace(/^trip-/, '')}`;
    files[`~demo/trips/${id}.json`] = {
      $schema: schemaId('trips'),
      [id]: {
        name: trip.name,
        start: trip.start,
        end: trip.end,
        legs: trip.legs.map((l) => ({ location: locationId(l.name), from: l.start, to: l.end })),
      },
    };
  }
  return files;
}

/** The dataset as human text (`trip demo` without `--json`). */
export function demoText(doc: DemoDataset): string {
  const lines = [`Demo dataset ${doc.mount} (seed ${String(doc.seed)}, as of ${doc.at})`];
  for (const t of doc.trips) {
    lines.push(`  ${t.name}: ${t.start} to ${t.end}`);
    for (const l of t.legs) lines.push(`    ${l.name} (${l.zone}): ${l.start} to ${l.end}`);
  }
  lines.push(`  ${String(doc.users.length)} users`);
  return `${lines.join('\n')}\n`;
}
