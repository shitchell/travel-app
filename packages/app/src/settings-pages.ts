/**
 * The generated settings pages' pure shapes (chunk 43, plan C23a; spec
 * `.ai/reports/43-settings-pages-spec.md` S1-S5; DESIGN §15.5, §15.9). The pages are generated from
 * the settings registry the app holds (the param-extended one, S1): the registry is the schema.
 * css-token entries are not shown (they are the theme token editor's, C24).
 */
import { opRefusal } from '@trip/core';
import type {
  FieldRegistration,
  QuarantineReason,
  SettingDeclaration,
  SettingsProblem,
  SettingsRegistry,
} from '@trip/core';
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

/** The page holding the "How we use your data" link: listed even with no entries (chunk 50 S4). */
export const PRIVACY = 'Privacy';

/** The pages listed even with no shown entry: their content is more than settings rows. */
const ALWAYS_LISTED: ReadonlySet<string> = new Set([DATA_SYNC, PRIVACY]);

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
  /** What the page shows under the control: the description beyond the label (UX3). */
  more?: string;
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

/** The declaration's own `label`, if any (UX3). */
function ownLabel(decl: SettingDeclaration): string | undefined {
  const label = decl.label;
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : undefined;
}

/**
 * A setting's label (S4, UX3): its declared `label`; else the description's first sentence,
 * without its period; else the key.
 */
export function settingLabel(decl: SettingDeclaration): string {
  const own = ownLabel(decl);
  if (own !== undefined) return own;
  const text = (decl.description ?? '').trim();
  if (text === '') return decl.key;
  const first = /^(.*?)\.(?:\s|$)/s.exec(text);
  const label = (first?.[1] ?? text).trim();
  return label === '' ? decl.key : label;
}

/**
 * The description a row shows under its control (UX3): all of it when the label is declared,
 * else what follows the sentence the label was taken from; undefined when nothing is left.
 */
function moreOf(decl: SettingDeclaration, label: string): string | undefined {
  const d = (decl.description ?? '').trim();
  if (d === '') return undefined;
  if (ownLabel(decl) !== undefined) return d;
  const rest = d.startsWith(label) ? d.slice(label.length).replace(/^\.\s*/, '') : d;
  return rest === '' ? undefined : rest;
}

/** An enum value's text (UX4): the declaration's `enum_labels` entry for it, else the value. */
export function enumText(decl: SettingDeclaration, value: unknown): string {
  const own = decl.enum_labels?.[String(value)];
  return typeof own === 'string' && own !== '' ? own : String(value);
}

/** Decimal places of a finite number (0 for a whole one). */
function decimals(n: number): number {
  if (Number.isInteger(n)) return 0;
  const m = /(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(n));
  return Math.max(0, (m?.[1]?.length ?? 0) - Number(m?.[2] ?? 0));
}

/**
 * A number control's step (COR-5), from the declaration alone, never the current value: a bounded
 * number whose default and bounds are whole and span 2 or more steps by 1; any other bounded one by
 * a hundredth of its span's order (0 to 1 → 0.01), fine enough for its default and bounds; an
 * unbounded number by `any`.
 */
export function controlStep(decl: SettingDeclaration): number | 'any' {
  const min = decl['min'];
  const max = decl['max'];
  if (typeof min !== 'number' || typeof max !== 'number' || !(max > min)) return 'any';
  const marks = [min, max, ...(typeof decl.default === 'number' ? [decl.default] : [])];
  if (marks.every((n) => Number.isInteger(n)) && max - min >= 2) return 1;
  const places = Math.max(2 - Math.floor(Math.log10(max - min)), ...marks.map(decimals));
  return Number((10 ** -places).toFixed(places));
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
  const label = settingLabel(decl);
  const row: SettingRow = {
    key: decl.key,
    label,
    ...placement(decl),
    tier: decl.tier,
    control: controlFor(decl),
    decl,
  };
  if (decl.description !== undefined) row.description = decl.description;
  const more = moreOf(decl, label);
  if (more !== undefined) row.more = more;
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
 * The settings offered only once push is paired and notifications are on (chunk 49, C28 call 1;
 * UX-01, UX-02): the digest and the sealed queue live with a device's push subscription, and their
 * rounding and times do nothing without it.
 */
export const PUSH_ONLY_KEYS: ReadonlySet<string> = new Set([
  'reminders.layers.digest',
  'reminders.layers.sealed',
  'reminders.layers.slot_minutes',
  'reminders.digest_times',
]);

/**
 * The section pages (S2): the S2 pages holding a shown entry (Data & sync and, from chunk 50,
 * Privacy always), then Other; on each, basic rows before advanced ones. Keys in `hidden` are left out.
 */
export function settingsPages(
  registry: SettingsRegistry,
  hidden: ReadonlySet<string> = new Set(),
): SectionPage[] {
  const rows = shownRows(registry).filter((r) => !hidden.has(r.key));
  const pages: SectionPage[] = [];
  for (const section of [...SECTIONS, OTHER]) {
    const mine = rows.filter((r) => r.section === section);
    if (mine.length === 0 && !ALWAYS_LISTED.has(section)) continue;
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
export function searchSettings(
  registry: SettingsRegistry,
  query: string,
  hidden: ReadonlySet<string> = new Set(),
): SettingRow[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  return settingsPages(registry, hidden)
    .flatMap((p) => p.rows)
    .filter((r) =>
      [r.key, r.label, r.description ?? '', r.section, r.group ?? ''].some((s) =>
        s.toLowerCase().includes(q),
      ),
    );
}

/** Where a row sits, as a search result shows it (UX7): its section, and its group if any. */
export function whereText(row: SettingRow): string {
  return row.group === undefined ? row.section : `${row.section} › ${row.group}`;
}

/** One of Data & sync's tools, as a search result linking to that page (UX6). */
export interface SettingsTool {
  label: string;
  section: string;
  slug: string;
}

/** Data & sync's tools and the words that find them. */
const TOOLS: readonly (SettingsTool & { words: readonly string[] })[] = [
  ['Export settings', ['export', 'download', 'backup', 'save to a file']],
  ['Import settings', ['import', 'restore', 'load from a file']],
  ['Edit all your settings as JSON', ['json', 'raw']],
].map(([label, words]) => ({
  label: label as string,
  section: DATA_SYNC,
  slug: sectionSlug(DATA_SYNC),
  words: words as string[],
}));

/** The Data & sync tools matching `query` (UX6), case-insensitively; an empty query, none. */
export function searchTools(query: string): SettingsTool[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  return TOOLS.filter((t) => [t.label, ...t.words].some((w) => w.toLowerCase().includes(q))).map(
    ({ label, section, slug }) => ({ label, section, slug }),
  );
}

/** What a setting takes, in words, for a wrong value (UX9). */
function takes(decl: SettingDeclaration): string {
  const min = decl['min'];
  const max = decl['max'];
  switch (decl.type) {
    case 'boolean':
      return 'on or off';
    case 'number':
      if (typeof min === 'number' && typeof max === 'number') {
        return `a number from ${String(min)} to ${String(max)}`;
      }
      return 'a number';
    case 'string':
      return Array.isArray(decl.enum)
        ? `one of: ${decl.enum.map((v) => enumText(decl, v)).join(', ')}`
        : 'text';
    case 'array':
      return 'a list';
    case 'object':
      return 'a set of named values';
    default:
      return `a ${decl.type}`;
  }
}

/** A validation problem in plain words, naming the setting by its label (UX9). */
export function problemText(registry: SettingsRegistry, problem: SettingsProblem): string {
  const decl = registry.get(problem.key);
  if (problem.code === 'unknown-key' || decl === undefined) {
    return `${problem.key} is not a known setting`;
  }
  const label = settingLabel(decl);
  switch (problem.code) {
    case 'wrong-type':
    case 'out-of-range':
      return `${label} takes ${takes(decl)}`;
    case 'level-not-allowed':
      return `${label} can't be changed here`;
    default:
      return problem.message.split(problem.key).join(label);
  }
}

/** Why the fold refuses an op, in words (COR-1). */
function refusalWords(reason: QuarantineReason): string {
  switch (reason) {
    case 'unknown-collection':
    case 'unknown-field':
    case 'bad-key':
      return ": sync doesn't carry this setting";
    case 'bad-value':
      return ' with that value';
    default:
      return '';
  }
}

/**
 * The intents the fold would refuse (COR-1), each in words naming its setting: checked with core's
 * `opRefusal` against `fields`, the field registry the fold and the outbox use, before anything is
 * enqueued. None when the fold takes them all.
 */
export function foldRefusals(
  intents: readonly {
    target: { collection: string; key: Record<string, string> };
    field: string;
    op: 'set' | 'unset';
    value?: unknown;
  }[],
  fields: readonly FieldRegistration[],
  registry: SettingsRegistry,
): string[] {
  const out: string[] = [];
  for (const intent of intents) {
    const reason = opRefusal(intent, fields);
    if (reason === undefined) continue;
    const decl =
      intent.target.collection === SETTINGS_TARGET.collection
        ? registry.get(intent.field)
        : undefined;
    const name = decl === undefined ? intent.field : settingLabel(decl);
    out.push(`${name} can't be saved${refusalWords(reason)}`);
  }
  return out;
}

/** What a section route with no page says (UX12): the known section's name, or no such page. */
export function emptySectionText(slug: string): string {
  const section = [...SECTIONS, OTHER].find((s) => sectionSlug(s) === slug);
  return section === undefined
    ? 'No such settings page.'
    : `${section} has no settings with your data.`;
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

/**
 * One setting row's writes in flight (chunk 45, C25a): the value the row shows and compares a
 * change with. From a write until every write sent has settled and the draw shows the last value
 * written, that is the last value written, not the drawn one: a quick off-then-on compared the "on"
 * with the stale drawn "on", took it for no change and dropped it, leaving the setting off.
 */
export class RowWrites {
  private pending: { value: unknown; inFlight: number } | undefined;

  /** The row's value: the last one written while writes are pending, else the drawn one. */
  base(drawn: unknown): unknown {
    return this.pending === undefined ? drawn : this.pending.value;
  }

  /** Each draw: once every write settled and the draw shows the last value written, it rules. */
  drawn(value: unknown): void {
    const p = this.pending;
    if (p !== undefined && p.inFlight === 0 && sameJson(p.value, value)) this.pending = undefined;
  }

  /** A value was sent to be written. */
  sent(value: unknown): void {
    this.pending = { value, inFlight: (this.pending?.inFlight ?? 0) + 1 };
  }

  /**
   * A write sent with `value` settled: `refused` when it was refused, which hands the row back to
   * the drawn value if it was the last one written.
   */
  settled(value: unknown, refused: boolean): void {
    const p = this.pending;
    if (p === undefined) return;
    p.inFlight = Math.max(0, p.inFlight - 1);
    if (refused && sameJson(p.value, value)) this.pending = undefined;
  }

  /** A reset was sent (its value is the next layer's): the drawn value rules again. */
  reset(): void {
    this.pending = undefined;
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
