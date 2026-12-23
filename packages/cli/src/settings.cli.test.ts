/**
 * Face A: `trip settings` (plan v0.1 C13 "Also C13's", deviation D-12; DESIGN §15.5; design:D155,
 * design:D156; spec-gate digest `.ai/c13-spec.md` S6, GAP-S1, GAP-S3, GAP-S6).
 *
 *   trip settings list  [--json] [--user ~name] [--trip <id>] <data dir>
 *   trip settings get   [--json] [--user ~name] [--trip <id>] <key> <data dir>
 *   trip settings set   [--json] [--user ~name] [--at <iso>] [--config-dir <dir>]
 *                       [--level user|catalog|trip|device] <key> <json value> <data dir>
 *   trip settings reset [--json] [--user ~name] [--at <iso>] [--config-dir <dir>]
 *                       [--level user|catalog|trip|device] <key> <data dir>
 *   trip settings diff  [--json] [--user ~name] [--trip <id>] <data dir>
 *
 * Reading: the layer stack over the built-in fragments (core-plugins `register`),
 * `catalog/settings/*.json`, `~<user>/settings/*.json` and, with `--trip`, the trip record's
 * `settings` block; `get` prints `{key, value, layer}`, `list` `{settings: [{key, value, layer}],
 * warnings}`, `diff` `{changes: [{key, value, layer, default}]}` (the keys whose winner is not
 * built-in). Writing: `set`/`reset` at the user level (the default) append one `set`/`unset` op
 * to the user's op file as `trip set` does (GAP-S1 shape); catalog and trip are authored files and
 * are refused with a pointer to the file (GAP-S3); `device` is refused (§15.5: "reaches every
 * level except `device`"). A refusal is exit 1 `{ok: false, denial: {code, message}}`; a value the
 * setting can't take is exit 1 `{ok: false, problems: [{code, key, message}]}` (core's
 * `validateSettingsChange`); a value that is not JSON is a usage error, exit 2. Nothing is written
 * on any refusal.
 *
 * The values are the built-in `defaults/settings/ui.json` (`ui.tab_cap`: number, default 4, every
 * level) and `theme-tokens.json` (`theme.color.surface`: levels built-in, catalog, device).
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as cli from './index.js';
import { demoFiles } from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const AT = '2026-11-01T00:00:00Z';
const DEV = '01JC000000000000000000CC01';
const OP_FILE = `~demo/ops/${DEV}/2026-11.jsonl`;
const KEY = 'ui.tab_cap';
const TOKEN = 'theme.color.surface';

const DEMO = demoFiles(1, Date.parse(AT)) as Record<string, Record<string, unknown>>;
const UP_PATH = Object.keys(DEMO).find(
  (p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'),
);
if (UP_PATH === undefined) throw new Error('the demo has no upcoming trip');
const UP = UP_PATH.slice('~demo/trips/'.length, -'.json'.length);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c13-'));
  dirs.push(dir);
  return dir;
}

/** The demo's data dir plus `extra` (path → JSON value). */
function dataDir(extra: Record<string, unknown> = {}): string {
  const dir = tempDir();
  for (const [path, value] of Object.entries({ ...DEMO, ...extra })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${JSON.stringify(value, null, 2)}\n`);
  }
  return dir;
}

function configDir(): string {
  const dir = tempDir();
  const body = `${JSON.stringify({ device: DEV, lastId: null, lastHlc: null })}\n`;
  writeFileSync(join(dir, 'device.json'), body);
  return dir;
}

/** Every file under `dir`, its bytes as base64. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) visit(full);
      else out[relative(dir, full).split(sep).join('/')] = readFileSync(full).toString('base64');
    }
  };
  visit(dir);
  return out;
}

interface Out {
  ok?: boolean;
  key?: unknown;
  value?: unknown;
  layer?: unknown;
  settings?: { key: string; value: unknown; layer: string }[];
  changes?: { key: string; value: unknown; layer: string; default: unknown }[];
  warnings?: { code?: unknown; key?: unknown }[];
  op?: Record<string, unknown>;
  file?: string;
  denial?: { code?: unknown; message?: unknown };
  problems?: { code?: unknown; key?: unknown; message?: unknown }[];
  error?: { code?: unknown; message?: unknown };
}

async function settings(...args: string[]): Promise<{ code: number; out: Out }> {
  const res = await run(['settings', '--json', ...args]);
  try {
    return { code: res.code, out: JSON.parse(res.stdout) as Out };
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
}

const get = (dir: string, key: string, ...flags: string[]): Promise<{ code: number; out: Out }> =>
  settings('get', ...flags, key, dir);

const write = (
  verb: 'set' | 'reset',
  dir: string,
  cfg: string,
  rest: string[],
): Promise<{ code: number; out: Out }> => settings(verb, '--at', AT, '--config-dir', cfg, ...rest);

async function applyWrite(dir: string): Promise<void> {
  const res = await run(['apply-ops', '--json', '--write', '--at', AT, dir]);
  expect(res.code, res.stdout).toBe(0);
}

/** `get` succeeded with `value` from `layer`. */
function expectResolved(res: { code: number; out: Out }, value: unknown, layer: string): void {
  expect(res.code, JSON.stringify(res.out)).toBe(0);
  expect(res.out).toMatchObject({ value, layer });
}

// ---------- acceptance: a user-layer change wins over the built-in default ----------

describe('trip settings: a user-layer change wins over the built-in default (C13 acceptance)', () => {
  it('a fresh data dir resolves ui.tab_cap to its built-in default, layer built-in', async () => {
    const res = await get(dataDir(), KEY);
    expectResolved(res, 4, 'built-in');
    expect(res.out.key).toBe(KEY);
  });

  it('set at the user level writes one op; after the fold, get names the user layer as the winner', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const set = await write('set', dir, cfg, [KEY, '6', dir]);
    expect(set.code, JSON.stringify(set.out)).toBe(0);
    expect(set.out.ok).toBe(true);
    await applyWrite(dir);
    expectResolved(await get(dir, KEY), 6, 'user');
  });

  it('list --json names the winning layer of every setting after a user change', async () => {
    const dir = dataDir();
    await write('set', dir, configDir(), [KEY, '6', dir]);
    await applyWrite(dir);
    const res = await settings('list', dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    const byKey = new Map((res.out.settings ?? []).map((s) => [s.key, s]));
    expect(byKey.get(KEY)).toMatchObject({ value: 6, layer: 'user' });
    expect(byKey.get(TOKEN)).toMatchObject({
      value: { light: '#fff', dark: '#121212' },
      layer: 'built-in',
    });
  });
});

// ---------- set: the op it writes (GAP-S1) ----------

describe('trip settings set: writes an op like trip set (GAP-S1)', () => {
  it('defaults to the user level and appends a settings op to the user op file', async () => {
    const dir = dataDir();
    const res = await write('set', dir, configDir(), [KEY, '6', dir]);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.file).toBe(OP_FILE);
    expect(res.out.op).toMatchObject({
      v: 1,
      dev: DEV,
      actor: '~demo',
      target: { collection: 'settings', key: { file: 'user' } },
      field: KEY,
      op: 'set',
      value: 6,
    });
    const lines = readFileSync(join(dir, OP_FILE), 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual(res.out.op);
  });

  it('--level user is the same as the default', async () => {
    const dir = dataDir();
    const res = await write('set', dir, configDir(), ['--level', 'user', KEY, '6', dir]);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.op).toMatchObject({ field: KEY, op: 'set', value: 6 });
  });

  it('the fold writes ~<user>/settings/user.json with $schema, v and the setting', async () => {
    const dir = dataDir();
    await write('set', dir, configDir(), [KEY, '6', dir]);
    await applyWrite(dir);
    const doc = JSON.parse(readFileSync(join(dir, '~demo/settings/user.json'), 'utf8')) as unknown;
    expect(doc).toEqual({ $schema: 'urn:trip:schema:settings', v: 1, [KEY]: 6 });
  });
});

// ---------- set: invalid values are refused and change nothing ----------

describe('trip settings set: an invalid value is refused with a message, the setting unchanged', () => {
  it('a value that is not JSON: usage error (exit 2) naming JSON; nothing written; get still built-in', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), [KEY, '{oops', dir]);
    expect(res.code).toBe(2);
    expect(res.out.error?.code).toBe('bad-option');
    expect(String(res.out.error?.message)).toMatch(/JSON/);
    expect(snapshot(dir)).toEqual(before);
    expectResolved(await get(dir, KEY), 4, 'built-in');
  });

  it('a value of the wrong type: exit 1, problem wrong-type naming the key; nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), [KEY, '"many"', dir]);
    expect(res.code).toBe(1);
    expect(res.out.ok).toBe(false);
    expect(res.out.problems).toHaveLength(1);
    expect(res.out.problems?.[0]).toMatchObject({ code: 'wrong-type', key: KEY });
    expect(typeof res.out.problems?.[0]?.message).toBe('string');
    expect(snapshot(dir)).toEqual(before);
    expectResolved(await get(dir, KEY), 4, 'built-in');
  });

  it('an unregistered key: exit 1, problem unknown-key; nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), ['ui.no_such_setting', '1', dir]);
    expect(res.code).toBe(1);
    expect(res.out.problems?.[0]).toMatchObject({ code: 'unknown-key', key: 'ui.no_such_setting' });
    expect(snapshot(dir)).toEqual(before);
  });

  it('a key whose levels exclude user (a theme token): exit 1, problem level-not-allowed; nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), [
      TOKEN,
      '{"light":"#000","dark":"#000"}',
      dir,
    ]);
    expect(res.code).toBe(1);
    expect(res.out.problems?.[0]).toMatchObject({ code: 'level-not-allowed', key: TOKEN });
    expect(snapshot(dir)).toEqual(before);
    expectResolved(await get(dir, TOKEN), { light: '#fff', dark: '#121212' }, 'built-in');
  });
});

// ---------- set: levels it does not write (GAP-S3, §15.5) ----------

describe('trip settings set: catalog and trip are authored files, device is unreachable', () => {
  it('--level catalog is refused with a pointer to catalog/settings; nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), ['--level', 'catalog', KEY, '6', dir]);
    expect(res.code).toBe(1);
    expect(res.out.ok).toBe(false);
    expect(res.out.denial?.code).toBe('authored-level');
    expect(String(res.out.denial?.message)).toContain('catalog/settings');
    expect(snapshot(dir)).toEqual(before);
  });

  it("--level trip is refused with a pointer to the trip file's settings block; nothing written", async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), ['--level', 'trip', KEY, '6', dir]);
    expect(res.code).toBe(1);
    expect(res.out.denial?.code).toBe('authored-level');
    expect(String(res.out.denial?.message)).toMatch(/trip/);
    expect(String(res.out.denial?.message)).toMatch(/settings/);
    expect(snapshot(dir)).toEqual(before);
  });

  it('--level device is refused (device level is local to a device); nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await write('set', dir, configDir(), ['--level', 'device', KEY, '6', dir]);
    expect(res.code).toBe(1);
    expect(res.out.denial?.code).toBe('device-level');
    expect(String(res.out.denial?.message)).toMatch(/device/);
    expect(snapshot(dir)).toEqual(before);
  });

  it('an unknown --level is a usage error (exit 2)', async () => {
    const dir = dataDir();
    const res = await write('set', dir, configDir(), ['--level', 'galaxy', KEY, '6', dir]);
    expect(res.code).toBe(2);
    expect(res.out.error?.code).toBe('bad-option');
  });
});

// ---------- reset ----------

describe('trip settings reset', () => {
  it('at the user level writes an unset op; after the fold the built-in default wins again', async () => {
    const dir = dataDir();
    const cfg = configDir();
    await write('set', dir, cfg, [KEY, '6', dir]);
    await applyWrite(dir);
    const res = await settings(
      'reset',
      '--at',
      '2026-11-01T00:01:00Z',
      '--config-dir',
      cfg,
      KEY,
      dir,
    );
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.op).toMatchObject({
      target: { collection: 'settings', key: { file: 'user' } },
      field: KEY,
      op: 'unset',
    });
    expect(res.out.op).not.toHaveProperty('value');
    const fold = await run(['apply-ops', '--json', '--write', '--at', '2026-11-01T00:01:00Z', dir]);
    expect(fold.code, fold.stdout).toBe(0);
    expectResolved(await get(dir, KEY), 4, 'built-in');
  });

  it('clears a setting with no default (calendar.home_tz): an unset op, then nothing resolves it (C25b COR-1)', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const tz = 'calendar.home_tz';
    const set = await write('set', dir, cfg, [tz, '"America/Chicago"', dir]);
    expect(set.code, JSON.stringify(set.out)).toBe(0);
    await applyWrite(dir);
    expectResolved(await get(dir, tz), 'America/Chicago', 'user');
    const res = await settings(
      'reset',
      '--at',
      '2026-11-01T00:01:00Z',
      '--config-dir',
      cfg,
      tz,
      dir,
    );
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.op).toMatchObject({
      target: { collection: 'settings', key: { file: 'user' } },
      field: tz,
      op: 'unset',
    });
    expect(res.out.op).not.toHaveProperty('value');
    const fold = await run(['apply-ops', '--json', '--write', '--at', '2026-11-01T00:01:00Z', dir]);
    expect(fold.code, fold.stdout).toBe(0);
    const doc = JSON.parse(readFileSync(join(dir, '~demo/settings/user.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(doc).not.toHaveProperty(tz);
  });

  it('--level catalog and --level device are refused like set; nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const cat = await write('reset', dir, configDir(), ['--level', 'catalog', KEY, dir]);
    expect(cat.code).toBe(1);
    expect(cat.out.denial?.code).toBe('authored-level');
    const dev = await write('reset', dir, configDir(), ['--level', 'device', KEY, dir]);
    expect(dev.code).toBe(1);
    expect(dev.out.denial?.code).toBe('device-level');
    expect(snapshot(dir)).toEqual(before);
  });
});

// ---------- reading the layers ----------

describe('trip settings get: the layer stack it reads (design:D156)', () => {
  it('a catalog/settings file wins over the built-in default, layer catalog', async () => {
    const dir = dataDir({ 'catalog/settings/house.json': { [KEY]: 5 } });
    expectResolved(await get(dir, KEY), 5, 'catalog');
  });

  it("the user's settings file wins over the catalog's, layer user", async () => {
    const dir = dataDir({
      'catalog/settings/house.json': { [KEY]: 5 },
      '~demo/settings/user.json': { $schema: 'urn:trip:schema:settings', v: 1, [KEY]: 3 },
    });
    expectResolved(await get(dir, KEY), 3, 'user');
  });

  it("with --trip, the trip record's settings block wins over the user's, layer trip (GAP-S6)", async () => {
    const trip = structuredClone(DEMO[UP_PATH]) as Record<string, unknown>;
    const record = trip[UP] as Record<string, unknown>;
    record['settings'] = { [KEY]: 2 };
    const dir = dataDir({
      [UP_PATH]: trip,
      '~demo/settings/user.json': { $schema: 'urn:trip:schema:settings', v: 1, [KEY]: 3 },
    });
    expectResolved(await get(dir, KEY, '--trip', UP), 2, 'trip');
    expectResolved(await get(dir, KEY), 3, 'user');
  });

  it('a stored value at a level its declaration excludes is ignored, with a warning in list', async () => {
    const dir = dataDir({
      '~demo/settings/user.json': {
        $schema: 'urn:trip:schema:settings',
        v: 1,
        [TOKEN]: { light: '#000', dark: '#000' },
      },
    });
    expectResolved(await get(dir, TOKEN), { light: '#fff', dark: '#121212' }, 'built-in');
    const list = await settings('list', dir);
    expect(list.out.warnings).toContainEqual(
      expect.objectContaining({ code: 'level-not-allowed', key: TOKEN }),
    );
  });

  it('get of an unregistered key: exit 1, problem unknown-key', async () => {
    const res = await get(dataDir(), 'ui.no_such_setting');
    expect(res.code).toBe(1);
    expect(res.out.ok).toBe(false);
    expect(res.out.problems?.[0]).toMatchObject({ code: 'unknown-key', key: 'ui.no_such_setting' });
  });
});

// ---------- diff ----------

describe('trip settings diff', () => {
  it('a fresh data dir has no changes from the built-in defaults', async () => {
    const res = await settings('diff', dataDir());
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.changes).toEqual([]);
  });

  it('lists each setting whose winner is not built-in, with its value, layer and default', async () => {
    const dir = dataDir({ 'catalog/settings/house.json': { [KEY]: 5 } });
    const res = await settings('diff', dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.changes).toEqual([{ key: KEY, value: 5, layer: 'catalog', default: 4 }]);
  });
});

// ---------- the command surface ----------

describe('trip settings: command surface', () => {
  it('text output of get names the value and the winning layer', async () => {
    const res = await run(['settings', 'get', KEY, dataDir()]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(KEY);
    expect(res.stdout).toContain('4');
    expect(res.stdout).toContain('built-in');
  });

  it('a missing subcommand is a usage error naming the subcommands', async () => {
    const res = await settings(dataDir());
    expect(res.code).toBe(2);
    expect(res.out.error?.code).toBe('bad-option');
    expect(String(res.out.error?.message)).toMatch(/list.*get.*set.*reset.*diff/);
  });

  it('an unknown subcommand is a usage error', async () => {
    const res = await settings('frobnicate', dataDir());
    expect(res.code).toBe(2);
    expect(res.out.error?.code).toBe('bad-option');
  });

  it('the usage text lists trip settings', async () => {
    const res = await run([]);
    expect(res.stderr).toContain('trip settings');
  });
});

// ---------- C23b: the trip file's profiles list selects at the trip level ----------
//
// DESIGN-v25 §15.5 "Storage per level": trip is "a `settings` block and `profiles` list in the
// trip file". C13 reads only the settings block; the trip's `profiles` are its `ui.profiles`
// selection, so they sit in the trip-profiles layer and concatenate after the user's.

describe("trip settings get --trip: the trip record's profiles list (C23b; design:D158)", () => {
  const PROFILES = 'catalog/profiles/context.json';
  const profileFile = {
    $schema: 'urn:trip:schema:profiles',
    harbor: { settings: { [KEY]: 7 } },
    desk: { settings: {} },
  };

  const tripWithProfiles = (profiles: string[]): Record<string, unknown> => {
    const trip = structuredClone(DEMO[UP_PATH]) as Record<string, unknown>;
    (trip[UP] as Record<string, unknown>)['profiles'] = profiles;
    return trip;
  };

  it("a profile in the trip's profiles list sets the value, layer trip-profiles", async () => {
    const dir = dataDir({ [UP_PATH]: tripWithProfiles(['harbor']), [PROFILES]: profileFile });
    const res = await get(dir, KEY, '--trip', UP);
    expectResolved(res, 7, 'trip-profiles');
    expectResolved(await get(dir, KEY), 4, 'built-in');
  });

  it("the trip's profiles concatenate after the user's ui.profiles", async () => {
    const dir = dataDir({
      [UP_PATH]: tripWithProfiles(['harbor']),
      [PROFILES]: profileFile,
      '~demo/settings/user.json': {
        $schema: 'urn:trip:schema:settings',
        v: 1,
        'ui.profiles': ['desk'],
      },
    });
    expectResolved(await get(dir, 'ui.profiles', '--trip', UP), ['desk', 'harbor'], 'trip');
  });
});

// C23b review F3: `trip settings` uses the registry `trip validate` does, the built-ins plus the
// loaded Views' and scorers' params, so a catalog View's param is a key it can get and set.
describe("trip settings: a catalog View's param is a registered key (C23b review F3)", () => {
  const VIEWS = {
    'catalog/views.json': {
      $schema: 'urn:trip:schema:views',
      near: { source: 'loadout', where: 'true', params: { max_km: 2.5 } },
    },
  };

  it('get reads its default', async () => {
    expectResolved(await get(dataDir(VIEWS), 'view.near.max_km'), 2.5, 'built-in');
  });

  it("get reads the user settings file's value for it, layer user", async () => {
    const dir = dataDir({
      ...VIEWS,
      '~demo/settings/user.json': {
        $schema: 'urn:trip:schema:settings',
        v: 1,
        'view.near.max_km': 5.5,
      },
    });
    expectResolved(await get(dir, 'view.near.max_km'), 5.5, 'user');
  });

  it('list includes it', async () => {
    const { code, out } = await settings('list', dataDir(VIEWS));
    expect(code).toBe(0);
    expect(out.settings?.map((s) => s.key)).toContain('view.near.max_km');
  });
});
