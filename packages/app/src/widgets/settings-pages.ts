/**
 * The generated settings pages, the layout widget `SettingsPages` on `#/p/settings` (chunk 43,
 * plan C23a; spec `.ai/reports/43-settings-pages-spec.md` S2-S6, S9, S10; DESIGN §15.5, §15.9).
 *
 * - `#/p/settings`: the index. A search box, a "Changed only" filter, a link per section page,
 *   "Reset all settings" (asked first, in an in-app dialog) and the pairing link.
 * - `#/p/settings/search/<query>`: the index with that query's results, rows with live controls.
 * - `#/p/settings/<slug>`: a section page. Its basic rows, then an "Advanced" disclosure holding
 *   the advanced ones; "Reset this section". Data & sync adds export, import and, under Advanced,
 *   the raw-JSON editor (C13's, unchanged).
 *
 * Every write goes through `ctx.settingsPages.apply` (the user level, the outbox; checked against
 * the param-extended registry), except the three theme selectors' picks, which write this device's
 * level (chunk 44 S5), and the token editor under UI › Theme › Advanced (S6, `theme-editor.ts`).
 * Shapes come from `settings-pages.ts`.
 */
import type { ResolvedSetting } from '@trip/core';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { routeHref, settingsRoute, settingsSubRoute } from '../host/route.js';
import type { LocationPageContext, SettingsPagesContext, WidgetProps } from '../host/types.js';
import {
  DATA_SYNC,
  PRIVACY,
  RowWrites,
  controlStep,
  emptySectionText,
  enumText,
  modifiedRows,
  PUSH_ONLY_KEYS,
  resetIntents,
  searchSettings,
  searchTools,
  settingsPages,
  userKeys,
  whereText,
} from '../settings-pages.js';
import type { ResetScope, SectionPage, SettingRow, SettingsTool } from '../settings-pages.js';
import { SETTINGS_TARGET } from '../settings-raw.js';
import { DATA_USE_PAGE, DATA_USE_TITLE } from '../data-use.js';
import type { SettingIntent } from '../settings-raw.js';
import { importSummary, refusalText } from '../settings-transfer.js';
import type { ImportPlan } from '../settings-transfer.js';
import { SELECTOR_KEYS, THEME_NOT_SAVED, THEME_SAFE_TEXT, selectorOf } from '../theme-device.js';
import { ThemeEditor } from './theme-editor.js';

type Obj = Record<string, unknown>;
type Ctx = WidgetProps['ctx'];

/** Settings' link to the pairing screen, naming notifications once a push block is stored. */
export function pairLinkText(pushPaired: boolean): string {
  return pushPaired ? 'Pair, live updates and notifications' : 'Pair or add live updates';
}

/**
 * What the pages leave out: the push-only settings until push is paired and notifications are on
 * (C28 call 1; UX-01: the sync does nothing while notifications are off).
 */
export function hiddenKeys(ctx: {
  pushPaired?: boolean | undefined;
  notificationsOn?: boolean | undefined;
}): ReadonlySet<string> {
  return ctx.pushPaired === true && ctx.notificationsOn === true ? new Set() : PUSH_ONLY_KEYS;
}

/** The link to the pairing screen, on the Settings index and the notifications section page. */
function pairLink(ctx: Ctx): ComponentChildren {
  return h('p', { key: 'pair' }, h('a', { href: '#/pair' }, pairLinkText(ctx.pushPaired === true)));
}

/** How long a typed number or text waits before it is written. */
const TYPING_MS = 700;

const setIntent = (field: string, value: unknown): SettingIntent => ({
  target: { collection: SETTINGS_TARGET.collection, key: { file: SETTINGS_TARGET.key.file } },
  field,
  op: 'set',
  value,
});

/** Where a resolved value comes from, in words; nothing for the built-in default (S4). */
export function sourceText(r: ResolvedSetting | undefined): string | undefined {
  if (r === undefined) return undefined;
  const profile = r.profile === undefined ? '' : ` (profile ${r.profile})`;
  switch (r.layer) {
    case 'built-in':
      return undefined;
    case 'catalog':
      return 'Set by your data';
    case 'user':
      return 'Changed by you';
    case 'user-profiles':
      return `Set by your profile${profile}`;
    case 'trip':
      return 'Set for this trip';
    case 'trip-profiles':
      return `Set by this trip's profile${profile}`;
    case 'device':
      return 'Set on this device';
    case 'device-profiles':
      return `Set by this device's profile${profile}`;
  }
}

/** An id-safe form of a setting key. */
const idOf = (prefix: string, key: string): string =>
  `${prefix}-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A draft that follows the resolved value whenever that changes. */
function useDraft(value: unknown, show: (v: unknown) => string): [string, (s: string) => void] {
  const [draft, setDraft] = useState(() => show(value));
  const shown = JSON.stringify(value);
  useEffect(() => {
    // `shown` stands for `value`: the draft follows a change of the value, not of its identity.
    setDraft(show(value));
  }, [shown]);
  return [draft, setDraft];
}

interface RowProps {
  row: SettingRow;
  sp: SettingsPagesContext;
  userSet: boolean;
  /** The id prefix, unique per place a row is drawn. */
  at: string;
  /** Shows the row's section (and group) under its label: a search result (UX7). */
  where?: boolean;
}

/** One setting: its label, more description, control, source and Reset (S4, S5). */
function SettingRowView({ row, sp, userSet, at, where }: RowProps): ComponentChildren {
  const [problems, setProblems] = useState<string[]>([]);
  const resolved = row.stale === true ? undefined : sp.resolve(row.key);
  // A write not yet drawn rules what the row shows and compares a change with (C25a).
  const writes = useRef(new RowWrites()).current;
  writes.drawn(resolved?.value);
  const value = writes.base(resolved?.value);
  const id = idOf(at, row.key);
  const more = row.more;
  const descId = `${id}-desc`;
  // A theme selector (chunk 44 S5): picks write this device's level.
  const theme = selectorOf(row.key) === undefined ? undefined : sp.theme;
  const onDevice = theme?.device(row.key);
  const write = (intents: SettingIntent[]): void => {
    void sp.apply(intents).then(setProblems);
  };
  /** A value's write, tracked until it's drawn. */
  const writeValue = (next: unknown): void => {
    writes.sent(next);
    void sp.apply([setIntent(row.key, next)]).then(
      (p) => {
        writes.settled(next, p.length > 0);
        setProblems(p);
      },
      (e: unknown) => {
        writes.settled(next, true);
        throw e;
      },
    );
  };
  /** A theme pick's write; a failed one says so here (review SC-2). */
  const pick = (value: string | undefined): void => {
    theme?.setSelector(row.key, value).then(
      () => {
        setProblems([]);
      },
      () => {
        setProblems([THEME_NOT_SAVED]);
      },
    );
  };
  const commit = (next: unknown): void => {
    // Read at the tap, not at the draw: a write sent since the draw counts.
    if (sameValue(next, writes.base(resolved?.value))) {
      setProblems([]);
      return;
    }
    if (theme !== undefined) {
      setProblems([]);
      pick(String(next));
      return;
    }
    // "Use location" turning on is the user gesture the browser's permission prompt needs
    // (chunk 45 S4): ask before anything is awaited.
    if (row.key === LOCATION_KEY && next === true) sp.location?.request();
    writeValue(next);
  };
  const reset = (): void => {
    // The device's pick first (the level the picker writes), then the user level.
    if (theme !== undefined && onDevice !== undefined) {
      pick(undefined);
      return;
    }
    writes.reset();
    write([unsetOf(setIntent(row.key, undefined))]);
  };
  const helpId = `${id}-default-help`;
  const deviceActions =
    theme === undefined || onDevice === undefined
      ? null
      : [
          h(
            'button',
            {
              key: 'make',
              type: 'button',
              class: 'secondary',
              'aria-describedby': helpId,
              onClick: () => {
                void sp.apply([setIntent(row.key, onDevice)]).then((p) => {
                  setProblems(p);
                  if (p.length === 0) pick(undefined);
                });
              },
            },
            'Make this my default',
          ),
          h(
            'p',
            { key: 'help', id: helpId, class: 'muted' },
            'Other devices keep their own choice until they choose “Use my default”.',
          ),
          theme.synced(row.key)
            ? h(
                'button',
                {
                  key: 'use',
                  type: 'button',
                  class: 'secondary',
                  onClick: () => {
                    pick(undefined);
                  },
                },
                'Use my default',
              )
            : null,
        ];
  const described = more === undefined ? {} : { 'aria-describedby': descId };
  const source = row.stale === true ? 'Not a known setting (stale)' : sourceText(resolved);
  return h('li', { class: 'setting-row', 'data-setting': row.key }, [
    row.stale === true
      ? h('p', { class: 'setting-label' }, row.key)
      : row.control === 'switch'
        ? h('div', { class: 'setting-switch' }, [
            h('input', {
              type: 'checkbox',
              id,
              checked: value === true,
              ...described,
              onChange: (e: Event) => {
                commit((e.currentTarget as HTMLInputElement).checked);
              },
            }),
            h('label', { for: id }, row.label),
          ])
        : h('label', { for: id }, row.label),
    where === true ? h('p', { class: 'muted setting-where' }, whereText(row)) : null,
    more === undefined ? null : h('p', { id: descId, class: 'muted setting-more' }, more),
    row.stale === true || row.control === 'switch'
      ? null
      : h(Control, {
          row,
          id,
          value,
          described,
          commit,
          setProblems,
          disabled: theme?.readOnly === true,
        }),
    source === undefined ? null : h('p', { class: 'muted setting-source' }, source),
    deviceActions,
    userSet || onDevice !== undefined
      ? h(
          'button',
          { type: 'button', class: 'secondary', onClick: reset },
          `Reset ${row.stale === true ? row.key : row.label}`,
        )
      : null,
    problems.length > 0
      ? h(
          'div',
          { role: 'alert' },
          problems.map((p) => h('p', { key: p }, p)),
        )
      : null,
  ]);
}

const unsetOf = (i: SettingIntent): SettingIntent => ({
  target: i.target,
  field: i.field,
  op: 'unset',
});

interface ControlProps {
  row: SettingRow;
  id: string;
  value: unknown;
  described: Obj;
  commit: (v: unknown) => void;
  setProblems: (p: string[]) => void;
  /** A theme pick in `#/safe` (review SC-R2-2): shown, not changeable. */
  disabled?: boolean;
}

/** A row's control by its kind (S4): select, text, slider and number, number, or JSON. */
function Control({
  row,
  id,
  value,
  described,
  commit,
  setProblems,
  disabled = false,
}: ControlProps): ComponentChildren {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const later = (fn: () => void): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, TYPING_MS);
  };
  const now = (fn: () => void): void => {
    clearTimeout(timer.current);
    fn();
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const isJson = row.control === 'json';
  const [draft, setDraft] = useDraft(value, (v) =>
    isJson ? JSON.stringify(v) : typeof v === 'string' || typeof v === 'number' ? String(v) : '',
  );
  const decl = row.decl;
  switch (row.control) {
    case 'select':
      return h(
        'select',
        {
          id,
          value: String(value),
          disabled,
          ...described,
          onChange: (e: Event) => {
            const picked = (e.currentTarget as HTMLSelectElement).value;
            commit((decl?.enum ?? []).find((o) => String(o) === picked) ?? picked);
          },
        },
        (decl?.enum ?? []).map((o) =>
          h(
            'option',
            { key: String(o), value: String(o) },
            decl === undefined ? String(o) : enumText(decl, o),
          ),
        ),
      );
    case 'text':
      return h('input', {
        type: 'text',
        id,
        value: draft,
        ...described,
        onInput: (e: Event) => {
          const v = (e.currentTarget as HTMLInputElement).value;
          setDraft(v);
          later(() => {
            commit(v);
          });
        },
        onChange: (e: Event) => {
          const v = (e.currentTarget as HTMLInputElement).value;
          now(() => {
            commit(v);
          });
        },
      });
    case 'range':
    case 'number': {
      const min = typeof decl?.['min'] === 'number' ? decl['min'] : undefined;
      const max = typeof decl?.['max'] === 'number' ? decl['max'] : undefined;
      // COR-5: from the declaration, so a 0 to 1 param at 1 still reaches 0.5.
      const step = decl === undefined ? 'any' : controlStep(decl);
      const bounds = {
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      };
      /** The draft as a number in range, or the reason it isn't one. */
      const read = (text: string): number | string => {
        const n = text.trim() === '' ? Number.NaN : Number(text);
        if (!Number.isFinite(n)) return `${row.label} takes a number`;
        if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
          return `${row.label} takes a number from ${String(min ?? '')} to ${String(max ?? '')}`;
        }
        return n;
      };
      const settle = (text: string, loud: boolean): void => {
        const n = read(text);
        if (typeof n === 'number') commit(n);
        else if (loud) setProblems([n]);
      };
      const field = h('input', {
        type: 'number',
        id: row.control === 'range' ? `${id}-value` : id,
        value: draft,
        step,
        ...bounds,
        ...(row.control === 'range' ? { 'aria-label': `${row.label} value` } : described),
        onInput: (e: Event) => {
          const v = (e.currentTarget as HTMLInputElement).value;
          setDraft(v);
          later(() => {
            settle(v, false);
          });
        },
        onChange: (e: Event) => {
          const v = (e.currentTarget as HTMLInputElement).value;
          now(() => {
            settle(v, true);
          });
        },
      });
      if (row.control === 'number') return field;
      return h('div', { class: 'setting-range' }, [
        h('input', {
          type: 'range',
          id,
          value: draft,
          step,
          ...bounds,
          ...described,
          onInput: (e: Event) => {
            setDraft((e.currentTarget as HTMLInputElement).value);
          },
          onChange: (e: Event) => {
            const v = (e.currentTarget as HTMLInputElement).value;
            now(() => {
              settle(v, true);
            });
          },
        }),
        field,
      ]);
    }
    default:
      // Arrays and objects: a small JSON field, written when it is left (S4).
      return h('textarea', {
        id,
        rows: 2,
        spellcheck: false,
        value: draft,
        ...described,
        onInput: (e: Event) => {
          setDraft((e.currentTarget as HTMLTextAreaElement).value);
        },
        onChange: (e: Event) => {
          const text = (e.currentTarget as HTMLTextAreaElement).value;
          try {
            commit(JSON.parse(text) as unknown);
          } catch (err) {
            const why = err instanceof Error ? err.message : String(err);
            setProblems([`${row.label}: invalid JSON: ${why}`]);
          }
        },
      });
  }
}

/** Rows as a list, ungrouped first, then each group under its own heading. */
function rowList(
  rows: readonly SettingRow[],
  sp: SettingsPagesContext,
  user: Obj,
  at: string,
  groupTag: 'h4' | 'h5',
  where = false,
): ComponentChildren {
  const groups: string[] = [];
  for (const r of rows)
    if (r.group !== undefined && !groups.includes(r.group)) groups.push(r.group);
  const list = (rs: readonly SettingRow[], label?: string): ComponentChildren =>
    h(
      'ul',
      { class: 'setting-list', ...(label === undefined ? {} : { 'aria-labelledby': label }) },
      rs.map((row) =>
        h(SettingRowView, {
          key: row.key,
          row,
          sp,
          userSet: Object.hasOwn(user, row.key),
          at,
          where,
        }),
      ),
    );
  const loose = rows.filter((r) => r.group === undefined);
  return [
    loose.length === 0 ? null : list(loose),
    ...groups.map((g) => {
      const headId = idOf(`${at}-group`, g);
      return h('div', { key: g }, [
        h(groupTag, { id: headId }, g),
        list(
          rows.filter((r) => r.group === g),
          headId,
        ),
      ]);
    }),
  ];
}

/** Whether this device picks any of `keys` (theme selectors) at its own level (S5). */
function devicePicked(sp: SettingsPagesContext, keys: readonly string[]): boolean {
  const theme = sp.theme;
  return theme !== undefined && keys.some((k) => theme.device(k) !== undefined);
}

/** Resets: the device's theme picks (when asked), then the user-level intents. */
async function resetWith(
  sp: SettingsPagesContext,
  clearPicks: boolean,
  intents: SettingIntent[],
): Promise<string[]> {
  if (clearPicks && sp.theme !== undefined) {
    try {
      await sp.theme.clearSelectors();
    } catch {
      return [THEME_NOT_SAVED];
    }
  }
  return intents.length === 0 ? [] : sp.apply(intents);
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/** Goes to a settings sub-route, replacing the history entry when asked. */
function go(href: string, replace: boolean): void {
  if (replace) location.replace(href);
  else location.hash = href;
}

/**
 * The in-app confirm before resetting everything (S5; never `confirm()`). Disabled while nothing is
 * changed; the dialog opens on Cancel; a done reset says so (UX8).
 */
function ResetAll({ sp, user }: { sp: SettingsPagesContext; user: Obj }): ComponentChildren {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const changed = userKeys(user).length > 0 || devicePicked(sp, Object.values(SELECTOR_KEYS));
  const close = (): void => {
    dialog.current?.close();
  };
  return [
    h('p', { key: 'open' }, [
      h(
        'button',
        {
          type: 'button',
          class: 'secondary',
          disabled: !changed,
          onClick: () => {
            setDone(false);
            dialog.current?.showModal();
            cancel.current?.focus();
          },
        },
        'Reset all settings',
      ),
    ]),
    h('dialog', { key: 'dialog', ref: dialog, 'aria-labelledby': 'settings-reset-all-heading' }, [
      h('h3', { id: 'settings-reset-all-heading' }, 'Reset all settings?'),
      h(
        'p',
        null,
        'Every setting you changed goes back to its default. Settings from your data stay.',
      ),
      h('div', { class: 'dialog-actions' }, [
        h(
          'button',
          {
            type: 'button',
            onClick: () => {
              close();
              const intents = resetIntents(sp.registry, user, { kind: 'everything' });
              void resetWith(sp, true, intents).then((p) => {
                setProblems(p);
                setDone(p.length === 0);
              });
            },
          },
          'Reset all',
        ),
        h(
          'button',
          { type: 'button', class: 'secondary', ref: cancel, autofocus: true, onClick: close },
          'Cancel',
        ),
      ]),
    ]),
    done ? h('p', { key: 'done', role: 'status' }, 'All settings reset') : null,
    problems.length > 0
      ? h(
          'div',
          { key: 'problems', role: 'alert' },
          problems.map((p) => h('p', { key: p }, p)),
        )
      : null,
  ];
}

/** A row without its group: search results list flat, under no group headings. */
function ungrouped(row: SettingRow): SettingRow {
  const out = { ...row };
  delete out.group;
  return out;
}

/** The index and the search results (S5): one view, so the search box keeps its focus. */
function IndexView({
  ctx,
  sp,
  pages,
  query: routed,
}: {
  ctx: Ctx;
  sp: SettingsPagesContext;
  pages: SectionPage[];
  query: string;
}): ComponentChildren {
  const [query, setQuery] = useState(routed);
  const [modifiedOnly, setModifiedOnly] = useState(false);
  useEffect(() => {
    setQuery(routed);
  }, [routed]);
  const safe = ctx.route.safe;
  const user = ctx.userSettings;
  const q = query.trim();
  const onSearch = (e: Event): void => {
    const text = (e.currentTarget as HTMLInputElement).value;
    setQuery(text);
    const view =
      text.trim() === ''
        ? { view: 'index' as const }
        : { view: 'search' as const, query: text.trim() };
    // The first letter opens the results as a page; later ones replace it (one Back leaves).
    go(routeHref(settingsRoute(safe, view)), routed !== '');
  };
  let results: SettingRow[] | undefined;
  // UX6: Data & sync's tools are found too, as entries linking there (not with Changed only).
  let tools: SettingsTool[] = [];
  let status: string | undefined;
  if (q !== '') {
    results = searchSettings(sp.registry, q, hiddenKeys(ctx));
    if (modifiedOnly) {
      const stale = modifiedRows(sp.registry, user).filter(
        (r) => r.stale === true && r.key.toLowerCase().includes(q.toLowerCase()),
      );
      // A device theme pick counts as changed, as on the section and index pages.
      results = [
        ...results.filter((r) => Object.hasOwn(user, r.key) || devicePicked(sp, [r.key])),
        ...stale,
      ];
    } else {
      tools = searchTools(q);
    }
    const found = results.length + tools.length;
    status =
      modifiedOnly && found === 0
        ? 'No changed settings'
        : `${plural(found, 'result', 'results')} for ${q}`;
  } else if (modifiedOnly) {
    results = modifiedRows(sp.registry, user);
    status =
      results.length === 0
        ? 'No changed settings'
        : plural(results.length, 'changed setting', 'changed settings');
  }
  return [
    h('search', { key: 'search', class: 'settings-search' }, [
      h('label', { for: 'settings-search' }, 'Search settings'),
      h('input', {
        type: 'search',
        id: 'settings-search',
        value: query,
        autocomplete: 'off',
        onInput: onSearch,
      }),
      h('div', { class: 'setting-switch' }, [
        h('input', {
          type: 'checkbox',
          id: 'settings-changed-only',
          checked: modifiedOnly,
          onChange: (e: Event) => {
            setModifiedOnly((e.currentTarget as HTMLInputElement).checked);
          },
        }),
        h('label', { for: 'settings-changed-only' }, 'Changed only'),
      ]),
    ]),
    results === undefined
      ? h(
          'ul',
          { key: 'sections', 'aria-label': 'Settings pages' },
          pages.map((p) =>
            h(
              'li',
              { key: p.slug },
              h(
                'a',
                { href: routeHref(settingsRoute(safe, { view: 'section', slug: p.slug })) },
                p.section,
              ),
            ),
          ),
        )
      : h('div', { key: 'results' }, [
          h('p', { role: 'status' }, status),
          rowList(results.map(ungrouped), sp, user, 'settings-found', 'h4', true),
          tools.length === 0
            ? null
            : h(
                'ul',
                { class: 'setting-list', 'aria-label': 'Tools' },
                tools.map((t) =>
                  h('li', { key: t.label, class: 'setting-row' }, [
                    h(
                      'a',
                      { href: routeHref(settingsRoute(safe, { view: 'section', slug: t.slug })) },
                      t.label,
                    ),
                    h('p', { class: 'muted setting-where' }, t.section),
                  ]),
                ),
              ),
        ]),
    h(ResetAll, { key: 'reset-all', sp, user }),
    // C20-UX2: a paired device's tap path to the pairing screen (re-pair, or add a join code);
    // with a push block stored, where notifications are turned on too (C22b round 1, UX-05).
    pairLink(ctx),
  ];
}

/** The raw-JSON settings editor (C13; S4, S5), unchanged; under Data & sync › Advanced (S9). */
export function RawSettingsForm({ id, ctx }: { id: string; ctx: Ctx }): ComponentChildren {
  const [text, setText] = useState(() => JSON.stringify(ctx.userSettings, null, 2));
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const field = `${id}-json`;
  const save = (): void => {
    setSaved(false);
    void ctx.saveSettings(text).then((p) => {
      setProblems(p);
      setSaved(p.length === 0);
    });
  };
  return h(
    'form',
    {
      'aria-label': 'Raw settings',
      onSubmit: (e: Event) => {
        e.preventDefault();
      },
    },
    [
      h('label', { for: field }, 'Settings JSON'),
      h('textarea', {
        id: field,
        rows: 8,
        spellcheck: false,
        value: text,
        onInput: (e: Event) => {
          setText((e.currentTarget as HTMLTextAreaElement).value);
        },
      }),
      h('button', { type: 'button', onClick: save }, 'Save'),
      problems.length > 0
        ? h(
            'div',
            { role: 'alert' },
            problems.map((p) => h('p', { key: p }, p)),
          )
        : null,
      saved ? h('p', { role: 'status' }, 'Saved') : null,
    ],
  );
}

/** Data & sync's export and import (S6). */
function Transfer({ sp }: { sp: SettingsPagesContext }): ComponentChildren {
  const picker = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<ImportPlan | undefined>(undefined);
  const onFile = (e: Event): void => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined) return;
    void file
      .text()
      .then((text) => sp.importText(text))
      .then(setPlan);
  };
  let summary: ComponentChildren = null;
  if (plan?.error !== undefined) {
    summary = h('p', { role: 'alert' }, plan.error);
  } else if (plan !== undefined) {
    summary = h('div', { role: 'status' }, [
      h('p', null, importSummary(plan)),
      plan.refused.length === 0
        ? null
        : [
            h('p', null, 'Not imported:'),
            h(
              'ul',
              { 'aria-label': 'Not imported' },
              plan.refused.map((r) => h('li', { key: r.key }, refusalText(sp.registry, r))),
            ),
          ],
    ]);
  }
  return [
    h(
      'p',
      { key: 'about' },
      'Save your settings and layout changes to a file, or bring them in from one. An import changes only the settings the file holds.',
    ),
    h('div', { key: 'actions', class: 'dialog-actions' }, [
      h(
        'button',
        {
          type: 'button',
          onClick: () => {
            sp.exportFile();
          },
        },
        'Export settings',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'secondary',
          onClick: () => {
            picker.current?.click();
          },
        },
        'Import settings',
      ),
    ]),
    h('input', {
      key: 'picker',
      ref: picker,
      type: 'file',
      accept: 'application/json,.json',
      hidden: true,
      tabIndex: -1,
      'aria-hidden': 'true',
      onChange: onFile,
    }),
    summary,
  ];
}

const LOCATION_KEY = 'location.enabled';
const LOCATION_SECTION = 'Location & check-ins';
/** Its page also links to the pairing screen, where notifications are turned on (C25b UX-05). */
const NOTIFICATIONS_SECTION = 'Notifications & calendar';

/** How to allow location again where the browser blocks it (chunk 45 S4; DESIGN §16.1). */
export const ALLOW_STEPS: readonly (readonly [string, string])[] = [
  ['Chrome Android', 'tap the icon left of the address, then Permissions, Location, Allow.'],
  ['Chrome desktop', 'click the icon left of the address, then Site settings, Location, Allow.'],
  ['Firefox', 'click the icon left of the address and clear the blocked location permission.'],
  [
    'Safari',
    'on a Mac, Safari, Settings, Websites, Location; on iPhone or iPad, Settings, Apps, Safari, Location. Choose Allow.',
  ],
];

/**
 * Location & check-ins beyond its rows (chunk 45): the setting on but this device not yet asked
 * (review UX-01), a blocked permission's steps, muted places.
 */
function LocationExtras({
  loc,
  enabled,
}: {
  loc: LocationPageContext;
  enabled: boolean;
}): ComponentChildren {
  const [problems, setProblems] = useState<string[]>([]);
  return h('div', { class: 'location-extras' }, [
    enabled && loc.permission === 'prompt'
      ? h('div', { class: 'location-prompt' }, [
          h('p', null, "Location is on, but this device hasn't been allowed yet."),
          h(
            'button',
            {
              type: 'button',
              class: 'secondary',
              // The tap is the user gesture the browser's permission prompt needs.
              onClick: () => {
                loc.request();
              },
            },
            'Allow on this device',
          ),
        ])
      : null,
    loc.permission === 'denied'
      ? h('div', { class: 'location-blocked' }, [
          h('p', null, 'This browser blocks location for this app. To allow it:'),
          h(
            'ul',
            null,
            ALLOW_STEPS.map(([browser, steps]) =>
              h('li', { key: browser }, [h('strong', null, browser), `: ${steps}`]),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'secondary',
              onClick: () => {
                loc.checkAgain();
              },
            },
            'Check again',
          ),
        ])
      : null,
    loc.permission === 'unsupported'
      ? h('p', { class: 'muted' }, "This browser can't share your location.")
      : null,
    [
      h('h4', null, 'Places you asked not to be prompted about'),
      loc.muted.length === 0
        ? h(
            'p',
            { class: 'muted' },
            'None. Use "Don\'t ask for this place" on a check-in prompt to add one.',
          )
        : h(
            'ul',
            null,
            loc.muted.map((m) =>
              h('li', { key: m.activity }, [
                h('span', null, m.name),
                ' ',
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'secondary',
                    'aria-label': `Ask again about ${m.name}`,
                    onClick: () => {
                      void loc.askAgain(m.activity).then(setProblems);
                    },
                  },
                  'Ask again',
                ),
              ]),
            ),
          ),
    ],
    problems.length > 0
      ? h(
          'div',
          { role: 'alert' },
          problems.map((p) => h('p', { key: p }, p)),
        )
      : null,
  ]);
}

/** A section page (S2, S4, S5): basic rows, the Advanced disclosure, Reset this section. */
function SectionView({
  id,
  ctx,
  sp,
  page,
}: {
  id: string;
  ctx: Ctx;
  sp: SettingsPagesContext;
  page: SectionPage;
}): ComponentChildren {
  const basic = page.rows.filter((r) => r.tier === 'basic');
  const advanced = page.rows.filter((r) => r.tier !== 'basic');
  const dataSync = page.section === DATA_SYNC;
  // UX5: a page with nothing basic opens on its Advanced settings (Data & sync's tools are its
  // basic content, so it stays closed there).
  const [open, setOpen] = useState(basic.length === 0 && !dataSync);
  const [problems, setProblems] = useState<string[]>([]);
  const user = ctx.userSettings;
  const scope: ResetScope = { kind: 'section', slug: page.slug };
  const pickKeys = page.rows.map((r) => r.key).filter((k) => selectorOf(k) !== undefined);
  // UI › Theme: the device's picks count as changed, and the token editor is its Advanced part.
  const themed = sp.theme !== undefined && pickKeys.length > 0 ? sp.theme : undefined;
  const userSetHere =
    resetIntents(sp.registry, user, scope).length > 0 || devicePicked(sp, pickKeys);
  const advId = `${id}-advanced`;
  const advAboutId = `${id}-advanced-about`;
  const headId = `${id}-section-heading`;
  return h('div', { 'aria-labelledby': headId, role: 'group' }, [
    h(
      'p',
      null,
      h('a', { href: routeHref(settingsRoute(ctx.route.safe, { view: 'index' })) }, 'All settings'),
    ),
    h('h3', { id: headId }, page.section),
    themed?.readOnly === true ? h('p', null, THEME_SAFE_TEXT) : null,
    dataSync ? h(Transfer, { sp }) : null,
    rowList(basic, sp, user, `${id}-basic`, 'h4'),
    page.section === NOTIFICATIONS_SECTION ? pairLink(ctx) : null,
    // Chunk 50 S4 (DESIGN §15.9 Privacy row): the generated "how we use your data" page.
    page.section === PRIVACY
      ? h(
          'p',
          null,
          h(
            'a',
            { href: routeHref({ kind: 'page', safe: ctx.route.safe, page: DATA_USE_PAGE }) },
            DATA_USE_TITLE,
          ),
        )
      : null,
    page.section === LOCATION_SECTION && sp.location !== undefined
      ? h(LocationExtras, {
          loc: sp.location,
          enabled: sp.resolve(LOCATION_KEY)?.value === true,
        })
      : null,
    advanced.length > 0 || dataSync || themed !== undefined
      ? [
          h(
            'button',
            {
              type: 'button',
              class: 'secondary disclosure',
              'aria-expanded': open ? 'true' : 'false',
              'aria-controls': advId,
              ...(dataSync ? { 'aria-describedby': advAboutId } : {}),
              onClick: () => {
                setOpen(!open);
              },
            },
            'Advanced',
          ),
          // UX6: what Data & sync's Advanced holds, tied to its disclosure.
          dataSync
            ? h('p', { id: advAboutId, class: 'muted' }, 'Edit all your settings as JSON')
            : null,
          h(
            'div',
            { id: advId, hidden: !open },
            open
              ? [
                  rowList(advanced, sp, user, `${id}-advanced`, 'h4'),
                  dataSync ? h(RawSettingsForm, { id, ctx }) : null,
                  themed === undefined
                    ? null
                    : h(ThemeEditor, { key: 'theme', id, registry: sp.registry, theme: themed }),
                ]
              : null,
          ),
        ]
      : null,
    page.rows.length === 0
      ? null
      : h(
          'p',
          null,
          h(
            'button',
            {
              type: 'button',
              class: 'secondary',
              disabled: !userSetHere,
              onClick: () => {
                const intents = resetIntents(sp.registry, user, scope);
                void resetWith(sp, pickKeys.length > 0, intents).then(setProblems);
              },
            },
            'Reset this section',
          ),
        ),
    problems.length > 0
      ? h(
          'div',
          { role: 'alert' },
          problems.map((p) => h('p', { key: p }, p)),
        )
      : null,
  ]);
}

/** The `SettingsPages` widget: the index, the search results or a section page, by route. */
export function SettingsPages({ id, ctx }: WidgetProps): ComponentChildren {
  const sp = ctx.settingsPages;
  if (sp === undefined) return h('p', { role: 'alert' }, 'Settings are not available here.');
  const sub = settingsSubRoute(ctx.route) ?? { view: 'index' as const };
  const pages = settingsPages(sp.registry, hiddenKeys(ctx));
  if (sub.view === 'section') {
    const page = pages.find((p) => p.slug === sub.slug);
    if (page === undefined) {
      return [
        h('p', { key: 'none' }, emptySectionText(sub.slug)),
        h(
          'p',
          { key: 'all' },
          h(
            'a',
            { href: routeHref(settingsRoute(ctx.route.safe, { view: 'index' })) },
            'All settings',
          ),
        ),
      ];
    }
    return h(SectionView, { key: `section:${page.slug}`, id, ctx, sp, page });
  }
  return h(IndexView, {
    key: 'index',
    ctx,
    sp,
    pages,
    query: sub.view === 'search' ? sub.query : '',
  });
}
