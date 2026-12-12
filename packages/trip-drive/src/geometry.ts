/**
 * `inspect`'s sibling misalignment check (chunk 24, issue #24; design:D196): among one parent's
 * children, two whose left or top edges differ by 1-3 CSS px (a near miss; 0 is aligned, 4 and up
 * reads as deliberate, under 1 as sub-pixel rounding).
 */

/** A `getBoundingClientRect()` box in CSS px. */
export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Misalignment {
  ids: [string, string];
  edge: 'left' | 'top';
  delta: number;
}

export const NEAR_MISS_MIN = 1;
export const NEAR_MISS_MAX = 3;

/** Every pair of `boxes` (siblings) whose left or top edges are a near miss apart. */
export function findMisaligned(boxes: Box[]): Misalignment[] {
  const out: Misalignment[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a === undefined || b === undefined) continue;
      for (const [edge, d] of [
        ['left', b.x - a.x],
        ['top', b.y - a.y],
      ] as const) {
        const delta = Math.round(Math.abs(d) * 100) / 100;
        if (delta >= NEAR_MISS_MIN && delta <= NEAR_MISS_MAX) {
          out.push({ ids: [a.id, b.id], edge, delta });
        }
      }
    }
  }
  return out;
}
