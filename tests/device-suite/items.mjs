/**
 * The device suite's items and which of them a run takes (plan v0.2 C25b; spec S7), pure so that
 * `tests/device/device-suite-items.bats` can test it without an emulator (run.mjs runs on import).
 *
 * `DEFAULT_ITEMS` run on trip-main when no `--items` is given. `first-run` needs a fresh device,
 * so it runs only when named (`scripts/test-device`'s throwaway leg:
 * `node tests/device-suite/run.mjs --items first-run`).
 */

export const DEFAULT_ITEMS = Object.freeze([
  'offline-render',
  'flush-on-reconnect',
  'push-notify',
  'location-checkin',
]);

/** Every item the suite knows, the throwaway-only ones included. */
export const ALL_ITEMS = Object.freeze([...DEFAULT_ITEMS, 'first-run']);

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
