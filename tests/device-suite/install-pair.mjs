/**
 * The install-and-pair command's device half (plan v0.2 C22c; spec C22c-01, 02, 05..08, 12, 14):
 * `installAndPair()` installs the app's WebAPK from Chrome's menu and pairs it on the device
 * through the app's own pairing screen, driven over CDP, then turns notifications on. Run by
 * `scripts/install-pair` (through `scripts/avd-run`, which exports `ANDROID_SERIAL`), or imported
 * by the device suite, which already holds the device.
 *
 * It refuses to run unless `ANDROID_SERIAL` is an `emulator-*` serial (a phone may be attached
 * over adb; spec §6), before any other step.
 *
 * Steps, in order (a list C25b appends to):
 * 1. ports: `adb forward` to Chrome's DevTools socket and, for a `localhost` URL or push sender,
 *    `adb reverse` for its port (`reversePorts`); only what isn't already there, removed after.
 * 2. uninstall: a WebAPK already installed for the URL's origin is uninstalled (C22c-08).
 * 3. open: Chrome opened on the URL, the origin's data cleared over CDP, the pairing screen loaded.
 * 4. pair: the join code from `<configDir>/pairing.json` (encoded with core's `encodeJoinCode`),
 *    then the PAT, each set in "Token or code" over CDP and "Connect" clicked; done when the app
 *    leaves the pairing screen. Secrets travel only over the forwarded DevTools socket: never
 *    argv, `input text`, a URL, a log or an error message. When the app then shows its first-run
 *    page (`#/p/first-run`, plan v0.2 C25b), "Skip setup" is tapped there, never "Done" (Done
 *    writes settings, and an emulator's zone must never reach real data); done at `#/`.
 * 5. install: the WebAPK from Chrome's menu (`installWebApk`, the suite's install path).
 * 6. notifications: in the WebAPK's standalone page, the pairing screen's "Turn on" clicked with a
 *    user gesture and Android's "Allow" tapped (`grantNotifications`), then the Doorbell's
 *    "Turn off" awaited (its status on).
 * 7. location: in the WebAPK's page, Settings › Location & check-ins opened and "Use location"
 *    turned on through `grantLocation` with the row's tap as the expression (C25b; spec S6), then
 *    the row read on and `navigator.permissions` read `granted` (`locationOn`; the DOM only, since
 *    the deployed build has no bridge).
 *
 * Resolves `{url, webapk, paired, notifications, location}`; nothing secret.
 *
 * As a script: `node install-pair.mjs --url <url> --config-dir <dir> [--pat-file <file>]
 * [--user <id>] [--json]`. Exit 0 done, 1 a step failed (named), 2 usage.
 */
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adb, findNodes, shell, tap, uiDump, webapks } from './adb.mjs';
import { grantLocation, grantNotifications } from './adapters.mjs';
import { connect, listTargets, sleep, waitTarget } from './cdp.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const CDP_PORT = 9731;
const CHROME = 'com.android.chrome';

/** Throws unless `ANDROID_SERIAL` names an emulator (`emulator-<port>`). */
export function assertEmulator(serial = process.env['ANDROID_SERIAL']) {
  if (typeof serial !== 'string' || !/^emulator-\d+$/.test(serial)) {
    const shown = serial === undefined || serial === '' ? 'unset' : JSON.stringify(serial);
    throw new Error(
      `refusing to run: ANDROID_SERIAL is ${shown}, not an emulator-* serial (run it through scripts/avd-run)`,
    );
  }
}

/** The ports `adb reverse` must map for `url`: its port when its host is `localhost`, else none. */
export function reversePorts(url) {
  const u = new URL(url);
  if (u.hostname !== 'localhost') return [];
  if (u.port !== '') return [Number(u.port)];
  if (u.protocol === 'http:') return [80];
  if (u.protocol === 'https:') return [443];
  return [];
}

/**
 * `arg` as one word for the device's shell: `adb shell` joins its arguments with spaces into one
 * line the device's `sh` parses, so a URL's `;`, `&` or `$(` would run as commands (C22c-SEC-01).
 * Plain words go as they are; anything else in single quotes, an inner `'` as `'\''`.
 */
export function shQuote(arg) {
  const text = String(arg);
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Opens `url` in Chrome (step 3); the URL goes to the device's shell quoted (`shQuote`). */
export async function openInChrome(url) {
  await shell(['am', 'start', '-a', 'android.intent.action.VIEW', '-d', shQuote(url), CHROME]);
}

/**
 * Whether `adb forward --list` holds a forward of `port` for `serial`: the list is host-wide, one
 * `<serial> tcp:<port> <remote>` per line for every device, so a phone's forward doesn't count
 * (C22c-SEC-02).
 */
export function hasForward(list, serial, port) {
  return String(list)
    .split('\n')
    .some((line) => line.trim().startsWith(`${serial} tcp:${String(port)} `));
}

let joinCodeModule;
/**
 * Core's join code module (packages/core/src/join-code.ts), bundled in memory with core's own
 * esbuild: the suite's plain Node can't import core's TypeScript, and its `dist` may not be
 * built. Core's code does the encoding, so the key order is core's.
 */
async function coreJoinCode() {
  if (joinCodeModule === undefined) {
    const core = join(ROOT, 'packages', 'core');
    const { build } = createRequire(join(core, 'package.json'))('esbuild');
    const out = await build({
      entryPoints: [join(core, 'src', 'join-code.ts')],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      logLevel: 'silent',
    });
    const text = out.outputFiles[0].text;
    joinCodeModule = await import(
      `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
    );
  }
  return joinCodeModule;
}

/** The join code text for `pairing.json`'s object (`trip1:` + its raw JSON, core's encoding). */
export async function joinCodeFromPairing(pairing) {
  const { encodeJoinCode } = await coreJoinCode();
  return encodeJoinCode(pairing);
}

/** A secret file's text, refused unread when group or other can read it. Never in a message. */
export function readSecret(path) {
  let mode;
  try {
    mode = statSync(path).mode;
  } catch {
    throw new Error(`${path} is missing`);
  }
  if ((mode & 0o077) !== 0) {
    throw new Error(`${path} is readable by other users: run chmod 600 ${path} and retry`);
  }
  return readFileSync(path, 'utf8');
}

export async function waitFor(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(1_000);
  }
  throw new Error(`${what}: not within ${String(timeoutMs)} ms (last: ${JSON.stringify(last)})`);
}

/**
 * A CDP session on `origin`'s page whose display mode is standalone (the WebAPK's) and which is
 * visible: a relaunch can leave an earlier WebAPK page behind as a hidden target, which Chrome
 * freezes once in the background (every evaluate on it then hangs; C25b location-checkin).
 */
export async function standalonePage(timeoutMs, { origin, cdpPort = CDP_PORT }) {
  const isOurs = (t) => t.type === 'page' && String(t.url).startsWith(`${origin}/`);
  return waitFor(
    async () => {
      for (const t of (await listTargets(cdpPort)).filter(isOurs)) {
        const s = await connect(t.webSocketDebuggerUrl);
        const standalone = await s
          .evaluate(
            `matchMedia('(display-mode: standalone)').matches && document.visibilityState === 'visible'`,
            5_000,
          )
          .catch(() => false);
        if (standalone) return s;
        s.close();
      }
      return false;
    },
    timeoutMs,
    'the WebAPK page',
  );
}

/**
 * Installs the WebAPK from Chrome's menu (spike 3 §4) and returns its package: the first
 * `org.chromium.webapk.*` package not in `before`. `save(name, value)` keeps the menu's evidence.
 * Never the "Create shortcut" path: a shortcut is no WebAPK, and only a new package resolves.
 * `timeoutMs` is for tests (on trip-main the package lands ~10 s after the dialog's Install).
 */
export async function installWebApk(before, save = () => undefined, { timeoutMs = 180_000 } = {}) {
  const dumps = [];
  let asked = false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const added = (await webapks()).filter((p) => !before.includes(p));
    if (added.length > 0) {
      save('install-ui.json', dumps);
      return added[0];
    }
    const xml = await uiDump();
    const confirm = asked ? findNodes(xml, /^(Install|Add)$/) : [];
    // Chrome 159 (trip-main, 2026-12-17) names the item "Install and create shortcut" and opens a
    // sheet (Install / Create shortcut) before the "Install app" dialog: `confirm` taps Install on
    // both. Older Chrome: "Add to Home screen" or "Install app", then the dialog.
    const item = findNodes(xml, /^(Install and create shortcut|Install app|Add to home screen)$/i);
    // Chrome prefixes the menu button's label when it has news ("Update available. More options").
    const menu = findNodes(xml, /(Customize and control Google Chrome|More options)$/);
    // A WebAPK left by an earlier run and uninstalled leaves Chrome asking "Trip also has data
    // in Chrome": keep it (the suite clears the origin in-tab before pairing anyway).
    const keep = findNodes(xml, /^keep data$/i);
    let step = 'wait';
    if (keep.length > 0) {
      step = `tap ${keep[0].label}`;
      await tap(keep[0].x, keep[0].y);
    } else if (confirm.length > 0) {
      step = `tap ${confirm[0].label}`;
      await tap(confirm[0].x, confirm[0].y);
    } else if (item.length > 0) {
      step = `tap ${item[0].label}`;
      asked = true;
      await tap(item[0].x, item[0].y);
    } else if (!asked && menu.length > 0) {
      step = `tap ${menu[0].label}`;
      await tap(menu[0].x, menu[0].y);
    }
    dumps.push({
      at: new Date().toISOString(),
      step,
      labels: findNodes(xml, /\S/).map((n) => n.label),
    });
    await sleep(step === 'wait' ? 3_000 : 1_500);
  }
  save('install-ui.json', dumps);
  throw new Error(`no new org.chromium.webapk.* package within ${String(timeoutMs / 1000)} s`);
}

export async function launchWebApk(pkg) {
  const out = await shell([
    'cmd',
    'package',
    'resolve-activity',
    '--brief',
    '-c',
    'android.intent.category.LAUNCHER',
    pkg,
  ]);
  const component = out.split('\n').at(-1)?.trim() ?? '';
  if (!component.includes('/')) throw new Error(`no launcher activity for ${pkg}: ${out}`);
  await shell(['am', 'start', '-n', component]);
  return component;
}

/** The WebAPKs whose intent filter takes `url` (a WebAPK handles its origin's scope). */
export async function webapksFor(url) {
  const out = await shell(
    [
      'cmd',
      'package',
      'query-activities',
      '--brief',
      '-a',
      'android.intent.action.VIEW',
      '-c',
      'android.intent.category.BROWSABLE',
      '-d',
      shQuote(url),
    ],
    { check: false },
  );
  const pkgs = new Set();
  for (const m of out.matchAll(/(org\.chromium\.webapk\.[A-Za-z0-9_.]+)\//g)) pkgs.add(m[1]);
  return [...pkgs].sort();
}

/** Page-side: the button labelled `label` (whole text) within `scope`, as an expression. */
const button = (label, scope = 'document') =>
  `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;

/** The first-run page's route (packages/app FIRST_RUN_PAGE, C25b spec S2). */
export const FIRST_RUN_HASH = '#/p/first-run';
const isHome = (hash) => hash === '#/' || hash === '';

/** The start of the pairing screen's needRepo alert (pairing.ts TEXT.needRepo). */
const NEED_REPO = 'Fill in the data repo and branch under Advanced';
/** The start of the Doorbell's status text when on (platform.ts doorbellStatusText 'on'). */
const ON_TEXT = 'On:';

const USERS_GROUP = `document.querySelector('[aria-labelledby="pair-users"]')`;
const NOTIFY_GROUP = `document.querySelector('[aria-labelledby="pair-notifications"]')`;

/** What the pairing screen shows: its alert, status lines, buttons and the repo field's value. */
const SCREEN = `(() => ({
  hash: location.hash,
  alert: document.querySelector('[role=alert]')?.textContent ?? null,
  status: [...document.querySelectorAll('[role=status]')].map((e) => e.textContent),
  buttons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()),
  token: document.getElementById('pair-token') !== null,
  users: document.getElementById('pair-users') !== null,
  repo: document.getElementById('pair-repo')?.value ?? null,
}))()`;

/**
 * Sets "Token or code" to `secret` the way typing does (the native setter, then a bubbling
 * `input`), then clicks "Connect". A failure never carries the expression (it holds the secret).
 */
async function paste(session, secret, what) {
  const set = `(() => {
    const el = document.getElementById('pair-token');
    if (el === null) return false;
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(secret)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
  let ok;
  try {
    ok = await session.evaluate(set);
  } catch {
    ok = false;
  }
  if (ok !== true) throw new Error(`could not set the token field for the ${what}`);
  // Preact renders the typed value before the click reads it.
  await sleep(500);
  const clicked = await session.evaluate(
    `(() => { const b = ${button('Connect')}; b?.click(); return b !== undefined; })()`,
  );
  if (!clicked) throw new Error(`no Connect button for the ${what}`);
}

/**
 * Pairs on the app's pairing screen in `session`: the join code, then the PAT (step 4).
 * `timeouts` is for tests: the waits for the screen, the prefill, the join code and the pairing.
 */
export async function pairOnScreen(
  session,
  { joinCode, pat, user },
  { screenMs = 30_000, prefillMs = 15_000, joinMs = 20_000, pairedMs = 60_000 } = {},
) {
  await waitFor(async () => (await session.evaluate(SCREEN)).token, screenMs, 'the pairing screen');
  // The config's prefill can come after the screen (pairing.ts): wait for it, briefly.
  const prefilled = await waitFor(
    async () => Boolean((await session.evaluate(SCREEN)).repo),
    prefillMs,
    'the prefill',
  ).catch(() => false);

  await paste(session, joinCode, 'join code');
  await untilOrStop(
    async (stop) => {
      const s = await session.evaluate(SCREEN);
      if (s.alert) return stop(`the join code was refused: ${s.alert}`);
      // Only shown for a code replacing a stored one; a cleared origin has none, but take it.
      for (const label of ['Save join code', 'Replace join code']) {
        if (s.buttons.includes(label)) await session.evaluate(`(${button(label)}.click(), true)`);
      }
      return s.status.some((t) => t.startsWith('Join code saved'));
    },
    joinMs,
    'the join code saved',
  );

  await paste(session, pat, 'token');
  let lastAlert = null;
  let landed;
  await untilOrStop(
    async (stop) => {
      const s = await session.evaluate(SCREEN);
      lastAlert = s.alert ?? lastAlert;
      // The app's transient "fill in the data repo" (a token taken before a late prefill): the
      // prefill then connects by itself, so keep waiting (C22c-COR-06), but only while a prefill
      // can still come. With none seen and the repo still empty, the app keeps the alert until
      // someone fills the repo in (pairing.ts), so stop on it at once (C22c-R2-01).
      if (s.alert && (!s.alert.startsWith(NEED_REPO) || (!prefilled && !s.repo))) {
        return stop(`the token was refused: ${s.alert}`);
      }
      if (s.users) {
        if (user === undefined) return stop('the data has more than one user: pass --user');
        const picked = await session.evaluate(
          `(() => { const b = ${button(user, USERS_GROUP)}; b?.click(); return b !== undefined; })()`,
        );
        if (!picked) return stop(`no user ${JSON.stringify(user)} under "Who are you?"`);
      }
      landed = s.hash;
      return isHome(s.hash) || s.hash.startsWith(FIRST_RUN_HASH);
    },
    pairedMs,
    'the app paired (leaving the pairing screen)',
  ).catch((err) => {
    if (lastAlert === null || err.message.includes(lastAlert)) throw err;
    throw new Error(`${err.message}; the last alert: ${lastAlert}`);
  });
  if (!isHome(landed)) {
    // The first-run page: "Skip setup" writes no setting (never "Done", which does).
    await waitFor(
      async () => {
        const s = await session.evaluate(SCREEN);
        if (isHome(s.hash)) return true;
        await session.evaluate(
          `(() => { const b = ${button('Skip setup')}; b?.click(); return b !== undefined; })()`,
        );
        return false;
      },
      pairedMs,
      'the first-run page skipped (at #/)',
    );
  }
  return true;
}

/**
 * `waitFor`, except that `fn` can end the wait at once with a reason: `fn(stop)` returns
 * `stop(reason)`, and the wait throws that reason.
 */
async function untilOrStop(fn, timeoutMs, what) {
  let reason;
  const stop = (why) => {
    reason = why;
    return true;
  };
  await waitFor(() => fn(stop), timeoutMs, what);
  if (reason !== undefined) throw new Error(reason);
}

/**
 * The Notifications group as the page shows it: its status text, its buttons (label and disabled)
 * and the page's permission. Also sets the hash to `#/pair` when the page isn't on it (a page that
 * navigated after the first set lost it), and says whether the pairing screen is up at all.
 */
const NOTIFY_STATE = `(() => {
  if (location.hash !== '#/pair') location.hash = '#/pair';
  const g = ${NOTIFY_GROUP};
  return {
    hash: location.hash,
    screen: document.getElementById('pair-token') !== null,
    group: g !== null,
    status: g?.querySelector('[role=status]')?.textContent ?? null,
    buttons: [...(g?.querySelectorAll('button') ?? [])].map((b) => ({
      label: b.textContent.trim(),
      disabled: b.disabled,
    })),
    permission: typeof Notification === 'undefined' ? 'none' : Notification.permission,
  };
})()`;

/**
 * What the group's state means: `'on'` only for the Doorbell's on state ("Turn off" its only
 * button and the on status text); `'error'` when "Try again" shows (the error state also shows
 * "Turn off", C22c-COR-01); `'off'` when "Turn on" shows; else null (no group yet).
 */
export function notifyStateOf(g) {
  const labels = (g?.buttons ?? []).map((b) => b.label);
  if (labels.includes('Try again')) return 'error';
  if (labels.length === 1 && labels[0] === 'Turn off' && String(g.status).startsWith(ON_TEXT)) {
    return 'on';
  }
  if (labels.includes('Turn on')) return 'off';
  return null;
}

/** The page's notification state for a failure message: the status text, never a secret. */
const shown = (g) =>
  g === undefined
    ? 'nothing read'
    : `hash ${JSON.stringify(g.hash)}, pairing screen ${g.screen ? 'up' : 'not up'}, group ${
        g.group ? 'shown' : 'not shown'
      }, status ${JSON.stringify(g.status)}, buttons ${JSON.stringify(
        g.buttons.map((b) => (b.disabled ? `${b.label} (disabled)` : b.label)),
      )}, permission ${String(g.permission)}`;

/** Polls the group until `want(state)` or the Doorbell's error; throws naming what it showed. */
async function untilNotify(page, want, timeoutMs, what) {
  let last;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      last = await page.evaluate(NOTIFY_STATE, 5_000);
      const state = notifyStateOf(last);
      if (state === 'error') throw new Error(`the Doorbell's error: ${shown(last)}`);
      if (state !== null && want(state)) return { state, group: last };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("the Doorbell's error")) throw err;
    }
    await sleep(1_000);
  }
  throw new Error(`${what}: not within ${String(timeoutMs)} ms (${shown(last)})`);
}

/** Turns notifications on from the WebAPK's page (step 6); resolves `'on'`. */
async function notificationsOn(page, pkg) {
  await page.evaluate(`(location.hash = '#/pair', true)`).catch(() => undefined);
  const { state, group } = await untilNotify(page, () => true, 30_000, 'the Notifications group');
  if (state === 'on') return 'on';
  // A disabled "Turn on" (unavailable, unsupported) does nothing when clicked (C22c-COR-04).
  const turnOn = group.buttons.find((b) => b.label === 'Turn on');
  if (turnOn?.disabled) throw new Error(`"Turn on" is disabled: ${shown(group)}`);
  const click = `(${button('Turn on', NOTIFY_GROUP)}.click(), true)`;
  if (group.permission === 'granted') {
    // Already granted: no dialog comes; the click alone turns it on.
    await page.evaluate(click);
  } else {
    if (group.permission !== 'default') {
      throw new Error(`the page's notification permission is ${String(group.permission)}`);
    }
    const expression = `(async () => {
      ${button('Turn on', NOTIFY_GROUP)}.click();
      while (Notification.permission === 'default') await new Promise((r) => setTimeout(r, 200));
      return Notification.permission;
    })()`;
    const granted = await grantNotifications(page, { pkg, expression, timeoutMs: 30_000 });
    if (granted.permission !== 'granted') {
      throw new Error(`the page's notification permission is ${String(granted.permission)}`);
    }
  }
  await untilNotify(page, (st) => st === 'on', 60_000, 'the Doorbell on');
  return 'on';
}

/** Settings › Location & check-ins (packages/app settings-pages, chunk 45). */
export const LOCATION_SETTINGS_HASH = '#/p/settings/location-check-ins';

/** Page-side: the "Use location" checkbox, found through its label. */
const USE_LOCATION = `(() => {
  const l = [...document.querySelectorAll('label')].find((e) => e.textContent.trim() === 'Use location');
  return l ? document.getElementById(l.htmlFor) : null;
})()`;

/**
 * What Settings › Location & check-ins shows, from the DOM and `navigator.permissions` only (the
 * deployed build has no bridge): the hash, whether "Use location" reads on (null with no row
 * yet; its `checked`, or an `aria-checked`) and the page's geolocation permission.
 */
export const LOCATION_STATE = `(async () => {
  const row = ${USE_LOCATION};
  let permission = null;
  try {
    permission = (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch {
    permission = 'unsupported';
  }
  return {
    hash: location.hash,
    enabled: row === null ? null : row.getAttribute('aria-checked') === 'true' || row.checked === true,
    permission,
  };
})()`;

/**
 * The row's tap as the user gesture `grant` evaluates: "Use location" clicked when it reads off
 * (the app asks its geolocation inside the tap), and the page's own `getCurrentPosition` in the
 * same gesture, so the browser's dialog shows when the row already reads on without the
 * permission (the deployed build: its data can set `location.enabled` at user level, and the
 * origin's permission starts cleared), where a tap would turn it off. The device suite's test
 * build reads the real geolocation too (`TRIP_REAL_GEO=1`), so the app's own ask suffices there.
 */
const USE_LOCATION_TAP = `(() => {
  const row = ${USE_LOCATION};
  if (row === null) throw new Error('no "Use location" row');
  if (!(row.getAttribute('aria-checked') === 'true' || row.checked === true)) row.click();
  navigator.geolocation.getCurrentPosition(() => {}, () => {});
  return true;
})()`;

/**
 * Turns "Use location" on from `page` (step 7): Settings › Location & check-ins opened, then, unless
 * the row already reads on with the permission granted, `grant(page, {pkg, expression})` (the
 * suite's `grantLocation`) with the row's tap; then the page read until the row is on and the
 * permission `granted`. Resolves `{enabled, permission}`; throws naming what the page showed.
 */
export async function locationOn(page, pkg, { grant = grantLocation, timeoutMs = 30_000 } = {}) {
  await page.evaluate(`(location.hash = ${JSON.stringify(LOCATION_SETTINGS_HASH)}, true)`);
  const first = await waitFor(
    async () => {
      const s = await page.evaluate(LOCATION_STATE, 5_000);
      return typeof s?.enabled === 'boolean' ? s : false;
    },
    timeoutMs,
    'the "Use location" row',
  );
  if (!(first.enabled === true && first.permission === 'granted')) {
    await grant(page, { pkg, expression: USE_LOCATION_TAP });
  }
  let last = first;
  try {
    await waitFor(
      async () => {
        last = await page.evaluate(LOCATION_STATE, 5_000);
        return last?.enabled === true && last?.permission === 'granted';
      },
      timeoutMs,
      'Use location on',
    );
  } catch (err) {
    throw new Error(
      `${errText(err)}; the row ${last?.enabled ? 'on' : 'off'}, permission ${String(last?.permission)}`,
      { cause: err },
    );
  }
  return { enabled: last.enabled, permission: last.permission };
}

/**
 * Installs and pairs the app at `url` on the emulator (see the header). `ports: false` when the
 * caller owns `adb reverse`/`forward` (the device suite). `save(name, value)` keeps evidence.
 */
export async function installAndPair({
  url,
  configDir,
  patFile,
  ports = true,
  user,
  cdpPort = CDP_PORT,
  save,
}) {
  assertEmulator();
  const pairingPath = join(configDir, 'pairing.json');
  const pairing = parseJson(readSecret(pairingPath));
  // A parse error's message can quote the file: never shown.
  if (pairing === undefined) throw new Error(`${pairingPath} is not JSON`);
  const pat = readSecret(patFile ?? join(configDir, 'test-pat')).trim();
  if (pat === '') throw new Error('the PAT file is empty');
  const joinCode = await joinCodeFromPairing(pairing);
  const origin = new URL(url).origin;

  const added = { forward: [], reverse: [] };
  let tab;
  let page;
  let step = 'ports';
  try {
    if (ports) {
      const fwd = String((await adb(['forward', '--list'])).stdout);
      if (!hasForward(fwd, process.env['ANDROID_SERIAL'], cdpPort)) {
        await adbOk(['forward', `tcp:${String(cdpPort)}`, 'localabstract:chrome_devtools_remote']);
        added.forward.push(cdpPort);
      }
      const rev = String((await adb(['reverse', '--list'])).stdout);
      const senderUrl = pairing?.push?.senderUrl;
      const want = [...reversePorts(url), ...(senderUrl ? reversePorts(senderUrl) : [])];
      for (const p of [...new Set(want)]) {
        if (rev.includes(`tcp:${String(p)} `)) continue;
        await adbOk(['reverse', `tcp:${String(p)}`, `tcp:${String(p)}`]);
        added.reverse.push(p);
      }
    }

    step = 'uninstall';
    for (const p of await webapksFor(url)) await shell(['pm', 'uninstall', p], { check: false });
    const before = await webapks();

    step = 'open';
    await openInChrome(url);
    const isOurs = (t) => t.type === 'page' && String(t.url).startsWith(`${origin}/`);
    tab = await connect(
      (await waitTarget(cdpPort, isOurs, 60_000, 'the app tab')).webSocketDebuggerUrl,
    );
    await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    // The reload's new document, not the old one, gets the paste: a marker set on the old
    // window is gone once the new one is up (C22c-COR-02).
    await tab.evaluate(
      `(window.__installPairOld = true, location.hash = '#/pair', location.reload(), true)`,
    );
    await waitFor(
      () =>
        tab.evaluate(
          `window.__installPairOld === undefined && document.readyState === 'complete'`,
          5_000,
        ),
      30_000,
      'the pairing screen reloaded',
    );

    step = 'pair';
    const paired = await pairOnScreen(tab, { joinCode, pat, user });

    step = 'install';
    const webapk = await installWebApk(before, save);
    tab.close();
    tab = undefined;

    step = 'notifications';
    await launchWebApk(webapk);
    page = await standalonePage(60_000, { origin, cdpPort });
    const notifications = await notificationsOn(page, webapk);

    step = 'location';
    const location = await locationOn(page, webapk);
    await page.evaluate(`(location.hash = '#/', true)`).catch(() => undefined);
    return { url, webapk, paired, notifications, location };
  } catch (err) {
    throw new Error(`${step} failed: ${errText(err)}`, { cause: err });
  } finally {
    tab?.close();
    page?.close();
    for (const p of added.reverse) await adb(['reverse', '--remove', `tcp:${String(p)}`]);
    for (const p of added.forward) await adb(['forward', '--remove', `tcp:${String(p)}`]);
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errText(err) {
  return err instanceof Error ? err.message : String(err);
}

async function adbOk(args) {
  const res = await adb(args);
  if (res.code !== 0) throw new Error(`adb ${args.join(' ')} exited ${String(res.code)}`);
}

/** The command line (scripts/install-pair runs it under avd-run). */
async function main(argv) {
  const opts = {};
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const key = {
      '--url': 'url',
      '--config-dir': 'configDir',
      '--pat-file': 'patFile',
      '--user': 'user',
    }[a];
    if (key !== undefined && i + 1 < argv.length) opts[key] = argv[++i];
    else if (a === '--json') json = true;
    else return usage(`unknown argument: ${a}`);
  }
  if (opts.url === undefined || opts.configDir === undefined) {
    return usage('--url and --config-dir are required');
  }
  try {
    const res = await installAndPair(opts);
    process.stdout.write(
      json
        ? `${JSON.stringify(res)}\n`
        : `install-pair: ${res.url}\nwebapk: ${res.webapk}\npaired\nnotifications: ${res.notifications}\nlocation: ${res.location.enabled ? 'on' : 'off'} (${res.location.permission})\n`,
    );
    return 0;
  } catch (err) {
    process.stderr.write(`install-pair: ${errText(err)}\n`);
    return 1;
  }
}

function usage(msg) {
  process.stderr.write(
    `install-pair: ${msg}\nusage: install-pair.mjs --url <url> --config-dir <dir> [--pat-file <file>] [--user <id>] [--json]\n`,
  );
  return 2;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
