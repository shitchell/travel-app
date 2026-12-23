/**
 * `trip-drive`'s `throttle <profile>` world verb (chunk 44, plan C24; spec
 * `.ai/reports/44-themes-spec.md` S8; D2-16): profiles `slow-3g`, `fast-3g` and `none`, sent as
 * CDP `Network.emulateNetworkConditions` on the session's page. `THROTTLE_PROFILES` holds each
 * profile's CDP parameters `{offline, latency, downloadThroughput, uploadThroughput}`; `none`
 * disables throttling (latency 0, throughputs -1). The journey step is `throttle: <profile>`.
 *
 * Driven here through `attachSession` over a fake context whose CDP sessions record what they
 * are sent, so no browser runs.
 */
import type { BrowserContext } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { THROTTLE_PROFILES, attachSession } from './index.js';
import { parseStep } from './journey.js';

interface Sent {
  method: string;
  params: unknown;
  page: unknown;
}

/** A context with one fake page; every CDP session records its sends into `sent`. */
function fakeContext() {
  const sent: Sent[] = [];
  const page = {
    goto: (): Promise<null> => Promise.resolve(null),
    url: (): string => 'http://127.0.0.1:1/',
    close: (): Promise<void> => Promise.resolve(),
  };
  const context = {
    newPage: () => Promise.resolve(page),
    pages: () => [page],
    newCDPSession: (target: unknown) =>
      Promise.resolve({
        send: (method: string, params?: unknown): Promise<Record<string, never>> => {
          sent.push({ method, params, page: target });
          return Promise.resolve({});
        },
        detach: (): Promise<void> => Promise.resolve(),
        on: (): void => undefined,
        off: (): void => undefined,
      }),
    close: (): Promise<void> => Promise.resolve(),
  };
  return { context: context as unknown as BrowserContext, page, sent };
}

const emulations = (sent: Sent[]) =>
  sent.filter((s) => s.method === 'Network.emulateNetworkConditions');

describe('THROTTLE_PROFILES', () => {
  it('names exactly slow-3g, fast-3g and none', () => {
    expect(Object.keys(THROTTLE_PROFILES).sort()).toEqual(['fast-3g', 'none', 'slow-3g']);
  });

  it('slow-3g is slower than fast-3g: more latency, less throughput, both online', () => {
    const slow = THROTTLE_PROFILES['slow-3g'];
    const fast = THROTTLE_PROFILES['fast-3g'];
    expect(slow.offline).toBe(false);
    expect(fast.offline).toBe(false);
    expect(slow.latency).toBeGreaterThan(fast.latency);
    expect(fast.latency).toBeGreaterThan(0);
    expect(slow.downloadThroughput).toBeLessThan(fast.downloadThroughput);
    expect(slow.uploadThroughput).toBeLessThan(fast.uploadThroughput);
    expect(slow.downloadThroughput).toBeGreaterThan(0);
    expect(slow.uploadThroughput).toBeGreaterThan(0);
  });

  it('none disables throttling: no latency, throughputs -1, online', () => {
    expect(THROTTLE_PROFILES.none).toEqual({
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  });
});

describe('session.throttle(profile)', () => {
  it.each(['slow-3g', 'fast-3g'] as const)(
    '%s sends Network.emulateNetworkConditions with the profile’s numbers, on the page',
    async (profile) => {
      const { context, page, sent } = fakeContext();
      const session = await attachSession(context, 'http://127.0.0.1:1/');
      await session.throttle(profile);
      const calls = emulations(sent);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.params).toEqual(THROTTLE_PROFILES[profile]);
      expect(calls[0]?.page).toBe(page);
    },
  );

  it('none after slow-3g sends the disabling conditions last', async () => {
    const { context, sent } = fakeContext();
    const session = await attachSession(context, 'http://127.0.0.1:1/');
    await session.throttle('slow-3g');
    await session.throttle('none');
    const calls = emulations(sent);
    expect(calls.map((c) => c.params)).toEqual([
      THROTTLE_PROFILES['slow-3g'],
      THROTTLE_PROFILES.none,
    ]);
  });

  it('refuses an unknown profile, naming the known ones, and sends nothing', async () => {
    const { context, sent } = fakeContext();
    const session = await attachSession(context, 'http://127.0.0.1:1/');
    await expect(session.throttle('warp' as 'none')).rejects.toThrow(/slow-3g.*fast-3g.*none|none/);
    expect(emulations(sent)).toEqual([]);
  });
});

describe('the throttle journey step', () => {
  it('parses throttle: slow-3g into its profile', () => {
    const parsed = parseStep({ throttle: 'slow-3g' }, true);
    expect(parsed.step).toEqual({ kind: 'throttle', profile: 'slow-3g' });
  });

  it('is labelled with its kind and profile', () => {
    expect(parseStep({ throttle: 'fast-3g' }, true).label).toBe('throttle fast-3g');
  });

  it('is allowed in a journey without app: demo', () => {
    expect(parseStep({ throttle: 'none' }, false).step).toEqual({
      kind: 'throttle',
      profile: 'none',
    });
  });

  it('refuses an unknown profile', () => {
    expect(() => parseStep({ throttle: 'warp' }, true)).toThrow(/throttle/);
  });

  it('refuses a bare throttle with no profile', () => {
    expect(() => parseStep('throttle', true)).toThrow();
  });
});
