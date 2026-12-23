/**
 * Chunk 46 S3 (`.ai/reports/46-first-run-spec.md`): the journey header's optional `timezone:` (an
 * IANA zone, `app: demo` journeys) is passed as `timezoneId` to the persistent context the runner
 * launches, so a checkpoint showing the device zone is the same on every host; without it, no
 * `timezoneId` is passed (the host's zone, as before). Not a string: the file is refused before
 * anything runs.
 *
 * Playwright's `launchPersistentContext` and the demo app are faked: the fake launch records its
 * options and throws, so the journey stops at `start` and nothing real is launched.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runJourney } from './journey.js';

const launched = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('@playwright/test', async (original) => {
  const real = await original<typeof import('@playwright/test')>();
  return {
    ...real,
    chromium: {
      ...real.chromium,
      launchPersistentContext: (_dir: string, opts: Record<string, unknown>) => {
        launched.push(opts);
        return Promise.reject(new Error('fake launch: stopped here'));
      },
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
  launched.length = 0;
  dir = mkdtempSync(join(tmpdir(), 'journey-tz-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function journeyFile(header: string): string {
  const file = join(dir, 'tz.yaml');
  writeFileSync(file, `journey: tz\napp: demo\n${header}steps:\n  - checkpoint: here\n`);
  return file;
}

describe('journey header timezone:', () => {
  it('is accepted as a header key (not "unexpected key")', async () => {
    const report = await runJourney(journeyFile('timezone: Asia/Tokyo\n'));
    expect(report.failed?.step).toBe('start');
    expect(report.failed?.error).toContain('fake launch');
  });

  it('reaches the persistent context as timezoneId', async () => {
    await runJourney(journeyFile('timezone: Asia/Tokyo\n'));
    expect(launched).toHaveLength(1);
    expect(launched[0]?.['timezoneId']).toBe('Asia/Tokyo');
  });

  it('without it, the context gets no timezoneId', async () => {
    await runJourney(journeyFile(''));
    expect(launched).toHaveLength(1);
    expect(launched[0]?.['timezoneId']).toBeUndefined();
  });

  it('a non-string timezone fails the journey file before anything launches', async () => {
    const report = await runJourney(journeyFile('timezone: 9\n'));
    expect(report.failed?.step).toBe('journey file');
    expect(report.failed?.error).toMatch(/timezone/);
    expect(report.failed?.error).not.toMatch(/unexpected key/);
    expect(launched).toHaveLength(0);
  });
});
