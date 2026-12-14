/**
 * Hash routes (DESIGN §10 "Routing: by hash", §15.2 "a `#/safe` boot route"; design:D142,
 * design:D143; spec-gate digest `.ai/c13-spec.md` GAP-L1, GAP-SF1): `#/` (the start page),
 * `#/p/<page>`, `#/c/<collection>`, `#/c/<collection>/<record id>`, `#/t/<trip id>` (the layout's
 * `trip` page for that trip; `.ai/c14-spec.md` GAP-B1), each segment URI-encoded, and a
 * `#/safe` prefix on any of them. Safe mode is a property of the route, so leaving it is a
 * navigation.
 */

export type Route =
  | { kind: 'start'; safe: boolean }
  | { kind: 'page'; safe: boolean; page: string }
  | { kind: 'collection'; safe: boolean; collection: string }
  | { kind: 'record'; safe: boolean; collection: string; id: string }
  | { kind: 'trip'; safe: boolean; trip: string }
  | { kind: 'unknown'; safe: boolean; hash: string };

/** One URI-decoded, non-empty segment, or undefined. */
function segment(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** Reads a `location.hash`; never throws (what it can't read is `unknown`). */
export function parseRoute(hash: string): Route {
  const unknown: Route = { kind: 'unknown', safe: hash.startsWith('#/safe/'), hash };
  if (hash === '' || hash === '#' || hash === '#/') return { kind: 'start', safe: false };
  if (!hash.startsWith('#/')) return unknown;
  let rest = hash.slice(2);
  let safe = false;
  if (rest === 'safe' || rest.startsWith('safe/')) {
    safe = true;
    rest = rest.slice('safe/'.length);
  }
  if (rest === '') return { kind: 'start', safe };
  const parts = rest.split('/');
  const [head, a, b] = parts;
  if (head === 'p' && parts.length === 2) {
    const page = segment(a);
    if (page !== undefined) return { kind: 'page', safe, page };
  }
  if (head === 't' && parts.length === 2) {
    const trip = segment(a);
    if (trip !== undefined) return { kind: 'trip', safe, trip };
  }
  if (head === 'c' && (parts.length === 2 || parts.length === 3)) {
    const collection = segment(a);
    if (collection !== undefined && parts.length === 2) {
      return { kind: 'collection', safe, collection };
    }
    const id = segment(b);
    if (collection !== undefined && id !== undefined) {
      return { kind: 'record', safe, collection, id };
    }
  }
  return unknown;
}

/** The hash for a route (an unknown one keeps its hash); `parseRoute(routeHref(r))` equals `r`. */
export function routeHref(route: Route): string {
  const base = route.safe ? '#/safe' : '#';
  const enc = encodeURIComponent;
  switch (route.kind) {
    case 'start':
      return route.safe ? '#/safe' : '#/';
    case 'page':
      return `${base}/p/${enc(route.page)}`;
    case 'collection':
      return `${base}/c/${enc(route.collection)}`;
    case 'record':
      return `${base}/c/${enc(route.collection)}/${enc(route.id)}`;
    case 'trip':
      return `${base}/t/${enc(route.trip)}`;
    case 'unknown':
      return route.hash;
  }
}

/** The home page: the host draws no page-title h2 for it, the app's h1 says enough (chunk 31 B4). */
export const HOME_PAGE = 'home';

/** Whether the host draws the page's title as an h2 (every page but home; chunk 31 B4). */
export function pageDrawsTitle(page: string): boolean {
  return page !== HOME_PAGE;
}
