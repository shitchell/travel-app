/**
 * Platform seams (design:D212; residue C11-01): storage persistence and background work, each
 * typed here with one implementation, so the shell never reaches a platform API directly.
 */

export interface StoragePlatform {
  /** `navigator.storage.persist()`; false where the API is absent. */
  persist(): Promise<boolean>;
}

export interface BackgroundWork {
  /**
   * Registers a one-off Background Sync for `tag`: `'registered'`, or `'unsupported'` where
   * `SyncManager` or an active service worker is absent, or `register` throws (the caller then
   * flushes at once when online, else on the next `online`).
   */
  requestSync(tag: string): Promise<'registered' | 'unsupported'>;
}

/** How long `requestSync` waits for an active service worker registration. */
const READY_TIMEOUT_MS = 3000;

interface SyncRegistration {
  sync?: { register(tag: string): Promise<void> };
}

export const storage: StoragePlatform = {
  async persist(): Promise<boolean> {
    const s = (navigator as Partial<Navigator>).storage;
    if (s === undefined || typeof s.persist !== 'function') return false;
    return s.persist();
  },
};

export const background: BackgroundWork = {
  async requestSync(tag: string): Promise<'registered' | 'unsupported'> {
    const container = (navigator as Partial<Navigator>).serviceWorker;
    if (container === undefined || !('SyncManager' in globalThis)) return 'unsupported';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
      }, READY_TIMEOUT_MS);
    });
    try {
      const reg = (await Promise.race([container.ready, timeout])) as SyncRegistration | undefined;
      if (reg?.sync === undefined) return 'unsupported';
      await reg.sync.register(tag);
      return 'registered';
    } catch {
      return 'unsupported';
    } finally {
      clearTimeout(timer);
    }
  },
};
