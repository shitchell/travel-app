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
 * - location-checkin (C25b; spec S7): the WebAPK launched, Settings › Location & check-ins'
 *   "Use location" turned on through `grantLocation` (`locationOn`), then `adb emu geo fix` played
 *   (longitude first, `geoFixArgs`) from ~1 km north into the fixture's `PLACE` (`geoRoute`), then
 *   fixes a few metres apart at the place (`northOf`) for the dwell; passes when the bridge's
 *   `state.location.current().sheet` names `PLACE` and the open sheet shows its name. The test
 *   build reads the emulator's real geolocation (`TRIP_REAL_GEO=1`, scripts/test-device).
 * - first-run (C25b; spec S7; the last item): after the paired items, a fresh state (their
 *   WebAPK uninstalled; from the app's Chrome tab the origin's data cleared, its permissions reset
 *   and the tab reloaded; `freshState`), then the app installed through its own "Install the app" button (`acceptInstallPrompt`),
 *   the WebAPK launched, "Pair this device" followed, the token typed with `typeText`, Connect,
 *   the first-run page's Done; passes when the bridge resolves `calendar.home_tz` to the device's
 *   zone (`getprop persist.sys.timezone`) and the start route renders the trip list.
 * Then, once and not as an item, when a paired item ran (before first-run's reset):
 * `ServiceWorker.dispatchSyncEvent` over CDP, recorded.
 *
 * Which items run: `--items a,b` (`items.mjs` `selectItems`); none, `DEFAULT_ITEMS`. The sender,
 * `vapidFromEnv` and `installAndPair` run only when a paired item (`PAIRED_ITEMS`) is selected;
 * `--items first-run` alone skips them and the reset. A non-default selection keeps its evidence
 * in its own subdirectory (`.ai/reports/device/<items>/`), so it never overwrites a full run's.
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
import { adb, airplane, findNodes, screenshot, shell, uiDump, webapks } from './adb.mjs';
import { acceptInstallPrompt, notifications, packagePermission, typeText } from './adapters.mjs';
import { connect, dispatchSync, listTargets, sleep, waitTarget, watchRequests } from './cdp.mjs';
import { geoFixArgs, geoRoute, northOf } from './geo.mjs';
import {
  FIRST_RUN_HASH,
  assertEmulator,
  installAndPair,
  launchWebApk,
  locationOn,
  openInChrome,
  standalonePage,
  waitFor,
} from './install-pair.mjs';
import { DEFAULT_ITEMS, PAIRED_ITEMS, selectItems } from './items.mjs';
import {
  DEVICE_PAT,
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
// The items, after the guard (spec S7): a bad --items stops here, before anything is served.
let ITEMS;
try {
  ITEMS = selectItems(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`device-suite: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
const {
  NOW_TRIP_NAME,
  PLACE,
  PLACE_GEO,
  PLACE_NAME,
  ROOT,
  TRIP_NAME,
  USER,
  quickCheckinSettings,
  startServer,
  tickIntent,
} = await import('./fixture.mjs');

const PORT = 8731;
const CDP_PORT = 9731;
const ORIGIN = `http://localhost:${String(PORT)}`;
const isDefault =
  ITEMS.length === DEFAULT_ITEMS.length && ITEMS.every((i, n) => i === DEFAULT_ITEMS[n]);
/** The evidence dir: a non-default selection gets its own, so a leg never overwrites another's. */
const OUT_REL = isDefault ? '.ai/reports/device' : `.ai/reports/device/${ITEMS.join('+')}`;
const OUT = join(ROOT, ...OUT_REL.split('/'));
/** Whether any paired item runs (they share the sender and the installed, paired app). */
const PAIRED = ITEMS.some((i) => PAIRED_ITEMS.includes(i));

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
  ev.screenshot = `${OUT_REL}/offline-render.png`;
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
  // Setup's own ops (step 7's location.enabled setting) are in the outbox already, delivered:
  // the checks below read this item's op beside them, and need them all delivered (no other PUT).
  ev.outboxBefore = await page.evaluate(`window.__trip.state.outbox()`);
  const priorIds = new Set(ev.outboxBefore.map((r) => r.op.id));
  const own = (recs) => (Array.isArray(recs) ? recs.filter((r) => !priorIds.has(r.op.id)) : recs);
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
    priorDelivered: ev.outboxBefore.every((r) => r.delivered === true),
    queuedUndelivered: isDeepStrictEqual(own(ev.outboxQueued), [{ op, delivered: false }]),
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
    delivered: isDeepStrictEqual(own(ev.outboxAfter), [{ op, delivered: true }]),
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

/** The bridge's Location Service snapshot and the open sheet's text (null when none is open). */
const CHECKIN_STATE = `(async () => ({
  location: await window.__trip.state.location.current(),
  dialog: document.querySelector('dialog[open]')?.textContent ?? null,
  hidden: document.hidden,
}))()`;

/** A quick sync read of the page (hash, heap, open dialog), or the error: when it stops answering. */
async function pulse() {
  const at = new Date().toISOString();
  try {
    const r = await page.send(
      'Runtime.evaluate',
      {
        expression: `({ hash: location.hash, vis: document.visibilityState, heap: performance.memory?.usedJSHeapSize ?? null, nodes: document.getElementsByTagName('*').length, dialog: document.querySelector('dialog[open]')?.textContent?.slice(0, 80) ?? null })`,
        returnByValue: true,
      },
      4_000,
    );
    return { at, ...r.result?.value };
  } catch (e) {
    return { at, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Evidence for a CHECKIN_STATE read that failed: the screen, the targets and a sync read. */
async function readFailure(err) {
  const out = {
    at: new Date().toISOString(),
    error: err instanceof Error ? err.message : String(err),
  };
  const tryTo = async (k, fn) => {
    try {
      out[k] = await fn();
    } catch (e) {
      out[k] = `failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  };
  await tryTo('labels', async () => findNodes(await uiDump(), /\S/).map((n) => n.label));
  await tryTo('resumed', resumedActivity);
  await tryTo('logcat', async () => {
    const log = String((await adb(['logcat', '-d', '-t', '1500'], { timeoutMs: 20_000 })).stdout);
    const file = `location-logcat-${String(Date.now())}.txt`;
    writeFileSync(join(OUT, file), log);
    return file;
  });
  await tryTo('targets', async () =>
    (await listTargets(CDP_PORT)).map((t) => ({ type: t.type, url: t.url, attached: t.attached })),
  );
  await tryTo('sync', () =>
    page.send(
      'Runtime.evaluate',
      {
        expression: `({ hidden: document.hidden, vis: document.visibilityState, hash: location.hash, dialog: document.querySelector('dialog[open]')?.textContent ?? null })`,
        returnByValue: true,
      },
      5_000,
    ),
  );
  await tryTo('permQuery', () =>
    page.evaluate(`navigator.permissions.query({name:'geolocation'}).then((s) => s.state)`, 5_000),
  );
  await tryTo('current', () => page.evaluate(`window.__trip.state.location.current()`, 5_000));
  return out;
}

/** `adb emu geo fix` at `point`: its exit code (the emulator console's, through adb). */
async function geoFix(point) {
  return (await adb(geoFixArgs(point))).code;
}

async function locationCheckin(pkg) {
  const ev = { item: 'location-checkin', startedAt: new Date().toISOString(), place: PLACE };
  try {
    return await locationCheckinSteps(pkg, ev);
  } catch (err) {
    // Where it stopped (ev.phase) and what it had, for a failure past the checks' reach.
    ev.error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    save('location-checkin.json', ev);
    throw new Error(`${ev.phase ?? 'start'}: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
}

async function locationCheckinSteps(pkg, ev) {
  // The fixes need a visible page (the service watches only then): the WebAPK in front.
  ev.phase = 'launch';
  page?.close();
  page = undefined;
  // Chrome stopped first, as offline-render does: `am start` returns before the relaunched page
  // is up, so an earlier WebAPK page would still pass as the one in front, then go to the
  // background behind the new one, frozen, and every read of it would hang (run-3g).
  await shell(['am', 'force-stop', 'com.android.chrome']);
  ev.launched = await launchWebApk(pkg);
  ev.phase = 'standalone page';
  page = await standalonePage(60_000, { origin: ORIGIN, cdpPort: CDP_PORT });
  ev.phase = 'bridge';
  await bridgeReady(page);
  // Start far away, so the walk in is what detection sees.
  const route = geoRoute(PLACE_GEO, { fromM: 1_000, steps: 8 });
  ev.phase = 'start fix';
  ev.startFix = await geoFix(route[0]);
  ev.phase = 'location on';
  ev.locationOn = await locationOn(page, pkg);
  ev.phase = 'walk';
  ev.fixes = [];
  let state;
  ev.pulse = [];
  for (const p of route) {
    ev.fixes.push({ ...p, code: await geoFix(p) });
    await sleep(3_000);
    ev.pulse.push(await pulse());
  }
  // At the place: fixes a few metres apart (a repeated point may not reach a watch) for the
  // dwell, plus a margin, until the sheet opens.
  const dwellMs = quickCheckinSettings()['checkin.dwell_min'] * 60_000;
  const deadline = Date.now() + dwellMs + 90_000;
  ev.phase = 'dwell';
  for (let n = 0; ; n++) {
    try {
      state = await page.evaluate(CHECKIN_STATE, 10_000);
    } catch (err) {
      // A read that hangs: what the device and the page showed then, for the evidence.
      (ev.readFailures ??= []).push(await readFailure(err));
      if (ev.readFailures.length >= 3) throw err;
      continue;
    }
    if (state.location?.sheet !== null && state.location?.sheet !== undefined) break;
    if (Date.now() >= deadline) break;
    const p = northOf(PLACE_GEO, (n % 4) * 5);
    ev.fixes.push({ ...p, code: await geoFix(p) });
    await sleep(3_000);
  }
  ev.state = state;
  writeFileSync(join(OUT, 'location-checkin.png'), await screenshot());
  ev.screenshot = `${OUT_REL}/location-checkin.png`;
  const checks = {
    geoFixOk: ev.fixes.every((f) => f.code === 0),
    locationOn: ev.locationOn.enabled === true && ev.locationOn.permission === 'granted',
    readingsSeen: (state?.location?.fixes?.length ?? 0) > 0,
    sheetNamesPlace: state?.location?.sheet?.activity === PLACE,
    sheetShowsName: typeof state?.dialog === 'string' && state.dialog.includes(PLACE_NAME),
  };
  ev.checks = checks;
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  ev.pass = failed.length === 0;
  save('location-checkin.json', ev);
  return ev.pass ? { pass: true } : { pass: false, reason: `failed: ${failed.join(', ')}` };
}

/** Page-side: the element `tag` whose whole text is `label`, as an expression. */
const byText = (tag, label) =>
  `[...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.textContent.trim() === ${JSON.stringify(label)})`;
const clickText = (tag, label) =>
  `(() => { const e = ${byText(tag, label)}; e?.click(); return e !== undefined; })()`;

/** The start of the pairing screen's needRepo alert (pairing.ts TEXT.needRepo). */
const NEED_REPO = 'Fill in the data repo and branch under Advanced';

/** What the pairing and first-run screens show (no secret: the token field's length only). */
const FIRST_RUN_SCREEN = `(() => ({
  hash: location.hash,
  alert: document.querySelector('[role=alert]')?.textContent ?? null,
  token: document.getElementById('pair-token')?.value.length ?? null,
  focused: document.activeElement?.id ?? null,
  repo: document.getElementById('pair-repo')?.value ?? null,
  users: document.getElementById('pair-users') !== null,
  heading: document.querySelector('main h2')?.textContent ?? null,
  buttons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()),
}))()`;

/**
 * first-run's fresh state on trip-main, after the paired items (firstRun has uninstalled their
 * WebAPK already; no `pm clear` of Chrome): from the app's own Chrome tab (a clear from another target before the tab
 * opens left pairing with no fetch, see main), the origin's data cleared and its permissions
 * reset, and the tab reloaded, so Chrome shows the not-paired guide and can fire
 * `beforeinstallprompt` again.
 */
async function freshState(tab) {
  const out = { webapksAfter: await webapks() };
  out.cleared = await tab.send('Storage.clearDataForOrigin', {
    origin: ORIGIN,
    storageTypes: 'all',
  });
  // The per-origin reset where the page target takes the Browser domain; the evidence says which.
  out.permissions = await tab
    .send('Browser.resetPermissions', {}, 10_000)
    .then(() => 'reset')
    .catch((err) => `failed: ${err instanceof Error ? err.message : String(err)}`);
  await tab.evaluate(
    `(window.__firstRunOld = true, location.hash = '#/', location.reload(), true)`,
  );
  await waitFor(
    () =>
      tab.evaluate(
        `window.__firstRunOld === undefined && document.readyState === 'complete'`,
        5_000,
      ),
    30_000,
    'the app tab reloaded',
  );
  out.permissionAfter = await tab
    .evaluate(`navigator.permissions.query({ name: 'geolocation' }).then((s) => s.state)`, 5_000)
    .catch((err) => `failed: ${err instanceof Error ? err.message : String(err)}`);
  return out;
}

async function firstRun({ reset = false } = {}) {
  const ev = { item: 'first-run', startedAt: new Date().toISOString(), reset };
  try {
    return await firstRunSteps(ev, { reset });
  } catch (err) {
    ev.error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    save('first-run.json', ev);
    throw new Error(`${ev.phase ?? 'start'}: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
}

async function firstRunSteps(ev, { reset }) {
  ev.deviceZone = await shell(['getprop', 'persist.sys.timezone']);
  const isOurs = (t) => t.type === 'page' && String(t.url).startsWith(`${ORIGIN}/`);
  if (reset) {
    // The paired items' WebAPK goes first, its page with it, so the tab below is Chrome's.
    page?.close();
    page = undefined;
    ev.phase = 'uninstall';
    ev.uninstalled = await uninstall((await webapks()).filter((p) => !before.webapks.includes(p)));
    await sleep(2_000);
  }
  await openInChrome(`${ORIGIN}/`);
  // The visible browser tab: an earlier run's tab on the origin stays behind, hidden (and frozen).
  const tab = await waitFor(
    async () => {
      for (const t of (await listTargets(CDP_PORT)).filter(isOurs)) {
        const s = await connect(t.webSocketDebuggerUrl);
        const ok = await s
          .evaluate(
            `!matchMedia('(display-mode: standalone)').matches && document.visibilityState === 'visible'`,
            5_000,
          )
          .catch(() => false);
        if (ok) return s;
        s.close();
      }
      return false;
    },
    60_000,
    'the app tab in Chrome',
  );
  try {
    if (reset) {
      ev.phase = 'fresh state';
      ev.fresh = await freshState(tab);
    }
    ev.phase = 'install';
    // The not-paired guide offers the install once the browser's install event came.
    await waitFor(
      () => tab.evaluate(`${byText('button', 'Install the app')} !== undefined`, 5_000),
      60_000,
      'the "Install the app" button on the not-paired guide',
    );
    ev.install = await acceptInstallPrompt(tab, { timeoutMs: 60_000 });
  } finally {
    tab.close();
  }
  ev.phase = 'pair';
  ev.launched = await launchWebApk(ev.install.webapk);
  page = await standalonePage(60_000, { origin: ORIGIN, cdpPort: CDP_PORT });
  await bridgeReady(page);

  // Pairing the way a user does: the guide's link, the token typed, Connect.
  ev.pairLink = await page.evaluate(clickText('a', 'Pair this device'));
  await waitFor(
    async () => (await page.evaluate(FIRST_RUN_SCREEN)).token !== null,
    30_000,
    'the pairing screen',
  );
  // The config's prefill (the fixture repo) can come after the screen.
  ev.prefill = await waitFor(
    async () => (await page.evaluate(FIRST_RUN_SCREEN)).repo || false,
    15_000,
    'the prefill',
  ).catch(() => null);
  await page.evaluate(`(document.getElementById('pair-token').focus(), true)`);
  await typeText(DEVICE_PAT);
  ev.typed = await waitFor(
    async () => {
      const s = await page.evaluate(FIRST_RUN_SCREEN);
      return s.token === DEVICE_PAT.length ? s : false;
    },
    15_000,
    'the typed token',
  );
  // Preact renders the typed value before the click reads it.
  await sleep(500);
  ev.connect = await page.evaluate(clickText('button', 'Connect'));
  let landed;
  let refused;
  await waitFor(
    async () => {
      const s = await page.evaluate(FIRST_RUN_SCREEN);
      landed = s;
      // A refusal is final (waitFor would keep polling on a throw): end the wait, throw below.
      // The app's transient "fill in the data repo" (a token taken before a late prefill) passes
      // once the prefill connects by itself, as in install-pair's pairOnScreen.
      if (s.alert && !(s.alert.startsWith(NEED_REPO) && ev.prefill !== null)) {
        return (refused = s.alert);
      }
      if (s.users) await page.evaluate(clickText('button', USER));
      return s.hash !== '#/pair' && s.token === null;
    },
    60_000,
    'the app paired (leaving the pairing screen)',
  );
  if (refused !== undefined) throw new Error(`the token was refused: ${refused}`);
  ev.afterConnect = landed;
  ev.firstRunShown = String(landed.hash).startsWith(FIRST_RUN_HASH);
  if (ev.firstRunShown) {
    ev.done = await page.evaluate(clickText('button', 'Done'));
    ev.afterDone = await waitFor(
      async () => {
        const s = await page.evaluate(FIRST_RUN_SCREEN);
        return s.hash === '#/' || s.hash === '' ? s : false;
      },
      30_000,
      'the start route after Done',
    ).catch(async (err) => ({
      error: err instanceof Error ? err.message : String(err),
      screen: await page.evaluate(FIRST_RUN_SCREEN),
    }));
  }
  ev.homeTz = await page.evaluate(
    `window.__trip.state.settings.resolve('calendar.home_tz')`,
    10_000,
  );
  ev.start = await waitFor(
    () =>
      page.evaluate(
        `(() => { const t = document.querySelector('[aria-label="Trips"]')?.textContent ?? null; return t === null ? false : { hash: location.hash, trips: t }; })()`,
        5_000,
      ),
    30_000,
    'the start route',
  ).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));
  writeFileSync(join(OUT, 'first-run.png'), await screenshot());
  ev.screenshot = `${OUT_REL}/first-run.png`;
  const trips = String(ev.start?.trips ?? '');
  const checks = {
    installed: typeof ev.install?.webapk === 'string',
    firstRunShown: ev.firstRunShown === true,
    doneToStart: ev.afterDone?.error === undefined && ev.done === true,
    homeTzIsDeviceZone: ev.deviceZone !== '' && ev.homeTz?.value === ev.deviceZone,
    homeTzAtUserLevel: ev.homeTz?.layer === 'user',
    startRouteRenders:
      (ev.start?.hash === '#/' || ev.start?.hash === '') &&
      (trips.includes(TRIP_NAME) || trips.includes(NOW_TRIP_NAME)),
  };
  ev.checks = checks;
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  ev.pass = failed.length === 0;
  save('first-run.json', ev);
  return ev.pass ? { pass: true } : { pass: false, reason: `failed: ${failed.join(', ')}` };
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
  setup.items = ITEMS;
  let pkg;
  try {
    // The VAPID private key leaves the environment once read: no child needs it but the sender,
    // which gets it explicitly (C22c-SEC-04). Only trip-main's items use the sender.
    let vapid;
    try {
      if (PAIRED) vapid = vapidFromEnv();
    } finally {
      delete process.env['TRIP_VAPID_PRIVATE_KEY'];
    }
    let first;
    ({ served, firstBundle: first } = await startServer(PORT));
    setup.firstBundle = first;
    if (PAIRED) {
      // The local sender and its pairing (C22c-11), host-side, before anything touches the device.
      sender = await startLocalSender({ vapid, origin: ORIGIN });
      setup.sender = { url: sender.url, localhost: sender.localhost };
    }
    setup.reverse = (await adb(['reverse', `tcp:${String(PORT)}`, `tcp:${String(PORT)}`])).code;
    if (PAIRED) {
      setup.reverseSender = (
        await adb(['reverse', `tcp:${String(SENDER_PORT)}`, `tcp:${String(SENDER_PORT)}`])
      ).code;
    }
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
    // The first-run item installs and pairs by itself, the way a user does.
    if (PAIRED) await pairedSetup(setup);
    pkg = setup.webapk;
  } catch (err) {
    setup.error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    for (const i of ITEMS) results[i] = { pass: false, reason: `setup failed: ${setup.error}` };
  }
  save('setup.json', setup);

  if (setup.error === undefined) {
    const all = [
      ['offline-render', () => offlineRender(pkg), false],
      // It needs the WebAPK's page the first item opened.
      ['flush-on-reconnect', () => flushOnReconnect(pkg), true],
      ['push-notify', () => pushNotify(pkg), false],
      ['location-checkin', () => locationCheckin(pkg), false],
      ['first-run', () => firstRun({ reset: PAIRED }), false],
    ];
    let synced = false;
    const syncOnce = async () => {
      if (!synced && PAIRED && page !== undefined) await observeDispatchSync();
      synced = true;
    };
    for (const [name, fn, needsPage] of all.filter(([n]) => ITEMS.includes(n))) {
      // The paired app's sync, before first-run's reset uninstalls it.
      if (name === 'first-run') await syncOnce();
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
    await syncOnce();
  }
}

/** trip-main's setup: the WebAPK installed and paired with the sender's join code (C22c-10). */
async function pairedSetup(setup) {
  const installed = await installAndPair({
    url: `${ORIGIN}/`,
    configDir: sender.configDir,
    patFile: sender.patFile,
    ports: false,
    cdpPort: CDP_PORT,
    save,
  });
  // The result carries nothing secret (`{url, webapk, paired, notifications, location}`).
  setup.installAndPair = installed;
  setup.webapk = installed.webapk;
  note(`WebAPK installed and paired: ${installed.webapk}`);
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
      `device: ${String(ITEMS.length)} items, ${String(passed)} pass, ${String(ITEMS.length - passed)} fail (evidence: ${OUT_REL}/)\n`,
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
