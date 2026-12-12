/**
 * `inspect`'s colour math (chunk 24, issue #24; design:D196): CSS colour parsing (the forms
 * Chromium's computed styles print, plus hex), WCAG 2 relative luminance and contrast ratio, the
 * large-text threshold, and the effective background behind an element.
 */

/** A colour: channels 0-255, alpha 0-1. */
export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };

function hex(css: string): RGBA | undefined {
  const m = /^#([0-9a-f]{3,8})$/i.exec(css);
  const digits = m?.[1];
  if (digits === undefined || ![3, 4, 6, 8].includes(digits.length)) return undefined;
  const full = digits.length <= 4 ? digits.replace(/./g, (d) => d + d) : digits;
  const byte = (i: number): number => parseInt(full.slice(i * 2, i * 2 + 2), 16);
  return { r: byte(0), g: byte(1), b: byte(2), a: full.length === 8 ? byte(3) / 255 : 1 };
}

/** One channel: a number (0-255) or a percentage. */
function channel(raw: string, scale: number): number {
  return raw.endsWith('%') ? (parseFloat(raw) / 100) * scale : parseFloat(raw);
}

function alpha(raw: string | undefined): number {
  if (raw === undefined) return 1;
  return raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
}

/** Parses `#rgb[a]`, `#rrggbb[aa]`, `rgb()`/`rgba()` (comma or space syntax), `color(srgb …)`
 * and `transparent`; throws on anything else. */
export function parseColor(css: string): RGBA {
  const s = css.trim().toLowerCase();
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const fromHex = hex(s);
  if (fromHex !== undefined) return fromHex;
  const fn = /^(rgba?|color)\((.*)\)$/.exec(s);
  if (fn !== null) {
    const [, name, body = ''] = fn;
    const [main = '', slash] = body.split('/');
    let parts = main.split(/[\s,]+/).filter((p) => p !== '');
    if (name === 'color') {
      if (parts[0] !== 'srgb') throw new Error(`unsupported colour space: ${css}`);
      parts = parts.slice(1).map((p) => String(channel(p, 1) * 255));
    }
    const [r, g, b, a4] = parts;
    if (r !== undefined && g !== undefined && b !== undefined) {
      return {
        r: channel(r, 255),
        g: channel(g, 255),
        b: channel(b, 255),
        a: alpha(slash?.trim() ?? a4),
      };
    }
  }
  throw new Error(`unreadable colour: ${css}`);
}

function linear(c8: number): number {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2 relative luminance (alpha ignored). */
export function relativeLuminance(c: RGBA): number {
  return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
}

/** `top` composited over the opaque `under`. */
function over(top: RGBA, under: RGBA): RGBA {
  const mix = (t: number, u: number): number => t * top.a + u * (1 - top.a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

/** The WCAG contrast ratio (1-21); a translucent foreground is composited over `bg` first. */
export function contrastRatio(fg: RGBA | string, bg: RGBA | string): number {
  const b = typeof bg === 'string' ? parseColor(bg) : bg;
  const opaqueBg = b.a >= 1 ? b : over(b, WHITE);
  const f = typeof fg === 'string' ? parseColor(fg) : fg;
  const opaqueFg = f.a >= 1 ? f : over(f, opaqueBg);
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(opaqueBg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** WCAG large text: 24px (18pt) and up, or 18.66px (14pt) and up at weight 700 or more. */
export function isLargeText(px: number, weight: number): boolean {
  return px >= 24 || (px >= 18.66 && weight >= 700);
}

/** The AA minimum contrast for text of this size and weight. */
export function contrastThreshold(px: number, weight: number): 3 | 4.5 {
  return isLargeText(px, weight) ? 3 : 4.5;
}

/**
 * The opaque background behind an element, from computed `background-color` values element
 * first, then each ancestor's: layers are composited from the canvas (white) up.
 */
export function effectiveBackground(chain: string[]): RGBA {
  let bg = WHITE;
  for (const css of [...chain].reverse()) {
    const layer = parseColor(css);
    if (layer.a <= 0) continue;
    bg = layer.a >= 1 ? { ...layer, a: 1 } : over(layer, bg);
  }
  return bg;
}
