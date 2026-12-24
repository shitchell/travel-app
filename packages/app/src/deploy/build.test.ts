/**
 * Chunk 50 (plan C29) S1: the list reaches the page from the build. `prepareDeployBuild` keeps the
 * validated outside-sends list it reads (`DeployBuild.outsideSends`), `TRIP_OUTSIDE_SENDS`'s
 * `listFile` included, and `deployPlugin` emits it unchanged as the asset `outside-sends.json`,
 * formatted as `config.json` is (`JSON.stringify(value, null, 2) + '\n'`). vite-plugin-pwa
 * precaches it beside `config.json`, so an offline start reads it too.
 *
 * The plugin's `generateBundle` is called with a stub `emitFile`, so no vite build runs here.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REPO_ROOT, deployPlugin, prepareDeployBuild } from './build.js';
import type { DeployBuild } from './build.js';
import type { OutsideSendsEntry } from './outside-sends.js';

const LIST = JSON.parse(
  readFileSync(join(REPO_ROOT, 'defaults', 'outside-sends.json'), 'utf8'),
) as OutsideSendsEntry[];
const EXTRA: OutsideSendsEntry = {
  id: 'fixture-extra',
  party: 'A fixture party (an extra entry)',
  hosts: [],
  when: 'in the fixture',
  reads: 'what the fixture says',
  status: 'named-limit',
};

const scratch = mkdtempSync(join(tmpdir(), 'deploy-c29-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});
const LIST_FILE = join(scratch, 'outside-sends.json');
writeFileSync(LIST_FILE, JSON.stringify([...LIST, EXTRA]));

interface Emitted {
  type: string;
  fileName: string;
  source: string;
}

/** Runs the plugin's `generateBundle` with a stub `emitFile`; returns what it emitted. */
function emitted(build: DeployBuild): Emitted[] {
  const out: Emitted[] = [];
  const plugin = deployPlugin(build, REPO_ROOT);
  const hook = plugin.generateBundle as unknown as (this: unknown, ...args: unknown[]) => void;
  expect(typeof hook).toBe('function');
  hook.call(
    {
      emitFile: (f: Emitted) => {
        out.push(f);
        return f.fileName;
      },
    },
    {},
    {},
    false,
  );
  return out;
}

const asset = (files: Emitted[], name: string): Emitted | undefined =>
  files.find((f) => f.fileName === name);

describe('prepareDeployBuild keeps the list it read (S1)', () => {
  it('outsideSends is defaults/outside-sends.json with no listFile', () => {
    expect(prepareDeployBuild({ configFile: undefined }).outsideSends).toEqual(LIST);
  });

  it("outsideSends is the listFile's list, its extra entry included", () => {
    const build = prepareDeployBuild({ configFile: undefined, listFile: LIST_FILE });
    expect(build.outsideSends).toEqual([...LIST, EXTRA]);
  });
});

describe('deployPlugin emits outside-sends.json (S1)', () => {
  it('the default list, unchanged, formatted as config.json is', () => {
    const files = emitted(prepareDeployBuild({ configFile: undefined }));
    const list = asset(files, 'outside-sends.json');
    expect(list?.type).toBe('asset');
    expect(list?.source).toBe(JSON.stringify(LIST, null, 2) + '\n');
    // config.json is still emitted, in the same form.
    expect(asset(files, 'config.json')?.source).toMatch(/^\{\n {2}"/);
  });

  it("a listFile fixture's list with its extra entry, unchanged", () => {
    const files = emitted(prepareDeployBuild({ configFile: undefined, listFile: LIST_FILE }));
    const source = asset(files, 'outside-sends.json')?.source ?? '';
    expect(JSON.parse(source)).toEqual([...LIST, EXTRA]);
    expect(source).toBe(JSON.stringify([...LIST, EXTRA], null, 2) + '\n');
  });
});

describe('the service worker precaches outside-sends.json (S1: an offline start reads it)', () => {
  it("vite.config.ts names outside-sends.json in workbox's globPatterns, beside config.json", () => {
    const text = readFileSync(join(REPO_ROOT, 'packages', 'app', 'vite.config.ts'), 'utf8');
    const line = text.split('\n').find((l) => l.includes('globPatterns')) ?? '';
    expect(line).toContain("'config.json'");
    expect(line).toContain("'outside-sends.json'");
  });
});
