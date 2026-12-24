/**
 * The widget host's view in Preact (DESIGN §15.2, §15.3; design:D141-D145; spec-gate digest
 * `.ai/c13-spec.md` W2-W6, L1-L3, §5, GAP-W2, GAP-L1, GAP-SF1). The shell keeps C11's text: a
 * heading "Trip"; with no source, the first-run guide (chunk 25: "Not paired yet" and the steps); "No data yet" with a source and no bundle. Between them: the menu (the
 * layout's entries, then the built-in Diagnostics, the current page marked; chunk 26 A1, A2), the
 * host's banners (an invalid stored layout, safe mode) and the current route's page, each widget
 * instance planned by `planInstance` and drawn inside an error boundary. Once a source exists the
 * diagnostics page carries the export button, "Save unsynced changes to a file" (chunk 26 A3, chunk 31 B2).
 */
import type { ResolvedLayout, WidgetEntry } from '@trip/core';
import { Component, h } from 'preact';
import type { ComponentChildren } from 'preact';
import { tokenLink } from '../first-run.js';
import { collectionLabel, displayName } from '../names.js';
import { inline, plain } from '../inline.js';
import { HOST_TEXT, failureText, planInstance, unknownWidgetText } from './boundary.js';
import { HOME_PAGE, pageDrawsTitle, routeHref } from './route.js';
import type { Route } from './route.js';
import type { CalendarActions, HostContext, InstanceRef, WidgetProps } from './types.js';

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
  /** The diagnostics page's "Location" block (chunk 45 S4, R7P-05). */
  locationBlock?: ComponentChildren;
  /** A modal over the page, e.g. the check-in sheet (chunk 45 S5); sheets only. */
  overlay?: ComponentChildren;
  /** A confirmation (role status) above `<main>`, e.g. "Checked in at …" (chunk 45 UX-02). */
  notice?: string;
  /** The reminder banner's items (chunk 48; DESIGN §14.1 In-app) and its dismiss. */
  reminders?: {
    /** Each due item: its Task's text, its trip's name, and whether it was missed. */
    items: readonly { id: string; text: string; trip: string; missed: boolean }[];
    dismiss: (id: string) => void;
  };
  /** The data repo `config.json` names (C16-R10), once it has arrived: the first-run guide's. */
  repo?: { owner: string; repo: string };
  /** The not-paired guide's "Install the app" (chunk 46 S2): set when the browser offered it. */
  install?: () => void;
}

/** The built-in diagnostics page's id: `#/p/diagnostics` (DESIGN §21 phase 1). */
export const DIAGNOSTICS_PAGE = 'diagnostics';

/** The pages the host draws itself, outside the layout (the bridge's `layout.builtinPages()`). */
export const BUILTIN_PAGES: readonly string[] = [DIAGNOSTICS_PAGE];

/** The layout page `#/t/<trip>` draws; opened as `#/p/trip` it has no trip (chunk 26 A5). */
const TRIP_PAGE = 'trip';

/**
 * The diagnostics page: a heading and a table, one row (row header, cell) per field; then the
 * export button ("Save unsynced changes to a file") and what it is for (chunk 26 A3, chunk 31 B2).
 */
function diagnosticsPage(
  rows: readonly (readonly [string, string])[],
  onExport: () => void,
  locationBlock: ComponentChildren = null,
): ComponentChildren {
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
    locationBlock,
    h(
      'p',
      null,
      "Saves the changes this device hasn't sent to GitHub yet to a file, in case they can't be sent.",
    ),
    h('button', { type: 'button', onClick: onExport }, 'Save unsynced changes to a file'),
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
  if (HOME_PAGE in pages) return HOME_PAGE;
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

/** The page `route` shows, when it shows a page (`#/` shows the start page). */
function currentPage(layout: Obj, route: Route): string | undefined {
  if (route.kind === 'page') return route.page;
  if (route.kind === 'start') return startPage(layout);
  return undefined;
}

function menu(layout: Obj, route: Route): ComponentChildren {
  const pages = isObj(layout['pages']) ? layout['pages'] : {};
  // Every page but `trip` (DESIGN §15.3: the menu always lists every page; chunk 47): the
  // layout's `menu` order first, the other pages in layout order after, then Diagnostics.
  const listable = (p: unknown): p is string =>
    typeof p === 'string' && p in pages && p !== DIAGNOSTICS_PAGE && p !== TRIP_PAGE;
  const ordered = Array.isArray(layout['menu']) ? layout['menu'].filter(listable) : [];
  const listed = [...new Set([...ordered, ...Object.keys(pages).filter(listable)])];
  const entries: [string, string][] = [
    ...listed.map((id): [string, string] => [id, pageOf(layout, id)?.title ?? id]),
    [DIAGNOSTICS_PAGE, 'Diagnostics'],
  ];
  // A trip's page sits under Trips, so Trips is current there (chunk 26 UX-6).
  const current = route.kind === 'trip' ? 'trips' : currentPage(layout, route);
  return h(
    'nav',
    { 'aria-label': 'Menu' },
    h(
      'ul',
      null,
      entries.map(([id, title]) =>
        h(
          'li',
          { key: id },
          h(
            'a',
            {
              href: routeHref({ kind: 'page', safe: route.safe, page: id }),
              ...(id === current ? { 'aria-current': 'page' } : {}),
            },
            title,
          ),
        ),
      ),
    ),
  );
}

/** The tab bar's default cap (`ui.tab_cap`'s built-in default). */
const TAB_CAP = 4;

/**
 * The bottom tab bar (DESIGN §15.3; chunk 47): the layout's `tabs`, at most `ui.tab_cap` of them,
 * each a link named by its page's title, the current one marked.
 */
function tabBar(layout: Obj, route: Route, cap: unknown): ComponentChildren {
  const pages = isObj(layout['pages']) ? layout['pages'] : {};
  const max = typeof cap === 'number' && Number.isFinite(cap) && cap >= 0 ? cap : TAB_CAP;
  const tabs = (Array.isArray(layout['tabs']) ? layout['tabs'] : [])
    .filter((p): p is string => typeof p === 'string' && p in pages && p !== TRIP_PAGE)
    .slice(0, Math.floor(max));
  if (tabs.length === 0) return null;
  const current = currentPage(layout, route);
  return h(
    'nav',
    { 'aria-label': 'Tabs', class: 'tab-bar' },
    h(
      'ul',
      { class: 'tabs' },
      tabs.map((id) =>
        h(
          'li',
          { key: id },
          h(
            'a',
            {
              class: 'tab',
              href: routeHref({ kind: 'page', safe: route.safe, page: id }),
              ...(id === current ? { 'aria-current': 'page' } : {}),
            },
            pageOf(layout, id)?.title ?? id,
          ),
        ),
      ),
    ),
  );
}

/** `#/p/trip` opened with no trip: one line and the way to the trips (chunk 26 A5). */
function noTrip(safe: boolean): ComponentChildren {
  return h('section', { 'aria-labelledby': 'no-trip-heading' }, [
    // UXP-8: the region's heading, which also names it (UX30-2).
    h('h2', { id: 'no-trip-heading' }, 'No trip open'),
    h('p', null, 'Pick a trip to see its packing list and to-dos.'),
    h('p', null, h('a', { href: routeHref({ kind: 'page', safe, page: 'trips' }) }, 'Trips')),
  ]);
}

/** The route without a page's sub-path. */
function pageRoute(route: Route): Route {
  if (route.kind !== 'page' || route.sub === undefined) return route;
  return { kind: 'page', safe: route.safe, page: route.page };
}

/** The route's page: its title and its instances. */
function routePage(model: ShellModel, ctx: HostContext): ComponentChildren {
  const { route, layout, widgets } = model;
  const draw = (
    page: string,
    title: string | null,
    items: InstanceRef[],
    label = title ?? page,
    under: ComponentChildren = null,
  ): ComponentChildren =>
    // Names render inline emphasis; the region's name drops the markers (chunk 31 A5).
    // Keyed by route, less a page's sub-path: the settings page's widget keeps its state (the
    // search box's focus) across its own sub-routes (chunk 43 S10).
    h('section', { key: `${page}:${routeHref(pageRoute(route))}`, 'aria-label': plain(label) }, [
      title === null ? null : h('h2', null, inline(title)),
      under,
      instances(page, items, widgets, ctx),
    ]);
  const missing = (): ComponentChildren => h('p', null, `No such page: ${routeHref(route)}`);
  switch (route.kind) {
    case 'start':
    case 'page': {
      const id = route.kind === 'page' ? route.page : startPage(layout.layout);
      const page = id === undefined ? undefined : pageOf(layout.layout, id);
      if (id === undefined || page === undefined) return missing();
      if (route.kind === 'page' && id === TRIP_PAGE) return noTrip(route.safe);
      // Home draws no title h2 (chunk 31 B4): its region keeps the title as its name.
      return draw(id, pageDrawsTitle(id) ? page.title : null, page.widgets, page.title);
    }
    case 'collection':
      return draw(`c/${route.collection}`, collectionLabel(route.collection), [
        { id: 'collection-list', w: 'CollectionList', props: { collection: route.collection } },
      ]);
    case 'record':
      // Labelled by the record's name, not its path (chunk 26 B6); RecordDetail draws the heading.
      return draw(
        `c/${route.collection}/${route.id}`,
        null,
        [
          {
            id: 'record-detail',
            w: 'RecordDetail',
            props: { collection: route.collection, id: route.id },
          },
        ],
        ctx.names.record(route.collection, route.id) ??
          displayName(ctx.records(route.collection)[route.id]) ??
          route.id,
      );
    case 'trip': {
      // The layout's `trip` page, titled by the trip's name (`.ai/c14-spec.md` GAP-B1, GAP-B5).
      const page = pageOf(layout.layout, TRIP_PAGE);
      const trip = ctx.trips.find((t) => t.id === route.trip);
      if (page === undefined || trip === undefined) return missing();
      // Its dates under its heading, as the trip list shows them (chunk 26 C1).
      const dates = h('p', { class: 'muted' }, `${trip.start} – ${trip.end}`);
      const under =
        ctx.calendar === undefined ? dates : [dates, calendarBar(ctx.calendar, trip.id)];
      return draw('trip', trip.name, page.widgets, trip.name, under);
    }
    case 'unknown':
      return missing();
  }
}

/**
 * The trip page's "Add to calendar" (chunk 48; DESIGN §14.2 In-app) and, after an export when the
 * trip's dates changed, "Trip dates changed: re-export" with its Re-export (§5.2). Neither shows
 * when the trip has nothing to export: the file would be an empty calendar.
 */
function calendarBar(cal: CalendarActions, trip: string): ComponentChildren {
  if (!cal.hasItems(trip)) return null;
  const prompt = cal.datesChanged(trip)
    ? h('p', { role: 'status', class: 'reexport' }, [
        h('span', null, 'Trip dates changed: re-export'),
        ' ',
        h(
          'button',
          {
            type: 'button',
            onClick: () => {
              cal.exportTrip(trip, true);
            },
          },
          'Re-export',
        ),
      ])
    : null;
  return [
    prompt,
    h(
      'p',
      { class: 'trip-actions' },
      h(
        'button',
        {
          type: 'button',
          class: 'secondary',
          onClick: () => {
            cal.exportTrip(trip);
          },
        },
        'Add to calendar',
      ),
    ),
  ];
}

/**
 * The not-paired shell's first-run guide (chunk 25, spec Part C.2; ruling R5): what the app needs
 * and three steps, create a token (GitHub's form, prefilled), pick the repo, pair this device.
 */
function firstRunGuide(
  repo?: { owner: string; repo: string },
  install?: () => void,
): ComponentChildren {
  const which = repo === undefined ? 'your data repository' : `${repo.owner}/${repo.repo}`;
  return h('main', null, [
    h('h2', null, 'Not paired yet'),
    h(
      'p',
      null,
      'This app keeps your trips in a GitHub repository. To connect this device, create a GitHub token that can read and write that repository, then tap Pair this device and paste it there.',
    ),
    // Before the steps (chunk 46 S2 step 5): a fresh device can install before it pairs.
    install === undefined
      ? null
      : h('p', null, [
          h('button', { type: 'button', class: 'secondary', onClick: install }, 'Install the app'),
          ' Optional: install the app first, then pair this device in the installed app.',
        ]),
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

/**
 * The reminder banner (chunk 48; DESIGN §14.1 In-app "a banner shows on open"): a region headed
 * and named "Reminders" (review UX-10) listing the due items as "<text> · <trip>" (UX-03), a
 * missed one as "Missed: <text> · <trip>", each with a Dismiss button.
 */
function reminderBanner(r: NonNullable<ShellModel['reminders']>): ComponentChildren {
  return h('section', { 'aria-labelledby': 'reminders-heading', class: 'reminders' }, [
    h('h2', { id: 'reminders-heading', class: 'reminders-heading' }, 'Reminders'),
    h(
      'ul',
      null,
      r.items.map((item) => {
        const what = item.trip === '' ? item.text : `${item.text} · ${item.trip}`;
        const text = item.missed ? `Missed: ${what}` : what;
        return h('li', { key: item.id }, [
          h('span', null, text),
          ' ',
          h(
            'button',
            {
              type: 'button',
              class: 'secondary',
              'aria-label': `Dismiss ${text}`,
              onClick: () => {
                r.dismiss(item.id);
              },
            },
            'Dismiss',
          ),
        ]);
      }),
    ),
  ]);
}

/**
 * Whether `route` shows a things-to-do View (Stuff To Do): its Reminders section lists the due
 * items, so the banner is not drawn there too (review UX-06).
 */
export function showsThingsToDo(model: ShellModel): boolean {
  const id = currentPage(model.layout.layout, model.route);
  const page = id === undefined ? undefined : pageOf(model.layout.layout, id);
  if (page === undefined) return false;
  const views = model.ctx.records('views');
  return page.widgets.some((w) => {
    const name = isObj(w.props) ? w.props['view'] : undefined;
    const view = typeof name === 'string' ? views[name] : undefined;
    return isObj(view) && view['source'] === 'things-to-do';
  });
}

function Shell({ model }: { model: ShellModel }): ComponentChildren {
  // The h1 sits in a header (a banner landmark), so all content is in a landmark (chunk 27; axe
  // "region"). The host's alert and status banners are live regions, which axe counts as regions.
  const nodes: ComponentChildren[] = [h('header', null, h('h1', null, 'Trip'))];
  if (model.status === 'not-paired') {
    nodes.push(firstRunGuide(model.repo, model.install));
    return h('div', null, nodes);
  }
  const { route, layout, widgets } = model;
  const ctx: HostContext = {
    ...model.ctx,
    route,
    renderInstances: (page, items) => instances(page, items, widgets, ctx),
    empty: emptyState,
  };
  nodes.push(menu(layout.layout, route));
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
  if (model.notice !== undefined) {
    nodes.push(h('p', { role: 'status', class: 'notice' }, model.notice));
  }
  if (
    model.reminders !== undefined &&
    model.reminders.items.length > 0 &&
    !showsThingsToDo(model)
  ) {
    nodes.push(reminderBanner(model.reminders));
  }
  nodes.push(
    h(
      'main',
      null,
      route.kind === 'page' && route.page === DIAGNOSTICS_PAGE && model.diagnostics !== undefined
        ? diagnosticsPage(model.diagnostics, model.onExport, model.locationBlock)
        : model.status === 'no-data'
          ? h('p', null, 'No data yet')
          : routePage(model, ctx),
    ),
  );
  if (model.status === 'view') nodes.push(tabBar(layout.layout, route, ctx.setting('ui.tab_cap')));
  if (model.overlay !== undefined) nodes.push(model.overlay);
  return h('div', null, nodes);
}

/** The host's root element for `model`. */
export function shellVNode(model: ShellModel): ComponentChildren {
  return h(Shell, { model });
}
