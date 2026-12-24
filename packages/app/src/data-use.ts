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
  "This list is generated from this deployment's build. It names every party outside this device " +
  'that could see your data, which of them actually can, when, and what they can see.';

/** The three group headings, keyed as `groupOutsideSends` returns them (S3). */
export const GROUP_TITLES = {
  used: 'Used by this app',
  notSetUp: 'Not set up on this deployment',
  notInThisVersion: 'Not used by this version',
} as const;

/** One line under each group heading: what the heading means (UX lens, UX2). */
export const GROUP_DESCRIPTIONS = {
  used: 'These can see the data described.',
  notSetUp: "This deployment hasn't set these up, so they receive nothing.",
  notInThisVersion: 'This version of the app never contacts these.',
} as const;

/** Each `status` in plain words (S3). */
export const STATUS_TEXT: Record<OutsideSendsEntry['status'], string> = {
  'named-limit': 'Trusted for now; we aim to remove the need to trust it',
  'opt-in': 'Only if you turn it on',
  browser: "Your browser's own",
};

/**
 * The status a "not used by this version" row shows instead of STATUS_TEXT, with no "When" line:
 * this build has no switch for them, so it never says they can be turned on (DESIGN §10.2; UX lens,
 * UX1).
 */
export const NOT_IN_THIS_VERSION_STATUS = 'Not in this version: the app never contacts them';

/** How "Reached at" names an allowlist origin of `'self'` (UX lens, UX7). */
export const SELF_ORIGIN_TEXT = "this app's own address";

/** One entry as the page shows it; `origins` only for a used entry (S2). */
export interface DataUseRow {
  id: string;
  party: string;
  when: string;
  reads: string;
  status: OutsideSendsEntry['status'];
  /** Where the app reaches the party, from the allowlist, `'self'` excluded. */
  origins: string[];
  /** Whether the party is reached at this app's own address (an allowlist origin of `'self'`). */
  reachedSelf: boolean;
}

export interface DataUseGroups {
  used: DataUseRow[];
  notSetUp: DataUseRow[];
  notInThisVersion: DataUseRow[];
}

const rowOf = (e: OutsideSendsEntry, origins: string[], reachedSelf = false): DataUseRow => ({
  id: e.id,
  party: e.party,
  when: e.when,
  reads: e.reads,
  status: e.status,
  origins,
  reachedSelf,
});

/** A row's "Reached at" text, `null` when it has none: this app's own address first, then its origins. */
export function reachedAtText(row: DataUseRow): string | null {
  const all = [...(row.reachedSelf ? [SELF_ORIGIN_TEXT] : []), ...row.origins];
  return all.length > 0 ? all.join(', ') : null;
}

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
      let reachedSelf = false;
      for (const a of allowlist) {
        if (!e.hosts.includes(a.key)) continue;
        if (a.origin === "'self'") reachedSelf = true;
        else if (!origins.includes(a.origin)) origins.push(a.origin);
      }
      out.used.push(rowOf(e, origins, reachedSelf));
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
