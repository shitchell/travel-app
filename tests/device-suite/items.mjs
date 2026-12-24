/**
 * The device suite's items and which of them a run takes (plan v0.2 C25b; spec S7), pure so that
 * `tests/device/device-suite-items.bats` can test it without an emulator (run.mjs runs on import).
 *
 * `DEFAULT_ITEMS` run on trip-main when no `--items` is given. `first-run` goes last: it resets
 * the device to a fresh state (the paired items' WebAPK uninstalled, the origin cleared) and
 * installs and pairs the way a new user does (L0 ruling: one leg, no throwaway AVD, whose Chrome
 * can't mint a WebAPK without a Google account).
 */

/** The items that share the sender and the installed, paired app. */
export const PAIRED_ITEMS = Object.freeze([
  'offline-render',
  'flush-on-reconnect',
  'push-notify',
  'sealed-doze',
  'location-checkin',
]);

export const DEFAULT_ITEMS = Object.freeze([...PAIRED_ITEMS, 'first-run']);

/** Every item the suite knows. */
export const ALL_ITEMS = DEFAULT_ITEMS;

/**
 * The items `argv` selects: `--items a,b` (or `--items=a,b`) those, in the order given and without
 * repeats; no `--items`, `DEFAULT_ITEMS`. Throws on an unknown item (naming it), an empty list or
 * any other argument, so a typo never runs nothing and passes.
 */
export function selectItems(argv) {
  let picked;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    let list;
    if (a === '--items') {
      if (i + 1 >= argv.length) throw new Error('--items needs a comma-separated list');
      list = argv[++i];
    } else if (a.startsWith('--items=')) {
      list = a.slice('--items='.length);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
    const names = list
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    if (names.length === 0) throw new Error('--items needs at least one item');
    const unknown = names.filter((n) => !ALL_ITEMS.includes(n));
    if (unknown.length > 0) {
      throw new Error(`unknown item: ${unknown.join(', ')} (known: ${ALL_ITEMS.join(', ')})`);
    }
    picked = [...new Set([...(picked ?? []), ...names])];
  }
  return picked ?? [...DEFAULT_ITEMS];
}
