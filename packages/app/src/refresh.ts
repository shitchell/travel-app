/**
 * The bundle refresh (plan v0.1 C11, residue C11-04; moved here by C22b, residue C22b-13): fetch
 * the bundle network-first, check it, and swap it in. The page runs it at start and after
 * pairing; the service worker runs it on a data-updated push, so both share one code path. No
 * DOM: everything it reaches loads in a worker.
 */
import { checkBundle } from './bundle-check.js';
import { getKv, getStoredBundle, setKv } from './db.js';
import { swapBundle } from './outbox.js';
import { fetchBundle, toSource } from './source-github.js';

/**
 * Fetches the bundle and swaps it in when it passes the boundary check (C11-04). With `fresh` (the
 * stored bundle would not paint) the fetch sends no ETag, so a 304 can't keep the broken one.
 */
export async function refreshBundle(device: string, fresh = false): Promise<void> {
  const src = toSource(await getKv('source'));
  if (src === null) return;
  const token = await getKv('token');
  const stored = await getStoredBundle();
  const sentEtag = stored?.etag ?? null;
  const res = await fetchBundle(
    src,
    typeof token === 'string' ? token : null,
    fresh ? null : sentEtag,
  );
  if (res.kind === 'unauthorized') {
    await setKv('authFailed', true);
    return;
  }
  if (res.kind !== 'ok') return;
  const checked = await checkBundle(res.value);
  // A bad bundle leaves the old one and its ETag in place.
  if (!checked.ok) return;
  // Compare-and-swap against the ETag read above: a tab that swapped first wins.
  await swapBundle(checked.bundle, res.etag, src.user, device, sentEtag, { fresh });
}
