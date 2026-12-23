/**
 * Export and import of settings and layouts (chunk 43; spec `.ai/reports/43-settings-pages-spec.md`
 * S6), in `export.ts`'s envelope and file-name style. An import merges: each key the file holds is
 * one `set` intent through `saveSettings`'s intent path; a key the file doesn't mention is left
 * alone. Of a layout, only what the layouts field registry expresses (`widgets@.<id>` positions)
 * is imported; anything else is reported, never applied.
 */
import { EDITABLE_FIELDS, locate, validateSettingsChange } from '@trip/core';
import type { Op, SettingsRegistry } from '@trip/core';
import { SETTINGS_TARGET } from './settings-raw.js';
import { userKeys } from './settings-pages.js';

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
  'unknown-key' | 'wrong-type' | 'level-not-allowed' | 'layout-not-importable';

export interface ImportIntent {
  target: { collection: string; key: Record<string, string> };
  field: string;
  /** Always `set` from an import (merge semantics, S6); typed as an outbox op is. */
  op: 'set' | 'unset';
  value: unknown;
}

export interface ImportPlan {
  intents: ImportIntent[];
  /** How many settings the intents set (layout positions not counted). */
  applied: number;
  refused: { key: string; reason: ImportRefusal }[];
  /** Set when the whole file is refused (unparseable, wrong `kind` or `v`): then no intents. */
  error?: string;
}

const whole = (error: string): ImportPlan => ({ intents: [], applied: 0, refused: [], error });

/** Exactly one of `{after}`, `{before}` (a non-empty string), `{first: true}`, `{last: true}`. */
function isPosition(value: unknown): boolean {
  if (!isObj(value)) return false;
  const entries = Object.entries(value);
  if (entries.length !== 1) return false;
  const [[key, v]] = entries as [[string, unknown]];
  if (key === 'after' || key === 'before') return typeof v === 'string' && v !== '';
  return (key === 'first' || key === 'last') && v === true;
}

/** The layout intents a file's layouts give, and what they can't express. */
function layoutPlan(layouts: Obj): Pick<ImportPlan, 'intents' | 'refused'> {
  const intents: ImportIntent[] = [];
  const refused: ImportPlan['refused'] = [];
  const refuse = (key: string): void => {
    refused.push({ key, reason: 'layout-not-importable' });
  };
  for (const [file, doc] of Object.entries(layouts)) {
    if (!isObj(doc)) {
      refuse(`layouts.${file}`);
      continue;
    }
    for (const [member, body] of Object.entries(doc)) {
      if (member === '$schema') continue;
      if (member !== 'pages' || !isObj(body)) {
        refuse(`layouts.${file}.${member}`);
        continue;
      }
      for (const [page, fields] of Object.entries(body)) {
        if (!isObj(fields)) {
          refuse(`layouts.${file}.pages.${page}`);
          continue;
        }
        for (const [field, value] of Object.entries(fields)) {
          const intent: ImportIntent = {
            target: { collection: 'layouts', key: { file, page } },
            field,
            op: 'set',
            value,
          };
          const at = locate(intent as unknown as Op, EDITABLE_FIELDS);
          if ('reason' in at || !isPosition(value)) {
            refuse(`layouts.${file}.pages.${page}.${field}`);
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
  const refused: ImportPlan['refused'] = [];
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
    refused: [...refused, ...layout.refused],
  };
}
