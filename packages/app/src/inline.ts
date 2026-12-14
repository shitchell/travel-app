/**
 * Inline emphasis in names and notes (chunk 31 A5, `.ai/reports/31-post-v01-polish/spec.md`):
 * `**x**` is strong, `*x*` and `_x_` are em, and nothing else is markdown. Built as vnodes, never as
 * HTML (CSP: no `innerHTML`). A marker with no partner, or one next to a space, is shown as typed;
 * an underscore inside a word (`a_b_c`) is not a marker. `plain` is the same text with the markers
 * dropped, for accessible names and `aria-label`s.
 */
import { h } from 'preact';
import type { ComponentChildren } from 'preact';

type Span = string | { tag: 'strong' | 'em'; parts: Span[] };

/**
 * One emphasis span: its content starts and ends with a non-space (and, for `*`, a non-`*`); an
 * underscore span is not touching a letter, digit or underscore on its outer side.
 */
const SPAN =
  /\*\*(?=\S)(.+?)(?<=\S)\*\*|\*(?=[^\s*])(.+?)(?<=[^\s*])\*|(?<![\p{L}\p{N}_])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![\p{L}\p{N}_])/gu;

function spans(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(SPAN)) {
    const start = m.index;
    if (start > at) out.push(text.slice(at, start));
    const strong = m[1];
    const inner = strong ?? m[2] ?? m[3] ?? '';
    out.push({ tag: strong === undefined ? 'em' : 'strong', parts: spans(inner) });
    at = start + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const node = (s: Span): ComponentChildren =>
  typeof s === 'string' ? s : h(s.tag, null, s.parts.map(node));

const flat = (s: Span): string => (typeof s === 'string' ? s : s.parts.map(flat).join(''));

/** `text` with its emphasis as `strong`/`em` vnodes; the string itself when it has none. */
export function inline(text: string): ComponentChildren {
  const parts = spans(text);
  if (parts.every((p) => typeof p === 'string')) return text;
  return parts.map(node);
}

/** `text` with its emphasis markers dropped (what `inline(text)` reads as). */
export function plain(text: string): string {
  return spans(text).map(flat).join('');
}
