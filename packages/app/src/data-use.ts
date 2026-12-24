/**
 * The "how we use your data" page's pure parts (chunk 50, plan C29; DESIGN §10.2 "The list is one
 * data file, not prose", §15.1, §15.9 Privacy row; spec `.ai/reports/50-data-use-page-spec.md`
 * S1-S3).
 *
 * The build emits the outside-sends list it checked as `outside-sends.json`; the page fetches it,
 * reads the runtime allowlist from `config.json` and groups the list: what this app uses, what this
 * deployment hasn't set up, and what this version never uses whatever the config says. The page
 * only reads the list; nothing here changes it, the CSP or the allowlist.
 *
 * Browser- and Node-safe: no runtime imports, so the e2e specs can read the page's text from here.
 */
import type { AllowlistEntry } from '@trip/core';
import type { OutsideSendsEntry } from './deploy/outside-sends.js';

/** The layout page that shows the list (`#/p/data-use`) and its title (S3, S4). */
export const DATA_USE_PAGE = 'data-use';
export const DATA_USE_TITLE = 'How we use your data';

/**
 * The phase-3 outside lookups this version never makes (plan D2-26): shown as "not used by this
 * version" even when the config names their hosts and the CSP allows them.
 */
export const NOT_IN_THIS_VERSION: readonly string[] = [
  'calendar-feed',
  'place-search',
  'geocoding',
  'map-tiles',
  'seeders',
];

/** The page's error when the list can't be read: never an empty page (S1). */
export const LOAD_ERROR = "The list of who can see your data couldn't be loaded.";

/** The lead sentence, before the groups (S3). */
export const LEAD_TEXT =
  "This list is generated from this deployment's build. It names everyone outside this device " +
  'who can see some of your data, when, and what they can see.';

/** The three group headings, keyed as `groupOutsideSends` returns them (S3). */
export const GROUP_TITLES = {
  used: 'Used by this app',
  notSetUp: 'Not set up on this deployment',
  notInThisVersion: 'Not used by this version',
} as const;

/** Each `status` in plain words (S3). */
export const STATUS_TEXT: Record<OutsideSendsEntry['status'], string> = {
  'named-limit': 'Trusted for now (a named limit)',
  'opt-in': 'Only if you turn it on',
  browser: "Your browser's own",
};

/** One entry as the page shows it; `origins` only for a used entry (S2). */
export interface DataUseRow {
  id: string;
  party: string;
  when: string;
  reads: string;
  status: OutsideSendsEntry['status'];
  /** Where the app reaches the party, from the allowlist, `'self'` excluded. */
  origins: string[];
}

export interface DataUseGroups {
  used: DataUseRow[];
  notSetUp: DataUseRow[];
  notInThisVersion: DataUseRow[];
}

const rowOf = (e: OutsideSendsEntry, origins: string[]): DataUseRow => ({
  id: e.id,
  party: e.party,
  when: e.when,
  reads: e.reads,
  status: e.status,
  origins,
});

/**
 * The list in three groups, each in the list's order (S2): an id in NOT_IN_THIS_VERSION is "not
 * used by this version"; any other entry is "used" when its `hosts` is empty or names a key some
 * allowlist entry has, else "not set up". Every entry lands in exactly one group.
 */
export function groupOutsideSends(
  list: readonly OutsideSendsEntry[],
  allowlist: readonly AllowlistEntry[],
): DataUseGroups {
  const keys = new Set(allowlist.map((a) => a.key));
  const out: DataUseGroups = { used: [], notSetUp: [], notInThisVersion: [] };
  for (const e of list) {
    if (NOT_IN_THIS_VERSION.includes(e.id)) {
      out.notInThisVersion.push(rowOf(e, []));
    } else if (e.hosts.length === 0 || e.hosts.some((k) => keys.has(k))) {
      const origins: string[] = [];
      for (const a of allowlist) {
        if (!e.hosts.includes(a.key) || a.origin === "'self'" || origins.includes(a.origin)) {
          continue;
        }
        origins.push(a.origin);
      }
      out.used.push(rowOf(e, origins));
    } else {
      out.notSetUp.push(rowOf(e, []));
    }
  }
  return out;
}

const isEntry = (v: unknown): v is OutsideSendsEntry => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    ['id', 'party', 'when', 'reads'].every((k) => typeof o[k] === 'string') &&
    Array.isArray(o['hosts']) &&
    (o['hosts'] as unknown[]).every((h) => typeof h === 'string') &&
    typeof o['status'] === 'string' &&
    Object.hasOwn(STATUS_TEXT, o['status'])
  );
};

/**
 * Fetches the build's `./outside-sends.json` (S1). Unlike `config.json`, any failure (no file, not
 * JSON, not a non-empty list of entries) rejects with LOAD_ERROR: an empty list would claim nobody
 * sees anything.
 */
export async function loadOutsideSends(
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<OutsideSendsEntry[]> {
  let raw: unknown;
  try {
    const res = await fetchFn('./outside-sends.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(LOAD_ERROR);
    raw = JSON.parse(await res.text()) as unknown;
  } catch {
    throw new Error(LOAD_ERROR);
  }
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(isEntry)) throw new Error(LOAD_ERROR);
  return raw;
}
