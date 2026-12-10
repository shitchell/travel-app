/**
 * The widget host's per-instance plan and its own text (DESIGN §15.2 "Robustness": "each widget
 * instance sits in an error boundary that names the failing prop or setting … an unknown widget
 * renders as a placeholder that keeps its props"; "propsSchema validated before render";
 * design:D141, design:D142; spec-gate digest `.ai/c13-spec.md` W2-W6, GAP-W2, GAP-W3).
 *
 * `planInstance(instance, widgets)` decides, before any render, what the host draws for one layout
 * instance: `render` (a registered widget whose props pass its `propsSchema`), `unknown` (no widget
 * of that name: a placeholder, props kept) or `invalid` (props fail the schema: the boundary's
 * text, naming the instance id and the failing prop path). A throw while rendering goes to the same
 * boundary with `failureText(id, <message>)`.
 *
 * GAP-W2: the host's strings are one per state, for every widget: `HOST_TEXT`.
 */
import type { WidgetEntry } from '@trip/core';
import { describe, expect, it } from 'vitest';
import { HOST_TEXT, failureText, planInstance, unknownWidgetText } from './boundary.js';

const component = (): null => null;

function entry(name: string, propsSchema?: unknown): WidgetEntry {
  const spec = {
    name,
    version: 1,
    consumes: [],
    ...(propsSchema === undefined ? {} : { propsSchema }),
  };
  return { spec, component, plugin: 'test' };
}

const LIMITED = entry('Limited', {
  type: 'object',
  properties: { limit: { type: 'integer', minimum: 1 } },
  additionalProperties: false,
});
const PLAIN = entry('Plain');
const WIDGETS = [LIMITED, PLAIN];

const inst = (id: string, w: string, props: Record<string, unknown> = {}) => ({
  page: 'home',
  id,
  w,
  props,
});

describe('planInstance: a registered widget whose props pass (W2)', () => {
  it('renders with its props, the entry it found and nothing else', () => {
    const plan = planInstance(inst('top', 'Limited', { limit: 3 }), WIDGETS);
    expect(plan).toEqual({ kind: 'render', entry: LIMITED, props: { limit: 3 } });
  });

  it('a widget with no propsSchema renders whatever props it has', () => {
    const plan = planInstance(inst('p', 'Plain', { any: ['thing'] }), WIDGETS);
    expect(plan).toEqual({ kind: 'render', entry: PLAIN, props: { any: ['thing'] } });
  });
});

describe('planInstance: props failing propsSchema go to the boundary (W2, GAP-W2)', () => {
  it('a prop of the wrong value names the instance and the prop path /limit', () => {
    const plan = planInstance(inst('top', 'Limited', { limit: 0 }), WIDGETS);
    expect(plan).toMatchObject({ kind: 'invalid', id: 'top', path: '/limit' });
    if (plan.kind !== 'invalid') throw new Error('not invalid');
    expect(plan.message.startsWith(failureText('top', '/limit'))).toBe(true);
  });

  it('a prop the schema does not allow names that prop as the path', () => {
    const plan = planInstance(inst('top', 'Limited', { nope: 1 }), WIDGETS);
    expect(plan).toMatchObject({ kind: 'invalid', id: 'top', path: '/nope' });
  });

  it('the boundary text names the instance id and the path, in the host wording', () => {
    const plan = planInstance(inst('side-list', 'Limited', { limit: 'x' }), WIDGETS);
    if (plan.kind !== 'invalid') throw new Error(`expected invalid, got ${plan.kind}`);
    expect(plan.message).toContain('This widget failed: side-list');
    expect(plan.message).toContain('/limit');
  });
});

describe('planInstance: an unknown widget is a placeholder that keeps its props (W4)', () => {
  it('names the widget type and carries the props unchanged', () => {
    const props = { deep: { list: [1, 2] }, flag: true };
    const given = structuredClone(props);
    const plan = planInstance(inst('ghost', 'NoSuchWidget', given), WIDGETS);
    expect(plan).toEqual({ kind: 'unknown', id: 'ghost', w: 'NoSuchWidget', props });
    expect(given).toEqual(props);
  });

  it('a name differing only in case is still unknown', () => {
    expect(planInstance(inst('x', 'limited'), WIDGETS).kind).toBe('unknown');
  });
});

describe("the host's own text (GAP-W2, GAP-SF1, W6, S5)", () => {
  it('failureText is "This widget failed: <id> · <detail>"', () => {
    expect(failureText('trips', 'boom')).toBe('This widget failed: trips · boom');
  });

  it("unknownWidgetText names the widget type it couldn't find", () => {
    expect(unknownWidgetText('NoSuchWidget')).toContain('NoSuchWidget');
  });

  it('HOST_TEXT holds the one string per host state the journeys read', () => {
    expect(HOST_TEXT.empty).toBe('Nothing here yet');
    expect(HOST_TEXT.badLayout.startsWith('The stored layout is invalid')).toBe(true);
    expect(HOST_TEXT.safeMode).toBe('Safe mode: defaults only');
    expect(HOST_TEXT.leaveSafe).toBe('Leave safe mode');
    expect(HOST_TEXT.invalidJson).toBe('Invalid JSON');
  });
});
