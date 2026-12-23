/**
 * The token editor under UI › Theme › Advanced (chunk 44; spec `.ai/reports/44-themes-spec.md` S6;
 * DESIGN §15.8, §15.9). Generated from the registry's `css-token` entries, grouped by section in
 * registration order, each named by its label. Edits are device-level overrides for the (scheme,
 * mode) in effect, written through `ThemePageContext` (the device theme record).
 *
 * - colour: a colour input named by the label plus a textbox "<label> value" (the source of truth);
 * - length with `min` and `max`: a slider plus a "<label> value" textbox; other lengths and
 *   shadows: a textbox; number: a number input; font: a select of system stacks.
 * - A refused value (the breakout refusal, core's `themeValue`) is marked invalid and not stored.
 * - A contrast warning (role status) on an overridden colour whose registry pair falls short.
 * - Where each value comes from ("From Aqua", "Default"…), and a length's format hint.
 * - "Contrast warnings", "Reset all edits for <scheme> · <mode>" (asked first), "Export theme"
 *   and "Import theme" (its plan shown, applied on "Apply theme").
 */
import { contrastProblems, themeValue } from '@trip/core';
import type {
  ContrastProblem,
  SettingDeclaration,
  SettingsRegistry,
  ThemeSource,
} from '@trip/core';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ThemePageContext } from '../host/types.js';
import { THEME_NOT_SAVED } from '../theme-device.js';
import { themeImportChanges, themeRefusalText } from '../theme-transfer.js';
import type { ThemeImportPlan } from '../theme-transfer.js';

/** How long typing waits before it is written (as the settings rows). */
const TYPING_MS = 700;

/** The system font stacks offered (DESIGN §15.8: system and bundled only; none bundled yet). */
export const FONT_STACKS: readonly { label: string; value: string }[] = [
  { label: 'System sans', value: "system-ui, -apple-system, 'Segoe UI', 'Roboto', sans-serif" },
  { label: 'Serif', value: "ui-serif, Georgia, 'Times New Roman', serif" },
  { label: 'Monospace', value: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace" },
  { label: 'Rounded', value: "ui-rounded, 'SF Pro Rounded', system-ui, sans-serif" },
];

/** A token's shown name: its label, else its key. */
const labelOf = (decl: SettingDeclaration | undefined, key: string): string =>
  typeof decl?.['label'] === 'string' ? decl['label'] : key;

/** The ratio as shown: rounded down to one place, so a pair just short never reads as passing. */
const ratioText = (n: number): string => (Math.floor(n * 10) / 10).toFixed(1);

/** The low-contrast warning for one pair, seen from `key`'s side. */
export function contrastText(
  registry: SettingsRegistry,
  key: string,
  problem: ContrastProblem,
): string {
  const other = problem.key === key ? problem.against : problem.key;
  return `Low contrast: ${ratioText(problem.ratio)}:1 against ${labelOf(registry.get(other), other)} (needs ${String(problem.min)}:1)`;
}

/** A choice's shown label for a `ui.theme.*` selector, else the value itself. */
const choiceOf = (registry: SettingsRegistry, key: string, value: string): string =>
  registry.get(key)?.enum_labels?.[value] ?? value;

/**
 * Where a token's value comes from, in plain words (review UX-06): "Default", "Set by your data",
 * "From Aqua", "From Density: Big", "Changed on this device".
 */
export function tokenSourceText(
  registry: SettingsRegistry,
  source: ThemeSource | undefined,
): string {
  if (source === undefined || source === 'built-in') return 'Default';
  if (source === 'catalog') return 'Set by your data';
  if (source === 'override') return 'Changed on this device';
  if ('scheme' in source) return `From ${choiceOf(registry, 'ui.theme.scheme', source.scheme)}`;
  const density = registry.get('ui.theme.density');
  const name = typeof density?.['label'] === 'string' ? density['label'] : 'Density';
  return `From ${name}: ${choiceOf(registry, 'ui.theme.density', source.density)}`;
}

/** The format hint of a length's text field (review UX-06). */
export const LENGTH_HINT = 'A size such as 1rem or 16px';

/** `#rgb`, `#rrggbb` or `rgb()` as `#rrggbb` for a colour input; undefined for anything else. */
export function hexOf(value: string): string | undefined {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
  if (hex !== undefined) return `#${hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex}`;
  const m = /^rgba?\(([^)]*)\)$/.exec(v)?.[1];
  if (m === undefined) return undefined;
  const parts = m
    .split(/[\s,/]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((p) => Math.round(Number(p)));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return undefined;
  }
  return `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

/** A CSS length's number and unit (`16px` → 16, `px`), or undefined. */
function lengthOf(value: unknown): { n: number; unit: string } | undefined {
  if (typeof value !== 'string') return undefined;
  const m = /^\s*(-?\d*\.?\d+)([a-z%]*)\s*$/i.exec(value);
  if (m === null) return undefined;
  return { n: Number(m[1]), unit: (m[2] ?? '').toLowerCase() };
}

/** A length in `unit` (px ↔ rem/em at the 16px root), or undefined when it can't be converted. */
function lengthIn(value: string, unit: string): number | undefined {
  const l = lengthOf(value);
  if (l === undefined) return undefined;
  if (l.unit === unit) return l.n;
  const rootish = (u: string): boolean => u === 'rem' || u === 'em';
  if (unit === 'px' && rootish(l.unit)) return l.n * 16;
  if (rootish(unit) && l.unit === 'px') return l.n / 16;
  return undefined;
}

/** An id-safe form of a token key. */
const idOf = (prefix: string, key: string): string =>
  `${prefix}-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;

interface TokenProps {
  decl: SettingDeclaration;
  id: string;
  value: string;
  overridden: boolean;
  /** Where the value comes from, in words. */
  source: string;
  warnings: string[];
  /** Whether this token's warnings are shown (colours, with the toggle on). */
  warns: boolean;
  theme: ThemePageContext;
}

/** One token: its control, its value, its reset and, for a colour, its contrast warning. */
function TokenView({
  decl,
  id,
  value,
  overridden,
  source,
  warnings,
  warns,
  theme,
}: TokenProps): ComponentChildren {
  const label = labelOf(decl, decl.key);
  const kind = typeof decl['token_kind'] === 'string' ? decl['token_kind'] : 'text';
  // `#/safe` (review SC-R2-2): the defaults shown, nothing changeable.
  const disabled = theme.readOnly;
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const [failed, setFailed] = useState(false);
  /** An override's write; a failed one says so under the token (review SC-2). */
  const save = (next: string | undefined): void => {
    theme.setOverride(decl.key, next).then(
      () => {
        setFailed(false);
      },
      () => {
        setFailed(true);
      },
    );
  };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setDraft(value);
    setInvalid(false);
  }, [value]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const errId = `${id}-error`;
  const hintId = `${id}-hint`;
  const hinted = kind === 'length';
  /** Writes `text` (now, or after the typing pause); a refused value is marked, not stored. */
  const edit = (text: string, wait: boolean): void => {
    setDraft(text);
    clearTimeout(timer.current);
    const clean = themeValue(text);
    if (clean === undefined) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    const write = (): void => {
      if (clean !== value) save(clean);
    };
    if (wait) timer.current = setTimeout(write, TYPING_MS);
    else write();
  };
  const onText = (wait: boolean) => (e: Event) => {
    edit((e.currentTarget as HTMLInputElement).value, wait);
  };
  const textField = (named: string, fieldId: string): ComponentChildren =>
    h('input', {
      type: 'text',
      id: fieldId,
      value: draft,
      disabled,
      spellcheck: false,
      autocomplete: 'off',
      'aria-label': named,
      'aria-invalid': invalid ? 'true' : 'false',
      ...(invalid || hinted
        ? { 'aria-describedby': [hinted ? hintId : '', invalid ? errId : ''].join(' ').trim() }
        : {}),
      onInput: onText(true),
      onChange: onText(false),
    });

  let control: ComponentChildren;
  const min = typeof decl['min'] === 'string' ? lengthOf(decl['min']) : undefined;
  const max = typeof decl['max'] === 'string' ? lengthOf(decl['max']) : undefined;
  if (kind === 'color') {
    control = [
      h('label', { key: 'l', for: id }, label),
      h('div', { key: 'c', class: 'theme-color' }, [
        h('input', {
          type: 'color',
          id,
          disabled,
          value: hexOf(draft) ?? hexOf(value) ?? '#000000',
          onInput: onText(true),
          onChange: onText(false),
        }),
        textField(`${label} value`, `${id}-value`),
      ]),
    ];
  } else if (kind === 'length' && min !== undefined && max !== undefined && min.unit === max.unit) {
    const at = lengthIn(draft, min.unit) ?? lengthIn(value, min.unit) ?? min.n;
    control = [
      h('label', { key: 'l', for: id }, label),
      h('div', { key: 'r', class: 'setting-range' }, [
        h('input', {
          type: 'range',
          id,
          disabled,
          min: min.n,
          max: max.n,
          step: 1,
          value: at,
          onInput: (e: Event) => {
            edit(`${(e.currentTarget as HTMLInputElement).value}${min.unit}`, true);
          },
          onChange: (e: Event) => {
            edit(`${(e.currentTarget as HTMLInputElement).value}${min.unit}`, false);
          },
        }),
        textField(`${label} value`, `${id}-value`),
      ]),
    ];
  } else if (kind === 'number') {
    control = [
      h('label', { key: 'l', for: id }, label),
      h('input', {
        key: 'n',
        type: 'number',
        id,
        disabled,
        step: 'any',
        value: draft,
        'aria-invalid': invalid ? 'true' : 'false',
        ...(invalid ? { 'aria-describedby': errId } : {}),
        onInput: onText(true),
        onChange: onText(false),
      }),
    ];
  } else if (kind === 'font') {
    const known = FONT_STACKS.some((f) => f.value === value);
    control = [
      h('label', { key: 'l', for: id }, label),
      h(
        'select',
        {
          key: 's',
          id,
          value,
          disabled,
          onChange: (e: Event) => {
            edit((e.currentTarget as HTMLSelectElement).value, false);
          },
        },
        [
          ...FONT_STACKS.map((f) => h('option', { key: f.label, value: f.value }, f.label)),
          known ? null : h('option', { key: 'custom', value }, 'Custom'),
        ],
      ),
    ];
  } else {
    control = [h('label', { key: 'l', for: id }, label), textField(label, id)];
  }
  return h('li', { class: 'setting-row theme-token', 'data-token': decl.key }, [
    control,
    hinted ? h('p', { id: hintId, class: 'muted' }, LENGTH_HINT) : null,
    invalid
      ? h('p', { id: errId, class: 'theme-error' }, `${label}: that value can't be used`)
      : null,
    h('p', { class: 'muted setting-source' }, source),
    warns
      ? h(
          'div',
          { role: 'status', class: 'theme-warning' },
          warnings.map((w) => h('p', { key: w }, w)),
        )
      : null,
    overridden && !disabled
      ? h(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onClick: () => {
              clearTimeout(timer.current);
              save(undefined);
            },
          },
          `Reset ${label} to scheme default`,
        )
      : null,
    failed ? h('p', { role: 'alert' }, THEME_NOT_SAVED) : null,
  ]);
}

/** The theme file's import: its plan (what changes, what is skipped), applied only on a confirm. */
function ThemeTransfer({
  registry,
  theme,
}: {
  registry: SettingsRegistry;
  theme: ThemePageContext;
}): ComponentChildren {
  const picker = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<ThemeImportPlan | undefined>(undefined);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const apply = (p: ThemeImportPlan): void => {
    setFailed(false);
    theme.applyImport(p).then(
      () => {
        setPlan(undefined);
        setDone(true);
      },
      () => {
        setFailed(true);
      },
    );
  };
  const onFile = (e: Event): void => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined) return;
    setDone(false);
    setFailed(false);
    void file.text().then((text) => {
      setPlan(theme.planImport(text));
    });
  };
  let summary: ComponentChildren = null;
  if (plan?.error !== undefined) {
    summary = h('p', { role: 'alert' }, `Theme not imported: ${plan.error}`);
  } else if (plan !== undefined) {
    const changes = themeImportChanges(registry, plan);
    summary = h('div', { role: 'status', class: 'theme-import' }, [
      changes.length === 0
        ? h('p', null, 'This theme file changes nothing on this device.')
        : [
            h('p', { key: 'changes-intro' }, 'Importing this theme file changes:'),
            h(
              'ul',
              { key: 'changes', 'aria-label': 'Changes' },
              changes.map((c) => h('li', { key: c }, c)),
            ),
          ],
      plan.refused.length === 0
        ? null
        : [
            h('p', { key: 'skipped-intro' }, 'Some of it can’t be used and will be skipped:'),
            h(
              'ul',
              { key: 'skipped', 'aria-label': 'Skipped' },
              plan.refused.map((r) =>
                h('li', { key: `${r.pair} ${r.key}` }, themeRefusalText(registry, r)),
              ),
            ),
          ],
      h('div', { class: 'dialog-actions' }, [
        h(
          'button',
          {
            type: 'button',
            disabled: changes.length === 0,
            onClick: () => {
              apply(plan);
            },
          },
          'Apply theme',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onClick: () => {
              setPlan(undefined);
            },
          },
          'Cancel',
        ),
      ]),
    ]);
  }
  return [
    h('div', { key: 'actions', class: 'dialog-actions' }, [
      h(
        'button',
        {
          type: 'button',
          onClick: () => {
            theme.exportFile();
          },
        },
        'Export theme',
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
        'Import theme',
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
    failed ? h('p', { key: 'failed', role: 'alert' }, THEME_NOT_SAVED) : null,
    done ? h('p', { key: 'done', role: 'status' }, 'Theme imported') : null,
  ];
}

/**
 * "Reset all edits for <scheme> · <mode>", asked first in an in-app dialog (review UX-05; the
 * page's "Reset all settings" pattern, never `confirm()`). Disabled while nothing is edited.
 */
function ResetEdits({
  id,
  editing,
  overridden,
  theme,
}: {
  id: string;
  editing: string;
  overridden: boolean;
  theme: ThemePageContext;
}): ComponentChildren {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const headId = `${id}-theme-reset-heading`;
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
          disabled: !overridden,
          onClick: () => {
            setDone(false);
            setFailed(false);
            dialog.current?.showModal();
            cancel.current?.focus();
          },
        },
        `Reset all edits for ${editing}`,
      ),
    ]),
    h('dialog', { key: 'dialog', ref: dialog, 'aria-labelledby': headId }, [
      h('h3', { id: headId }, `Reset all edits for ${editing}?`),
      h(
        'p',
        null,
        `Every color and size you changed for ${editing} goes back to the scheme's value. Other schemes and modes keep their edits.`,
      ),
      h('div', { class: 'dialog-actions' }, [
        h(
          'button',
          {
            type: 'button',
            onClick: () => {
              close();
              theme.resetOverrides().then(
                () => {
                  setDone(true);
                },
                () => {
                  setFailed(true);
                },
              );
            },
          },
          'Reset all edits',
        ),
        h(
          'button',
          { type: 'button', class: 'secondary', ref: cancel, autofocus: true, onClick: close },
          'Cancel',
        ),
      ]),
    ]),
    done ? h('p', { key: 'done', role: 'status' }, `Edits for ${editing} reset`) : null,
    failed ? h('p', { key: 'failed', role: 'alert' }, THEME_NOT_SAVED) : null,
  ];
}

/** The section a token is grouped under, without the leading "Theme › ". */
const groupOf = (decl: SettingDeclaration): string => decl.section.replace(/^Theme › /, '');

/** The token editor (S6) for the (scheme, mode) in effect. */
export function ThemeEditor({
  id,
  registry,
  theme,
}: {
  id: string;
  registry: SettingsRegistry;
  theme: ThemePageContext;
}): ComponentChildren {
  const now = theme.now;
  const tokens = registry
    .keys()
    .map((k) => registry.get(k))
    .filter((d): d is SettingDeclaration => d?.type === 'css-token');
  const groups: string[] = [];
  for (const d of tokens) if (!groups.includes(groupOf(d))) groups.push(groupOf(d));
  const problems = theme.contrastWarnings ? contrastProblems(now.vars, registry) : [];
  const headId = `${id}-theme-editing`;
  const overridden = Object.keys(theme.overrides).length > 0;
  const editing = `${theme.schemeName} · ${now.mode === 'dark' ? 'Dark' : 'Light'}`;
  const [failed, setFailed] = useState(false);
  return h('div', { class: 'theme-editor', role: 'group', 'aria-labelledby': headId }, [
    h('h4', { id: headId }, `Editing: ${editing}`),
    h('div', { class: 'setting-switch' }, [
      h('input', {
        type: 'checkbox',
        id: `${id}-contrast`,
        checked: theme.contrastWarnings,
        disabled: theme.readOnly,
        onChange: (e: Event) => {
          theme.setContrastWarnings((e.currentTarget as HTMLInputElement).checked).then(
            () => {
              setFailed(false);
            },
            () => {
              setFailed(true);
            },
          );
        },
      }),
      h('label', { for: `${id}-contrast` }, 'Contrast warnings'),
    ]),
    failed ? h('p', { role: 'alert' }, THEME_NOT_SAVED) : null,
    ...groups.map((g) => {
      const gid = idOf(`${id}-tokens`, g);
      return h('div', { key: g }, [
        h('h5', { id: gid }, g),
        h(
          'ul',
          { class: 'setting-list', 'aria-labelledby': gid },
          tokens
            .filter((d) => groupOf(d) === g)
            .map((d) => {
              const isOverride = Object.hasOwn(theme.overrides, d.key);
              const isColor = d['token_kind'] === 'color';
              const warnings =
                isOverride && isColor
                  ? problems
                      .filter((p) => p.key === d.key || p.against === d.key)
                      .map((p) => contrastText(registry, d.key, p))
                  : [];
              return h(TokenView, {
                key: d.key,
                decl: d,
                id: idOf(`${id}-token`, d.key),
                value: now.vars[String(d['var'])] ?? '',
                overridden: isOverride,
                source: tokenSourceText(registry, now.sources[d.key]),
                warnings,
                warns: isColor && theme.contrastWarnings,
                theme,
              });
            }),
        ),
      ]);
    }),
    // `#/safe`: no reset and no import (review SC-R2-2).
    theme.readOnly ? null : h(ResetEdits, { key: 'reset', id, editing, overridden, theme }),
    theme.readOnly ? null : h(ThemeTransfer, { key: 'transfer', registry, theme }),
  ]);
}
