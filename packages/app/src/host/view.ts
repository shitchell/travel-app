/**
 * The widget host's view in Preact (DESIGN §15.2, §15.3; design:D141-D145; spec-gate digest
 * `.ai/c13-spec.md` W2-W6, L1-L3, §5, GAP-W2, GAP-L1, GAP-SF1). The shell keeps C11's text: a
 * heading "Trip"; with no source, the first-run guide (chunk 25: "Not paired yet" and the steps); "No data yet" with a source and no bundle; and, once
 * a source exists, the "Export outbox" button. Between them: the menu (every page), the host's
 * banners (an invalid stored layout, safe mode) and the current route's page, each widget
 * instance planned by `planInstance` and drawn inside an error boundary.
 */
import type { ResolvedLayout, WidgetEntry } from '@trip/core';
import { Component, h } from 'preact';
import type { ComponentChildren } from 'preact';
import { tokenLink } from '../first-run.js';
import { HOST_TEXT, failureText, planInstance, unknownWidgetText } from './boundary.js';
import { routeHref } from './route.js';
import type { Route } from './route.js';
import type { HostContext, InstanceRef, WidgetProps } from './types.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ShellModel {
  status: 'not-paired' | 'no-data' | 'view';
  route: Route;
  layout: ResolvedLayout;
  widgets: readonly WidgetEntry[];
  /** The page context, less what the host adds itself. */
  ctx: Omit<HostContext, 'renderInstances' | 'empty' | 'route'>;
  onExport: () => void;
  /** GitHub refused the token (401): the re-pair banner shows (design:D109). */
  authFailed?: boolean;
  /** The diagnostics page's rows (`#/p/diagnostics`, plan v0.1 C15), once read. */
  diagnostics?: readonly (readonly [string, string])[];
  /** The data repo `config.json` names (C16-R10), once it has arrived: the first-run guide's. */
  repo?: { owner: string; repo: string };
}

/** The built-in diagnostics page's id: `#/p/diagnostics` (DESIGN §21 phase 1). */
export const DIAGNOSTICS_PAGE = 'diagnostics';

/** The diagnostics page: a heading and a table, one row (row header, cell) per field. */
function diagnosticsPage(rows: readonly (readonly [string, string])[]): ComponentChildren {
  return h('section', { 'aria-label': 'Diagnostics' }, [
    h('h2', { id: 'diagnostics-heading' }, 'Diagnostics'),
    h('table', { 'aria-labelledby': 'diagnostics-heading' }, [
      h(
        'tbody',
        null,
        rows.map(([label, value]) =>
          h('tr', { key: label }, [h('th', { scope: 'row' }, label), h('td', null, value)]),
        ),
      ),
    ]),
  ]);
}

/** The error boundary every instance sits in: a throw names the instance (W3). */
class Boundary extends Component<{ id: string; children?: ComponentChildren }, { error?: string }> {
  static override getDerivedStateFromError(err: unknown): { error: string } {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  override render(): ComponentChildren {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    return h('div', { role: 'alert' }, failureText(this.props.id, error));
  }
}

function emptyState(): ComponentChildren {
  return h('p', { class: 'host-empty' }, HOST_TEXT.empty);
}

function instances(
  page: string,
  items: readonly InstanceRef[],
  widgets: readonly WidgetEntry[],
  ctx: HostContext,
): ComponentChildren {
  return h(
    'div',
    { class: 'host-page' },
    items.map((item) => {
      const id = typeof item.id === 'string' ? item.id : '';
      const w = typeof item.w === 'string' ? item.w : '';
      const props = isObj(item.props) ? item.props : {};
      const plan = planInstance({ page, id, w, props }, widgets);
      const key = `${page}:${id}`;
      if (plan.kind === 'unknown') {
        return h('p', { key, class: 'host-unknown' }, unknownWidgetText(plan.w));
      }
      if (plan.kind === 'invalid') return h('div', { key, role: 'alert' }, plan.message);
      const input: WidgetProps = { id, page, props: plan.props, ctx };
      return h(
        Boundary,
        { key, id },
        h(plan.entry.component as (p: WidgetProps) => ComponentChildren, input),
      );
    }),
  );
}

/** The page the start route shows: `home` when the layout has it, else its first tab or page. */
export function startPage(layout: Obj): string | undefined {
  const pages = isObj(layout['pages']) ? layout['pages'] : {};
  if ('home' in pages) return 'home';
  const tabs = Array.isArray(layout['tabs']) ? layout['tabs'] : [];
  const first = tabs.find((t): t is string => typeof t === 'string' && t in pages);
  return first ?? Object.keys(pages)[0];
}

function pageOf(layout: Obj, id: string): { title: string; widgets: InstanceRef[] } | undefined {
  const pages = isObj(layout['pages']) ? layout['pages'] : {};
  const page = pages[id];
  if (!isObj(page)) return undefined;
  return {
    title: typeof page['title'] === 'string' ? page['title'] : id,
    widgets: Array.isArray(page['widgets']) ? (page['widgets'] as InstanceRef[]) : [],
  };
}

function menu(layout: Obj, safe: boolean): ComponentChildren {
  const pages = isObj(layout['pages']) ? layout['pages'] : {};
  const listed = Array.isArray(layout['menu'])
    ? layout['menu'].filter((p): p is string => typeof p === 'string' && p in pages)
    : [];
  // The menu always lists every page (DESIGN §15.3): the listed ones first, then the rest.
  const ids = [...listed, ...Object.keys(pages).filter((p) => !listed.includes(p))];
  return h(
    'nav',
    { 'aria-label': 'Menu' },
    h(
      'ul',
      null,
      ids.map((id) =>
        h(
          'li',
          { key: id },
          h('a', { href: routeHref({ kind: 'page', safe, page: id }) }, pageOf(layout, id)?.title),
        ),
      ),
    ),
  );
}

/** The route's page: its title and its instances. */
function routePage(model: ShellModel, ctx: HostContext): ComponentChildren {
  const { route, layout, widgets } = model;
  const draw = (page: string, title: string | null, items: InstanceRef[]): ComponentChildren =>
    h('section', { key: `${page}:${routeHref(route)}`, 'aria-label': title ?? page }, [
      title === null ? null : h('h2', null, title),
      instances(page, items, widgets, ctx),
    ]);
  const missing = (): ComponentChildren => h('p', null, `No such page: ${routeHref(route)}`);
  switch (route.kind) {
    case 'start':
    case 'page': {
      const id = route.kind === 'page' ? route.page : startPage(layout.layout);
      const page = id === undefined ? undefined : pageOf(layout.layout, id);
      if (id === undefined || page === undefined) return missing();
      return draw(id, page.title, page.widgets);
    }
    case 'collection':
      return draw(`c/${route.collection}`, route.collection, [
        { id: 'collection-list', w: 'CollectionList', props: { collection: route.collection } },
      ]);
    case 'record':
      return draw(`c/${route.collection}/${route.id}`, null, [
        {
          id: 'record-detail',
          w: 'RecordDetail',
          props: { collection: route.collection, id: route.id },
        },
      ]);
    case 'trip': {
      // The layout's `trip` page, titled by the trip's name (`.ai/c14-spec.md` GAP-B1, GAP-B5).
      const page = pageOf(layout.layout, 'trip');
      const trip = ctx.trips.find((t) => t.id === route.trip);
      if (page === undefined || trip === undefined) return missing();
      return draw('trip', trip.name, page.widgets);
    }
    case 'unknown':
      return missing();
  }
}

/**
 * The not-paired shell's first-run guide (chunk 25, spec Part C.2; ruling R5): what the app needs
 * and three steps, create a token (GitHub's form, prefilled), pick the repo, pair this device.
 */
function firstRunGuide(repo?: { owner: string; repo: string }): ComponentChildren {
  const which = repo === undefined ? 'your data repository' : `${repo.owner}/${repo.repo}`;
  return h('main', null, [
    h('h2', null, 'Not paired yet'),
    h(
      'p',
      null,
      'This app keeps your trips in a GitHub repository. To connect this device, create a GitHub token that can read and write that repository, then paste it here.',
    ),
    h('ol', null, [
      h('li', null, [
        h(
          'a',
          { href: tokenLink(repo), target: '_blank', rel: 'noopener noreferrer' },
          'Create a GitHub token',
        ),
        " (GitHub opens with the token's name and permissions filled in).",
      ]),
      h(
        'li',
        null,
        `Under Repository access, choose Only select repositories and pick ${which}. Then choose Generate token and copy it.`,
      ),
      h('li', null, [
        h('a', { href: '#/pair' }, 'Pair this device'),
        ' and paste the token, or scan a QR code.',
      ]),
    ]),
  ]);
}

function Shell({ model }: { model: ShellModel }): ComponentChildren {
  const nodes: ComponentChildren[] = [h('h1', null, 'Trip')];
  if (model.status === 'not-paired') {
    nodes.push(firstRunGuide(model.repo));
    return h('div', null, nodes);
  }
  const { route, layout, widgets } = model;
  const ctx: HostContext = {
    ...model.ctx,
    route,
    renderInstances: (page, items) => instances(page, items, widgets, ctx),
    empty: emptyState,
  };
  nodes.push(menu(layout.layout, route.safe));
  if (model.authFailed === true) {
    nodes.push(
      h('p', { role: 'alert' }, [
        "GitHub refused this device's token; unsent changes are kept. ",
        h('a', { href: '#/pair' }, 'Pair again'),
      ]),
    );
  }
  if (layout.source === 'fallback') nodes.push(h('p', { role: 'alert' }, HOST_TEXT.badLayout));
  if (route.safe) {
    nodes.push(
      h('p', { role: 'status' }, [
        HOST_TEXT.safeMode,
        ' ',
        h('a', { href: routeHref({ kind: 'start', safe: false }) }, HOST_TEXT.leaveSafe),
      ]),
    );
  }
  nodes.push(
    h(
      'main',
      null,
      route.kind === 'page' && route.page === DIAGNOSTICS_PAGE && model.diagnostics !== undefined
        ? diagnosticsPage(model.diagnostics)
        : model.status === 'no-data'
          ? h('p', null, 'No data yet')
          : routePage(model, ctx),
    ),
  );
  nodes.push(h('button', { type: 'button', onClick: model.onExport }, 'Export outbox'));
  return h('div', null, nodes);
}

/** The host's root element for `model`. */
export function shellVNode(model: ShellModel): ComponentChildren {
  return h(Shell, { model });
}
