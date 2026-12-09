/**
 * `pnpm test:device`'s suite (plan v0.1 C11 device part; residue C11-11; BUILD §5.4; spike 3
 * §4, §5, §7, §8), run by `scripts/test-device` under `scripts/avd-run`, on the device it booted.
 *
 * Setup: `serveApp` on a fixed port with the fixture and a first bundle, `adb reverse` for it,
 * `adb forward` to Chrome's DevTools socket, Chrome opened on `http://localhost:<p>/`, the origin's
 * data cleared, pairing through the bridge (face B) over CDP, and the WebAPK installed from
 * Chrome's menu (the native layer, uiautomator plus `input tap`).
 *
 * Items, each `pass` or `fail` with evidence under `.ai/reports/device/`:
 * - offline-render: airplane mode on, the server stopped, Chrome force-stopped (a cold Chrome),
 *   the WebAPK launched; the trip list read over CDP in standalone display, and a screenshot.
 * - flush-on-reconnect: the server up, airplane mode on, a tick op enqueued through the bridge; the
 *   registration's `sync.getTags()` holds `outbox` (spike 3 §8's evidence); no PUT while offline;
 *   the app sent to the background (HOME), so its page's `online` fallback isn't what flushes;
 *   airplane mode off; exactly one PUT of the op within 60 s, sent by the service worker target
 *   (CDP `Network` on a browser-level auto-attach); the outbox marks it delivered.
 * Then, once and not as an item: `ServiceWorker.dispatchSyncEvent` over CDP, recorded.
 *
 * Cleanup on every exit path: airplane mode off, the WebAPK uninstalled, the origin's data cleared
 * over CDP, `adb reverse` and `adb forward` removed (BUILD §5.4: clear, never wipe). The quick
 * steps go first, since a timeout or signal leaves only avd-run's short grace. Setup also removes
 * any WebAPK a cut-short earlier run left before taking its baseline, and clears the origin's data
 * from the app's tab before pairing.
 *
 * Prints `device: <item> pass|fail` per item and a summary; exits 0 only if every item passed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { adb, airplane, findNodes, screenshot, shell, tap, uiDump, webapks } from './adb.mjs';
import { connect, dispatchSync, listTargets, sleep, waitTarget, watchRequests } from './cdp.mjs';
import { ROOT, TOKEN, TRIP_NAME, OWNER, REPO, USER, startServer, tickIntent } from './fixture.mjs';

const PORT = 8731;
const CDP_PORT = 9731;
const ORIGIN = `http://localhost:${String(PORT)}`;
const OUT = join(ROOT, '.ai', 'reports', 'device');
const ITEMS = ['offline-render', 'flush-on-reconnect'];

const results = Object.fromEntries(ITEMS.map((i) => [i, { pass: false, reason: 'not run' }]));
const note = (msg) => {
  process.stderr.write(`device-suite: ${msg}\n`);
};
const save = (name, value) => {
  writeFileSync(join(OUT, name), `${JSON.stringify(value, null, 2)}\n`);
};

let served;
let page;
const before = { webapks: [] };

async function waitFor(fn, timeoutMs, what) {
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

/** Waits for the bridge's calls, then for the shell's start-up to settle (`state.ready()`). */
async function bridgeReady(session) {
  await waitFor(
    () => session.evaluate(`typeof window.__trip?.state?.ready === 'function'`, 5_000),
    30_000,
    'the bridge',
  );
  await session.evaluate(`window.__trip.state.ready().then(() => true)`, 30_000);
}

const isOurs = (t) => t.type === 'page' && String(t.url).startsWith(`${ORIGIN}/`);

/** A CDP session on our origin's page whose display mode is standalone (the WebAPK's). */
async function standalonePage(timeoutMs) {
  return waitFor(
    async () => {
      for (const t of (await listTargets(CDP_PORT)).filter(isOurs)) {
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

async function pair(session) {
  await bridgeReady(session);
  const source = {
    kind: 'github',
    owner: OWNER,
    repo: REPO,
    branch: 'main',
    bundleBranch: 'bundle',
    user: USER,
    apiBase: `${ORIGIN}/gh`,
  };
  await session.evaluate(
    `window.__trip.source.set(${JSON.stringify(source)}).then(() => window.__trip.token.set(${JSON.stringify(TOKEN)})).then(() => true)`,
  );
  await session.evaluate(`location.reload(), true`);
  await sleep(1_000);
  await bridgeReady(session);
  await session.evaluate(`navigator.serviceWorker.ready.then(() => true)`, 30_000);
  return waitFor(
    () =>
      session.evaluate(
        `(document.querySelector('[aria-label="Trips"]')?.textContent ?? '').includes(${JSON.stringify(TRIP_NAME)})`,
      ),
    15_000,
    'the trip list in the tab',
  ).catch(async (err) => {
    // What the tab showed and what reached the server, for the setup evidence.
    pairFailure.text = await session.evaluate(`document.body.innerText`).catch(String);
    pairFailure.diagnostics = await session
      .evaluate(`window.__trip.state.diagnostics()`)
      .catch(String);
    pairFailure.served = served?.served() ?? null;
    throw err;
  });
}
const pairFailure = {};

/** Installs the WebAPK from Chrome's menu (spike 3 §4) and returns its package. */
async function installWebApk() {
  const dumps = [];
  let asked = false;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const added = (await webapks()).filter((p) => !before.webapks.includes(p));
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

async function launchWebApk(pkg) {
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

async function offlineRender(pkg) {
  const ev = { item: 'offline-render', startedAt: new Date().toISOString() };
  ev.airplane = await airplane(true);
  await served.close();
  served = undefined;
  ev.hostServer = await fetch(`http://127.0.0.1:${String(PORT)}/ping`, {
    signal: AbortSignal.timeout(3_000),
  })
    .then((r) => `answered ${String(r.status)}`)
    .catch(() => 'stopped (connection refused)');
  page?.close();
  page = undefined;
  await shell(['am', 'force-stop', 'com.android.chrome']);
  ev.chromeAfterForceStop =
    (await shell(['pidof', 'com.android.chrome'], { check: false })) || 'not running';
  ev.launched = await launchWebApk(pkg);
  page = await standalonePage(60_000);
  await bridgeReady(page);
  ev.page = await page.evaluate(`({
    url: location.href,
    standalone: matchMedia('(display-mode: standalone)').matches,
    onLine: navigator.onLine,
    trips: document.querySelector('[aria-label="Trips"]')?.textContent ?? null,
    text: document.body.innerText,
    controlled: navigator.serviceWorker.controller !== null,
  })`);
  await sleep(1_000);
  writeFileSync(join(OUT, 'offline-render.png'), await screenshot());
  ev.screenshot = '.ai/reports/device/offline-render.png';
  const checks = {
    airplaneOn: ev.airplane === '1',
    serverStopped: ev.hostServer.startsWith('stopped'),
    standalone: ev.page.standalone === true,
    tripListed: typeof ev.page.trips === 'string' && ev.page.trips.includes(TRIP_NAME),
  };
  ev.checks = checks;
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  ev.pass = failed.length === 0;
  save('offline-render.json', ev);
  return ev.pass ? { pass: true } : { pass: false, reason: `failed: ${failed.join(', ')}` };
}

const putsOf = () => served?.puts() ?? [];

/**
 * Waits until the page sees itself offline. `adb reverse` rides adb, not the device's network, so
 * airplane mode doesn't cut the mock; an op enqueued before Chrome notices would go straight out.
 */
async function pageOffline(session) {
  await waitFor(
    async () => (await session.evaluate(`navigator.onLine`)) === false,
    15_000,
    'navigator.onLine false',
  );
  return true;
}

/** The resumed activity's line from `dumpsys activity activities`, or null. */
async function resumedActivity() {
  const out = await shell(['dumpsys', 'activity', 'activities'], { check: false });
  return /(?:topResumedActivity|mResumedActivity)[^\n]*/.exec(out)?.[0].trim() ?? null;
}

async function flushOnReconnect(pkg) {
  const ev = { item: 'flush-on-reconnect', startedAt: new Date().toISOString() };
  ({ served } = await startServer(PORT));
  ev.airplane = await airplane(true);
  ev.pageOffline = await pageOffline(page);
  const device = await page.evaluate(`window.__trip.state.device()`);
  ev.device = device;
  const op = await page.evaluate(
    `window.__trip.outbox.enqueue(${JSON.stringify(tickIntent('task-a'))})`,
  );
  ev.op = op;
  ev.outboxQueued = await page.evaluate(`window.__trip.state.outbox()`);
  // Spike 3 §8's evidence that the flush is Background Sync's: the registration's tags.
  ev.syncTags = await page.evaluate(
    `navigator.serviceWorker.ready.then((r) => (r.sync ? r.sync.getTags() : null))`,
  );
  // Which target sends the PUT: a page fetch or the service worker's own.
  const watch = await watchRequests(
    CDP_PORT,
    (r) => r.method === 'PUT' && String(r.url).startsWith(`${ORIGIN}/gh/`),
  ).catch((err) => {
    ev.watchError = err instanceof Error ? err.message : String(err);
    return undefined;
  });
  await sleep(10_000);
  ev.putsWhileOffline = putsOf();
  ev.requestsWhileOffline = served.requests();
  // The app to the background (spike 3 §8), so the page's `online` fallback isn't the flush.
  await shell(['input', 'keyevent', 'KEYCODE_HOME']);
  await sleep(3_000);
  ev.resumedAfterHome = await resumedActivity();
  ev.airplaneOff = await airplane(false);
  const offAt = Date.now();
  let delivered = null;
  try {
    await waitFor(() => putsOf().length > 0, 60_000, 'a PUT');
    ev.firstPutAfterMs = Date.now() - offAt;
    await sleep(2_000);
    ev.putSenders = watch?.seen() ?? null;
    ev.watchedTargets = watch?.attached() ?? null;
    // Back to the foreground to read the outbox through the bridge.
    ev.relaunched = await launchWebApk(pkg);
    delivered = await waitFor(
      async () => {
        const recs = await page.evaluate(`window.__trip.state.outbox()`);
        return recs.find((r) => r.op.id === op.id && r.delivered) ? recs : false;
      },
      20_000,
      'the outbox marking it delivered',
    );
  } catch (err) {
    ev.error = err instanceof Error ? err.message : String(err);
  }
  await sleep(3_000);
  ev.putSenders ??= watch?.seen() ?? null;
  await watch?.close();
  const month = new Date().toISOString().slice(0, 7);
  const path = `${USER}/ops/${device}/${month}.jsonl`;
  ev.puts = putsOf();
  ev.requests = served.requests();
  ev.outboxAfter = delivered ?? (await page.evaluate(`window.__trip.state.outbox()`));
  const text = served.mock.file('main', path)?.text ?? '';
  const lines = text.split('\n').filter((l) => l !== '');
  ev.opFile = { path, text };
  let last;
  try {
    last = JSON.parse(lines.at(-1) ?? 'null');
  } catch {
    last = null;
  }
  const checks = {
    queuedUndelivered: isDeepStrictEqual(ev.outboxQueued, [{ op, delivered: false }]),
    syncRegistered: Array.isArray(ev.syncTags) && ev.syncTags.includes('outbox'),
    airplaneWasOn: ev.airplane === '1',
    noPutWhileOffline: ev.putsWhileOffline.length === 0,
    appInBackground: ev.resumedAfterHome === null || !ev.resumedAfterHome.includes(pkg),
    airplaneOff: ev.airplaneOff === '0',
    putWithin60s: typeof ev.firstPutAfterMs === 'number' && ev.firstPutAfterMs <= 60_000,
    exactlyOnePut: ev.puts.length === 1,
    putPath: isDeepStrictEqual(ev.puts[0], { path, branch: 'main' }),
    putFromWorker:
      Array.isArray(ev.putSenders) &&
      ev.putSenders.some((s) => s.targetType === 'service_worker') &&
      ev.putSenders.every((s) => s.targetType === 'service_worker'),
    lastLineIsOp: isDeepStrictEqual(last, op),
    delivered: isDeepStrictEqual(ev.outboxAfter, [{ op, delivered: true }]),
  };
  ev.checks = checks;
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  ev.pass = failed.length === 0;
  save('flush-on-reconnect.json', ev);
  return ev.pass ? { pass: true } : { pass: false, reason: `failed: ${failed.join(', ')}` };
}

/** Not an item: fires the sync event over CDP once, in airplane mode, and records what happened. */
async function observeDispatchSync() {
  const ev = { observation: 'dispatchSyncEvent', startedAt: new Date().toISOString() };
  try {
    if (served === undefined) ({ served } = await startServer(PORT));
    ev.airplane = await airplane(true);
    ev.pageOffline = await pageOffline(page);
    const putsBefore = putsOf().length;
    const op = await page.evaluate(
      `window.__trip.outbox.enqueue(${JSON.stringify(tickIntent('task-b'))})`,
    );
    ev.op = op;
    await sleep(3_000);
    ev.putsBeforeDispatch = putsOf().length - putsBefore;
    const sent = Date.now();
    ev.dispatch = await dispatchSync(page, ORIGIN, 'outbox', false);
    await waitFor(() => putsOf().length > putsBefore, 15_000, 'a PUT after dispatch').catch(
      (err) => {
        ev.waitNote = err instanceof Error ? err.message : String(err);
      },
    );
    ev.putsAfterDispatch = putsOf().length - putsBefore;
    ev.msToPut = ev.putsAfterDispatch > 0 ? Date.now() - sent : null;
    ev.outboxAfterDispatch = await page.evaluate(`window.__trip.state.outbox()`);
    ev.airplaneOff = await airplane(false);
    await waitFor(
      async () => {
        const recs = await page.evaluate(`window.__trip.state.outbox()`);
        return recs.every((r) => r.delivered);
      },
      60_000,
      'every op delivered after reconnect',
    ).catch((err) => {
      ev.reconnectNote = err instanceof Error ? err.message : String(err);
    });
    ev.outboxAfterReconnect = await page.evaluate(`window.__trip.state.outbox()`);
    ev.puts = putsOf();
  } catch (err) {
    ev.error = err instanceof Error ? err.message : String(err);
  }
  save('dispatch-sync.json', ev);
}

async function clearOrigin() {
  let session = page;
  let opened;
  if (session === undefined) {
    let t = (await listTargets(CDP_PORT)).find((x) => x.type === 'page');
    if (t === undefined) {
      await shell(['am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'about:blank'], {
        check: false,
      });
      t = await waitTarget(CDP_PORT, (x) => x.type === 'page', 30_000, 'any page');
    }
    opened = await connect(t.webSocketDebuggerUrl);
    session = opened;
  }
  try {
    return await session.send('Storage.clearDataForOrigin', {
      origin: ORIGIN,
      storageTypes: 'all',
    });
  } finally {
    opened?.close();
  }
}

async function uninstall(pkgs) {
  const out = {};
  for (const p of pkgs) out[p] = await shell(['pm', 'uninstall', p], { check: false });
  return out;
}

async function cleanup() {
  const ev = { at: new Date().toISOString(), steps: {} };
  const step = async (name, fn) => {
    try {
      ev.steps[name] = (await fn()) ?? 'ok';
    } catch (err) {
      ev.steps[name] = `failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  // Quick steps first: a timeout or signal leaves only avd-run's short grace before SIGKILL.
  await step('airplaneOff', () => airplane(false));
  await step('uninstallWebApk', async () => {
    const added = (await webapks()).filter((p) => !before.webapks.includes(p));
    return uninstall(added);
  });
  // The WebAPK's page went with it; the clear opens its own target.
  page?.close();
  page = undefined;
  await step('clearOriginData', clearOrigin);
  await step('reverseRemoveAll', async () => (await adb(['reverse', '--remove-all'])).code);
  await step('forwardRemoveAll', async () => (await adb(['forward', '--remove-all'])).code);
  await step('closeServer', async () => {
    await served?.close();
    served = undefined;
  });
  ev.after = {
    airplaneModeOn: await shell(['settings', 'get', 'global', 'airplane_mode_on'], {
      check: false,
    }),
    webapks: await webapks(),
    reverse: String((await adb(['reverse', '--list'])).stdout).trim(),
    forward: String((await adb(['forward', '--list'])).stdout).trim(),
  };
  save('cleanup.json', ev);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const setup = { startedAt: new Date().toISOString(), serial: process.env['ANDROID_SERIAL'] };
  let pkg;
  try {
    let first;
    ({ served, firstBundle: first } = await startServer(PORT));
    setup.firstBundle = first;
    setup.reverse = (await adb(['reverse', `tcp:${String(PORT)}`, `tcp:${String(PORT)}`])).code;
    setup.forward = (
      await adb(['forward', `tcp:${String(CDP_PORT)}`, 'localabstract:chrome_devtools_remote'])
    ).code;
    setup.airplane = await airplane(false);
    // A WebAPK a cut-short earlier run left (best-effort), so the install below sees a new one.
    // The origin's data is cleared from the app's tab below, before pairing: a CDP clear from
    // another target before the tab opens left pairing with no fetch at all on the device.
    setup.leftoverWebApks = await uninstall(await webapks()).catch((err) =>
      err instanceof Error ? err.message : String(err),
    );
    before.webapks = await webapks();
    setup.webapksBefore = before.webapks;
    await shell([
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      `${ORIGIN}/`,
      'com.android.chrome',
    ]);
    const tab = await waitTarget(CDP_PORT, isOurs, 60_000, 'the app tab');
    page = await connect(tab.webSocketDebuggerUrl);
    // A clean origin: whatever an earlier run left (data, worker) goes, then a fresh load.
    setup.clearedBefore = await page.send('Storage.clearDataForOrigin', {
      origin: ORIGIN,
      storageTypes: 'all',
    });
    await page.evaluate(`location.reload(), true`);
    await sleep(1_000);
    setup.paired = await pair(page);
    setup.device = await page.evaluate(`window.__trip.state.device()`);
    pkg = await installWebApk();
    setup.webapk = pkg;
    note(`WebAPK installed: ${pkg}`);
    // The tab's session goes; the items use the WebAPK's page.
    page.close();
    page = undefined;
  } catch (err) {
    setup.error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    if (Object.keys(pairFailure).length > 0) setup.pairFailure = pairFailure;
    for (const i of ITEMS) results[i] = { pass: false, reason: `setup failed: ${setup.error}` };
  }
  save('setup.json', setup);

  if (setup.error === undefined) {
    for (const [name, fn] of [
      ['offline-render', () => offlineRender(pkg)],
      ['flush-on-reconnect', () => flushOnReconnect(pkg)],
    ]) {
      try {
        results[name] = await fn();
      } catch (err) {
        results[name] = {
          pass: false,
          reason: err instanceof Error ? (err.stack ?? err.message) : String(err),
        };
      }
      note(`${name}: ${JSON.stringify(results[name])}`);
      // flush-on-reconnect needs the WebAPK's page the first item opened.
      if (page === undefined) break;
    }
    if (page !== undefined) await observeDispatchSync();
  }
}

/** Cleans up once, prints the per-item lines and the summary, and exits. */
let finishing;
function finish(why) {
  finishing ??= (async () => {
    if (why !== undefined) note(why);
    await cleanup().catch((err) => {
      note(`cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    save('results.json', results);
    let passed = 0;
    for (const item of ITEMS) {
      const r = results[item];
      if (r.pass) passed++;
      else note(`${item}: ${r.reason}`);
      process.stdout.write(`device: ${item} ${r.pass ? 'pass' : 'fail'}\n`);
    }
    process.stdout.write(
      `device: ${String(ITEMS.length)} items, ${String(passed)} pass, ${String(ITEMS.length - passed)} fail (evidence: .ai/reports/device/)\n`,
    );
    process.exit(passed === ITEMS.length ? 0 : 1);
  })();
  return finishing;
}

// avd-run's timeout and a signal still get the cleanup (airplane mode off, WebAPK removed).
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    void finish(`stopped by ${sig}`);
  });
}

try {
  await main();
} catch (err) {
  note(`suite error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
}
await finish();
