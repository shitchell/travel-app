/**
 * C23a S10, the settings routes (spec `.ai/reports/43-settings-pages-spec.md` S10): Settings stays
 * the layout page `#/p/settings`, plus a sub-path.
 *
 *   #/p/settings                    the index
 *   #/p/settings/<slug>             a section page (`ui-theme`, `data-sync`, …)
 *   #/p/settings/search/<query>     the search results; a reload keeps the query
 *
 * `parseRoute` reads the extra segments as `sub` (URI-decoded) on the page route, present only
 * when there is one; `routeHref` is its inverse. `settingsSubRoute(route)` names what the settings
 * page shows: `{view: 'index'}`, `{view: 'section', slug}` or `{view: 'search', query}`, and
 * undefined for any route that isn't the settings page.
 */
import { describe, expect, it } from 'vitest';
import { parseRoute, routeHref, settingsSubRoute } from './route.js';
import type { Route } from './route.js';

const page = (sub: string[], safe = false): Route =>
  ({ kind: 'page', safe, page: 'settings', sub }) as unknown as Route;

describe('parseRoute: the settings sub-paths', () => {
  it('#/p/settings is still the plain page, no sub', () => {
    expect(parseRoute('#/p/settings')).toEqual({ kind: 'page', safe: false, page: 'settings' });
  });

  it('#/p/settings/<slug> is the settings page with sub [slug]', () => {
    expect(parseRoute('#/p/settings/ui-theme')).toEqual(page(['ui-theme']));
  });

  it('#/p/settings/search/<query> is the settings page with sub [search, query]', () => {
    expect(parseRoute('#/p/settings/search/density')).toEqual(page(['search', 'density']));
  });

  it('the query is URI-decoded', () => {
    expect(parseRoute('#/p/settings/search/tab%20cap')).toEqual(page(['search', 'tab cap']));
  });

  it('a query holding an encoded slash stays one segment', () => {
    expect(parseRoute('#/p/settings/search/a%2Fb')).toEqual(page(['search', 'a/b']));
  });

  it('works under #/safe', () => {
    expect(parseRoute('#/safe/p/settings/privacy')).toEqual(page(['privacy'], true));
  });

  it.each(['#/p/settings/', '#/p/settings/search/', '#/p/settings//x', '#/p/settings/%E0%A4%A'])(
    '%j (an empty or undecodable segment) is unknown',
    (hash) => {
      expect(parseRoute(hash).kind).toBe('unknown');
    },
  );
});

describe('routeHref: the settings sub-paths round-trip', () => {
  it('a section route', () => {
    expect(routeHref(page(['data-sync']))).toBe('#/p/settings/data-sync');
  });

  it('a search route encodes its query', () => {
    expect(routeHref(page(['search', 'tab cap/x']))).toBe('#/p/settings/search/tab%20cap%2Fx');
  });

  it.each([page(['ui-layout']), page(['search', 'density']), page(['search', 'ä ö #?&'], true)])(
    'parseRoute(routeHref(r)) equals r: %j',
    (r) => {
      expect(parseRoute(routeHref(r))).toEqual(r);
    },
  );
});

describe('settingsSubRoute: what the settings page shows', () => {
  it('the bare page is the index', () => {
    expect(settingsSubRoute(parseRoute('#/p/settings'))).toEqual({ view: 'index' });
  });

  it('one segment is that section page', () => {
    expect(settingsSubRoute(parseRoute('#/p/settings/ui-theme'))).toEqual({
      view: 'section',
      slug: 'ui-theme',
    });
  });

  it('search/<query> is the search results for that query', () => {
    expect(settingsSubRoute(parseRoute('#/p/settings/search/Den%20sity'))).toEqual({
      view: 'search',
      query: 'Den sity',
    });
  });

  it('in safe mode too', () => {
    expect(settingsSubRoute(parseRoute('#/safe/p/settings/search/x'))).toEqual({
      view: 'search',
      query: 'x',
    });
  });

  it.each(['#/p/home', '#/', '#/c/trips', '#/t/a-trip', '#/nowhere'])(
    '%j is not the settings page: undefined',
    (hash) => {
      expect(settingsSubRoute(parseRoute(hash))).toBeUndefined();
    },
  );
});
