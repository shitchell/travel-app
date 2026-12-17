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
 *    argv, `input text`, a URL, a log or an error message.
 * 5. install: the WebAPK from Chrome's menu (`installWebApk`, the suite's install path).
 * 6. notifications: in the WebAPK's standalone page, the pairing screen's "Turn on" clicked with a
 *    user gesture and Android's "Allow" tapped (`grantNotifications`), then the Doorbell's
 *    "Turn off" awaited (its status on).
 *
 * Resolves `{url, webapk, paired, notifications}`; nothing secret.
 *
 * As a script: `node install-pair.mjs --url <url> --config-dir <dir> [--pat-file <file>]
 * [--user <id>] [--json]`. Exit 0 done, 1 a step failed (named), 2 usage.
 */
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adb, findNodes, shell, tap, uiDump, webapks } from './adb.mjs';
import { grantNotifications } from './adapters.mjs';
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

/** A CDP session on `origin`'s page whose display mode is standalone (the WebAPK's). */
export async function standalonePage(timeoutMs, { origin, cdpPort = CDP_PORT }) {
  const isOurs = (t) => t.type === 'page' && String(t.url).startsWith(`${origin}/`);
  return waitFor(
    async () => {
      for (const t of (await listTargets(cdpPort)).filter(isOurs)) {
        const s = await connect(t.webSocketDebuggerUrl);
        const standalone = await s
          .evaluate(`matchMedia('(display-mode: standalone)').matches`, 5_000)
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
 */
export async function installWebApk(before, save = () => undefined) {
  const dumps = [];
  let asked = false;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const added = (await webapks()).filter((p) => !before.includes(p));
    if (added.length > 0) {
      save('install-ui.json', dumps);
      return added[0];
    }
    const xml = await uiDump();
    const confirm = asked ? findNodes(xml, /^(Install|Add)$/) : [];
    const item = findNodes(xml, /^(Install app|Add to home screen)$/i);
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
  throw new Error('no new org.chromium.webapk.* package within 180 s');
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
      url,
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

/** Pairs on the app's pairing screen in `session`: the join code, then the PAT (step 4). */
async function pairOnScreen(session, { joinCode, pat, user }) {
  await waitFor(async () => (await session.evaluate(SCREEN)).token, 30_000, 'the pairing screen');
  // The config's prefill can come after the screen (pairing.ts): wait for it, briefly.
  await waitFor(async () => (await session.evaluate(SCREEN)).repo, 15_000, 'the prefill').catch(
    () => undefined,
  );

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
    20_000,
    'the join code saved',
  );

  await paste(session, pat, 'token');
  await untilOrStop(
    async (stop) => {
      const s = await session.evaluate(SCREEN);
      if (s.alert) return stop(`the token was refused: ${s.alert}`);
      if (s.users) {
        if (user === undefined) return stop('the data has more than one user: pass --user');
        const picked = await session.evaluate(
          `(() => { const b = ${button(user, USERS_GROUP)}; b?.click(); return b !== undefined; })()`,
        );
        if (!picked) return stop(`no user ${JSON.stringify(user)} under "Who are you?"`);
      }
      return s.hash === '#/' || s.hash === '';
    },
    60_000,
    'the app paired (leaving the pairing screen)',
  );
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

/** Turns notifications on from the WebAPK's page (step 6); resolves `'on'`. */
async function notificationsOn(page, pkg) {
  await page.evaluate(`(location.hash = '#/pair', true)`);
  const state = await waitFor(
    async () => {
      const labels = await page.evaluate(
        `[...(${NOTIFY_GROUP}?.querySelectorAll('button') ?? [])].map((b) => b.textContent.trim())`,
      );
      if (labels.includes('Turn off')) return 'on';
      if (labels.includes('Turn on')) return 'off';
      return false;
    },
    30_000,
    'the Notifications group',
  );
  if (state === 'on') return 'on';
  const expression = `(async () => {
    ${button('Turn on', NOTIFY_GROUP)}.click();
    while (Notification.permission === 'default') await new Promise((r) => setTimeout(r, 200));
    return Notification.permission;
  })()`;
  const granted = await grantNotifications(page, { pkg, expression, timeoutMs: 30_000 });
  if (granted.permission !== 'granted') {
    throw new Error(`the page's notification permission is ${String(granted.permission)}`);
  }
  await waitFor(
    () => page.evaluate(`${button('Turn off', NOTIFY_GROUP)} !== undefined`),
    60_000,
    'the Doorbell on ("Turn off" shown)',
  );
  return 'on';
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
      if (!fwd.includes(`tcp:${String(cdpPort)} `)) {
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
    await shell(['am', 'start', '-a', 'android.intent.action.VIEW', '-d', url, CHROME]);
    const isOurs = (t) => t.type === 'page' && String(t.url).startsWith(`${origin}/`);
    tab = await connect(
      (await waitTarget(cdpPort, isOurs, 60_000, 'the app tab')).webSocketDebuggerUrl,
    );
    await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    await tab.evaluate(`(location.hash = '#/pair', location.reload(), true)`);
    await sleep(1_000);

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
    await page.evaluate(`(location.hash = '#/', true)`).catch(() => undefined);
    return { url, webapk, paired, notifications };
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
        : `install-pair: ${res.url}\nwebapk: ${res.webapk}\npaired\nnotifications: ${res.notifications}\n`,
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
