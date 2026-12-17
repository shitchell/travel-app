/**
 * The bundle refresh, moved out of `app.ts` so the service worker's data-updated push runs the
 * page's own code path (plan v0.2 C22b; residue C22b-12, C22b-13): `./refresh.ts` exports
 * `refreshBundle(device, fresh?)`, behaviour unchanged, and `app.ts` imports it instead of
 * defining its own. A worker has no DOM, so the module (and everything it imports) must load
 * where `window` and `document` don't exist, as in this (node) test environment.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = (name: string): string => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

describe('refresh.ts: the shared bundle refresh (C22b-13)', () => {
  it('loads with no DOM globals (worker scope) and exports refreshBundle', async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    const mod = (await import('./refresh.js')) as Record<string, unknown>;
    expect(typeof mod['refreshBundle']).toBe('function');
  });

  it('push-worker.ts, which the service worker imports, also loads with no DOM globals', async () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    const mod = (await import('./push-worker.js')) as Record<string, unknown>;
    expect(typeof mod['handlePush']).toBe('function');
  });

  it('app.ts no longer defines its own refreshBundle: it imports the one from ./refresh.js', () => {
    const app = src('app.ts');
    expect(app).not.toMatch(/function refreshBundle\s*\(/);
    expect(app).toMatch(/import\s*\{[^}]*\brefreshBundle\b[^}]*\}\s*from\s*'\.\/refresh\.js'/);
  });
});
