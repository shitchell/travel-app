/**
 * The widget host's per-instance plan and its own text (DESIGN §15.2 "Robustness"; design:D141,
 * design:D142; spec-gate digest `.ai/c13-spec.md` W2-W6, GAP-W2, GAP-W3). Pure: decides, before
 * any render, whether an instance renders, is a placeholder (unknown widget, props kept) or goes to
 * the error boundary (props failing its `propsSchema`).
 */
import type { WidgetEntry } from '@trip/core';
import { checkProps } from './props-schema.js';

/** The host's one string per state, for every widget (GAP-W2, GAP-SF1, W6, S5). */
export const HOST_TEXT = {
  empty: 'Nothing here yet',
  badLayout: 'The stored layout is invalid, so the default layout is shown',
  safeMode: 'Safe mode: defaults only',
  leaveSafe: 'Leave safe mode',
  invalidJson: 'Invalid JSON',
} as const;

/** The boundary's text: "This widget failed: <id> · <detail>" (GAP-W2). */
export function failureText(id: string, detail: string): string {
  return `This widget failed: ${id} · ${detail}`;
}

/** The placeholder's text for a widget type nothing registered (W4). */
export function unknownWidgetText(w: string): string {
  return `Unknown widget: ${w}`;
}

/** One layout instance as the host plans it. */
export interface PlannedInstance {
  page: string;
  id: string;
  w: string;
  props: Record<string, unknown>;
}

export type InstancePlan =
  | { kind: 'render'; entry: WidgetEntry; props: Record<string, unknown> }
  | { kind: 'unknown'; id: string; w: string; props: Record<string, unknown> }
  | { kind: 'invalid'; id: string; path: string; message: string };

/** What the host draws for `inst`, given the registered `widgets`. */
export function planInstance(inst: PlannedInstance, widgets: readonly WidgetEntry[]): InstancePlan {
  const entry = widgets.find((w) => w.spec.name === inst.w);
  if (entry === undefined) return { kind: 'unknown', id: inst.id, w: inst.w, props: inst.props };
  if (entry.spec.propsSchema !== undefined) {
    const [first] = checkProps(entry.spec.propsSchema, inst.props);
    if (first !== undefined) {
      return {
        kind: 'invalid',
        id: inst.id,
        path: first.path,
        message: `${failureText(inst.id, first.path || '(props)')} ${first.message}`,
      };
    }
  }
  return { kind: 'render', entry, props: inst.props };
}
