/**
 * The calendar settings (chunk 48, plan-v0.2 C27; DESIGN-v25 §14.2 "Settings", "Mapping",
 * "Task component"; §14.1 "Reminder time"). Declared in `defaults/settings/calendar.json` beside
 * `calendar.home_tz`, registered under the `calendar` namespace, resolved through the stack.
 *
 * `calendar.mode` offers only `export` until phase 3 (s7-r2), so `feed` (and `both`) are refused.
 * Minute counts can't be negative; `calendar.todo_window_minutes` is at least 1, since a VTODO's
 * DUE must be strictly later than its DTSTART (RFC 5545, §14.2).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildSettingsStack,
  createSettingsRegistry,
  resolveSetting,
  validateSettingsChange,
} from './index.js';

type Obj = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const calendarJson = (): Obj =>
  JSON.parse(readFileSync(join(ROOT, 'defaults', 'settings', 'calendar.json'), 'utf8')) as Obj;

function registry() {
  const reg = createSettingsRegistry();
  reg.registerSettings('calendar', calendarJson());
  return reg;
}

const resolved = (key: string): unknown =>
  resolveSetting(buildSettingsStack({ registry: registry() }), key)?.value;

const problemsFor = (key: string, value: unknown) =>
  validateSettingsChange(registry(), 'user', { [key]: value }).filter((p) => p.key === key);

/** The key is declared and this value is refused for its type, enum or range. */
const refusedCodes = (key: string, value: unknown): string[] =>
  problemsFor(key, value).map((p) => p.code);
const VALUE_REFUSAL: unknown = expect.stringMatching(/^(wrong-type|out-of-range)$/);

describe('calendar settings: declared, with their built-in defaults', () => {
  it.each([
    ['calendar.mode', 'export'],
    ['calendar.alarm_minutes', 30],
    ['calendar.task_alarm_minutes', 15],
    ['calendar.allday_alarm_time', '08:00'],
    ['calendar.task_component', 'vevent'],
    ['calendar.todo_window_minutes', 60],
  ])('%s resolves to %j', (key, value) => {
    expect(resolved(key)).toEqual(value);
  });

  it('calendar.home_tz is still declared alongside them', () => {
    expect(registry().get('calendar.home_tz')).toBeDefined();
  });

  it.each([
    'calendar.mode',
    'calendar.alarm_minutes',
    'calendar.task_alarm_minutes',
    'calendar.allday_alarm_time',
    'calendar.task_component',
    'calendar.todo_window_minutes',
  ])('%s can be set at the user level', (key) => {
    expect(registry().get(key)?.levels).toContain('user');
  });
});

describe('calendar.mode: only export until phase 3', () => {
  it('offers exactly ["export"]', () => {
    expect(registry().get('calendar.mode')?.enum).toEqual(['export']);
  });

  it('accepts export', () => {
    expect(problemsFor('calendar.mode', 'export')).toEqual([]);
  });

  it.each(['feed', 'both'])('refuses %j', (value) => {
    expect(refusedCodes('calendar.mode', value)).toEqual([VALUE_REFUSAL]);
  });
});

describe('calendar.task_component: vevent | vtodo | both', () => {
  it.each(['vevent', 'vtodo', 'both'])('accepts %j', (value) => {
    expect(problemsFor('calendar.task_component', value)).toEqual([]);
  });

  it.each(['vjournal', 'VEVENT', 7])('refuses %j', (value) => {
    expect(refusedCodes('calendar.task_component', value)).toEqual([VALUE_REFUSAL]);
  });
});

describe('calendar minute settings are numbers within range', () => {
  it.each(['calendar.alarm_minutes', 'calendar.task_alarm_minutes'])(
    '%s accepts 0 and refuses -1 and a string',
    (key) => {
      expect(problemsFor(key, 0)).toEqual([]);
      expect(refusedCodes(key, -1)).toEqual([VALUE_REFUSAL]);
      expect(refusedCodes(key, '15')).toEqual([VALUE_REFUSAL]);
    },
  );

  it('calendar.todo_window_minutes refuses 0 (DUE must be strictly later than DTSTART)', () => {
    expect(problemsFor('calendar.todo_window_minutes', 1)).toEqual([]);
    expect(refusedCodes('calendar.todo_window_minutes', 0)).toEqual([VALUE_REFUSAL]);
  });

  it('calendar.allday_alarm_time is a string', () => {
    expect(problemsFor('calendar.allday_alarm_time', '07:30')).toEqual([]);
    expect(refusedCodes('calendar.allday_alarm_time', 730)).toEqual([VALUE_REFUSAL]);
  });
});
