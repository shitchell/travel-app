/**
 * Chunk 46 S2 step 5 (`.ai/reports/46-first-run-spec.md`; BUILD §5.4; design:D212): the install
 * prompt seam in `./platform.ts`.
 *
 *   interface InstallPrompt { available(): boolean; prompt(): Promise<'accepted' | 'dismissed'>;
 *                             onChange(cb: () => void): void }
 *   browserInstallPrompt(win)  → the one browser implementation over `win`'s
 *                                `addEventListener('beforeinstallprompt', …)` and
 *                                `matchMedia('(display-mode: standalone)')`
 *
 * It captures the `beforeinstallprompt` event (held, so the app can offer it later from a tap);
 * `available()` is true only with a captured event and the page not standalone; `prompt()` calls
 * the saved event's `prompt()` and answers its `userChoice.outcome`. The browser is faked here: the
 * vitest environment is node.
 */
import { describe, expect, it, vi } from 'vitest';
import { browserInstallPrompt } from './platform.js';
import type { InstallPrompt } from './platform.js';

type Listener = (event: unknown) => void;

/** A window with the two parts the seam reads, and a way to fire events at it. */
function fakeWindow(standalone = false) {
  const listeners = new Map<string, Listener[]>();
  return {
    addEventListener: vi.fn((type: string, cb: Listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), cb]);
    }),
    removeEventListener: vi.fn(),
    matchMedia: vi.fn((query: string) => ({
      matches: standalone && query.includes('standalone'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
    fire(type: string, event: unknown) {
      for (const cb of listeners.get(type) ?? []) cb(event);
    },
  };
}

/** A `BeforeInstallPromptEvent` whose user choice is `outcome`. */
function promptEvent(outcome: 'accepted' | 'dismissed') {
  return {
    type: 'beforeinstallprompt',
    platforms: ['web'],
    preventDefault: vi.fn(),
    prompt: vi.fn(() => Promise.resolve()),
    userChoice: Promise.resolve({ outcome, platform: 'web' }),
  };
}

const seam = (win: ReturnType<typeof fakeWindow>): InstallPrompt =>
  browserInstallPrompt(win as unknown as Window);

describe('InstallPrompt (browser implementation)', () => {
  it('listens for beforeinstallprompt when installed', () => {
    const win = fakeWindow();
    seam(win);
    expect(win.addEventListener).toHaveBeenCalledWith('beforeinstallprompt', expect.any(Function));
  });

  it('is not available before any beforeinstallprompt', () => {
    expect(seam(fakeWindow()).available()).toBe(false);
  });

  it('a captured beforeinstallprompt makes it available', () => {
    const win = fakeWindow();
    const ip = seam(win);
    win.fire('beforeinstallprompt', promptEvent('accepted'));
    expect(ip.available()).toBe(true);
  });

  it('tells onChange listeners when an event is captured', () => {
    const win = fakeWindow();
    const ip = seam(win);
    const cb = vi.fn();
    ip.onChange(cb);
    win.fire('beforeinstallprompt', promptEvent('accepted'));
    expect(cb).toHaveBeenCalled();
  });

  it("prompt() calls the saved event's prompt() and answers 'accepted' when the user accepts", async () => {
    const win = fakeWindow();
    const ip = seam(win);
    const event = promptEvent('accepted');
    win.fire('beforeinstallprompt', event);
    await expect(ip.prompt()).resolves.toBe('accepted');
    expect(event.prompt).toHaveBeenCalledTimes(1);
  });

  it("prompt() answers 'dismissed' when the user dismisses", async () => {
    const win = fakeWindow();
    const ip = seam(win);
    const event = promptEvent('dismissed');
    win.fire('beforeinstallprompt', event);
    await expect(ip.prompt()).resolves.toBe('dismissed');
    expect(event.prompt).toHaveBeenCalledTimes(1);
  });

  it('standalone (already installed): not available even with a captured event', () => {
    const win = fakeWindow(true);
    const ip = seam(win);
    win.fire('beforeinstallprompt', promptEvent('accepted'));
    expect(ip.available()).toBe(false);
  });
});
