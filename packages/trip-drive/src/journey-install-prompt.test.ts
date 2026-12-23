/**
 * Chunk 46 (L0 ruling): the journey runner's persistent context gets an init script that swallows
 * the browser's own `beforeinstallprompt` before the app sees it, so no journey checkpoint shows
 * the install button on one host and not another.
 *
 * Playwright's `launchPersistentContext` and the demo app are faked: the fake context records its
 * init scripts and stops the journey at `start` (its `grantPermissions` rejects).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runJourney, SWALLOW_INSTALL_PROMPT } from './journey.js';

const scripts = vi.hoisted(() => [] as unknown[]);

vi.mock('@playwright/test', async (original) => {
  const real = await original<typeof import('@playwright/test')>();
  return {
    ...real,
    chromium: {
      ...real.chromium,
      launchPersistentContext: () =>
        Promise.resolve({
          addInitScript: (script: unknown) => {
            scripts.push(script);
            return Promise.resolve();
          },
          pages: () => [],
          grantPermissions: () => Promise.reject(new Error('fake context: stopped here')),
        }),
    },
  };
});

vi.mock('./demo-app.js', async (original) => {
  const real = await original<typeof import('./demo-app.js')>();
  return {
    ...real,
    startDemoApp: () =>
      Promise.resolve({ url: 'http://127.0.0.1:1/', mock: {}, close: () => Promise.resolve() }),
  };
});

let dir: string;

beforeEach(() => {
  scripts.length = 0;
  dir = mkdtempSync(join(tmpdir(), 'journey-bip-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the journey context swallows beforeinstallprompt', () => {
  it('adds the init script to the app context', async () => {
    const file = join(dir, 'bip.yaml');
    writeFileSync(file, 'journey: bip\napp: demo\nsteps:\n  - checkpoint: here\n');
    const report = await runJourney(file);
    expect(report.failed?.step).toBe('start');
    expect(report.failed?.error).toContain('fake context');
    expect(scripts).toEqual([SWALLOW_INSTALL_PROMPT]);
  });

  it('the script stops a beforeinstallprompt from reaching a listener added after it', () => {
    const win = new EventTarget();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the init script's own text
    const run = new Function('window', SWALLOW_INSTALL_PROMPT) as (w: EventTarget) => void;
    run(win);
    const seen: string[] = [];
    win.addEventListener('beforeinstallprompt', () => seen.push('beforeinstallprompt'));
    win.addEventListener('other', () => seen.push('other'));
    win.dispatchEvent(new Event('beforeinstallprompt'));
    win.dispatchEvent(new Event('other'));
    expect(seen).toEqual(['other']);
  });
});
