/**
 * The app's built-in widgets, registered through the plugin entry point any plugin uses (DESIGN
 * §10.1 "Built-ins use the same entry point", §15.2; design:D97, design:D141, design:D143,
 * design:D145; spec-gate digest `.ai/c13-spec.md` W1, GAP-W1, GAP-L2). Preact through `h()`.
 *
 * GAP-W1: `Stack`, `Columns`, `Banner`, `CollectionIndex` (Home), `CollectionList`, `RecordDetail`,
 * `SettingsRaw`, `TripList`.
 */
import type { PluginApi, WidgetSpec } from '@trip/core';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { routeHref } from '../host/route.js';
import type { InstanceRef, WidgetProps } from '../host/types.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const ITEMS = {
  type: 'array',
  items: {
    type: 'object',
    required: ['id', 'w'],
    properties: { id: { type: 'string' }, w: { type: 'string' }, props: { type: 'object' } },
    additionalProperties: false,
  },
};
const NONE = { type: 'object', additionalProperties: false };

function container(kind: 'stack' | 'columns') {
  return ({ page, props, ctx }: WidgetProps): ComponentChildren =>
    h('div', { class: kind }, ctx.renderInstances(page, (props['items'] ?? []) as InstanceRef[]));
}

function Banner({ props }: WidgetProps): ComponentChildren {
  return h('p', { role: props['tone'] === 'alert' ? 'alert' : 'status' }, str(props['text']));
}

function TripList({ ctx }: WidgetProps): ComponentChildren {
  if (ctx.trips.length === 0) return ctx.empty();
  return h(
    'ul',
    { 'aria-label': 'Trips' },
    ctx.trips.map((t) =>
      h('li', { key: t.id, 'data-trip': t.id }, [
        h('span', null, t.name),
        ' ',
        h('span', null, `${t.start} – ${t.end}`),
      ]),
    ),
  );
}

function CollectionIndex({ ctx }: WidgetProps): ComponentChildren {
  if (ctx.collections.length === 0) return ctx.empty();
  return h(
    'ul',
    { 'aria-label': 'Collections' },
    ctx.collections.map((c) =>
      h(
        'li',
        { key: c },
        h('a', { href: routeHref({ kind: 'collection', safe: ctx.route.safe, collection: c }) }, c),
      ),
    ),
  );
}

/** GAP-L2's terse label: the first of `name`, `title`, `label` that is a string. */
function terse(record: unknown): string {
  if (!isObj(record)) return '';
  for (const k of ['name', 'title', 'label']) if (typeof record[k] === 'string') return record[k];
  return '';
}

function CollectionList({ props, ctx }: WidgetProps): ComponentChildren {
  const collection = str(props['collection']);
  const records = ctx.records(collection);
  const ids = Object.keys(records).sort();
  if (ids.length === 0) return ctx.empty();
  return h(
    'ul',
    { 'aria-label': collection },
    ids.map((id) => {
      const label = terse(records[id]);
      const href = routeHref({ kind: 'record', safe: ctx.route.safe, collection, id });
      return h('li', { key: id }, [h('a', { href }, id), label === '' ? null : ` ${label}`]);
    }),
  );
}

/** GAP-L2's detail: every top-level field rendered by type. */
function fieldText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v, null, 2);
}

function RecordDetail({ props, ctx }: WidgetProps): ComponentChildren {
  const id = str(props['id']);
  const record = ctx.records(str(props['collection']))[id];
  const fields = isObj(record) ? Object.entries(record) : [];
  return h('article', { 'aria-label': id }, [
    h('h2', null, id),
    record === undefined
      ? ctx.empty()
      : h(
          'dl',
          null,
          fields.flatMap(([k, v]) => [
            h('dt', { key: `k:${k}` }, k),
            h(
              'dd',
              { key: `v:${k}` },
              isObj(v) || Array.isArray(v) ? h('pre', null, fieldText(v)) : fieldText(v),
            ),
          ]),
        ),
  ]);
}

function SettingsRaw({ id, ctx }: WidgetProps): ComponentChildren {
  const [text, setText] = useState(() => JSON.stringify(ctx.userSettings, null, 2));
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const field = `${id}-json`;
  const save = (): void => {
    setSaved(false);
    void ctx.saveSettings(text).then((p) => {
      setProblems(p);
      setSaved(p.length === 0);
    });
  };
  return h(
    'form',
    {
      'aria-label': 'Raw settings',
      onSubmit: (e: Event) => {
        e.preventDefault();
      },
    },
    [
      h('label', { for: field }, 'Settings JSON'),
      h('textarea', {
        id: field,
        rows: 8,
        spellcheck: false,
        value: text,
        onInput: (e: Event) => {
          setText((e.currentTarget as HTMLTextAreaElement).value);
        },
      }),
      h('button', { type: 'button', onClick: save }, 'Save'),
      problems.length > 0
        ? h(
            'div',
            { role: 'alert' },
            problems.map((p) => h('p', { key: p }, p)),
          )
        : null,
      saved ? h('p', { role: 'status' }, 'Saved') : null,
    ],
  );
}

const WIDGETS: [WidgetSpec, (p: WidgetProps) => ComponentChildren][] = [
  [
    {
      name: 'Stack',
      version: 1,
      consumes: [],
      propsSchema: { ...NONE, properties: { items: ITEMS } },
    },
    container('stack'),
  ],
  [
    {
      name: 'Columns',
      version: 1,
      consumes: [],
      propsSchema: { ...NONE, properties: { items: ITEMS } },
    },
    container('columns'),
  ],
  [
    {
      name: 'Banner',
      version: 1,
      consumes: [],
      propsSchema: {
        ...NONE,
        required: ['text'],
        properties: { text: { type: 'string' }, tone: { enum: ['status', 'alert'] } },
      },
    },
    Banner,
  ],
  [
    { name: 'CollectionIndex', version: 1, consumes: ['route'], propsSchema: NONE },
    CollectionIndex,
  ],
  [
    {
      name: 'CollectionList',
      version: 1,
      consumes: ['route'],
      propsSchema: {
        ...NONE,
        required: ['collection'],
        properties: { collection: { type: 'string' } },
      },
    },
    CollectionList,
  ],
  [
    {
      name: 'RecordDetail',
      version: 1,
      consumes: ['route'],
      propsSchema: {
        ...NONE,
        required: ['collection', 'id'],
        properties: { collection: { type: 'string' }, id: { type: 'string' } },
      },
    },
    RecordDetail,
  ],
  [{ name: 'SettingsRaw', version: 1, consumes: [], propsSchema: NONE }, SettingsRaw],
  [{ name: 'TripList', version: 1, consumes: ['trips'], propsSchema: NONE }, TripList],
];

/** Registers every built-in widget, through `registerWidget` only. */
export function register(api: PluginApi): void {
  for (const [spec, component] of WIDGETS) api.registerWidget(spec, component);
}
