/**
 * The generated settings pages' pure shapes (chunk 43, plan C23a; spec
 * `.ai/reports/43-settings-pages-spec.md` S1-S5; DESIGN §15.5, §15.9). The pages are generated from
 * the settings registry the app holds (the param-extended one, S1): the registry is the schema.
 * css-token entries are not shown (they are the theme token editor's, C24).
 */
import type { SettingDeclaration, SettingsRegistry } from '@trip/core';
import { SETTINGS_TARGET } from './settings-raw.js';
import type { SettingIntent } from './settings-raw.js';

type Obj = Record<string, unknown>;

/** The section pages, in the order the index lists them (S2, after §15.9's table). */
export const SECTIONS: readonly string[] = [
  'UI › Theme',
  'UI › Layout',
  'Stuff To Do',
  'Location & check-ins',
  'Notifications & calendar',
  'Data & sync',
  'Privacy',
];

/** The page holding the raw JSON, export and import: listed even with no entries (S2). */
export const DATA_SYNC = 'Data & sync';

/** Where an entry whose section names no S2 page goes, so a plugin's setting never vanishes. */
export const OTHER = 'Other';

/** Where View and scorer params go, grouped by their owner (S2). */
const PARAMS_SECTION = 'Stuff To Do';
const PARAM_GROUP = /^(View|Scorer): /;

/** The settings file's envelope members, never settings. */
const ENVELOPE: ReadonlySet<string> = new Set(['$schema', 'v']);

export type Control = 'switch' | 'select' | 'text' | 'range' | 'number' | 'json';

/** One setting as a page shows it. */
export interface SettingRow {
  key: string;
  label: string;
  description?: string;
  section: string;
  group?: string;
  tier: 'basic' | 'advanced';
  control: Control;
  /** The registry's declaration; absent on a stale row. */
  decl?: SettingDeclaration;
  /** A user-level key the registry doesn't know (§15.5 V5: listed, never silently dropped). */
  stale?: boolean;
}

export interface SectionPage {
  section: string;
  slug: string;
  rows: SettingRow[];
}

/** A section's slug: lower-cased, each run of other characters a `-`. */
export function sectionSlug(section: string): string {
  return section
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The control a declaration gets (S4). */
export function controlFor(decl: SettingDeclaration): Control {
  switch (decl.type) {
    case 'boolean':
      return 'switch';
    case 'string':
      return Array.isArray(decl.enum) ? 'select' : 'text';
    case 'number':
      return typeof decl['min'] === 'number' && typeof decl['max'] === 'number'
        ? 'range'
        : 'number';
    default:
      return 'json';
  }
}

/** The description's first sentence, without its period; the key when there is none (S4). */
export function settingLabel(decl: SettingDeclaration): string {
  const text = (decl.description ?? '').trim();
  if (text === '') return decl.key;
  const first = /^(.*?)\.(?:\s|$)/s.exec(text);
  const label = (first?.[1] ?? text).trim();
  return label === '' ? decl.key : label;
}

/** Where a declaration is placed: its page and its group (params go to Stuff To Do, S2). */
function placement(decl: SettingDeclaration): { section: string; group?: string } {
  const group =
    typeof decl['group'] === 'string' && decl['group'] !== '' ? decl['group'] : undefined;
  if (PARAM_GROUP.test(decl.section)) return { section: PARAMS_SECTION, group: decl.section };
  const section = SECTIONS.includes(decl.section) ? decl.section : OTHER;
  return group === undefined ? { section } : { section, group };
}

function rowOf(decl: SettingDeclaration): SettingRow {
  const row: SettingRow = {
    key: decl.key,
    label: settingLabel(decl),
    ...placement(decl),
    tier: decl.tier,
    control: controlFor(decl),
    decl,
  };
  if (decl.description !== undefined) row.description = decl.description;
  return row;
}

/** Every shown declaration's row, in registration order (css-token entries left out). */
function shownRows(registry: SettingsRegistry): SettingRow[] {
  return registry
    .keys()
    .map((k) => registry.get(k))
    .filter((d): d is SettingDeclaration => d !== undefined && d.type !== 'css-token')
    .map(rowOf);
}

/**
 * The section pages (S2): the S2 pages holding a shown entry (Data & sync always), then Other;
 * on each, basic rows before advanced ones.
 */
export function settingsPages(registry: SettingsRegistry): SectionPage[] {
  const rows = shownRows(registry);
  const pages: SectionPage[] = [];
  for (const section of [...SECTIONS, OTHER]) {
    const mine = rows.filter((r) => r.section === section);
    if (mine.length === 0 && section !== DATA_SYNC) continue;
    pages.push({
      section,
      slug: sectionSlug(section),
      rows: [...mine.filter((r) => r.tier === 'basic'), ...mine.filter((r) => r.tier !== 'basic')],
    });
  }
  return pages;
}

/**
 * The rows matching `query` (S5), case-insensitively, in the key, the label, the description or
 * the section/group, in both tiers, in page order. An empty query matches nothing.
 */
export function searchSettings(registry: SettingsRegistry, query: string): SettingRow[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  return settingsPages(registry)
    .flatMap((p) => p.rows)
    .filter((r) =>
      [r.key, r.label, r.description ?? '', r.section, r.group ?? ''].some((s) =>
        s.toLowerCase().includes(q),
      ),
    );
}

/** The keys the user level sets (its file's envelope left out). */
export function userKeys(user: Obj): string[] {
  return Object.keys(user).filter((k) => !ENVELOPE.has(k));
}

/**
 * The user level's keys as rows (S5 modified-only), in its order; a key the registry doesn't know
 * is a stale row (offering Reset only).
 */
export function modifiedRows(registry: SettingsRegistry, user: Obj): SettingRow[] {
  return userKeys(user).map((key) => {
    const decl = registry.get(key);
    if (decl !== undefined) return rowOf(decl);
    return { key, label: key, section: OTHER, tier: 'advanced', control: 'json', stale: true };
  });
}

export type ResetScope =
  { kind: 'setting'; key: string } | { kind: 'section'; slug: string } | { kind: 'everything' };

const unset = (field: string): SettingIntent => ({
  target: { collection: SETTINGS_TARGET.collection, key: { file: SETTINGS_TARGET.key.file } },
  field,
  op: 'unset',
});

/** One `unset` per user-set key in the scope (S5); stale keys only by name or with everything. */
export function resetIntents(
  registry: SettingsRegistry,
  user: Obj,
  scope: ResetScope,
): SettingIntent[] {
  const set = userKeys(user);
  switch (scope.kind) {
    case 'setting':
      return set.includes(scope.key) ? [unset(scope.key)] : [];
    case 'section': {
      const page = settingsPages(registry).find((p) => p.slug === scope.slug);
      const keys = new Set(page?.rows.map((r) => r.key) ?? []);
      return set.filter((k) => keys.has(k)).map(unset);
    }
    case 'everything':
      return set.map(unset);
  }
}
