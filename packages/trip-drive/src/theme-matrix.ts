/**
 * The theme matrix at journey checkpoints (chunk 44 S10; BUILD-v55 5.3; R7P-02). Every checkpoint
 * runs in the default scheme (`base`) and density (`comfortable`), light and dark, as before. A
 * journey file whose header names `matrix: theme-variants` (the representative journey,
 * `tests/e2e/journeys/first-run.yaml`; why it: `.ai/gates.md` "Journey checkpoints") also runs
 * each checkpoint in THEME_VARIANTS, each set through the test bridge's `state.theme.set` and
 * restored after the checkpoint, so the journey's later steps see the theme they saw before.
 *
 * Determinism: a variant sets its mode explicitly (`light` or `dark`), so the app writes every
 * token inline whatever the media query says, and the page's `prefers-color-scheme` is emulated to
 * the same mode, so nothing keyed on the media query disagrees with it. The checkpoint waits until
 * `state.theme.current()` reports the variant before axe and the screenshot.
 */
import { basename, join } from 'node:path';

/** The theme selectors the bridge writes (device level). */
export interface ThemeSelectors {
  scheme: string;
  mode: string;
  density: string;
}

/** What the checkpoint reads of `state.theme.current()`. */
export interface ThemeSnapshot {
  scheme: string;
  /** The mode in effect (`light` or `dark`). */
  mode: string;
  /** The mode selector (`auto`, `light` or `dark`). */
  modeSetting: string;
  density: string;
}

/** The two bridge calls the matrix uses (`window.__trip.state.theme`). */
export interface ThemeBridge {
  current(): Promise<ThemeSnapshot>;
  set(selectors: Partial<Record<keyof ThemeSelectors, string | null>>): Promise<void>;
}

export interface ThemeVariant {
  /** The baseline suffix: `<checkpoint>-<name>.png`. */
  name: string;
  scheme: string;
  mode: 'light' | 'dark';
  density: string;
}

/** The colour schemes every checkpoint runs in with the default theme (BUILD 5.3). */
export const SCHEMES = ['light', 'dark'] as const;

/** The header value that turns the variants on. */
export const THEME_MATRIX = 'theme-variants';

/**
 * The variants (L0, S10): compact dark is left out, as compact changes sizes only and adds no
 * surface compact light lacks.
 */
export const THEME_VARIANTS: readonly ThemeVariant[] = [
  { name: 'aqua-light', scheme: 'aqua', mode: 'light', density: 'comfortable' },
  { name: 'aqua-dark', scheme: 'aqua', mode: 'dark', density: 'comfortable' },
  { name: 'compact-light', scheme: 'base', mode: 'light', density: 'compact' },
  { name: 'big-light', scheme: 'base', mode: 'light', density: 'big' },
  { name: 'big-dark', scheme: 'base', mode: 'dark', density: 'big' },
];

/** The journey header's `matrix:` value as the variants it adds; throws on a bad value. */
export function parseMatrix(value: unknown, app: boolean): readonly ThemeVariant[] {
  if (value === undefined) return [];
  if (value !== THEME_MATRIX) throw new Error(`matrix: is ${THEME_MATRIX}`);
  if (!app) throw new Error('matrix: sets the theme through the app bridge, so it needs app: demo');
  return THEME_VARIANTS;
}

/** One axe run and screenshot at a checkpoint. */
export interface Shot {
  /** The baseline suffix: the scheme for the default pair, else the variant's name. */
  variant: string;
  /** The `prefers-color-scheme` the page is emulated in. */
  colorScheme: 'light' | 'dark';
  /** The theme variant set for it; none for the default pair. */
  theme?: ThemeVariant;
}

/** What one checkpoint runs: the default light and dark, then each variant. */
export function checkpointShots(variants: readonly ThemeVariant[]): Shot[] {
  return [
    ...SCHEMES.map((s) => ({ variant: s, colorScheme: s })),
    ...variants.map((v) => ({ variant: v.name, colorScheme: v.mode, theme: v })),
  ];
}

/** `<journey file's basename>/<checkpoint>-<variant>.png`, under the visual baselines' dir. */
export function baselineFile(journeyFile: string, checkpoint: string, variant: string): string {
  return join(basename(journeyFile).replace(/\.ya?ml$/, ''), `${checkpoint}-${variant}.png`);
}

export interface WaitOptions {
  /** How long to wait for the theme to report a state (ms). */
  timeoutMs?: number;
  /** How often to ask (ms). */
  pollMs?: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

const describe = (t: ThemeSnapshot): string =>
  `scheme ${t.scheme}, mode ${t.modeSetting}, density ${t.density}`;

/** Polls `current()` until `ok` holds; returns the last snapshot and whether it held. */
async function waitFor(
  bridge: ThemeBridge,
  ok: (t: ThemeSnapshot) => boolean,
  opts: WaitOptions,
): Promise<{ held: boolean; last: ThemeSnapshot }> {
  const deadline = Date.now() + (opts.timeoutMs ?? 5000);
  for (;;) {
    const last = await bridge.current();
    if (ok(last)) return { held: true, last };
    if (Date.now() >= deadline) return { held: false, last };
    await sleep(opts.pollMs ?? 50);
  }
}

/** The selectors as `current()` reports them (mode: the setting, not the effective mode). */
const selectorsOf = (t: ThemeSnapshot): ThemeSelectors => ({
  scheme: t.scheme,
  mode: t.modeSetting,
  density: t.density,
});

/**
 * Sets `variant`, waits until the theme reports it, runs `body`, then restores the theme as it
 * was: first by removing the device selectors it wrote, then, for any selector that doesn't come
 * back that way (the device had set it), by writing the earlier value. Fails if the variant is
 * never reported (without running `body`) or the theme can't be restored.
 */
export async function withThemeVariant<T>(
  bridge: ThemeBridge,
  variant: ThemeVariant,
  body: () => Promise<T>,
  opts: WaitOptions = {},
): Promise<T> {
  const before = selectorsOf(await bridge.current());
  await bridge.set({ scheme: variant.scheme, mode: variant.mode, density: variant.density });
  try {
    const applied = await waitFor(
      bridge,
      (t) =>
        t.scheme === variant.scheme &&
        t.modeSetting === variant.mode &&
        t.mode === variant.mode &&
        t.density === variant.density,
      opts,
    );
    if (!applied.held) {
      throw new Error(
        `theme variant ${variant.name} not applied: the theme reports ${describe(applied.last)}`,
      );
    }
    return await body();
  } finally {
    await restore(bridge, before, opts);
  }
}

async function restore(
  bridge: ThemeBridge,
  before: ThemeSelectors,
  opts: WaitOptions,
): Promise<void> {
  await bridge.set({ scheme: null, mode: null, density: null });
  const now = selectorsOf(await bridge.current());
  const fix: Partial<ThemeSelectors> = {};
  for (const k of ['scheme', 'mode', 'density'] as const) {
    if (now[k] !== before[k]) fix[k] = before[k];
  }
  if (Object.keys(fix).length > 0) await bridge.set(fix);
  const back = await waitFor(
    bridge,
    (t) =>
      t.scheme === before.scheme && t.modeSetting === before.mode && t.density === before.density,
    opts,
  );
  if (!back.held) {
    throw new Error(
      `could not restore the theme to scheme ${before.scheme}, mode ${before.mode}, density ` +
        `${before.density}: it reports ${describe(back.last)}`,
    );
  }
}
