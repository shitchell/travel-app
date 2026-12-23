/**
 * The first-run page (chunk 46 S2; DESIGN §15.7, §16.1; design:D164): a short setup right after
 * the pairing screen pairs this device, at `#/p/first-run`. Like `#/pair` it stands alone (header
 * and main, no menu). Steps, each an `h3` group: location, notifications, rating steppers, home
 * time zone, then "Install the app" when the browser offered it; "Done" and "Skip setup" leave.
 * The write rule and the exits are `firstRunActions` (`./first-run.ts`); everything here is also
 * in Settings.
 */
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { firstRunActions } from './first-run.js';
import type { FirstRunDeps } from './first-run.js';
import { Notifications, PAIR_HASH } from './pairing.js';
import type { PairingHooks } from './pairing.js';
import type { LocationPermission } from './platform.js';
import { SETTINGS_TARGET } from './settings-raw.js';
import type { SettingIntent } from './settings-raw.js';
import { ALLOW_STEPS, pairLinkText } from './widgets/settings-pages.js';

const STEPPERS_KEY = 'ui.rating_steppers';

/** Without a join code: the way to add one, the Settings index's link to the pairing screen. */
const NEED_JOIN_CODE: ComponentChildren = [
  'Notifications need a join code: ',
  h('a', { href: PAIR_HASH }, pairLinkText(false)),
  '.',
];
const LOCATION_KEY = 'location.enabled';

export interface FirstRunModel extends FirstRunDeps {
  location: {
    /** The permission as last read (undefined before the first read). */
    permission: LocationPermission | undefined;
    /** The resolved `location.enabled`. */
    enabled: boolean;
    /** From the tap: asks the browser (its provider call happens before any await). */
    request(): void;
  };
  notifications?: PairingHooks['notifications'];
  /** The resolved `ui.rating_steppers`. */
  steppers: boolean;
  /** The home time zone field: its prefill, and whether any level resolves `calendar.home_tz`. */
  homeTz: { prefill: string; resolved: boolean };
  /** The install button, when the browser offered to install and the app isn't installed. */
  install?: () => void;
}

const setIntent = (field: string, value: unknown): SettingIntent => ({
  target: { collection: SETTINGS_TARGET.collection, key: { file: SETTINGS_TARGET.key.file } },
  field,
  op: 'set',
  value,
});

/** A step: a named group with its `h3`. */
function step(id: string, title: string, body: ComponentChildren): ComponentChildren {
  return h('section', { role: 'group', 'aria-labelledby': id, class: 'first-run-step' }, [
    h('h3', { id }, title),
    body,
  ]);
}

/** The location step's state in words, after a "Turn on" or "Not now". */
function locationStatus(
  permission: LocationPermission | undefined,
  enabled: boolean,
): ComponentChildren {
  if (permission === 'denied') {
    return [
      h('p', { role: 'status' }, 'This browser blocks location for this app. To allow it:'),
      h(
        'ul',
        null,
        ALLOW_STEPS.map(([browser, steps]) =>
          h('li', { key: browser }, [h('strong', null, browser), `: ${steps}`]),
        ),
      ),
    ];
  }
  if (permission === 'unsupported') {
    return h('p', { role: 'status' }, "This browser can't share your location.");
  }
  if (enabled && permission === 'granted') {
    return h('p', { role: 'status' }, 'Location is on and allowed on this device.');
  }
  if (enabled) {
    return h('p', { role: 'status' }, 'Location is on; allow it when the browser asks.');
  }
  return null;
}

function FirstRunPage({ model }: { model: FirstRunModel }): ComponentChildren {
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [declined, setDeclined] = useState(false);
  const actions = firstRunActions(model);
  const value = typed ?? model.homeTz.prefill;

  const write = (field: string, next: unknown): void => {
    void model.apply([setIntent(field, next)]).then(setProblems);
  };
  const turnOnLocation = (): void => {
    // The tap is the user gesture the browser's permission prompt needs: ask before any await.
    model.location.request();
    setDeclined(false);
    if (!model.location.enabled) write(LOCATION_KEY, true);
  };
  const done = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await actions.done({
        value,
        edited: typed !== undefined,
        resolved: model.homeTz.resolved,
      });
      setError(res.ok ? undefined : res.error);
    } finally {
      setBusy(false);
    }
  };

  const errorId = 'first-run-tz-error';
  const helpId = 'first-run-tz-help';
  return h('section', { 'aria-labelledby': 'first-run-heading' }, [
    h('h2', { id: 'first-run-heading' }, 'Set up this device'),
    h('p', null, 'A few choices for this device. You can change each of them later in Settings.'),
    step('first-run-location', 'Use location', [
      h(
        'p',
        null,
        'Lets the app notice when you reach a place on your trip and offer to check you in.',
      ),
      // Already on: the status alone (C25b UX-02).
      model.location.enabled
        ? null
        : h('p', null, [
            h('button', { type: 'button', onClick: turnOnLocation }, 'Turn on'),
            ' ',
            h(
              'button',
              {
                type: 'button',
                class: 'secondary',
                onClick: () => {
                  setDeclined(true);
                },
              },
              'Not now',
            ),
          ]),
      declined && !model.location.enabled
        ? h(
            'p',
            { role: 'status' },
            'Location stays off. Settings › Location & check-ins turns it on.',
          )
        : locationStatus(model.location.permission, model.location.enabled),
    ]),
    model.notifications === undefined
      ? step('pair-notifications', 'Notifications', h('p', null, NEED_JOIN_CODE))
      : h(Notifications, { hooks: model.notifications, seq: 0, absent: NEED_JOIN_CODE }),
    step(
      'first-run-steppers',
      'Rating steppers',
      h('div', { class: 'setting-switch' }, [
        h('input', {
          type: 'checkbox',
          id: 'first-run-steppers-input',
          checked: model.steppers,
          'aria-describedby': 'first-run-steppers-help',
          onChange: (e: Event) => {
            write(STEPPERS_KEY, (e.currentTarget as HTMLInputElement).checked);
          },
        }),
        h('label', { for: 'first-run-steppers-input' }, 'Show rating steppers'),
        h(
          'p',
          { id: 'first-run-steppers-help', class: 'muted' },
          'Adds − and + buttons to each packed item of the trip page, to rate the item for this trip on each of your rating dimensions.',
        ),
      ]),
    ),
    step('first-run-tz', 'Home time zone', [
      h('label', { for: 'first-run-tz-input' }, 'Home time zone'),
      h('input', {
        type: 'text',
        id: 'first-run-tz-input',
        value,
        autocomplete: 'off',
        spellcheck: false,
        // No `datalist` of zones: a `list` makes the field a combobox, and it stays a plain
        // textbox (the first-run journey and spec name it so).
        'aria-describedby': error === undefined ? helpId : `${helpId} ${errorId}`,
        ...(error === undefined ? {} : { 'aria-invalid': 'true' }),
        onInput: (e: Event) => {
          setTyped((e.currentTarget as HTMLInputElement).value);
          setError(undefined);
        },
      }),
      h(
        'p',
        { id: helpId, class: 'muted' },
        'Times show in this zone when a trip names no place for them, such as Europe/Lisbon.',
      ),
      error === undefined ? null : h('p', { id: errorId, role: 'alert' }, error),
    ]),
    model.install === undefined
      ? null
      : step('first-run-install', 'Install the app', [
          h('p', null, 'Opens from your home screen and works offline, like any other app.'),
          h(
            'button',
            { type: 'button', class: 'secondary', onClick: model.install },
            'Install the app',
          ),
        ]),
    problems.length > 0
      ? h(
          'div',
          { role: 'alert' },
          problems.map((p) => h('p', { key: p }, p)),
        )
      : null,
    h('p', { class: 'first-run-actions' }, [
      h('button', { type: 'button', disabled: busy, onClick: () => void done() }, 'Done'),
      ' ',
      h(
        'button',
        { type: 'button', class: 'secondary', disabled: busy, onClick: () => void actions.skip() },
        'Skip setup',
      ),
    ]),
  ]);
}

/** The first-run page's root: header (the h1) then main, as the pairing screen. */
export function firstRunVNode(model: FirstRunModel): ComponentChildren {
  return h('div', null, [
    h('header', null, h('h1', null, 'Trip')),
    h('main', null, h(FirstRunPage, { model })),
  ]);
}
