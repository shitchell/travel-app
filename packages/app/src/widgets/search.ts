/**
 * The `Search` widget (chunk 47, spec call 10; DESIGN §10 "Search"): a search box and its results
 * over the loaded collections and the trips' inline Tasks, the index in a Web Worker
 * (`../search/`). A result is a link named by the record's title; it opens the record's detail
 * page, a Task's its trip's page. A hint, always shown and the box's description, says what is
 * searched.
 */
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { routeHref } from '../host/route.js';
import type { WidgetProps } from '../host/types.js';
import { inline, plain } from '../inline.js';
import { collectionLabel, type NameIndex } from '../names.js';
import { searchClient, type SearchClient } from '../search/client.js';
import { searchDocs } from '../search/docs.js';
import type { SearchDoc } from '../search/index-core.js';

const SEARCH_TEXT = {
  label: 'Search',
  hint: 'Type to search your trips, their to-dos and every collection.',
  none: (q: string): string => `Nothing matches “${q}”.`,
  results: 'Results',
};

/** One client per folded bundle (its name index is built once per bundle). */
const clients = new WeakMap<NameIndex, SearchClient>();

function clientFor(ctx: WidgetProps['ctx']): SearchClient {
  let c = clients.get(ctx.names);
  if (c === undefined) {
    c = searchClient(searchDocs(ctx.collections, (name) => ctx.records(name)));
    clients.set(ctx.names, c);
  }
  return c;
}

function hrefOf(d: SearchDoc, safe: boolean): string {
  if (d.collection === 'trips') return routeHref({ kind: 'trip', safe, trip: d.record });
  return routeHref({ kind: 'record', safe, collection: d.collection, id: d.record });
}

export function Search({ id, ctx }: WidgetProps): ComponentChildren {
  const client = useMemo(() => clientFor(ctx), [ctx.names]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ q: string; docs: SearchDoc[] } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (q.trim() === '') {
      setHits(undefined);
      return;
    }
    void client.search(q).then((docs) => {
      if (live) setHits({ q, docs });
    });
    return () => {
      live = false;
    };
  }, [q, client]);
  const box = `${id}-q`;
  const hint = `${id}-hint`;
  const safe = ctx.route.safe;
  let body: ComponentChildren;
  if (q.trim() === '' || hits === undefined) body = null;
  else if (hits.docs.length === 0) body = h('p', null, SEARCH_TEXT.none(hits.q.trim()));
  else
    body = h(
      'ul',
      { 'aria-label': SEARCH_TEXT.results },
      hits.docs.map((d) =>
        h('li', { key: d.id }, [
          h('a', { href: hrefOf(d, safe), 'aria-label': plain(d.title) }, inline(d.title)),
          ' ',
          h(
            'span',
            { class: 'muted' },
            d.kind === 'task'
              ? `To-do · ${plain(d.trip ?? d.record)}`
              : collectionLabel(d.collection),
          ),
        ]),
      ),
    );
  return [
    h('div', { key: 'box', role: 'search' }, [
      h('label', { for: box }, SEARCH_TEXT.label),
      ' ',
      h('input', {
        id: box,
        type: 'search',
        value: q,
        autocomplete: 'off',
        'aria-describedby': hint,
        onInput: (e: Event) => {
          setQ((e.currentTarget as HTMLInputElement).value);
        },
      }),
    ]),
    h('p', { key: 'hint', id: hint, class: 'muted' }, SEARCH_TEXT.hint),
    h('div', { key: 'results', 'aria-live': 'polite' }, body),
  ];
}
