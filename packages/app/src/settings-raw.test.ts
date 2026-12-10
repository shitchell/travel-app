/**
 * The raw-JSON settings edit's pure plan (DESIGN §15.5 "an advanced raw-JSON view", §13.1 "Every
 * edit made through the app … is an op: … settings", §21 phase 1 "settings edited as validated raw
 * JSON"; design:D155, design:D156; residue R4-28; spec-gate digest `.ai/c13-spec.md` S4, S5,
 * GAP-S1, GAP-S2).
 *
 * `planRawEdit({text, current, registry})`: `text` is the editor's JSON, the user level as
 * `key: value` (GAP-S2); `current` the user level as stored now. It returns the op intents to
 * enqueue (unstamped; the outbox's `stampOp` adds `v`, `id`, `dev`, `actor`, `hlc`), one per
 * changed key: `set` for a new or changed value, `unset` for a key the text dropped, target
 * `{collection: "settings", key: {file: "user"}}` (GAP-S1). Any problem refuses the whole save:
 * `{ok: false, problems}` and no intents. A setting problem's text is core's
 * `validateSettingsChange` message, verbatim; a parse failure starts "Invalid JSON".
 */
import { loadPlugins, validateSettingsChange } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { planRawEdit } from './settings-raw.js';

const registry = loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings;
const TARGET = { collection: 'settings', key: { file: 'user' } };

const plan = (text: string, current: Record<string, unknown> = {}) =>
  planRawEdit({ text, current, registry });

/** Core's message for one bad key at the user level. */
function coreMessage(changes: Record<string, unknown>): string {
  const problems = validateSettingsChange(registry, 'user', changes);
  expect(problems).toHaveLength(1);
  return problems[0]?.message ?? '';
}

describe('planRawEdit: a valid change is one op per changed key (S4, GAP-S1, GAP-S2)', () => {
  it('a new user-level value is one set op on settings/user', () => {
    expect(plan('{"ui.tab_cap": 2}')).toEqual({
      ok: true,
      intents: [{ target: TARGET, field: 'ui.tab_cap', op: 'set', value: 2 }],
    });
  });

  it('a value equal to the stored one enqueues nothing', () => {
    expect(plan('{"ui.tab_cap": 2}', { 'ui.tab_cap': 2 })).toEqual({ ok: true, intents: [] });
  });

  it('a deep-equal array or object counts as unchanged', () => {
    expect(plan('{"ui.profiles": ["a"]}', { 'ui.profiles': ['a'] })).toEqual({
      ok: true,
      intents: [],
    });
  });

  it('a changed value is a set op carrying the new value', () => {
    expect(plan('{"ui.tab_cap": 3}', { 'ui.tab_cap': 2 })).toEqual({
      ok: true,
      intents: [{ target: TARGET, field: 'ui.tab_cap', op: 'set', value: 3 }],
    });
  });

  it('a key the text drops is an unset op, with no value', () => {
    const out = plan('{}', { 'ui.tab_cap': 2 });
    expect(out).toEqual({
      ok: true,
      intents: [{ target: TARGET, field: 'ui.tab_cap', op: 'unset' }],
    });
  });

  it('two changed keys are two ops, one per key', () => {
    const out = plan('{"ui.tab_cap": 5, "ui.profiles": ["x"]}');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.intents.map((i) => [i.field, i.op, i.value])).toEqual([
      ['ui.tab_cap', 'set', 5],
      ['ui.profiles', 'set', ['x']],
    ]);
  });

  it('$schema and v in the text are the file envelope, not settings: no op, no problem', () => {
    expect(plan('{"$schema": "urn:trip:schema:settings", "v": 1}')).toEqual({
      ok: true,
      intents: [],
    });
  });
});

describe('planRawEdit: invalid raw JSON is refused with a message, no ops (S5)', () => {
  it('a parse error is refused with a message starting "Invalid JSON"', () => {
    const out = plan('{"ui.tab_cap": ');
    expect(out).toMatchObject({ ok: false });
    if (out.ok) return;
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]?.startsWith('Invalid JSON')).toBe(true);
    expect(out).not.toHaveProperty('intents');
  });

  it.each(['[1]', '5', 'null', '"text"'])(
    'JSON that is not an object (%s) is refused, the message saying it needs an object',
    (text) => {
      const out = plan(text);
      expect(out.ok).toBe(false);
      if (out.ok) return;
      expect(out.problems).toHaveLength(1);
      expect(out.problems[0]).toMatch(/object/);
    },
  );

  it("a wrong type is refused with core's message, verbatim", () => {
    const out = plan('{"ui.tab_cap": true}');
    expect(out).toEqual({ ok: false, problems: [coreMessage({ 'ui.tab_cap': true })] });
    expect(out.ok ? [] : out.problems[0]).toContain('ui.tab_cap takes a number');
  });

  it("an unknown key is refused with core's message, verbatim", () => {
    const out = plan('{"ui.no_such_key": 1}');
    expect(out).toEqual({ ok: false, problems: [coreMessage({ 'ui.no_such_key': 1 })] });
    expect(out.ok ? [] : out.problems[0]).toBe('ui.no_such_key is not a registered setting');
  });

  it("a key whose levels exclude user is refused with core's message, verbatim", () => {
    const value = { light: '#000', dark: '#fff' };
    const out = plan(JSON.stringify({ 'theme.color.surface': value }));
    expect(out).toEqual({
      ok: false,
      problems: [coreMessage({ 'theme.color.surface': value })],
    });
    expect(out.ok ? [] : out.problems[0]).toContain(
      "theme.color.surface can't be set at the user level",
    );
  });

  it('a save with one good and one bad key enqueues nothing, and names only the bad key', () => {
    const out = plan('{"ui.tab_cap": 3, "ui.no_such_key": 1}', { 'ui.tab_cap': 2 });
    expect(out).toEqual({ ok: false, problems: ['ui.no_such_key is not a registered setting'] });
  });

  it('every bad key is named, in the order the text gives them', () => {
    const out = plan('{"ui.zzz": 1, "ui.tab_cap": "four"}');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.problems).toEqual([
      coreMessage({ 'ui.zzz': 1 }),
      coreMessage({ 'ui.tab_cap': 'four' }),
    ]);
  });
});
