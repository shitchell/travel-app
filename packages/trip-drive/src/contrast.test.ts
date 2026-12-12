/**
 * `inspect`'s colour math (chunk 24 part 1; design:D196): CSS colour parsing, WCAG 2 relative
 * luminance and contrast ratio, the large-text threshold, and the effective background found by
 * walking an element's ancestors (computed `background-color` values, element first).
 */
import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  contrastThreshold,
  effectiveBackground,
  isLargeText,
  parseColor,
  relativeLuminance,
} from './contrast.js';

describe('parseColor', () => {
  it('reads hex (short and long), rgb() and rgba() as { r, g, b, a }', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#777777')).toEqual({ r: 119, g: 119, b: 119, a: 1 });
    expect(parseColor('rgb(0, 0, 255)')).toEqual({ r: 0, g: 0, b: 255, a: 1 });
    expect(parseColor('rgba(10, 20, 30, 0.5)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
  });

  it("reads 'transparent' as fully transparent", () => {
    expect(parseColor('transparent').a).toBe(0);
  });
});

describe('relativeLuminance', () => {
  it('is 0 for black and 1 for white', () => {
    expect(relativeLuminance(parseColor('#000'))).toBe(0);
    expect(relativeLuminance(parseColor('#fff'))).toBeCloseTo(1, 10);
  });
});

describe('contrastRatio', () => {
  it('is 21 for black on white', () => {
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
  });

  it('is about 4.48 for #777 on white (just under AA)', () => {
    expect(contrastRatio('#777', '#fff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('#777', '#fff')).toBeLessThan(4.5);
  });

  it('is 1 for a colour on itself, and the same either way round', () => {
    expect(contrastRatio('#336699', '#336699')).toBeCloseTo(1, 10);
    expect(contrastRatio('#fff', '#777')).toBeCloseTo(contrastRatio('#777', '#fff'), 10);
  });

  it('accepts parsed colours as well as CSS strings', () => {
    expect(contrastRatio(parseColor('rgb(0, 0, 0)'), parseColor('rgb(255, 255, 255)'))).toBeCloseTo(
      21,
      5,
    );
  });
});

describe('isLargeText and contrastThreshold', () => {
  it('counts 24px, or 18.66px bold (700+), as large text, with a 3:1 threshold', () => {
    expect(isLargeText(24, 400)).toBe(true);
    expect(isLargeText(18.67, 700)).toBe(true);
    expect(contrastThreshold(24, 400)).toBe(3);
  });

  it('counts 16px, and 18.66px at normal weight, as normal text, with a 4.5:1 threshold', () => {
    expect(isLargeText(16, 700)).toBe(false);
    expect(isLargeText(18.67, 400)).toBe(false);
    expect(contrastThreshold(16, 400)).toBe(4.5);
  });
});

describe('effectiveBackground', () => {
  it('skips transparent layers to the first opaque ancestor', () => {
    expect(effectiveBackground(['rgba(0, 0, 0, 0)', 'transparent', 'rgb(0, 0, 255)'])).toEqual({
      r: 0,
      g: 0,
      b: 255,
      a: 1,
    });
  });

  it("uses the element's own opaque background over its ancestors'", () => {
    expect(effectiveBackground(['rgb(255, 0, 0)', 'rgb(255, 255, 255)'])).toMatchObject({
      r: 255,
      g: 0,
      b: 0,
    });
  });

  it('falls back to white (the canvas) when every layer is transparent', () => {
    expect(effectiveBackground(['transparent', 'rgba(0, 0, 0, 0)'])).toEqual({
      r: 255,
      g: 255,
      b: 255,
      a: 1,
    });
    expect(effectiveBackground([])).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  it('composites a translucent layer over what lies beneath it', () => {
    const bg = effectiveBackground(['rgba(0, 0, 0, 0.5)', 'rgb(255, 255, 255)']);
    expect(bg.a).toBe(1);
    expect(bg.r).toBeGreaterThanOrEqual(127);
    expect(bg.r).toBeLessThanOrEqual(128);
    expect(bg.g).toBe(bg.r);
    expect(bg.b).toBe(bg.r);
  });
});
