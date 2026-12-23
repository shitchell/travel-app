/**
 * The theme matrix at journey checkpoints (chunk 44 S10; BUILD-v55 5.3; R7P-02): every checkpoint
 * runs the default scheme and density in light and dark; a journey naming `matrix: theme-variants`
 * (the representative journey, `first-run`) also runs each checkpoint in five theme variants, set
 * through the bridge's `state.theme.set` and restored afterwards so later steps are unaffected.
 */
import { describe, expect, it } from 'vitest';
import {
  THEME_MATRIX,
  THEME_VARIANTS,
  baselineFile,
  checkpointShots,
  parseMatrix,
  withThemeVariant,
  type ThemeBridge,
  type ThemeSelectors,
  type ThemeSnapshot,
} from './theme-matrix.js';

describe('the variant list', () => {
  it('is Aqua light and dark, compact light, big light and dark, in that order', () => {
    expect(THEME_VARIANTS.map((v) => [v.name, v.scheme, v.mode, v.density])).toEqual([
      ['aqua-light', 'aqua', 'light', 'comfortable'],
      ['aqua-dark', 'aqua', 'dark', 'comfortable'],
      ['compact-light', 'base', 'light', 'compact'],
      ['big-light', 'base', 'light', 'big'],
      ['big-dark', 'base', 'dark', 'big'],
    ]);
  });

  it('is the theme-variants matrix', () => {
    expect(THEME_MATRIX).toBe('theme-variants');
  });
});

describe('parseMatrix (the journey header field)', () => {
  it('no field: no variants', () => {
    expect(parseMatrix(undefined, true)).toEqual([]);
  });

  it('theme-variants in an app journey: the five variants', () => {
    expect(parseMatrix('theme-variants', true)).toEqual(THEME_VARIANTS);
  });

  it('refuses an unknown matrix, naming the known one', () => {
    expect(() => parseMatrix('everything', true)).toThrow(/matrix: is theme-variants/);
  });

  it('refuses a non-string matrix', () => {
    expect(() => parseMatrix(['aqua-light'], true)).toThrow(/matrix: is theme-variants/);
  });

  it('refuses a matrix in a page journey (the variants are set through the app bridge)', () => {
    expect(() => parseMatrix('theme-variants', false)).toThrow(/needs app: demo/);
  });
});

describe('checkpointShots (what one checkpoint runs)', () => {
  it('without a matrix: light then dark, the default theme, each named by its scheme', () => {
    expect(checkpointShots([])).toEqual([
      { variant: 'light', colorScheme: 'light' },
      { variant: 'dark', colorScheme: 'dark' },
    ]);
  });

  it('with the matrix: the default pair unchanged, then each variant in its own mode', () => {
    const shots = checkpointShots(THEME_VARIANTS);
    expect(shots.map((s) => [s.variant, s.colorScheme, s.theme?.name])).toEqual([
      ['light', 'light', undefined],
      ['dark', 'dark', undefined],
      ['aqua-light', 'light', 'aqua-light'],
      ['aqua-dark', 'dark', 'aqua-dark'],
      ['compact-light', 'light', 'compact-light'],
      ['big-light', 'light', 'big-light'],
      ['big-dark', 'dark', 'big-dark'],
    ]);
  });
});

describe('baselineFile (the baseline name)', () => {
  it('keeps <checkpoint>-<scheme>.png for the default pair', () => {
    expect(baselineFile('first-run.yaml', 'home', 'light')).toBe('first-run/home-light.png');
    expect(baselineFile('tests/e2e/journeys/first-run.yaml', 'home', 'dark')).toBe(
      'first-run/home-dark.png',
    );
  });

  it('names a variant <checkpoint>-<variant>.png', () => {
    expect(baselineFile('tests/e2e/journeys/first-run.yml', 'settings', 'big-dark')).toBe(
      'first-run/settings-big-dark.png',
    );
  });
});

/** A fake bridge: the device selectors over a stack whose lower layers give `base`. */
function fakeBridge(opts: { lower?: Partial<ThemeSelectors>; prefersDark?: boolean } = {}): {
  bridge: ThemeBridge;
  sets: Partial<Record<keyof ThemeSelectors, string | null>>[];
  device: Partial<ThemeSelectors>;
} {
  const device: Partial<ThemeSelectors> = {};
  const sets: Partial<Record<keyof ThemeSelectors, string | null>>[] = [];
  const lower: ThemeSelectors = {
    scheme: 'base',
    mode: 'auto',
    density: 'comfortable',
    ...opts.lower,
  };
  const bridge: ThemeBridge = {
    current(): Promise<ThemeSnapshot> {
      const scheme = device.scheme ?? lower.scheme;
      const modeSetting = device.mode ?? lower.mode;
      const density = device.density ?? lower.density;
      const mode =
        modeSetting === 'light' || modeSetting === 'dark'
          ? modeSetting
          : opts.prefersDark === true
            ? 'dark'
            : 'light';
      return Promise.resolve({ scheme, mode, modeSetting, density });
    },
    set(selectors): Promise<void> {
      sets.push({ ...selectors });
      for (const [k, v] of Object.entries(selectors) as [keyof ThemeSelectors, string | null][]) {
        if (v === null) Reflect.deleteProperty(device, k);
        else device[k] = v;
      }
      return Promise.resolve();
    },
  };
  return { bridge, sets, device };
}

const AQUA_DARK = THEME_VARIANTS[1];
if (AQUA_DARK === undefined) throw new Error('no aqua-dark');

describe('withThemeVariant (set, wait until applied, run, restore)', () => {
  it('runs the body with the variant applied: scheme, an explicit mode, density', async () => {
    const { bridge } = fakeBridge();
    const seen = await withThemeVariant(bridge, AQUA_DARK, () => bridge.current());
    expect(seen).toEqual({
      scheme: 'aqua',
      mode: 'dark',
      modeSetting: 'dark',
      density: 'comfortable',
    });
  });

  it('sets the variant through one set call with scheme, mode and density', async () => {
    const { bridge, sets } = fakeBridge();
    await withThemeVariant(bridge, AQUA_DARK, () => Promise.resolve());
    expect(sets[0]).toEqual({ scheme: 'aqua', mode: 'dark', density: 'comfortable' });
  });

  it('restores the theme as it was afterwards, removing the device selectors it wrote', async () => {
    const { bridge, device } = fakeBridge();
    const before = await bridge.current();
    await withThemeVariant(bridge, AQUA_DARK, () => Promise.resolve());
    expect(await bridge.current()).toEqual(before);
    expect(device).toEqual({});
  });

  it('restores a mode the device had set before (mode as before), not auto', async () => {
    const { bridge } = fakeBridge();
    await bridge.set({ mode: 'light' });
    await withThemeVariant(bridge, AQUA_DARK, () => Promise.resolve());
    expect(await bridge.current()).toEqual({
      scheme: 'base',
      mode: 'light',
      modeSetting: 'light',
      density: 'comfortable',
    });
  });

  it('restores even when the body throws, and the error still surfaces', async () => {
    const { bridge } = fakeBridge();
    const before = await bridge.current();
    await expect(
      withThemeVariant(bridge, AQUA_DARK, () => Promise.reject(new Error('axe blew up'))),
    ).rejects.toThrow('axe blew up');
    expect(await bridge.current()).toEqual(before);
  });

  it('waits until current() reports the variant before running the body', async () => {
    const { bridge } = fakeBridge();
    let lagging = 2;
    const slow: ThemeBridge = {
      set: (s) => bridge.set(s),
      async current() {
        if (lagging > 0) {
          lagging -= 1;
          return { scheme: 'base', mode: 'light', modeSetting: 'auto', density: 'comfortable' };
        }
        return bridge.current();
      },
    };
    const seen = await withThemeVariant(slow, AQUA_DARK, () => bridge.current(), { pollMs: 1 });
    expect(seen.scheme).toBe('aqua');
    expect(lagging).toBe(0);
  });

  it('fails, naming the variant, when the theme never reports it (and does not run the body)', async () => {
    const stuck: ThemeBridge = {
      set: () => Promise.resolve(),
      current: () =>
        Promise.resolve({
          scheme: 'base',
          mode: 'light',
          modeSetting: 'auto',
          density: 'comfortable',
        }),
    };
    let ran = false;
    await expect(
      withThemeVariant(
        stuck,
        AQUA_DARK,
        () => {
          ran = true;
          return Promise.resolve();
        },
        { timeoutMs: 20, pollMs: 1 },
      ),
    ).rejects.toThrow(/aqua-dark.*not applied/);
    expect(ran).toBe(false);
  });

  it('fails when the theme cannot be restored, naming what it reports instead', async () => {
    const { bridge } = fakeBridge();
    // A bridge whose set ignores removals: the variant sticks.
    const sticky: ThemeBridge = {
      current: () => bridge.current(),
      set: (s) =>
        bridge.set(
          Object.fromEntries(Object.entries(s).filter(([, v]) => v !== null && v !== 'base')),
        ),
    };
    await expect(
      withThemeVariant(sticky, AQUA_DARK, () => Promise.resolve(), { timeoutMs: 20, pollMs: 1 }),
    ).rejects.toThrow(/restore/);
  });
});
