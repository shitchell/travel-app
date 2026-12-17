/**
 * The app's built-in widgets, registered through the plugin entry point any plugin uses (DESIGN
 * §10.1 "Built-ins use the same entry point", §15.2; design:D97, design:D141, design:D143,
 * design:D145; spec-gate digest `.ai/c13-spec.md` W1, GAP-W1, GAP-L2). Preact through `h()`.
 *
 * GAP-W1: `Stack`, `Columns`, `Banner`, `CollectionIndex` (Home), `CollectionList`, `RecordDetail`,
 * `SettingsRaw`, `TripList`; chunk 26 A4: `PageLink` (Home's "All data"). C14 (`.ai/c14-spec.md` GAP-B3-GAP-B7; design:D125, design:D146,
 * design:D163): `QueryList` (a View's sections, with the rating steppers behind
 * `ui.rating_steppers`) and `TaskList` (the trip's Tasks as ticks), both on the trip page; chunk 26
 * C3: `TripRatings` (the items the trip has ratings for).
 */
import type { PluginApi, WidgetSpec } from '@trip/core';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { pageDrawsTitle, routeHref } from '../host/route.js';
import { inline, plain } from '../inline.js';
import { KEY_FIELDS, MACHINE_COLLECTIONS, collectionLabel, displayName } from '../names.js';
import type { InstanceRef, WidgetProps } from '../host/types.js';
import type { RatedItem, Stepper, TripPage } from '../trip-data.js';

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
const TITLED = { ...NONE, properties: { title: { type: 'string' } } };

function container(kind: 'stack' | 'columns') {
  return ({ page, props, ctx }: WidgetProps): ComponentChildren =>
    h('div', { class: kind }, ctx.renderInstances(page, (props['items'] ?? []) as InstanceRef[]));
}

function Banner({ props }: WidgetProps): ComponentChildren {
  return h('p', { role: props['tone'] === 'alert' ? 'alert' : 'status' }, str(props['text']));
}

/** The trips, by name and dates; with `props.title`, under a visible heading (chunk 26 A4). */
function TripList({ id, page, props, ctx }: WidgetProps): ComponentChildren {
  const title = str(props['title']);
  // Under the page's h2 an h3; on home, which draws no title, an h2 (chunk 31 B4).
  const tag = pageDrawsTitle(page) ? 'h3' : 'h2';
  const heading = title === '' ? null : h(tag, { id: `${id}-heading` }, title);
  if (ctx.trips.length === 0) return heading === null ? ctx.empty() : [heading, ctx.empty()];
  const list = h(
    'ul',
    { 'aria-label': 'Trips' },
    ctx.trips.map((t) =>
      h('li', { key: t.id, 'data-trip': t.id }, [
        h(
          'a',
          { href: routeHref({ kind: 'trip', safe: ctx.route.safe, trip: t.id }) },
          inline(t.name),
        ),
        ' ',
        // Muted, as on the trip page (chunk 26 UX-9).
        h('span', { class: 'muted' }, `${t.start} – ${t.end}`),
      ]),
    ),
  );
  return heading === null ? list : [heading, list];
}

/** One link to a layout page (`#/p/<page>`), e.g. Home's "All data" (chunk 26 A4). */
function PageLink({ props, ctx }: WidgetProps): ComponentChildren {
  const href = routeHref({ kind: 'page', safe: ctx.route.safe, page: str(props['page']) });
  return h('p', null, h('a', { href }, str(props['label'])));
}

function CollectionIndex({ id, ctx }: WidgetProps): ComponentChildren {
  if (ctx.collections.length === 0) return ctx.empty();
  const item = (c: string): ComponentChildren =>
    h(
      'li',
      { key: c },
      h(
        'a',
        { href: routeHref({ kind: 'collection', safe: ctx.route.safe, collection: c }) },
        // Label, then record count (ruling R-B1): no link shares a name with a menu link.
        `${collectionLabel(c)} (${String(Object.keys(ctx.records(c)).length)})`,
      ),
    );
  // The user's collections first; the ones the app writes itself under "System" (chunk 31 B3).
  const user = ctx.collections.filter((c) => !MACHINE_COLLECTIONS.includes(c));
  const machine = ctx.collections.filter((c) => MACHINE_COLLECTIONS.includes(c));
  const headingId = `${id}-system-heading`;
  return [
    user.length === 0 ? null : h('ul', { 'aria-label': 'Collections' }, user.map(item)),
    machine.length === 0
      ? null
      : [
          h('h3', { id: headingId }, 'System'),
          h('ul', { 'aria-labelledby': headingId }, machine.map(item)),
        ],
  ];
}

/** A collection's records, each linked by its name (its id when it has none; chunk 26 B3). */
function CollectionList({ props, ctx }: WidgetProps): ComponentChildren {
  const collection = str(props['collection']);
  const records = ctx.records(collection);
  const ids = Object.keys(records).sort();
  if (ids.length === 0) return ctx.empty();
  return h(
    'ul',
    { 'aria-label': collectionLabel(collection) },
    ids.map((id) => {
      const href = routeHref({ kind: 'record', safe: ctx.route.safe, collection, id });
      return h(
        'li',
        { key: id },
        nameLink(href, ctx.names.record(collection, id) ?? displayName(records[id]) ?? id),
      );
    }),
  );
}

const NONE_TEXT = 'None';

const isBlank = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (isObj(v) && Object.keys(v).length === 0);

/**
 * A link reading `name` with its inline emphasis, labelled by the plain name (chunk 31 UX31-4: the
 * emphasis elements would otherwise put stray spaces in its accessible name).
 */
const nameLink = (href: string, name: string): ComponentChildren =>
  h('a', { href, 'aria-label': plain(name) }, inline(name));

/** An id shown by its record's name, linked to that record; anything else as written. */
function idNode(id: string, field: string | undefined, ctx: WidgetProps['ctx']): ComponentChildren {
  const t = ctx.names.target(id, field);
  if (t === undefined) return inline(id);
  const href = routeHref({
    kind: 'record',
    safe: ctx.route.safe,
    collection: t.collection,
    id: t.id,
  });
  return nameLink(href, t.name);
}

/**
 * A value, nested (chunk 26 B4, B5): a named id as its linked name, an object as a `dl` (keys that
 * are named ids shown by name), an array as a list, nothing as "None". `keyFields` says what each
 * level of keys below is (`KEY_FIELDS`); `field` is the field the value sits in.
 */
function valueNode(
  v: unknown,
  field: string | undefined,
  keyFields: readonly string[],
  ctx: WidgetProps['ctx'],
): ComponentChildren {
  if (isBlank(v)) return NONE_TEXT;
  if (typeof v === 'string') return idNode(v, field, ctx);
  const leaf = storedLeaf(v);
  if (leaf !== undefined) return valueNode(leaf.v, field, [], ctx);
  if (Array.isArray(v)) {
    return h(
      'ul',
      null,
      v.map((item, i) => h('li', { key: String(i) }, valueNode(item, field, keyFields, ctx))),
    );
  }
  if (isObj(v)) return fieldList(v, keyFields, ctx);
  return String(v);
}

/**
 * A stored value with no instance (`{_: {v: x}}`, a rating's cell): the `_` and `v` are storage
 * keys, not fields, so the value shows alone (chunk 26 UX-5).
 */
function storedLeaf(v: unknown): { v: unknown } | undefined {
  if (!isObj(v)) return undefined;
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== '_') return undefined;
  const inner = v['_'];
  if (!isObj(inner)) return undefined;
  const innerKeys = Object.keys(inner);
  return innerKeys.length === 1 && innerKeys[0] === 'v' ? { v: inner['v'] } : undefined;
}

/** An object's fields as a `dl`: each key (its record's name when it is a named id), its value. */
function fieldList(
  record: Obj,
  keyFields: readonly string[],
  ctx: WidgetProps['ctx'],
): ComponentChildren {
  const [keyField, ...below] = keyFields;
  return h(
    'dl',
    null,
    Object.entries(record).flatMap(([k, v]) => [
      h('dt', { key: `k:${k}` }, idNode(k, keyField, ctx)),
      h('dd', { key: `v:${k}` }, valueNode(v, k, below, ctx)),
    ]),
  );
}

/** A record's detail, headed by its name, every field rendered nested (chunk 26 B4, B5). */
function RecordDetail({ props, ctx }: WidgetProps): ComponentChildren {
  const id = str(props['id']);
  const collection = str(props['collection']);
  const record = ctx.records(collection)[id];
  const title = ctx.names.record(collection, id) ?? displayName(record) ?? id;
  const keyFields = KEY_FIELDS[collection] ?? [];
  const body =
    record === undefined
      ? ctx.empty()
      : isBlank(record)
        ? h('p', null, 'No fields')
        : isObj(record)
          ? fieldList(record, keyFields, ctx)
          : valueNode(record, undefined, keyFields, ctx);
  const label = collectionLabel(collection);
  const all = routeHref({ kind: 'collection', safe: ctx.route.safe, collection });
  return h('article', { 'aria-label': plain(title) }, [
    h('h2', null, inline(title)),
    // The id, which data entries refer to (chunk 31 UX31-2: e.g. a trip's `{template: <id>}`).
    h('dl', null, [h('dt', null, 'ID'), h('dd', null, id)]),
    body,
    // The way to the record's collection (not named as the collection alone: the menu may be;
    // ruling R-B2).
    h('p', null, h('a', { href: all }, `Back to ${label}`)),
  ]);
}

/** Settings' link to the pairing screen, naming notifications once a push block is stored. */
export function pairLinkText(pushPaired: boolean): string {
  return pushPaired ? 'Pair, live updates and notifications' : 'Pair or add live updates';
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
  return [
    // C20-UX2: a paired device's tap path to the pairing screen (re-pair, or add a join code);
    // with a push block stored, where notifications are turned on too (C22b round 1, UX-05).
    h('p', null, h('a', { href: '#/pair' }, pairLinkText(ctx.pushPaired === true))),
    h(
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
    ),
  ];
}

/** The trip page's trip (`#/t/<trip>`), or undefined on any other route. */
function routeTrip(ctx: WidgetProps['ctx']): TripPage | undefined {
  return ctx.route.kind === 'trip' ? ctx.trip(ctx.route.trip) : undefined;
}

/** A trip widget's visible heading from `props.title`, or null with none (chunk 26 C2). */
function titleNode(id: string, props: Obj): ComponentChildren {
  const title = str(props['title']);
  return title === '' ? null : h('h3', { id: `${id}-heading` }, title);
}

/** The trip widgets' own empty texts: what is missing and what to do (chunk 26 C4). */
const EMPTY_TEXT = {
  // Short (under walk's 80-char content line): a trip with nothing stays an empty-main finding.
  loadout: 'No packing list yet. Add a kit to this trip in your data to get one.',
  tasks: 'No to-dos yet. Add a task or a trigger for this trip in your data.',
  // Chunk 31 A6: the data has Task templates the trip doesn't list; a trip lists one by an entry
  // in its `tasks` naming it (`{template: <id>}`, DESIGN §5.2). Two lines, each under 80 chars.
  tasksUnlisted: [
    "No to-dos yet. Your data has task templates this trip doesn't list.",
    "To add one, put { template: <its id> } in this trip's tasks.",
  ],
  // Chunk 31 UX31-2: the template ids are shown on the task templates' own pages.
  tasksUnlistedLink: 'See your task templates and their ids',
  ratings: 'No ratings for this trip yet.',
};

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A row's readable name (chunk 31 A1, A2, UX31-1; one helper for QueryList and TripRatings): the
 * role's own name when it has one, the model's name after it; else, when the model has a name, the
 * model's name then the role id (model names are often only qualifiers, so the role id says what
 * the item is and tells two such rows apart); else the role id. `instance` is the row's instance
 * when it is not `_`. `label` is the plain text the steppers are named by: the lead, the role id
 * when shown, the instance, joined by " · ".
 */
interface ItemName {
  lead: string;
  model: string | undefined;
  roleId: string | undefined;
  instance: string | undefined;
  label: string;
}

function itemName(trip: TripPage, role: string, model: string, instance: string): ItemName {
  const roleName = role === '' ? undefined : trip.ownName('roles', role);
  const modelName = model === '' ? undefined : trip.ownName('models', model);
  const shown = model === '' ? undefined : trip.label('models', model);
  const lead = roleName ?? modelName ?? role;
  const byModel = roleName === undefined && modelName !== undefined;
  const roleId = byModel ? role : undefined;
  const inst = instance === '' || instance === '_' ? undefined : instance;
  const label = [plain(lead), roleId, inst].filter((p) => p !== undefined).join(' · ');
  return { lead, model: byModel ? undefined : shown, roleId, instance: inst, label };
}

/** The name's parts after the lead: " · <model>" and " · <instance>", muted, as text. */
function nameRest(n: ItemName): ComponentChildren {
  return [
    // A separator in the text, not only the muted colour (chunk 26 UX-3, chunk 27).
    n.model === undefined ? null : [' · ', h('span', { class: 'muted' }, inline(n.model))],
    n.roleId === undefined ? null : [' · ', h('span', { class: 'muted' }, n.roleId)],
    n.instance === undefined ? null : [' · ', h('span', { class: 'muted' }, n.instance)],
  ];
}

/** A row's instance: its `instance` when a string, else `_`. */
const rowInstance = (row: Obj): string =>
  typeof row['instance'] === 'string' ? row['instance'] : '_';

/**
 * One rating stepper (GAP-B6, GAP-B7): a group "<Dimension> of <name>" reading "<v>/<max>"
 * ("–/<max>" unrated), shown under the dimension's label (chunk 31 A4). Each step is one `set` of the leaf's `v`; an unrated rating counts from the
 * scale's minimum, so its first Raise sets min + 1 and Lower waits for a rating.
 */
function stepperNode(s: Stepper, roleName: string, ctx: WidgetProps['ctx']): ComponentChildren {
  const what = `${s.dimension} of ${roleName}`;
  const set = (value: number): void => {
    void ctx.enqueue({
      target: { collection: s.collection, key: s.key },
      field: 'v',
      op: 'set',
      value,
    });
  };
  const at = s.value ?? s.min;
  return h('span', { role: 'group', 'aria-label': capital(what), class: 'stepper' }, [
    ' ',
    h('span', { 'aria-hidden': 'true' }, s.label),
    ' ',
    h(
      'button',
      {
        type: 'button',
        'aria-label': `Lower ${what}`,
        disabled: s.value === undefined || s.value <= s.min,
        onClick: () => {
          set(at - 1);
        },
      },
      '−',
    ),
    ' ',
    h(
      'span',
      { class: 'stepper-value' },
      `${s.value === undefined ? '–' : String(s.value)}/${String(s.max)}`,
    ),
    ' ',
    h(
      'button',
      {
        type: 'button',
        'aria-label': `Raise ${what}`,
        disabled: s.value !== undefined && s.value >= s.max,
        onClick: () => {
          set(s.value === undefined ? s.min + 1 : at + 1);
        },
      },
      '+',
    ),
  ]);
}

/**
 * A View's rows in sections (design:D146; DESIGN §15.2): one list per section, named by the
 * section's record (a kit's name for the loadout's `kit`), one item per row naming its role.
 * Phase 1 reads the trip page's trip; `template` and `show_all` are accepted and not yet used.
 */
function QueryList({ id, props, ctx }: WidgetProps): ComponentChildren {
  const trip = routeTrip(ctx);
  if (trip === undefined) return ctx.empty();
  const heading = titleNode(id, props);
  const result = trip.view(str(props['view']));
  if (!result.ok) return [heading, h('p', { role: 'alert' }, result.error.message)];
  if (result.sections.every((sec) => sec.items.length === 0)) {
    return [heading, h('p', null, EMPTY_TEXT.loadout)];
  }
  const steppers = ctx.setting('ui.rating_steppers') === true;
  // Under a widget heading the kit headings drop one level.
  const sectionTag = heading === null ? 'h3' : 'h4';
  const body = h(
    'div',
    { class: 'query-list' },
    result.sections.map((sec, i) => {
      const name = typeof sec.section === 'string' ? trip.label('kits', sec.section) : 'Other';
      const head = `${id}-s${String(i)}`;
      return h('section', { key: head, class: 'query-section' }, [
        h(sectionTag, { id: head }, inline(name)),
        h(
          'ul',
          { 'aria-labelledby': head },
          sec.items.map((row, j) => {
            const role = str(row['role']);
            const model = str(row['model']);
            const name = itemName(trip, role, model, rowInstance(row));
            const qty =
              typeof row['qty'] === 'number' && row['qty'] > 1 ? ` ×${String(row['qty'])}` : '';
            return h('li', { key: `${role}:${model}:${String(j)}` }, [
              h('span', null, [inline(name.lead), qty]),
              nameRest(name),
              steppers ? trip.steppers(row).map((s) => stepperNode(s, name.label, ctx)) : null,
            ]);
          }),
        ),
      ]);
    }),
  );
  return heading === null ? body : [heading, body];
}

/** The trip's Tasks as ticks (GAP-B5, GAP-B7; design:D125: a tick targets the Task's id). */
function TaskList({ id, props, ctx }: WidgetProps): ComponentChildren {
  const trip = routeTrip(ctx);
  if (trip === undefined) return ctx.empty();
  const heading = titleNode(id, props);
  if (trip.tasks.length === 0) {
    if (!trip.unlistedTemplates) return [heading, h('p', null, EMPTY_TEXT.tasks)];
    const templates = routeHref({ kind: 'collection', safe: ctx.route.safe, collection: 'tasks' });
    return [
      heading,
      ...EMPTY_TEXT.tasksUnlisted.map((line) => h('p', { key: line }, line)),
      h('p', { key: 'link' }, h('a', { href: templates }, EMPTY_TEXT.tasksUnlistedLink)),
    ];
  }
  const list = h(
    'ul',
    { 'aria-label': 'Tasks', class: 'task-list' },
    trip.tasks.map((t) => {
      const box = `${id}-${t.id}`;
      return h('li', { key: t.id }, [
        h('input', {
          type: 'checkbox',
          id: box,
          checked: t.done,
          onChange: (e: Event) => {
            void ctx.enqueue({
              target: {
                collection: 'state/ticks',
                key: { trip: trip.id, item: { type: 'task', id: t.id } },
              },
              field: 'done',
              op: 'set',
              value: (e.currentTarget as HTMLInputElement).checked,
            });
          },
        }),
        ' ',
        h('label', { for: box }, inline(t.text)),
      ]);
    }),
  );
  return heading === null ? list : [heading, list];
}

/** The packing list's View (the built-in loadout), whose rows carry the steppers (chunk 31 A3). */
const PACKING_VIEW = 'loadout';

const itemKey = (role: string, model: string, instance: string): string =>
  JSON.stringify([role, model, instance]);

/** The items (role, model, instance) the packing list shows with steppers (chunk 31 A3). */
function stepperItems(trip: TripPage): Set<string> {
  const out = new Set<string>();
  const result = trip.view(PACKING_VIEW);
  if (!result.ok) return out;
  for (const sec of result.sections) {
    for (const row of sec.items) {
      if (trip.steppers(row).length === 0) continue;
      out.add(itemKey(str(row['role']), str(row['model']), rowInstance(row)));
    }
  }
  return out;
}

/**
 * Every item the trip has ratings for (chunk 26 C3; face B's `resolvedTrip(id).ratings`): one row
 * per item, by its readable name (chunk 31 A1), with each dimension's label and value. A past trip
 * tied to its items only by ratings lists them here. With `ui.rating_steppers` on, the items the
 * packing list already rates with steppers are left out, and when that leaves none the widget
 * renders nothing (chunk 31 A3); a trip with no ratings at all keeps the empty text.
 */
function TripRatings({ id, props, ctx }: WidgetProps): ComponentChildren {
  const trip = routeTrip(ctx);
  if (trip === undefined) return ctx.empty();
  const heading = titleNode(id, props);
  if (trip.ratings.length === 0) return [heading, h('p', null, EMPTY_TEXT.ratings)];
  let shown: RatedItem[] = trip.ratings;
  if (ctx.setting('ui.rating_steppers') === true) {
    const rated = stepperItems(trip);
    shown = shown.filter((i) => !rated.has(itemKey(i.role, i.model ?? '_', i.instance)));
    if (shown.length === 0) return null;
  }
  const list = h(
    'ul',
    { 'aria-label': 'Ratings', class: 'rating-list' },
    shown.map((item) => {
      const name = itemName(trip, item.role, item.model ?? '', item.instance);
      const values = item.ratings
        .map(
          (r) => `${r.label} ${String(r.value)}${r.max === undefined ? '' : `/${String(r.max)}`}`,
        )
        .join(', ');
      return h('li', { key: `${item.role}:${item.model ?? '_'}:${item.instance}` }, [
        h('span', null, inline(name.lead)),
        nameRest(name),
        ': ',
        h('span', null, values),
      ]);
    }),
  );
  return heading === null ? list : [heading, list];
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
  [
    {
      name: 'TripList',
      version: 1,
      consumes: ['trips'],
      propsSchema: { ...NONE, properties: { title: { type: 'string' } } },
    },
    TripList,
  ],
  [
    {
      name: 'PageLink',
      version: 1,
      consumes: ['route'],
      propsSchema: {
        ...NONE,
        required: ['page', 'label'],
        properties: { page: { type: 'string' }, label: { type: 'string' } },
      },
    },
    PageLink,
  ],
  [
    {
      name: 'QueryList',
      version: 1,
      consumes: ['route'],
      propsSchema: {
        ...NONE,
        required: ['view'],
        properties: {
          view: { type: 'string' },
          template: { type: 'string' },
          show_all: { type: 'boolean' },
          title: { type: 'string' },
        },
      },
    },
    QueryList,
  ],
  [{ name: 'TaskList', version: 1, consumes: ['route'], propsSchema: TITLED }, TaskList],
  [{ name: 'TripRatings', version: 1, consumes: ['route'], propsSchema: TITLED }, TripRatings],
];

/** Registers every built-in widget, through `registerWidget` only. */
export function register(api: PluginApi): void {
  for (const [spec, component] of WIDGETS) api.registerWidget(spec, component);
}
