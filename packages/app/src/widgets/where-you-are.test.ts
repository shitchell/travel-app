/**
 * Stuff To Do's "Where you are" (chunk 47 review UX47-3): drawn only when some place has
 * coordinates, its first option "Where I am now".
 */
import { loadPlugins } from '@trip/core';
import type { ComponentChildren, VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { HostContext, WidgetProps } from '../host/types.js';
import { register } from './index.js';

type Obj = Record<string, unknown>;

function render(places: { id: string; name: string }[]): unknown[] {
  const w = loadPlugins([{ name: 'app-widgets', register }])
    .widgets()
    .find((x) => x.spec.name === 'WhereYouAre');
  if (w === undefined) throw new Error('no WhereYouAre');
  const ctx = { where: { places, override: undefined, set: () => undefined } };
  const component = w.component as (p: WidgetProps) => ComponentChildren;
  const out = component({
    id: 'w',
    page: 'active-todos',
    props: {},
    ctx: ctx as unknown as HostContext,
  });
  return out === null || out === undefined ? [] : [out];
}

/** The text of every `option` under `node`. */
function options(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(options);
  if (node === null || typeof node !== 'object') return [];
  const v = node as VNode<Obj>;
  const kids = options(v.props['children']);
  if (v.type !== 'option') return kids;
  const c = v.props['children'];
  return [typeof c === 'string' ? c : '', ...kids];
}

describe('UX47-3: "Where you are"', () => {
  it('is not drawn when no place has coordinates', () => {
    expect(render([])).toEqual([]);
  });

  it('with a place, offers "Where I am now" then the place', () => {
    expect(options(render([{ id: 'lh', name: 'Lighthouse point' }]))).toEqual([
      'Where I am now',
      'Lighthouse point',
    ]);
  });
});
