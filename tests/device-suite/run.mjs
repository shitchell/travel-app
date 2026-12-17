/**
 * `pnpm test:device`'s suite (plan v0.1 C11 device part; residue C11-11; BUILD §5.4; spike 3
 * §4, §5, §7, §8), run by `scripts/test-device` under `scripts/avd-run`, on the device it booted.
 *
 * Setup: `serveApp` on a fixed port with the fixture and a first bundle; the local push sender
 * (`sender.mjs`: the real `trip reminders serve` on 8732 with the run's VAPID pair from
 * `scripts/test-device`, an operator credential and `trip pair` in a temp config dir, and a
 * synthetic PAT file); `adb reverse` for both ports, `adb forward` to Chrome's DevTools socket;
 * then the install-and-pair command's `installAndPair()` (plan v0.2 C22c; spec C22c-10): the
 * WebAPK installed from Chrome's menu, paired through the app's pairing screen with that join code
 * and PAT, and notifications turned on. The suite owns the ports (`ports: false`).
 *
 * Items, each `pass` or `fail` with evidence under `.ai/reports/device/`:
 * - offline-render: airplane mode on, the server stopped, Chrome force-stopped (a cold Chrome),
 *   the WebAPK launched; the trip list read over CDP in standalone display, and a screenshot.
 * - flush-on-reconnect: the server up, airplane mode on, a tick op enqueued through the bridge; the
 *   registration's `sync.getTags()` holds `outbox` (spike 3 §8's evidence); no PUT while offline;
 *   the app sent to the background (HOME), so its page's `online` fallback isn't what flushes;
 *   airplane mode off; exactly one PUT of the op within 60 s, sent by the service worker target
 *   (CDP `Network` on a browser-level auto-attach); the outbox marks it delivered.
 * - push-notify (C22c-13): the app sent to the background (HOME, never force-stop); notify POSTed
 *   through core's `callPushSender` with the operator credential; the delivery log has one
 *   `data-updated` line with a 2xx status; within 60 s the notification-parsing adapter lists the
 *   WebAPK's "trip updated" (its tag ending `data-updated`); the mock saw a bundle fetch after the notify; the sender's store holds
 *   one subscription, on `fcm.googleapis.com` (its host only is kept).
 * Then, once and not as an item: `ServiceWorker.dispatchSyncEvent` over CDP, recorded.
 *
 * Cleanup on every exit path: airplane mode off, the sender stopped and its temp dirs (config,
 * state, PAT) removed (also on a plain process exit, C22c-17), the WebAPK uninstalled, the origin's
 * data cleared over CDP, `adb reverse` and `adb forward` removed (BUILD §5.4: clear, never wipe). The quick
 * steps go first, since a timeout or signal leaves only avd-run's short grace. Setup also removes
 * any WebAPK a cut-short earlier run left before taking its baseline; `installAndPair` clears the
 * origin's data from the app's tab before pairing.
 *
 * Prints `device: <item> pass|fail` per item and a summary; exits 0 only if every item passed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { adb, airplane, screenshot, shell, webapks } from './adb.mjs';
import { notifications, packagePermission } from './adapters.mjs';
import { connect, dispatchSync, listTargets, sleep, waitTarget, watchRequests } from './cdp.mjs';
import {
  assertEmulator,
  installAndPair,
  launchWebApk,
  standalonePage,
  waitFor,
} from './install-pair.mjs';
import {
  SENDER_PORT,
  dataUpdatedLines,
  endpointHosts,
  startLocalSender,
  vapidFromEnv,
} from './sender.mjs';

// The emulator guard before anything else, cleanup's adb steps included: with a phone attached
// and no emulator up, every adb call below would go to the phone (C22c-SEC-03). The fixture's
// imports (the packages' dist) load after it, so the guard holds even when they can't.
try {
  assertEmulator();
} catch (err) {
  process.stderr.write(`device-suite: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
const { ROOT, TRIP_NAME, USER, startServer, tickIntent } = await import('./fixture.mjs');

const PORT = 8731;
const CDP_PORT = 9731;
const ORIGIN = `http://localhost:${String(PORT)}`;
const OUT = join(ROOT, '.ai', 'reports', 'device');
const ITEMS = ['offline-render', 'flush-on-reconnect', 'push-notify'];

const results = Object.fromEntries(ITEMS.map((i) => [i, { pass: false, reason: 'not run' }]));
const note = (msg) => {
  process.stderr.write(`device-suite: ${msg}\n`);
};
const save = (name, value) => {
  writeFileSync(join(OUT, name), `${JSON.stringify(value, null, 2)}\n`);
};

let served;
let page;
let sender;
const before = { webapks: [] };

/** Waits for the bridge's calls, then for the shell's start-up to settle (`state.ready()`). */
async function bridgeReady(session) {
  await waitFor(
    () => session.evaluate(`typeof window.__trip?.state?.ready === 'function'`, 5_000),
    30_000,
    'the bridge',
  );
  await session.evaluate(`window.__trip.state.ready().then(() => true)`, 30_000);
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
  page = await standalonePage(60_000, { origin: ORIGIN, cdpPort: CDP_PORT });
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

const isBundleFetch = (r) => r.method === 'GET' && r.path.endsWith('/contents/bundle.json');

/** A notification record's fields worth keeping (no text beyond the title). */
const noteOf = (n) => ({ pkg: n.pkg, id: n.id, tag: n.tag, key: n.key, title: n.title });

async function pushNotify(pkg) {
  const ev = { item: 'push-notify', startedAt: new Date().toISOString() };
  if (served === undefined) ({ served } = await startServer(PORT));
  ev.airplaneOff = await airplane(false);
  // Opened first: an earlier item's force-stop stops FCM until Chrome runs again (C22c-COR-08).
  ev.launched = await launchWebApk(pkg).catch((err) =>
    err instanceof Error ? `failed: ${err.message}` : String(err),
  );
  await sleep(3_000);
  ev.packagePermission = await packagePermission(pkg);
  // The Doorbell subscribed when notifications went on; give a late subscribe a moment.
  ev.subscriptionHosts = await waitFor(
    () => {
      const hosts = endpointHosts(sender.storeText());
      return hosts.length > 0 ? hosts : false;
    },
    30_000,
    'a subscription in the sender store',
  ).catch(() => endpointHosts(sender.storeText()));
  // The app to the background (HOME; never force-stop, which stops FCM delivery).
  await shell(['input', 'keyevent', 'KEYCODE_HOME']);
  await sleep(3_000);
  ev.resumedAfterHome = await resumedActivity();
  const keysBefore = new Set(
    (await notifications()).filter((n) => n.pkg === pkg).map((n) => n.key),
  );
  ev.notificationsBefore = keysBefore.size;
  const requestsBefore = served.requests().length;
  const logBefore = dataUpdatedLines(sender.deliveryLog()).length;
  const sentAt = Date.now();
  const res = await sender.notify();
  // `value` is `{sent, coalesced}`; nothing else in a reply is kept.
  ev.notify = res.ok
    ? { ok: true, value: res.value }
    : { ok: false, kind: res.kind, status: res.status };
  let shown;
  try {
    shown = await waitFor(
      async () =>
        (await notifications()).find(
          (n) => n.pkg === pkg && n.title === 'trip updated' && !keysBefore.has(n.key),
        ) ?? false,
      60_000,
      'a "trip updated" notification from the WebAPK',
    );
    ev.shownAfterMs = Date.now() - sentAt;
  } catch (err) {
    ev.error = err instanceof Error ? err.message : String(err);
  }
  ev.notification = shown === undefined ? null : noteOf(shown);
  ev.notificationsAfter = (await notifications()).filter((n) => n.pkg === pkg).map(noteOf);
  // The worker fetches the bundle before it shows the notification; allow a slow fetch.
  await waitFor(
    () => served.requests().slice(requestsBefore).some(isBundleFetch),
    shown === undefined ? 1_000 : 15_000,
    'a bundle fetch',
  ).catch(() => undefined);
  ev.requestsAfterNotify = served.requests().slice(requestsBefore);
  ev.dataUpdated = dataUpdatedLines(sender.deliveryLog()).slice(logBefore);
  const checks = {
    notifyAccepted: res.ok === true,
    appInBackground: ev.resumedAfterHome === null || !ev.resumedAfterHome.includes(pkg),
    // One data-updated line per subscription the sender holds: a Chrome restart (offline-render's
    // force-stop) can leave a second, older FCM endpoint registered, since no route removes one
    // (residue C22c-18, beside C22b-23).
    dataUpdatedPerSubscription:
      ev.dataUpdated.length >= 1 && ev.dataUpdated.length === ev.subscriptionHosts.length,
    dataUpdated2xx:
      ev.dataUpdated.length >= 1 && ev.dataUpdated.every((l) => l.status >= 200 && l.status < 300),
    notificationWithin60s: ev.notification !== null && ev.shownAfterMs <= 60_000,
    notificationFromWebApk: ev.notification?.pkg === pkg,
    titleTripUpdated: ev.notification?.title === 'trip updated',
    tagDataUpdated: /data-updated$/.test(ev.notification?.tag ?? ''),
    bundleFetchedAfterNotify: ev.requestsAfterNotify.some(isBundleFetch),
    atLeastOneSubscription: ev.subscriptionHosts.length >= 1,
    subscriptionsOnFcm:
      ev.subscriptionHosts.length >= 1 &&
      ev.subscriptionHosts.every((h) => h === 'fcm.googleapis.com'),
    packagePermission: ev.packagePermission === true,
  };
  ev.checks = checks;
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  ev.pass = failed.length === 0;
  save('push-notify.json', ev);
  // Back to the foreground for what follows (best-effort).
  await launchWebApk(pkg).catch(() => undefined);
  await sleep(2_000);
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
  await step('stopSender', async () => {
    const out = (await sender?.stop()) ?? 'not started';
    sender = undefined;
    return out;
  });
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
    // The VAPID private key leaves the environment once read: no child needs it but the sender,
    // which gets it explicitly (C22c-SEC-04).
    let vapid;
    try {
      vapid = vapidFromEnv();
    } finally {
      delete process.env['TRIP_VAPID_PRIVATE_KEY'];
    }
    let first;
    ({ served, firstBundle: first } = await startServer(PORT));
    setup.firstBundle = first;
    // The local sender and its pairing (C22c-11), host-side, before anything touches the device.
    sender = await startLocalSender({ vapid, origin: ORIGIN });
    setup.sender = { url: sender.url, localhost: sender.localhost };
    setup.reverse = (await adb(['reverse', `tcp:${String(PORT)}`, `tcp:${String(PORT)}`])).code;
    setup.reverseSender = (
      await adb(['reverse', `tcp:${String(SENDER_PORT)}`, `tcp:${String(SENDER_PORT)}`])
    ).code;
    setup.forward = (
      await adb(['forward', `tcp:${String(CDP_PORT)}`, 'localabstract:chrome_devtools_remote'])
    ).code;
    setup.airplane = await airplane(false);
    // A WebAPK a cut-short earlier run left (best-effort), so the install below sees a new one.
    // installAndPair clears the origin's data from the app's tab, before pairing: a CDP clear
    // from another target before the tab opens left pairing with no fetch at all on the device.
    setup.leftoverWebApks = await uninstall(await webapks()).catch((err) =>
      err instanceof Error ? err.message : String(err),
    );
    before.webapks = await webapks();
    setup.webapksBefore = before.webapks;
    const installed = await installAndPair({
      url: `${ORIGIN}/`,
      configDir: sender.configDir,
      patFile: sender.patFile,
      ports: false,
      cdpPort: CDP_PORT,
      save,
    });
    // The result carries nothing secret (`{url, webapk, paired, notifications}`).
    setup.installAndPair = installed;
    pkg = installed.webapk;
    setup.webapk = pkg;
    note(`WebAPK installed and paired: ${pkg}`);
  } catch (err) {
    setup.error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    for (const i of ITEMS) results[i] = { pass: false, reason: `setup failed: ${setup.error}` };
  }
  save('setup.json', setup);

  if (setup.error === undefined) {
    for (const [name, fn, needsPage] of [
      ['offline-render', () => offlineRender(pkg), false],
      // It needs the WebAPK's page the first item opened.
      ['flush-on-reconnect', () => flushOnReconnect(pkg), true],
      ['push-notify', () => pushNotify(pkg), false],
    ]) {
      if (needsPage && page === undefined) {
        results[name] = { pass: false, reason: 'not run: no WebAPK page from an earlier item' };
        continue;
      }
      try {
        results[name] = await fn();
      } catch (err) {
        results[name] = {
          pass: false,
          reason: err instanceof Error ? (err.stack ?? err.message) : String(err),
        };
      }
      note(`${name}: ${JSON.stringify(results[name])}`);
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
// Any exit the cleanup didn't reach still kills the sender and removes its temp dirs (C22c-17).
process.on('exit', () => {
  sender?.stopSync();
});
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
