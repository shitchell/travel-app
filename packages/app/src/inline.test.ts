/**
 * Chunk 31 A5 (`.ai/reports/31-post-v01-polish/spec.md`): inline emphasis in names and notes.
 * `inline(text)` builds vnodes (never HTML: CSP) for `**x**` (strong) and `*x*` / `_x_` (em), and
 * nothing else; `plain(text)` is the same text with the markers dropped, for accessible names and
 * `aria-label`s. Unbalanced markers stay as typed in both.
 */
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { inline, plain } from './inline.js';

type Obj = Record<string, unknown>;
interface El {
  tag: string;
  props: Obj;
  children: (El | string)[];
}

function tree(node: unknown): (El | string)[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(tree);
  const v = node as VNode<Obj>;
  if (typeof v.type === 'function') return tree((v.type as (p: Obj) => unknown)(v.props));
  const { children, ...props } = v.props;
  return [{ tag: v.type, props, children: tree(children) }];
}
const textOf = (nodes: (El | string)[]): string =>
  nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');
const els = (nodes: (El | string)[]): El[] =>
  nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...els(n.children)]));
/** The tree as compact markup, e.g. `a <strong>b</strong>`, to compare shapes. */
const shape = (nodes: (El | string)[]): string =>
  nodes
    .map((n) => (typeof n === 'string' ? n : `<${n.tag}>${shape(n.children)}</${n.tag}>`))
    .join('');

const render = (text: string) => tree(inline(text));

describe('inline: emphasis markers become vnodes', () => {
  it('**x** is <strong>x</strong>', () => {
    expect(shape(render('a **b** c'))).toBe('a <strong>b</strong> c');
  });

  it('*x* is <em>x</em>', () => {
    expect(shape(render('a *b* c'))).toBe('a <em>b</em> c');
  });

  it('_x_ is <em>x</em>', () => {
    expect(shape(render('a _b_ c'))).toBe('a <em>b</em> c');
  });

  it('several spans in one text each render', () => {
    expect(shape(render('**a** and *b* and _c_'))).toBe(
      '<strong>a</strong> and <em>b</em> and <em>c</em>',
    );
  });

  it('text with no markers is one plain string, no elements', () => {
    const out = render('Plain daypack');
    expect(els(out)).toEqual([]);
    expect(textOf(out)).toBe('Plain daypack');
  });
});

describe('inline: unbalanced markers are shown as typed', () => {
  it.each(['Odd **bag', 'a * b', 'trailing *', '_lead only', '**', 'x ** y'])(
    '%j renders as typed, with no emphasis',
    (text) => {
      const out = render(text);
      expect(els(out)).toEqual([]);
      expect(textOf(out)).toBe(text);
    },
  );

  it('an underscore inside a word is not emphasis (an id like a_b_c reads as typed)', () => {
    const out = render('file_name_here');
    expect(els(out)).toEqual([]);
    expect(textOf(out)).toBe('file_name_here');
  });
});

describe('inline: no other markdown, no HTML parsing', () => {
  it('HTML in the text stays text: no element is built from it', () => {
    const out = render('<b>x</b> <img src=y>');
    expect(els(out)).toEqual([]);
    expect(textOf(out)).toBe('<b>x</b> <img src=y>');
  });

  it.each(['# Heading', '[a](https://example.org)', '`code`', '~~gone~~', '- item'])(
    '%j (other markdown) renders as typed',
    (text) => {
      const out = render(text);
      expect(els(out)).toEqual([]);
      expect(textOf(out)).toBe(text);
    },
  );

  it('builds no element with dangerouslySetInnerHTML', () => {
    const all = els(render('**a** *b* _c_ <i>d</i>'));
    for (const e of all) expect(e.props).not.toHaveProperty('dangerouslySetInnerHTML');
  });
});

describe('plain: the text with the markers stripped, for accessible names', () => {
  it.each([
    ['**Big** tote', 'Big tote'],
    ['Keep *dry* and _flat_', 'Keep dry and flat'],
    ['Plain daypack', 'Plain daypack'],
    ['Odd **bag', 'Odd **bag'],
    ['file_name_here', 'file_name_here'],
  ])('plain(%j) is %j', (text, expected) => {
    expect(plain(text)).toBe(expected);
  });

  it("plain(text) equals the rendered text's content", () => {
    for (const t of ['**a** and *b* and _c_', 'a * b', 'Pack **snacks**']) {
      expect(plain(t)).toBe(textOf(render(t)));
    }
  });
});
