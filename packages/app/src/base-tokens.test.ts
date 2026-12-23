/**
 * The base stylesheet's tokens (chunk 26, issue #26, spec Part D1; DESIGN §15.8; design:D165,
 * design:D166): `defaults/settings/theme-tokens.json` registers the css-token settings the base
 * stylesheet is built on: the colours (each with a light and a dark value), a system-UI font
 * stack, a type scale, a line height, a spacing scale, a radius, a content max width and the tap
 * target size. Every text/background pair the stylesheet uses meets WCAG AA (4.5:1) in both modes;
 * the focus ring meets the non-text 3:1 against the surfaces it is drawn on (WCAG 1.4.11).
 *
 * Var names follow DESIGN §15.8 where it names one (`--font-body`, `--size-hit-target`,
 * `--color-accent`); the rest are this chunk's choice. The contrast math is WCAG 2.x relative
 * luminance, computed here (the app package does not depend on trip-drive's `contrast.ts`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FILE = join(ROOT, 'defaults', 'settings', 'theme-tokens.json');

type Obj = Record<string, unknown>;
type Mode = 'light' | 'dark';
const MODES: Mode[] = ['light', 'dark'];

/** The registered css-token entries, by CSS var. */
function byVar(): Map<string, Obj> {
  const json = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, Obj>;
  return new Map(Object.values(json).map((t) => [String(t['var']), t]));
}

function token(v: string): Obj {
  const t = byVar().get(v);
  if (t === undefined)
    throw new Error(`${v} is not registered in defaults/settings/theme-tokens.json`);
  return t;
}

/** A colour token's value in a mode. */
function color(v: string, mode: Mode): string {
  const d = token(v)['default'] as Obj;
  const c = d[mode];
  if (typeof c !== 'string') throw new Error(`${v} has no ${mode} value`);
  return c;
}

/** A length token's default in px (`px` or `rem`/`em` at 16px). */
function px(v: string): number {
  const d = token(v)['default'];
  if (typeof d !== 'string') throw new Error(`${v} has no single default`);
  const m = /^(-?[\d.]+)(px|rem|em)$/.exec(d.trim());
  if (m === null) throw new Error(`${v}: cannot read ${d} as px or rem`);
  return parseFloat(m[1] ?? 'NaN') * (m[2] === 'px' ? 1 : 16);
}

/** `#rgb`, `#rrggbb` or `rgb(r, g, b)` to [r, g, b]. */
function rgb(css: string): [number, number, number] {
  const s = css.trim().toLowerCase();
  let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (m !== null)
    return [m[1], m[2], m[3]].map((h) => parseInt((h ?? '').repeat(2), 16)) as [
      number,
      number,
      number,
    ];
  m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(s);
  if (m !== null)
    return [m[1], m[2], m[3]].map((h) => parseInt(h ?? '', 16)) as [number, number, number];
  m = /^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)$/.exec(s);
  if (m !== null) return [m[1], m[2], m[3]].map((n) => Number(n)) as [number, number, number];
  throw new Error(`cannot parse colour ${css}`);
}

function luminance(css: string): number {
  const [r, g, b] = rgb(css).map((c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const COLORS = [
  '--color-surface',
  '--color-surface-raised',
  '--color-text',
  '--color-muted',
  '--color-border',
  '--color-accent',
  '--color-on-accent',
  '--color-focus',
  '--color-alert-bg',
  '--color-alert-text',
];

/** The registry's entries by setting key. */
function byKey(): Record<string, Obj> {
  return JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, Obj>;
}

/**
 * The contrast pairs, read from the registry (chunk 44 S4, R7-04: one list, DRY): each colour
 * token's `contrast_with` keys, at its `contrast_min` (default 4.5). As CSS vars, `[fg, bg, min]`.
 */
function pairs(): [string, string, number][] {
  const reg = byKey();
  const out: [string, string, number][] = [];
  for (const t of Object.values(reg)) {
    const against = t['contrast_with'];
    if (against === undefined) continue;
    const min = typeof t['contrast_min'] === 'number' ? t['contrast_min'] : 4.5;
    for (const key of against as string[])
      out.push([String(t['var']), String(reg[key]?.['var']), min]);
  }
  return out;
}

/**
 * The pairs the registry must declare at least (spec S4; the old `TEXT_PAIRS` plus the focus
 * ring), each with the highest minimum it may declare.
 */
const REQUIRED_PAIRS: [string, string, number][] = [
  ['--color-text', '--color-surface', 4.5],
  ['--color-text', '--color-surface-raised', 4.5],
  ['--color-muted', '--color-surface', 4.5],
  ['--color-muted', '--color-surface-raised', 4.5],
  ['--color-accent', '--color-surface', 4.5],
  ['--color-accent', '--color-surface-raised', 4.5],
  ['--color-on-accent', '--color-accent', 4.5],
  ['--color-alert-text', '--color-alert-bg', 4.5],
  ['--color-focus', '--color-surface', 3],
  ['--color-focus', '--color-surface-raised', 3],
];

describe('D1: the base colour tokens', () => {
  it.each(COLORS)('%s is a color token with a light and a dark value', (v) => {
    const t = token(v);
    expect(t['type']).toBe('css-token');
    expect(t['token_kind']).toBe('color');
    expect(t['qualifiers']).toContain('mode');
    for (const mode of MODES) expect(() => rgb(color(v, mode))).not.toThrow();
  });

  it.each(COLORS.filter((v) => v !== '--color-surface' && v !== '--color-text'))(
    '%s differs between light and dark',
    (v) => {
      expect(color(v, 'dark')).not.toBe(color(v, 'light'));
    },
  );

  it('the raised surface (the bar) is distinguishable from the page surface in both modes', () => {
    for (const mode of MODES)
      expect(color('--color-surface-raised', mode), mode).not.toBe(color('--color-surface', mode));
  });
});

describe('S4: the contrast pairs live in the registry (contrast_with, contrast_min)', () => {
  it('every contrast_with names a registered color token', () => {
    const reg = byKey();
    let named = 0;
    for (const [key, t] of Object.entries(reg)) {
      const against = t['contrast_with'];
      if (against === undefined) continue;
      expect(t['token_kind'], `${key} declares contrast_with`).toBe('color');
      expect(Array.isArray(against), `${key}.contrast_with is a list`).toBe(true);
      for (const other of against as unknown[]) {
        named++;
        expect(typeof other, `${key} → ${String(other)}`).toBe('string');
        expect(reg[String(other)]?.['type'], `${key} → ${String(other)}`).toBe('css-token');
        expect(reg[String(other)]?.['token_kind'], `${key} → ${String(other)}`).toBe('color');
      }
    }
    expect(named).toBeGreaterThan(0);
  });

  it('every contrast_min, where set, is a number of at least 3 (and the focus ring sets one)', () => {
    const mins = Object.entries(byKey()).filter(([, t]) => t['contrast_min'] !== undefined);
    expect(mins.map(([key]) => key)).toContain('theme.color.focus');
    const bad = mins.filter(
      ([, t]) => typeof t['contrast_min'] !== 'number' || t['contrast_min'] < 3,
    );
    expect(bad.map(([key]) => key)).toEqual([]);
  });

  it.each(REQUIRED_PAIRS)('the registry declares %s on %s (min at most %d)', (fg, bg, most) => {
    const found = pairs().find(([f, b]) => f === fg && b === bg);
    expect(found, `${fg} on ${bg}`).toBeDefined();
    expect(found?.[2]).toBeLessThanOrEqual(most);
  });
});

describe('D1/S4: every registry pair reaches its minimum in both modes', () => {
  for (const mode of MODES) {
    it(`${mode}: every pair meets its contrast_min`, () => {
      const all = pairs();
      expect(all.length).toBeGreaterThanOrEqual(REQUIRED_PAIRS.length);
      for (const [fg, bg, min] of all)
        expect(contrast(color(fg, mode), color(bg, mode)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(
          min,
        );
    });
  }
});

describe('D1: font, type scale and line height', () => {
  it('--font-body is a font token holding a system UI stack', () => {
    const t = token('--font-body');
    expect(t['token_kind']).toBe('font');
    expect(String(t['default'])).toMatch(/system-ui/);
    expect(String(t['default'])).toMatch(/sans-serif\s*$/);
  });

  const SCALE = [
    '--font-size-sm',
    '--font-size-body',
    '--font-size-h3',
    '--font-size-h2',
    '--font-size-h1',
  ];

  it.each(SCALE)('%s is a length token', (v) => {
    expect(token(v)['token_kind']).toBe('length');
    expect(px(v)).toBeGreaterThan(0);
  });

  it('the type scale strictly increases: sm < body < h3 < h2 < h1', () => {
    const sizes = SCALE.map(px);
    for (let i = 1; i < sizes.length; i++)
      expect(sizes[i], `${SCALE[i] ?? ''} > ${SCALE[i - 1] ?? ''}`).toBeGreaterThan(
        sizes[i - 1] ?? Infinity,
      );
  });

  it('the body size is at least 16px (readable on a phone)', () => {
    expect(px('--font-size-body')).toBeGreaterThanOrEqual(16);
  });

  it('--line-height is a unitless number token between 1.3 and 1.8', () => {
    const t = token('--line-height');
    expect(t['token_kind']).toBe('number');
    const n = Number(t['default']);
    expect(n).toBeGreaterThanOrEqual(1.3);
    expect(n).toBeLessThanOrEqual(1.8);
  });
});

describe('D1: spacing, radius, content width and tap target', () => {
  const SPACE = ['--space-1', '--space-2', '--space-3'];

  it.each(SPACE)('%s is a length token', (v) => {
    expect(token(v)['token_kind']).toBe('length');
  });

  it('the spacing scale strictly increases: --space-1 < --space-2 < --space-3', () => {
    const s = SPACE.map(px);
    expect(s[0]).toBeGreaterThan(0);
    expect(s[1]).toBeGreaterThan(s[0] ?? Infinity);
    expect(s[2]).toBeGreaterThan(s[1] ?? Infinity);
  });

  it('--radius is a positive length token', () => {
    expect(token('--radius')['token_kind']).toBe('length');
    expect(px('--radius')).toBeGreaterThan(0);
  });

  it('--content-max is a length token between 480px and 1200px', () => {
    expect(token('--content-max')['token_kind']).toBe('length');
    expect(px('--content-max')).toBeGreaterThanOrEqual(480);
    expect(px('--content-max')).toBeLessThanOrEqual(1200);
  });

  it('--size-hit-target is a length token of at least 44px', () => {
    expect(token('--size-hit-target')['token_kind']).toBe('length');
    expect(px('--size-hit-target')).toBeGreaterThanOrEqual(44);
  });
});
