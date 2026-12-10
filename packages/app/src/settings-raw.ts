/**
 * The raw-JSON settings edit's pure plan (DESIGN §15.5 "an advanced raw-JSON view", §13.1;
 * design:D155, design:D156; residue R4-28; spec-gate digest `.ai/c13-spec.md` S4, S5, GAP-S1,
 * GAP-S2): the editor's text is the user level as `key: value`; a save is one op intent per
 * changed key, and any problem refuses the whole save.
 */
import { validateSettingsChange } from '@trip/core';
import type { SettingsRegistry } from '@trip/core';
import { HOST_TEXT } from './host/boundary.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The settings file's envelope members, never settings (GAP-S1). */
const ENVELOPE: ReadonlySet<string> = new Set(['$schema', 'v']);

/** Where a user-level setting op lands: `~<user>/settings/user.json` (GAP-S1). */
export const SETTINGS_TARGET = { collection: 'settings', key: { file: 'user' } } as const;

export interface SettingIntent {
  target: { collection: string; key: { file: string } };
  field: string;
  op: 'set' | 'unset';
  value?: unknown;
}

export type RawEditPlan =
  { ok: true; intents: SettingIntent[] } | { ok: false; problems: string[] };

/** Deep equality over JSON values (key order ignored). */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => same(v, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && same(a[k], b[k]));
  }
  return Object.is(a, b);
}

const target = (): SettingIntent['target'] => ({
  collection: SETTINGS_TARGET.collection,
  key: { file: SETTINGS_TARGET.key.file },
});

/** The save's op intents, or every problem (and none). */
export function planRawEdit(input: {
  text: string;
  current: Obj;
  registry: SettingsRegistry;
}): RawEditPlan {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text) as unknown;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { ok: false, problems: [`${HOST_TEXT.invalidJson}: ${why}`] };
  }
  if (!isObj(parsed)) {
    return { ok: false, problems: ['The settings must be a JSON object of key: value pairs'] };
  }
  const problems = validateSettingsChange(input.registry, 'user', parsed);
  if (problems.length > 0) return { ok: false, problems: problems.map((p) => p.message) };
  const intents: SettingIntent[] = [];
  for (const [field, value] of Object.entries(parsed)) {
    if (ENVELOPE.has(field)) continue;
    if (field in input.current && same(input.current[field], value)) continue;
    intents.push({ target: target(), field, op: 'set', value });
  }
  for (const field of Object.keys(input.current)) {
    if (ENVELOPE.has(field) || field in parsed) continue;
    intents.push({ target: target(), field, op: 'unset' });
  }
  return { ok: true, intents };
}
