/**
 * C12's device adapters (plan v0.1 C12; BUILD §5.4, spike 3's notes and the native layer): what
 * the device suite does through `adb` and `scrcpy` where CDP can't reach. Each adapter is tested
 * against a stubbed `adb` and `scrcpy` on `PATH` (`tests/device/device-adapters.bats`); their
 * first real run is the pre-tag emulator suite (residue R4-27).
 */
import { spawn } from 'node:child_process';
import { findNodes, shell, tap, uiDump, webapks } from './adb.mjs';
import { sleep } from './cdp.mjs';

export { screenshot } from './adb.mjs';

const CHROME = 'com.android.chrome';

/** What a screen diff prints when nothing changed (as `trip-drive`'s `screen`). */
export const NO_CHANGE = '(no change)';

/**
 * "Close the app" (spike 3): `am kill com.android.chrome`, which ends Chrome's process the way the
 * system does. `{cold: true}` is the cold-Chrome case, the only one that uses `am force-stop`.
 */
export async function closeApp({ cold = false } = {}) {
  await shell(['am', cold ? 'force-stop' : 'kill', CHROME]);
}

/**
 * Steps Doze with `dumpsys deviceidle step` until it reaches `IDLE_MAINTENANCE` (a maintenance
 * window), resolving every state it passed through, in order. Throws after `maxSteps` steps
 * without one; it never forces a job run instead.
 */
export async function dozeStep({ maxSteps = 10 } = {}) {
  const states = [];
  for (let i = 0; i < maxSteps; i++) {
    const out = await shell(['dumpsys', 'deviceidle', 'step']);
    const m = /Stepped to(?: deep)?:\s*(\S+)/.exec(out);
    const state = m ? m[1] : out;
    states.push(state);
    if (state === 'IDLE_MAINTENANCE') return states;
  }
  throw new Error(
    `no IDLE_MAINTENANCE within ${String(maxSteps)} steps (states: ${states.join(', ')})`,
  );
}

function attr(node, name) {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(node);
  return m ? decodeXml(m[1]) : '';
}

function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, ent) => {
    const e = ent.toLowerCase();
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const code = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });
}

/**
 * A `uiautomator dump` as a text tree: one line per labelled node (its text, else its
 * content-desc), `<class> "<label>"`, indented two spaces per labelled ancestor.
 */
export function uiTree(xml) {
  const lines = [];
  // Per open element: whether it printed a line (so its children indent under it).
  const open = [];
  let depth = 0;
  for (const m of xml.matchAll(/<node\b[^>]*?(\/?)>|<\/node>/g)) {
    const tag = m[0];
    if (tag === '</node>') {
      if (open.pop()) depth--;
      continue;
    }
    const label = attr(tag, 'text') || attr(tag, 'content-desc');
    if (label) {
      const cls = attr(tag, 'class').split('.').pop() || 'node';
      lines.push(`${'  '.repeat(depth)}${cls} ${JSON.stringify(label)}`);
    }
    if (m[1] === '/') continue;
    open.push(Boolean(label));
    if (label) depth++;
  }
  return lines.join('\n');
}

/**
 * A line diff of two screens, as `trip-drive`'s `diffScreens` (packages/trip-drive/src/index.ts):
 * `+ <line>` / `- <line>` in tree order, removals first on a tie, or `(no change)`. A copy, since
 * this plain-node suite can't import trip-drive's build before `build` has run.
 */
export function diffScreens(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const common = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < b.length && (i >= a.length || common[i][j + 1] > common[i + 1][j])) {
      out.push(`+ ${b[j]}`);
      j++;
    } else {
      out.push(`- ${a[i]}`);
      i++;
    }
  }
  return out.length === 0 ? NO_CHANGE : out.join('\n');
}

/**
 * The native tree as text, diffed like `screen`: `screen()` resolves the whole tree the first
 * time, then the diff against the previous call.
 */
export function createUiScreen() {
  let previous;
  return {
    async screen() {
      const tree = uiTree(await uiDump());
      const shown = previous === undefined ? tree : diffScreens(previous, tree);
      previous = tree;
      return shown;
    },
  };
}

/** `input swipe x1 y1 x2 y2 ms`. */
export async function swipe(x1, y1, x2, y2, ms = 300) {
  await shell(['input', 'swipe', ...[x1, y1, x2, y2, ms].map((n) => String(Math.round(n)))]);
}

/**
 * `input text`: spaces sent as `%s` (input text's own escape), and the device shell's special
 * characters backslash-escaped, since `adb shell` joins its arguments into one shell line.
 */
export async function typeText(text) {
  const arg = text.replace(/ /g, '%s').replace(/[^A-Za-z0-9%_.,@+=:/-]/g, (c) => `\\${c}`);
  await shell(['input', 'text', arg]);
}

/**
 * The shown notifications, parsed from `dumpsys notification --noredact`'s "Notification List",
 * in its order: `{pkg, id, tag, key, title, text}` (`title`/`text` null when absent).
 */
export async function notifications() {
  return parseNotifications(await notificationsDump());
}

/** The raw `dumpsys notification --noredact` text, kept as evidence when a parse comes up short. */
export async function notificationsDump() {
  return shell(['dumpsys', 'notification', '--noredact']);
}

export function parseNotifications(out) {
  const list = [];
  let inList = false;
  let cur;
  for (const line of out.split('\n')) {
    if (/^\s*Notification List:\s*$/.test(line)) {
      inList = true;
      continue;
    }
    if (!inList) continue;
    const head = /^\s*NotificationRecord\(.*?\bpkg=(\S+)/.exec(line);
    if (head) {
      cur = {
        pkg: head[1],
        id: /\bid=(\S+)/.exec(line)?.[1] ?? null,
        tag: /\btag=(\S+)/.exec(line)?.[1] ?? null,
        key: /\bkey=(\S+)/.exec(line)?.[1] ?? null,
        title: null,
        text: null,
      };
      list.push(cur);
      continue;
    }
    // The list ends at the next section, indented one or two spaces like its own heading. A line
    // at column 0 is a multi-line value's continuation (a two-line tickerText), not a section.
    if (/^ {1,2}\S/.test(line)) break;
    if (!cur) continue;
    const extra = /^\s*android\.(title|text)=\S+ \((.*)\)\s*$/.exec(line);
    if (extra && cur[extra[1]] === null) cur[extra[1]] = extra[2];
  }
  return list;
}

/**
 * Starts `scrcpy --no-window --record <file>`; `stop()` sends SIGINT (so scrcpy finalizes the
 * file), waits for it to exit (SIGTERM after `stopTimeoutMs`) and resolves `{file, code, signal}`.
 */
export async function startRecording(file, { stopTimeoutMs = 10_000 } = {}) {
  const child = spawn('scrcpy', ['--no-window', '--record', file], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += String(d)));
  const exited = new Promise((ok) => {
    child.on('exit', (code, signal) => ok({ code, signal }));
  });
  await new Promise((ok, fail) => {
    child.once('spawn', ok);
    child.once('error', fail);
  });
  return {
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
      const timer = setTimeout(() => child.kill('SIGTERM'), stopTimeoutMs);
      const { code, signal } = await exited;
      clearTimeout(timer);
      if (code !== 0 && signal !== 'SIGINT') {
        throw new Error(`scrcpy exited ${String(code ?? signal)}: ${stderr.trim()}`);
      }
      return { file, code, signal };
    },
  };
}

/** Whether `pkg` holds `perm` granted, per `dumpsys package <pkg>`. */
export async function packagePermission(pkg, perm = 'android.permission.POST_NOTIFICATIONS') {
  const out = await shell(['dumpsys', 'package', pkg], { check: false });
  const esc = perm.replace(/\./g, '\\.');
  const m = new RegExp(`^\\s*${esc}: granted=(true|false)`, 'm').exec(out);
  return m ? m[1] === 'true' : false;
}

/**
 * Notification permission the way a user grants it (spike 3): the page's own
 * `Notification.requestPermission()`, evaluated over `cdp` with a user gesture, then Android's
 * dialog found by polling `uiautomator dump` and its Allow button tapped. Resolves the page's
 * answer and whether `pkg` (the WebAPK) now holds POST_NOTIFICATIONS. Throws, tapping nothing,
 * when no dialog shows within `timeoutMs`. When the evaluation settles before any dialog shows, it
 * resolves that answer at once, tapping nothing, or throws the evaluation's exception.
 *
 * `expression` replaces what is evaluated with the gesture (plan v0.2 C22c-06): the app's own
 * "Turn on", so the app's switch is set too; it resolves the permission the page ends with.
 */
export async function grantNotifications(
  cdp,
  { pkg, timeoutMs = 15_000, pollMs = 250, expression = 'Notification.requestPermission()' },
) {
  const deadline = Date.now() + timeoutMs;
  const asked = cdp.send('Runtime.evaluate', {
    expression,
    userGesture: true,
    awaitPromise: true,
    returnByValue: true,
  });
  let failed;
  let settled;
  asked.then(
    (res) => (settled = { res }),
    (e) => (failed = e),
  );
  let allow;
  while (!allow) {
    if (failed) throw failed;
    // Settled with no dialog (already granted or denied, or the expression threw): say so now
    // rather than time out as "no dialog" (C22c-COR-04).
    if (settled) {
      const d = settled.res?.exceptionDetails;
      if (d)
        throw new Error(
          `the expression threw: ${d.exception?.description ?? d.text ?? 'exception'}`,
        );
      return {
        permission: settled.res?.result?.value ?? null,
        packageGranted: await packagePermission(pkg),
      };
    }
    [allow] = findNodes(await uiDump(), /^Allow$/);
    if (allow) break;
    if (Date.now() >= deadline) {
      throw new Error(`no notification permission dialog within ${String(timeoutMs)} ms`);
    }
    await sleep(pollMs);
  }
  await tap(allow.x, allow.y);
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(
      () => fail(new Error('requestPermission() did not settle after Allow was tapped')),
      Math.max(deadline - Date.now(), 1_000),
    );
  });
  try {
    const res = await Promise.race([asked, late]);
    const permission = res?.result?.value ?? null;
    return { permission, packageGranted: await packagePermission(pkg) };
  } finally {
    clearTimeout(timer);
  }
}

/** The app's "Install the app" button clicked (the first-run page's or the not-paired guide's). */
export const INSTALL_BUTTON_CLICK = `(() => {
  const b = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Install the app');
  if (b === undefined) throw new Error('no "Install the app" button');
  b.click();
  return true;
})()`;

/** A dump's node texts (the `text` attribute only, not content-desc). */
function texts(xml) {
  return [...xml.matchAll(/<node\b[^>]*>/g)].map((m) => attr(m[0], 'text')).filter(Boolean);
}

/**
 * The install prompt the way a user accepts it (plan v0.2 C25b; spec S5): `expression` (default:
 * the app's "Install the app" click, which calls the saved `beforeinstallprompt`'s `prompt()`)
 * evaluated over `cdp` with a user gesture, then Chrome's native install dialog found by polling
 * `uiautomator dump` (a button `Install`, or `Add` on older Chrome, in a dump that also shows a
 * node whose text is `appName`), its button tapped, and `webapks()` polled until a package not
 * there before the tap lands, tapping a follow-up Install or Keep data on the way (Chrome 159's
 * install sheet). Resolves `{webapk}`. Throws, tapping nothing, when no dialog shows
 * within `timeoutMs`; throws when the dialog was accepted but no WebAPK landed within `timeoutMs`
 * of the tap; throws the expression's own exception when it threw before any dialog showed.
 */
export async function acceptInstallPrompt(
  cdp,
  { timeoutMs = 30_000, pollMs = 250, expression = INSTALL_BUTTON_CLICK, appName = 'Trip' } = {},
) {
  const before = await webapks();
  const deadline = Date.now() + timeoutMs;
  let failed;
  let settled;
  cdp
    .send('Runtime.evaluate', {
      expression,
      userGesture: true,
      awaitPromise: true,
      returnByValue: true,
    })
    .then(
      (res) => (settled = res),
      (e) => (failed = e),
    );
  let button;
  for (;;) {
    if (failed) throw failed;
    const d = settled?.exceptionDetails;
    if (d) {
      throw new Error(`the expression threw: ${d.exception?.description ?? d.text ?? 'exception'}`);
    }
    const xml = await uiDump();
    if (texts(xml).includes(appName)) [button] = findNodes(xml, /^(Install|Add)$/);
    if (button) break;
    if (Date.now() >= deadline) {
      throw new Error(`no install dialog within ${String(timeoutMs)} ms`);
    }
    await sleep(pollMs);
  }
  await tap(button.x, button.y);
  const landBy = Date.now() + timeoutMs;
  // Chrome can ask once more after the dialog (Chrome 159's Install / Create shortcut sheet, or
  // "keep data" for an origin a removed WebAPK used): its Install or Keep data tapped too, a few
  // times at most, never Create shortcut. The last screen's labels go into the error.
  let taps = 1;
  let labels = [];
  for (;;) {
    const added = (await webapks()).filter((p) => !before.includes(p));
    if (added.length > 0) return { webapk: added[0] };
    if (Date.now() >= landBy) {
      throw new Error(
        `install dialog accepted but no WebAPK within ${String(timeoutMs)} ms (screen: ${labels.join(' | ')})`,
      );
    }
    const xml = await uiDump();
    labels = texts(xml);
    const [more] = taps < 4 ? findNodes(xml, /^(Install|Keep data)$/i) : [];
    if (more) {
      taps++;
      await tap(more.x, more.y);
      await sleep(Math.max(pollMs, 1_000));
    } else {
      await sleep(pollMs);
    }
  }
}

/** The page's geolocation permission state, read through `navigator.permissions`. */
const GEO_PERMISSION = `navigator.permissions.query({ name: 'geolocation' }).then((s) => s.state)`;

/**
 * The buttons that grant location, in preference order: Android's runtime dialog ("While using
 * the app", older Android's "Allow only while using the app"), Chrome's site prompt ("Allow";
 * Chrome 159's "Allow while visiting the site"), and the one-time grants ("Only this time",
 * Chrome 159's "Allow this time") only when none of those shows. Never Block, Don't allow or
 * Never allow.
 */
const GRANT_BUTTONS = [
  /^While using the app$/i,
  /^Allow only while using the app$/i,
  /^Allow$/,
  /^Allow while visiting the site$/i,
  /^Only this time$/i,
  /^Allow this time$/i,
];

/**
 * Location permission the way a user grants it (plan v0.2 C25b; spec S5): `expression` (default
 * `navigator.geolocation.getCurrentPosition(() => {}, () => {})`; the app's "Use location" tap in
 * use) evaluated over `cdp` with a user gesture, then each dialog that shows, in turn, tapped on
 * its granting button (`GRANT_BUTTONS`: Chrome's site prompt, then Android's runtime dialog for
 * the app), until `navigator.permissions.query({name: 'geolocation'})` reads `granted`. Resolves
 * `{permission, packageGranted}` (`pkg` holding ACCESS_FINE_LOCATION or ACCESS_COARSE_LOCATION).
 * Throws, tapping nothing, when no dialog showed within `timeoutMs` and the permission isn't
 * granted; throws naming the taps when dialogs showed but the permission never read granted.
 */
export async function grantLocation(
  cdp,
  {
    pkg,
    timeoutMs = 15_000,
    pollMs = 250,
    expression = 'navigator.geolocation.getCurrentPosition(() => {}, () => {})',
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let failed;
  let settled;
  cdp
    .send('Runtime.evaluate', {
      expression,
      userGesture: true,
      awaitPromise: true,
      returnByValue: true,
    })
    .then(
      (res) => (settled = res),
      (e) => (failed = e),
    );
  const tapped = [];
  let permission;
  let lastXml;
  for (;;) {
    if (failed) throw failed;
    const d = settled?.exceptionDetails;
    if (d) {
      throw new Error(`the expression threw: ${d.exception?.description ?? d.text ?? 'exception'}`);
    }
    const res = await cdp.send('Runtime.evaluate', {
      expression: GEO_PERMISSION,
      awaitPromise: true,
      returnByValue: true,
    });
    permission = res?.result?.value ?? null;
    if (permission === 'granted') break;
    // Checked on every pass, tap or not: a granting button that keeps showing ends at the deadline.
    if (Date.now() >= deadline) {
      if (tapped.length === 0) {
        // What showed instead (labels only), so a renamed button reads off the failure.
        const seen = lastXml === undefined ? [] : findNodes(lastXml, /\S/).map((n) => n.label);
        throw new Error(
          `no location permission dialog within ${String(timeoutMs)} ms (permission ${String(permission)}; the screen: ${JSON.stringify(seen.slice(0, 40))})`,
        );
      }
      throw new Error(
        `location permission ${String(permission)} after tapping ${tapped.join(', ')} (within ${String(timeoutMs)} ms)`,
      );
    }
    const xml = await uiDump();
    lastXml = xml;
    let button;
    for (const re of GRANT_BUTTONS) {
      [button] = findNodes(xml, re);
      if (button) break;
    }
    if (button) {
      await tap(button.x, button.y);
      tapped.push(button.label.split('|')[0]);
      // The dialog animates out before the next dump: never tap the same one twice.
      await sleep(Math.max(pollMs, 1_000));
      continue;
    }
    await sleep(pollMs);
  }
  const packageGranted =
    pkg === undefined
      ? null
      : (await packagePermission(pkg, 'android.permission.ACCESS_FINE_LOCATION')) ||
        (await packagePermission(pkg, 'android.permission.ACCESS_COARSE_LOCATION'));
  return { permission, packageGranted };
}
