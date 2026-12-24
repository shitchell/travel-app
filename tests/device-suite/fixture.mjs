/**
 * The device suite's server and data (residue C11-03, C11-10): `serveApp` on a fixed port with
 * the test build, the journeys' synthetic fixture seeded on the mock's `main`, and a first bundle
 * built and seeded on `bundle`, as `tests/e2e/support/app.ts` and `fold-build.ts` do (mirrored
 * here in plain JS, which Node runs as is, through the packages' built `dist`).
 *
 * The data served is a temp copy of the journeys' fixture (`tests/e2e/fixtures/data`, never
 * modified) plus a trip active on the run's date, for the `location-checkin` item (plan v0.2 C25b;
 * spec S7): `deviceData()`. The `sealed-doze` item (chunk 49, plan-v0.2 C28 device part) adds a
 * timed Task to that trip on the served mock while the suite runs (`addSealedTask`), its due set
 * from the real clock then, and rebuilds the bundle.
 *
 * The build served is `TRIP_DEVICE_BUILD` when set (`scripts/test-device`'s push build, C22c-09),
 * else the shared `packages/app/dist-test/`.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '@trip/cli';
import { serveApp } from '@trip/trip-drive';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TEST_BUILD =
  process.env['TRIP_DEVICE_BUILD'] || join(ROOT, 'packages', 'app', 'dist-test');
export const FIXTURE_DIR = join(ROOT, 'tests', 'e2e', 'fixtures', 'data');

export const OWNER = 'demo-owner';
export const REPO = 'demo-data';
export const USER = '~demo';
export const TOKEN = 'synthetic-token-c11';
export const TRIP = '2026-11-harbor-visit';
export const TRIP_NAME = 'Harbor visit';

/**
 * The trip active on the run's date (its local date −1 … +2), on the fixture's harbor leg: its id
 * is `<YYYY-MM of its start>-device-now` (a trip id's required form), `nowTripId()`.
 */
export const NOW_TRIP_SLUG = 'device-now';
export const NOW_TRIP_NAME = 'Device check-in';
/** An Optional Activity of the `device-now` trip at a fixed synthetic point, radius 150 m. */
export const PLACE = 'example.harbor.device-pier';
export const PLACE_NAME = 'Device pier';
export const PLACE_GEO = Object.freeze({ lat: 10.0, lon: -40.0, radius_m: 150 });

const LOCATION_DEFAULTS = join(ROOT, 'defaults', 'settings', 'location.json');
const CALENDAR_DEFAULTS = join(ROOT, 'defaults', 'settings', 'calendar.json');

/** The sealed-doze item's Task on the `device-now` trip: a one-off with a UTC `due`, no place. */
export const SEALED_TASK_ID = 'device-sealed';
export const SEALED_TASK_TEXT = 'Device sealed reminder';

/**
 * `calendar.task_alarm_minutes`'s default from `defaults/settings/calendar.json`: how long before
 * its due a timed Task reminds (the device data sets no value of its own). Throws when it has none.
 */
export function taskAlarmMinutes() {
  const v = JSON.parse(readFileSync(CALENDAR_DEFAULTS, 'utf8'))['calendar.task_alarm_minutes']
    ?.default;
  if (typeof v !== 'number') {
    throw new Error(`calendar.task_alarm_minutes has no default in ${CALENDAR_DEFAULTS}`);
  }
  return v;
}

/** A setting's schema minimum from `defaults/settings/location.json`; throws when it has none. */
function settingMin(key) {
  const min = JSON.parse(readFileSync(LOCATION_DEFAULTS, 'utf8'))[key]?.min;
  if (typeof min !== 'number') throw new Error(`${key} has no min in ${LOCATION_DEFAULTS}`);
  return min;
}

/** The check-in settings the device data sets at user level: detection as quick as allowed. */
export function quickCheckinSettings() {
  return {
    'checkin.dwell_min': settingMin('checkin.dwell_min'),
    'checkin.min_fixes': settingMin('checkin.min_fixes'),
  };
}

const ymd = (d) =>
  `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The run's local date shifted by `days`, as `YYYY-MM-DD`. */
function localDate(now, days) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return ymd(d);
}

const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

let dataDir;
let tripId;

/** `NOW_TRIP`'s id in the data `deviceData()` made (made now if not yet). */
export function nowTripId() {
  deviceData();
  return tripId;
}
/**
 * The device suite's data: a temp copy of `FIXTURE_DIR` with the trip `nowTripId()` (dates: `now`'s local
 * date −1 … +2, one `example.harbor` leg, `PLACE` on its optional list), `PLACE` in the catalog's
 * activities at `PLACE_GEO`, and `~demo/settings/user.json` holding `quickCheckinSettings()`.
 * Made once per process (the dates are the first call's) and removed on its exit.
 */
export function deviceData(now = new Date()) {
  if (dataDir !== undefined) return dataDir;
  const scratch = mkdtempSync(join(tmpdir(), 'trip-device-data-'));
  process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
  const dir = join(scratch, 'data');
  cpSync(FIXTURE_DIR, dir, { recursive: true });
  const activities = join(dir, 'catalog', 'activities.json');
  const acts = JSON.parse(readFileSync(activities, 'utf8'));
  acts[PLACE] = { name: PLACE_NAME, where: ['example.harbor'], geo: { ...PLACE_GEO } };
  writeJson(activities, acts);
  const start = localDate(now, -1);
  const end = localDate(now, 2);
  const id = `${start.slice(0, 7)}-${NOW_TRIP_SLUG}`;
  writeJson(join(dir, USER, 'trips', `${id}.json`), {
    $schema: 'urn:trip:schema:trips',
    [id]: {
      name: NOW_TRIP_NAME,
      start,
      end,
      legs: [{ location: 'example.harbor', from: start, to: end }],
      optional_activities: [PLACE],
    },
  });
  const settings = join(dir, USER, 'settings', 'user.json');
  let user = { $schema: 'urn:trip:schema:settings', v: 1 };
  try {
    user = JSON.parse(readFileSync(settings, 'utf8'));
  } catch {
    // none in the fixture: a new file
  }
  writeJson(settings, { ...user, ...quickCheckinSettings() });
  dataDir = dir;
  tripId = id;
  return dir;
}

function readDataDir(dir) {
  const out = {};
  for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const abs = join(dir, rel);
    if (!statSync(abs).isFile()) continue;
    out[rel.split(sep).join('/')] = readFileSync(abs, 'utf8');
  }
  return out;
}

async function trip(argv) {
  const res = await run(argv);
  if (res.code !== 0) {
    throw new Error(
      `trip ${argv.join(' ')} exited ${String(res.code)}:\n${res.stdout}${res.stderr}`,
    );
  }
  return JSON.parse(res.stdout);
}

/** Folds the named files on `main` and seeds the built bundle on `bundle`, as CI would. */
async function foldAndBuild(mock, paths) {
  const at = new Date().toISOString();
  const scratch = mkdtempSync(join(tmpdir(), 'trip-device-fold-'));
  try {
    const data = join(scratch, 'data');
    mkdirSync(data);
    for (const path of new Set(paths)) {
      const file = mock.file('main', path);
      if (file === undefined) continue;
      const abs = join(data, ...path.split('/'));
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, file.text);
    }
    const applyOps = await trip(['apply-ops', '--json', '--write', '--at', at, data]);
    const changed = Object.values(applyOps.users)
      .flatMap((u) => u.changed)
      .sort();
    for (const path of changed) {
      await mock.seed('main', path, readFileSync(join(data, ...path.split('/')), 'utf8'));
    }
    const out = join(scratch, 'bundle.json');
    const build = await trip(['build', '--json', '--out', out, '--at', at, data]);
    await mock.seed('bundle', 'bundle.json', readFileSync(out, 'utf8'));
    return { changed, build };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Starts the server on `port` and seeds the fixture and a first bundle. */
export async function startServer(port) {
  const served = await serveApp({ dir: TEST_BUILD, port, owner: OWNER, repo: REPO });
  const files = readDataDir(deviceData());
  const paths = Object.keys(files).sort();
  for (const path of paths) await served.mock.seed('main', path, files[path] ?? '');
  const first = await foldAndBuild(served.mock, paths);
  return { served, firstBundle: first.build };
}

/**
 * Adds the `SEALED_TASK_ID` Task, due at `dueMs` (a whole UTC minute), to the `device-now` trip on
 * `served`'s mock, then folds and rebuilds the bundle from every data path (the device data's and
 * any PUT to `main` since the server started), as `startServer` does. Resolves `{tripId,
 * reminderId, dueIso, build}`: `reminderId` is core `dueReminders`' id for it
 * (`<trip>.<task>.<due as a UTC wall minute>`, a Task with no `where` keys its instant in UTC).
 */
export async function addSealedTask(served, dueMs) {
  if (dueMs % 60_000 !== 0) throw new Error(`the due must be a whole minute: ${String(dueMs)}`);
  const dataPaths = Object.keys(readDataDir(deviceData()));
  const id = nowTripId();
  const path = `${USER}/trips/${id}.json`;
  const current = served.mock.file('main', path)?.text;
  if (current === undefined) throw new Error(`${path} is not on the mock's main`);
  const doc = JSON.parse(current);
  const trip = doc[id];
  if (trip === undefined) throw new Error(`${path} has no ${id}`);
  const dueIso = new Date(dueMs).toISOString().slice(0, 16) + 'Z';
  const others = (Array.isArray(trip.tasks) ? trip.tasks : []).filter(
    (t) => t?.id !== SEALED_TASK_ID,
  );
  trip.tasks = [...others, { id: SEALED_TASK_ID, text: SEALED_TASK_TEXT, due: dueIso }];
  await served.mock.seed('main', path, `${JSON.stringify(doc, null, 2)}\n`);
  const puts = served
    .puts()
    .filter((p) => p.branch === 'main')
    .map((p) => p.path);
  const { build } = await foldAndBuild(served.mock, [...dataPaths, ...puts, path]);
  return {
    tripId: id,
    reminderId: `${id}.${SEALED_TASK_ID}.${dueIso.slice(0, 16)}`,
    dueIso,
    build,
  };
}

/** The tick intent the journeys use: `state/ticks` `done` set on one task of the fixture trip. */
export function tickIntent(task, value = true) {
  return {
    target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: task } } },
    field: 'done',
    op: 'set',
    value,
  };
}
