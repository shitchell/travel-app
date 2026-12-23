/**
 * Export and import of settings and layouts (chunk 43; spec `.ai/reports/43-settings-pages-spec.md`
 * S6), in `export.ts`'s envelope and file-name style. An import merges: each key the file holds is
 * one `set` intent through `saveSettings`'s intent path; a key the file doesn't mention is left
 * alone. Of a layout, only what the layouts field registry expresses (`widgets@.<id>` positions)
 * is imported; anything else is reported, never applied.
 */
import { EDITABLE_FIELDS, locate, validateSettingsChange } from '@trip/core';
import type { SettingsRegistry } from '@trip/core';
import { SETTINGS_TARGET } from './settings-raw.js';
import { settingLabel, userKeys } from './settings-pages.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const SETTINGS_EXPORT_KIND = 'trip-settings';
const VERSION = 1;

export interface SettingsExportInput {
  device: string;
  /** The user level's settings file (its `$schema` and `v` are dropped). */
  settings: Obj;
  /** The user layout files as held, by file stem. */
  layouts: Obj;
  nowMs: number;
}

/** `{fileName, text}`: `trip-settings-<device>-<UTC time, digits only>.json` and the envelope. */
export function exportSettings(input: SettingsExportInput): { fileName: string; text: string } {
  const exportedAt = new Date(input.nowMs).toISOString();
  const settings: Obj = {};
  for (const key of userKeys(input.settings)) settings[key] = input.settings[key];
  const doc = {
    kind: SETTINGS_EXPORT_KIND,
    v: VERSION,
    exportedAt,
    settings,
    layouts: input.layouts,
  };
  return {
    fileName: `trip-settings-${input.device}-${exportedAt.replace(/\D/g, '')}.json`,
    text: `${JSON.stringify(doc, null, 2)}\n`,
  };
}

export type ImportRefusal =
  'unknown-key' | 'wrong-type' | 'out-of-range' | 'level-not-allowed' | 'layout-not-importable';

export interface ImportIntent {
  target: { collection: string; key: Record<string, string> };
  field: string;
  /** Always `set` from an import (merge semantics, S6); typed as an outbox op is. */
  op: 'set' | 'unset';
  value: unknown;
}

/** Where a refused layout part is (UX10): its file, and its page and field or top-level member. */
export interface LayoutPlace {
  file: string;
  page?: string;
  part?: string;
}

export interface Refused {
  key: string;
  reason: ImportRefusal;
  /** Set on a `layout-not-importable` refusal. */
  layout?: LayoutPlace;
}

export interface ImportPlan {
  intents: ImportIntent[];
  /** How many settings the intents set (layout positions not counted). */
  applied: number;
  /** How many layout changes (widget positions) the intents make (UX10). */
  layoutChanges: number;
  refused: Refused[];
  /** Set when the whole file is refused (unparseable, wrong `kind` or `v`): then no intents. */
  error?: string;
}

const whole = (error: string): ImportPlan => ({
  intents: [],
  applied: 0,
  layoutChanges: 0,
  refused: [],
  error,
});

/** Exactly one of `{after}`, `{before}` (a non-empty string), `{first: true}`, `{last: true}`. */
function isPosition(value: unknown): boolean {
  if (!isObj(value)) return false;
  const entries = Object.entries(value);
  if (entries.length !== 1) return false;
  const [[key, v]] = entries as [[string, unknown]];
  if (key === 'after' || key === 'before') return typeof v === 'string' && v !== '';
  return (key === 'first' || key === 'last') && v === true;
}

/** A layout file's metadata members (`newTable`'s `$schema` and `v`), skipped on import. */
const TABLE_METADATA: ReadonlySet<string> = new Set(['$schema', 'v']);

/** The layout intents a file's layouts give, and what they can't express. */
function layoutPlan(layouts: Obj): Pick<ImportPlan, 'intents' | 'refused'> {
  const intents: ImportIntent[] = [];
  const refused: Refused[] = [];
  const refuse = (key: string, layout: LayoutPlace): void => {
    refused.push({ key, reason: 'layout-not-importable', layout });
  };
  for (const [file, doc] of Object.entries(layouts)) {
    if (!isObj(doc)) {
      refuse(`layouts.${file}`, { file });
      continue;
    }
    for (const [member, body] of Object.entries(doc)) {
      // The file's metadata, as `newTable` writes it (COR-3): not layout content.
      if (TABLE_METADATA.has(member)) continue;
      if (member !== 'pages' || !isObj(body)) {
        refuse(`layouts.${file}.${member}`, { file, part: member });
        continue;
      }
      for (const [page, fields] of Object.entries(body)) {
        if (!isObj(fields)) {
          refuse(`layouts.${file}.pages.${page}`, { file, page });
          continue;
        }
        for (const [field, value] of Object.entries(fields)) {
          const intent: ImportIntent = {
            target: { collection: 'layouts', key: { file, page } },
            field,
            op: 'set',
            value,
          };
          const at = locate(intent, EDITABLE_FIELDS);
          if ('reason' in at || !isPosition(value)) {
            refuse(`layouts.${file}.pages.${page}.${field}`, { file, page, part: field });
            continue;
          }
          intents.push(intent);
        }
      }
    }
  }
  return { intents, refused };
}

/**
 * The intents an import file gives (S6), checked against `registry` (the param-extended one) at
 * the user level. `current` is the user level now; an import merges, so it adds no `unset`.
 */
export function planImport(input: {
  text: string;
  registry: SettingsRegistry;
  current: Obj;
}): ImportPlan {
  let doc: unknown;
  try {
    doc = JSON.parse(input.text) as unknown;
  } catch {
    return whole("This file isn't valid JSON, so nothing was imported.");
  }
  if (!isObj(doc) || doc['kind'] !== SETTINGS_EXPORT_KIND) {
    return whole("This file isn't a settings export, so nothing was imported.");
  }
  if (doc['v'] !== VERSION) {
    return whole("This settings export's version isn't one this app reads; nothing was imported.");
  }
  const settings = doc['settings'] ?? {};
  const layouts = doc['layouts'] ?? {};
  if (!isObj(settings) || !isObj(layouts)) {
    return whole('This settings export is damaged, so nothing was imported.');
  }
  const intents: ImportIntent[] = [];
  const refused: Refused[] = [];
  for (const key of userKeys(settings)) {
    const value = settings[key];
    const [problem] = validateSettingsChange(input.registry, 'user', { [key]: value });
    if (problem !== undefined) {
      refused.push({ key, reason: problem.code });
      continue;
    }
    intents.push({
      target: { collection: SETTINGS_TARGET.collection, key: { file: SETTINGS_TARGET.key.file } },
      field: key,
      op: 'set',
      value,
    });
  }
  const applied = intents.length;
  const layout = layoutPlan(layouts);
  return {
    intents: [...intents, ...layout.intents],
    applied,
    layoutChanges: layout.intents.length,
    refused: [...refused, ...layout.refused],
  };
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/** An import's summary line (UX10): "2 settings and 1 layout change applied". */
export function importSummary(plan: ImportPlan): string {
  const parts: string[] = [];
  if (plan.applied > 0) parts.push(plural(plan.applied, 'setting', 'settings'));
  const layouts = plan.layoutChanges;
  if (layouts > 0) parts.push(plural(layouts, 'layout change', 'layout changes'));
  return parts.length === 0 ? 'Nothing applied' : `${parts.join(' and ')} applied`;
}

/** Where a refused layout part is, in words: "The home page's title", "The user layout's tabs". */
function layoutWords(at: LayoutPlace): string {
  if (at.page !== undefined) {
    return at.part === undefined ? `The ${at.page} page` : `The ${at.page} page's ${at.part}`;
  }
  return at.part === undefined ? `The ${at.file} layout` : `The ${at.file} layout's ${at.part}`;
}

const SETTING_REFUSAL: Record<Exclude<ImportRefusal, 'layout-not-importable'>, string> = {
  'unknown-key': 'not a known setting',
  'wrong-type': 'not a valid value',
  'out-of-range': 'out of its range',
  'level-not-allowed': "can't be set by you",
};

/**
 * A refusal in plain words (UX10): a setting by its label (an unknown one by its key), a layout part
 * by its page and part.
 */
export function refusalText(registry: SettingsRegistry, refused: Refused): string {
  if (refused.reason === 'layout-not-importable') {
    return `${refused.layout === undefined ? refused.key : layoutWords(refused.layout)}: can't be imported`;
  }
  const decl = registry.get(refused.key);
  const name = decl === undefined ? refused.key : settingLabel(decl);
  return `${name}: ${SETTING_REFUSAL[refused.reason]}`;
}
