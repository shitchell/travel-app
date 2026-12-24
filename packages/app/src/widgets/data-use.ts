/**
 * The `DataUse` widget: the "how we use your data" page (chunk 50, plan C29; DESIGN §10.2, §15.1,
 * §15.9 Privacy row; spec `.ai/reports/50-data-use-page-spec.md` S3). It reads the build's
 * `outside-sends.json` and the runtime allowlist from `config.json`, then lists every entry once
 * under three headings: used, not set up, not used by this version (an empty group left out). A
 * list that can't be read throws to the host's error boundary, never an empty page.
 */
import type { AllowlistEntry } from '@trip/core';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import {
  GROUP_DESCRIPTIONS,
  GROUP_TITLES,
  LEAD_TEXT,
  NOT_IN_THIS_VERSION_STATUS,
  STATUS_TEXT,
  groupOutsideSends,
  loadOutsideSends,
  reachedAtText,
} from '../data-use.js';
import type { DataUseGroups, DataUseRow } from '../data-use.js';
import type { OutsideSendsEntry } from '../deploy/outside-sends.js';
import type { WidgetProps } from '../host/types.js';
import { loadConfig } from '../runtime-config.js';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'ready'; list: OutsideSendsEntry[]; allowlist: readonly AllowlistEntry[] }
  | { kind: 'failed'; message: string };

/** The groups in page order (S3): used, not set up, not used by this version. */
const ORDER: readonly (keyof DataUseGroups)[] = ['used', 'notSetUp', 'notInThisVersion'];

function item(row: DataUseRow, notInThisVersion: boolean): ComponentChildren {
  // One dd per term, so the two-column dl keeps each term beside its value.
  const pair = (term: string, value: string): ComponentChildren[] => [
    h('dt', { key: `${term}-t` }, term),
    h('dd', { key: `${term}-d` }, value),
  ];
  const reachedAt = reachedAtText(row);
  return h('li', { key: row.id, 'data-entry': row.id }, [
    h('h4', null, row.party),
    h('dl', null, [
      // A "not used by this version" row has no "When" and no switch to turn on (UX1).
      ...(notInThisVersion ? [] : pair('When', row.when)),
      ...pair('What it can see', row.reads),
      ...pair('Status', notInThisVersion ? NOT_IN_THIS_VERSION_STATUS : STATUS_TEXT[row.status]),
      ...(reachedAt === null ? [] : pair('Reached at', reachedAt)),
    ]),
  ]);
}

export function DataUse({ id }: WidgetProps): ComponentChildren {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    Promise.all([loadOutsideSends(), loadConfig()]).then(
      ([list, config]) => {
        if (live) setLoaded({ kind: 'ready', list, allowlist: config.allowlist });
      },
      (e: unknown) => {
        if (live) setLoaded({ kind: 'failed', message: (e as Error).message });
      },
    );
    return () => {
      live = false;
    };
  }, []);
  // The host's error state (S1): the boundary names the instance and says why.
  if (loaded.kind === 'failed') throw new Error(loaded.message);
  const lead = h('p', { key: 'lead' }, LEAD_TEXT);
  if (loaded.kind === 'loading') return lead;
  const groups = groupOutsideSends(loaded.list, loaded.allowlist);
  return [
    lead,
    ...ORDER.filter((g) => groups[g].length > 0).map((g) =>
      h('section', { key: g, 'aria-labelledby': `${id}-${g}` }, [
        h('h3', { id: `${id}-${g}` }, GROUP_TITLES[g]),
        h('p', null, GROUP_DESCRIPTIONS[g]),
        h(
          'ul',
          null,
          groups[g].map((row) => item(row, g === 'notInThisVersion')),
        ),
      ]),
    ),
  ];
}
