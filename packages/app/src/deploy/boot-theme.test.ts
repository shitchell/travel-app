/**
 * The no-flash part of the inline boot script (chunk 44, plan C24; spec
 * `.ai/reports/44-themes-spec.md` S7). `BOOT_SCRIPT` is extended, still one inline script and one
 * CSP sha256. Its new first part, run before any module:
 *
 * - reads `localStorage['trip.theme.v1']` = `{v: 1, mode: 'auto'|'light'|'dark', light: {<var>:
 *   value}, dark: {…}}` inside `try` (absent, unparsable, wrong `v`, storage blocked: nothing);
 * - picks light or dark (the stored mode; `matchMedia('(prefers-color-scheme: dark)')` for auto);
 * - sets each entry with `document.documentElement.style.setProperty(name, value)` only when the
 *   name matches `^--[A-Za-z0-9_-]+$` and the value is a string with none of `;{}`;
 * - sets `data-mode` and `style.colorScheme` on `<html>`;
 * - `performance.mark('trip:theme-boot', {detail: {mode, surface}})`, surface the applied
 *   `--color-surface` or null.
 *
 * Run here in its own context on fakes (as `allowlist.test.ts` runs the error handler).
 */
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  BOOT_SCRIPT,
  buildAllowlist,
  buildCsp,
  hashBootScript,
  parseDeployConfig,
} from './index.js';

const KEY = 'trip.theme.v1';

const CACHE = {
  v: 1,
  mode: 'dark',
  light: { '--color-surface': '#e6f7fb', '--color-text': '#102a33' },
  dark: { '--color-surface': '#0b2530', '--color-text': '#e3f4f8' },
};

interface Env {
  set: [string, string][];
  attrs: Record<string, string>;
  dataset: Record<string, string>;
  style: { colorScheme?: string };
  marks: { name: string; opts: unknown }[];
  /** Fires a load error at `target` through the listener the script added, if any. */
  fireError(target: unknown): void;
  /** Whether #app's content was replaced (the module-load error handler ran). */
  replaced: unknown[][];
}

interface Opts {
  /** The stored string under KEY; undefined: no entry. */
  stored?: string;
  /** What `matchMedia('(prefers-color-scheme: dark)').matches` says. */
  osDark?: boolean;
  /** localStorage access throws (storage blocked). */
  blocked?: boolean;
  /** Leave out localStorage, matchMedia and performance entirely (the old stubs' shape). */
  bare?: boolean;
  /** `location.hash` (default `#/`). */
  hash?: string;
}

/** Runs BOOT_SCRIPT on fakes; returns what it did. Throws if the script throws. */
function boot(opts: Opts = {}): Env {
  const env: Env = {
    set: [],
    attrs: {},
    dataset: {},
    style: {},
    marks: [],
    replaced: [],
    fireError: () => undefined,
  };
  const style = {
    setProperty(name: string, value: string): void {
      env.set.push([name, value]);
    },
    set colorScheme(v: string) {
      env.style.colorScheme = v;
    },
    get colorScheme(): string {
      return env.style.colorScheme ?? '';
    },
  };
  const html = {
    style,
    dataset: env.dataset,
    setAttribute(name: string, value: string): void {
      env.attrs[name] = value;
    },
    getAttribute: (name: string): string | null => env.attrs[name] ?? null,
  };
  const app = {
    replaceChildren: (...nodes: unknown[]): void => {
      env.replaced.push(nodes);
    },
  };
  const document = {
    documentElement: html,
    getElementById: (id: string) => (id === 'app' ? app : null),
    createElement: () => ({ hash: '#/safe' }),
  };
  let onError: ((e: { target: unknown }) => void) | undefined;
  const ctx: Record<string, unknown> = {
    document,
    location: { hash: opts.hash ?? '#/', pathname: '/', search: '' },
    history: { replaceState: (): void => undefined },
    addEventListener: (_type: string, fn: (e: { target: unknown }) => void): void => {
      onError = fn;
    },
    JSON,
  };
  if (opts.bare !== true) {
    const store: Record<string, unknown> = {
      getItem: (k: string): string | null =>
        k === KEY && opts.stored !== undefined ? opts.stored : null,
    };
    if (opts.stored !== undefined) store[KEY] = opts.stored;
    if (opts.blocked === true) {
      Object.defineProperty(ctx, 'localStorage', {
        get(): never {
          throw new Error('SecurityError: storage is blocked');
        },
      });
    } else {
      ctx['localStorage'] = store;
    }
    ctx['matchMedia'] = (q: string) => ({
      matches: /prefers-color-scheme:\s*dark/.test(q) ? opts.osDark === true : false,
      media: q,
    });
    ctx['performance'] = {
      mark: (name: string, o: unknown): void => {
        env.marks.push({ name, opts: o });
      },
    };
  }
  ctx['window'] = ctx;
  runInNewContext(BOOT_SCRIPT, ctx);
  env.fireError = (target) => onError?.({ target });
  return env;
}

const mode = (env: Env): string | undefined => env.attrs['data-mode'] ?? env.dataset['mode'];
const vars = (env: Env): Record<string, string> => Object.fromEntries(env.set);
const themeMark = (env: Env) => env.marks.find((m) => m.name === 'trip:theme-boot');

describe('S7: the boot script applies a valid trip.theme.v1 cache before first paint', () => {
  it('stored mode dark: sets every dark var on <html>', () => {
    const env = boot({ stored: JSON.stringify(CACHE) });
    expect(vars(env)).toEqual(CACHE.dark);
  });

  it('sets data-mode and color-scheme to the mode it applied', () => {
    const env = boot({ stored: JSON.stringify(CACHE) });
    expect(mode(env)).toBe('dark');
    expect(env.style.colorScheme).toBe('dark');
  });

  it('stored mode light wins over a dark OS', () => {
    const env = boot({ stored: JSON.stringify({ ...CACHE, mode: 'light' }), osDark: true });
    expect(vars(env)).toEqual(CACHE.light);
    expect(mode(env)).toBe('light');
    expect(env.style.colorScheme).toBe('light');
  });

  it('stored mode auto follows matchMedia: dark OS → dark vars', () => {
    const env = boot({ stored: JSON.stringify({ ...CACHE, mode: 'auto' }), osDark: true });
    expect(vars(env)).toEqual(CACHE.dark);
    expect(mode(env)).toBe('dark');
  });

  it('stored mode auto follows matchMedia: light OS → light vars', () => {
    const env = boot({ stored: JSON.stringify({ ...CACHE, mode: 'auto' }), osDark: false });
    expect(vars(env)).toEqual(CACHE.light);
    expect(mode(env)).toBe('light');
  });

  it('marks trip:theme-boot with {mode, surface}, surface the applied --color-surface', () => {
    const env = boot({ stored: JSON.stringify(CACHE) });
    const mark = themeMark(env);
    expect(mark).toBeDefined();
    expect((mark?.opts as { detail: unknown }).detail).toEqual({
      mode: 'dark',
      surface: '#0b2530',
    });
  });

  it('marks surface null when the cache has no --color-surface for the mode', () => {
    const env = boot({
      stored: JSON.stringify({ v: 1, mode: 'light', light: { '--color-text': '#111' }, dark: {} }),
    });
    expect((themeMark(env)?.opts as { detail: unknown }).detail).toEqual({
      mode: 'light',
      surface: null,
    });
  });
});

describe('S7: what the boot script refuses (never throws)', () => {
  it.each(['color-surface', '--a;b', '--x y', '--x}', '-x', '--', 'background'])(
    'skips the bad name %j and still applies the good entries',
    (name) => {
      const cache = { v: 1, mode: 'light', light: { [name]: '#123', '--color-text': '#111' } };
      const env = boot({ stored: JSON.stringify(cache) });
      expect(vars(env)).toEqual({ '--color-text': '#111' });
    },
  );

  it.each(['#fff; background: url(x)', '#fff}', '{#fff', 'a;b'])(
    'skips the value %j and still applies the good entries',
    (value) => {
      const cache = {
        v: 1,
        mode: 'light',
        light: { '--color-surface': value, '--color-text': '#111' },
      };
      const env = boot({ stored: JSON.stringify(cache) });
      expect(vars(env)).toEqual({ '--color-text': '#111' });
    },
  );

  it('skips a non-string value', () => {
    const cache = { v: 1, mode: 'light', light: { '--line-height': 1.5, '--color-text': '#111' } };
    const env = boot({ stored: JSON.stringify(cache) });
    expect(vars(env)).toEqual({ '--color-text': '#111' });
  });

  it.each([
    ['malformed JSON', '{"v":1,"mode":"dark","dark":{'],
    ['the wrong v', JSON.stringify({ ...CACHE, v: 2 })],
    ['JSON null', 'null'],
    ['a JSON string', '"dark"'],
    ['the mode map not an object', JSON.stringify({ v: 1, mode: 'dark', dark: 'x' })],
  ])('%s: sets nothing and does not throw', (_what, stored) => {
    let env: Env | undefined;
    expect(() => {
      env = boot({ stored });
    }).not.toThrow();
    expect(env?.set).toEqual([]);
  });

  it('a missing key: sets nothing and does not throw', () => {
    let env: Env | undefined;
    expect(() => {
      env = boot({});
    }).not.toThrow();
    expect(env?.set).toEqual([]);
  });

  it('blocked storage (localStorage throws): sets nothing and does not throw', () => {
    let env: Env | undefined;
    expect(() => {
      env = boot({ blocked: true, stored: JSON.stringify(CACHE) });
    }).not.toThrow();
    expect(env?.set).toEqual([]);
  });

  it.each(['#/safe', '#/safe/', '#/safe/p/settings/ui-theme', '#/safe/t/a'])(
    'on the safe route %j: applies nothing from the cache (review SC-1)',
    (hash) => {
      const env = boot({ hash, stored: JSON.stringify(CACHE) });
      expect(env.set).toEqual([]);
      expect(mode(env)).toBeUndefined();
      expect(env.style.colorScheme).toBeUndefined();
      expect(themeMark(env)).toBeUndefined();
    },
  );

  it.each(['#/p/settings', '#/safety', '#/t/safe'])(
    'on the route %j (not safe mode): applies the cache',
    (hash) => {
      const env = boot({ hash, stored: JSON.stringify(CACHE) });
      expect(vars(env)).toEqual(CACHE.dark);
    },
  );

  it('on the safe route, the module-load error handler is still installed', () => {
    const env = boot({ hash: '#/safe', stored: JSON.stringify(CACHE) });
    env.fireError({ tagName: 'SCRIPT', type: 'module' });
    expect(env.replaced).toHaveLength(1);
  });

  it('no localStorage, matchMedia or performance at all: does not throw', () => {
    expect(() => boot({ bare: true })).not.toThrow();
  });
});

describe('S7: the module-load error handler still works alongside the theme part', () => {
  const module = { tagName: 'SCRIPT', type: 'module' };

  it('with a theme applied, a failed module load still shows the safe-mode message', () => {
    const env = boot({ stored: JSON.stringify(CACHE) });
    expect(vars(env)['--color-surface']).toBe('#0b2530');
    env.fireError(module);
    expect(env.replaced).toHaveLength(1);
  });

  it('with blocked storage, the error handler is still installed', () => {
    const env = boot({ blocked: true });
    env.fireError(module);
    expect(env.replaced).toHaveLength(1);
  });

  it('an image load error is still ignored', () => {
    const env = boot({ stored: JSON.stringify(CACHE) });
    env.fireError({ tagName: 'IMG', type: '' });
    expect(env.replaced).toEqual([]);
  });
});

describe('S7: one inline script, one CSP hash', () => {
  it('the boot script carries the theme part, first', () => {
    expect(BOOT_SCRIPT).toContain(KEY);
    expect(BOOT_SCRIPT.indexOf(KEY)).toBeLessThan(BOOT_SCRIPT.indexOf("addEventListener('error'"));
  });

  it("script-src names exactly one 'sha256-…', the extended boot script's own", () => {
    const hash = hashBootScript(BOOT_SCRIPT);
    const csp = buildCsp(buildAllowlist(parseDeployConfig({}), []), hash);
    const named = [...csp.matchAll(/'sha256-([^']+)'/g)].map((m) => m[1]);
    expect(named).toEqual([hash]);
    expect(BOOT_SCRIPT).toContain('trip:theme-boot');
  });

  it('still carries no host and no network call', () => {
    expect(BOOT_SCRIPT).not.toMatch(/https?:|wss?:|\/\/|fetch\(|XMLHttpRequest|import\(/);
  });

  it('never writes a style attribute string or a <style> element', () => {
    expect(BOOT_SCRIPT).not.toMatch(
      /cssText|setAttribute\(\s*['"]style|createElement\(\s*['"]style/,
    );
  });
});
