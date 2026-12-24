/**
 * The app shell (plan v0.1 C11; residue C11-01..C11-08; DESIGN §10): on every start it asks for
 * persistent storage, renders at once from IndexedDB, then fetches the bundle network-first (4 s
 * timeout), checks it, swaps it in with the outbox retirements it allows, and renders again. The
 * view is core's fold of the bundle, its tail and the outbox (`combine.ts`).
 */
import {
  MqttTransport,
  activeTripIds,
  captureOptional,
  bundleOrderKey,
  dontAskIntent,
  nextUlid,
  visitIntents,
  loadPlugins,
  resolveSetting,
  staleTicks,
  validateSettingsChange,
  withParamSettings,
  toICS,
  resolveTrips,
} from '@trip/core';
import type {
  ImportOpIntent,
  LatLon,
  LayoutInstance,
  LoadOk,
  Op,
  PluginHost,
  ResolvedLayout,
  CheckinCandidate,
  Fix,
  ResolvedSetting,
  SettingsRegistry,
  ViewSection,
  StaleTick,
} from '@trip/core';
import { register as corePlugins, meta } from '@trip/core-plugins';
import { h, render } from 'preact';
import { checkBundle } from './bundle-check.js';
import {
  CALENDAR_SETTING_KEYS,
  EXPORT_STATE_KEY,
  datesChanged,
  downloadedNotice,
  handOver,
  hasCalendarItems,
  icsFileName,
  planExport,
  readExportState,
} from './calendar-export.js';
import type { ExportMode, ExportState, TripDates } from './calendar-export.js';
import type { CalendarActions, EventKind } from './host/types.js';
import {
  CheckinSheet,
  localInstant,
  locationBlock,
  locationContext,
  locationDiagnostics,
  mutedPlaces,
} from './checkin-ui.js';
import type { CheckinActions, CheckinPrompt, ManualVisit } from './checkin-ui.js';
import { LocationService, browserLocation } from './location.js';
import type { LocationParts, LocationSnapshot } from './location.js';
import { serialCapture } from './capture.js';
import { getKv, getStoredBundle, outboxRecords, readJoinCode, setKv, storeJoinCode } from './db.js';
import {
  REMINDER_SNAPSHOT_KEY,
  SEALED_SETTING_KEYS,
  SEALED_SYNC_PERIODIC_TAG,
  currentView,
  runSealedClear,
  runSealedSync,
  snapshotSchedule,
} from './device-view.js';
import type { ReminderSnapshot } from './device-view.js';
import { SEALED_SECRET_KEY, SEALED_SYNC_KEY } from './sealed-sync.js';
import { fieldRegistry } from './builtins.js';
import { diagnosticsOf, diagnosticsRows } from './diagnostics.js';
import type { Diagnostics, DiagnosticsTransport } from './diagnostics.js';
import { exportOutbox } from './export.js';
import { resolveFor } from './host/model.js';
import type { DeviceInput, Resolved } from './host/model.js';
import { parseRoute } from './host/route.js';
import type { CaptureStatus, TripRow } from './host/types.js';
import { BUILTIN_PAGES, DIAGNOSTICS_PAGE, shellVNode } from './host/view.js';
import { buildNameIndex, displayName } from './names.js';
import type { NameIndex } from './names.js';
import { PAIR_HASH, isFramed, pairingVNode, parseRepo, splitPairLink } from './pairing.js';
import { FIRST_RUN_KV, FIRST_RUN_PAGE, afterPairingHash, homeTzPrefill } from './first-run.js';
import { firstRunVNode } from './first-run-page.js';
import type { PairingHooks } from './pairing.js';
import { Live } from './live.js';
import {
  FLUSHED_MESSAGE,
  SYNC_TAG,
  enqueue,
  ensureDevice,
  flush,
  recordAcked,
  swapBundle,
  unackedOps,
} from './outbox.js';
import {
  NOTIFICATIONS_KEY,
  PUSH_SUB_KEY,
  askInGesture,
  background,
  browserInstallPrompt,
  doorbellCalls,
  pagePermission,
  pagePushManager,
  storage,
  webPushDoorbell,
} from './platform.js';
import type { Doorbell, DoorbellStatus } from './platform.js';
import { BUNDLE_UPDATED_MESSAGE } from './push-worker.js';
import { loadConfig, prefillOf } from './runtime-config.js';
import { refreshBundle } from './refresh.js';
import { REMINDER_SETTING_KEYS, ReminderLayer, raiseReminders } from './reminder-layer.js';
import { foldRefusals, problemText } from './settings-pages.js';
import { planRawEdit } from './settings-raw.js';
import type { SettingIntent } from './settings-raw.js';
import { exportSettings, planImport } from './settings-transfer.js';
import type { ImportPlan } from './settings-transfer.js';
import { toSource } from './source-github.js';
import {
  BOOT_CACHE_KEY,
  SELECTOR_KEYS,
  THEME_KV,
  applyTheme,
  asDeviceTheme,
  bootCache,
  deviceLevel,
  pairOf,
  publicTheme,
  selectorOf,
  themeNow,
  withImport,
  withOverride,
  withSelector,
  withoutPair,
} from './theme-device.js';
import type { DeviceTheme, Selector, ThemeNow, ThemeState } from './theme-device.js';
import { exportTheme, planThemeImport } from './theme-transfer.js';
import type { ThemeImportPlan } from './theme-transfer.js';
import type { ThemePageContext } from './host/types.js';
import { appView, ratingFiles, tripPage } from './trip-data.js';
import { deviceZone, homeTzOf, resolveOne } from './view.js';
import { register as appWidgets } from './widgets/index.js';

const HOME_TZ_KEY = 'calendar.home_tz';
/** The periodic refresh's minimum interval (a browser may run it less often). */
const PERIODIC_MS = 12 * 60 * 60 * 1000;

/** The pairing route, or a pairing link to it (`#/pair/<text>`, chunk 25). */
function isPairHash(hash: string): boolean {
  return hash === PAIR_HASH || hash.startsWith(`${PAIR_HASH}/`);
}

/**
 * Renders the shell's first text into `root`, before IndexedDB is read; nothing on a framed
 * pairing route, which renders nothing of its own (design:D88; SEC-3).
 */
export function mountApp(
  root: HTMLElement,
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): void {
  if (win !== undefined && isPairHash(win.location.hash) && isFramed(win)) return;
  root.textContent = 'Trip';
}

/** The shell's calls, as the UI and the test bridge (`AppHooks`) use them. */
export interface Shell {
  token: { set(value: string): Promise<void>; get(): Promise<string | null> };
  source: { set(src: unknown): Promise<void>; get(): Promise<unknown> };
  outbox: { enqueue(intent: unknown): Promise<Op> };
  state: {
    ready(): Promise<void>;
    device(): Promise<string | null>;
    outbox(): Promise<{ op: Op; delivered: boolean }[]>;
    diagnostics(): Promise<Diagnostics>;
    /** The live layer's Web Lock and connection (C20 H14). */
    transport(): Promise<{ lock: 'held' | 'waiting' | 'none'; connected: boolean }>;
    /** The held bundle and where it came from (C20 H14). */
    bundle(): Promise<{
      source: 'git' | 'mqtt';
      version: string;
      generation: number;
      watermark: Record<string, number>;
    } | null>;
    resolvedTrip(
      id: string,
    ): Promise<{ id: string; resolved: unknown; ticks: unknown; ratings: Record<string, unknown> }>;
    settings: { resolve(key: string): Promise<ResolvedSetting | null> };
    /** The Location Service's state (chunk 45 S7). */
    location: { current(): Promise<LocationSnapshot> };
    /** A View's evaluated sections as the app shows them (chunk 47, spec call 11). */
    viewSections(viewId: string): Promise<{ sections: ViewSection[]; hidden: number }>;
    /** The in-app reminder layer (chunk 48): its record and how many checks ran since load. */
    reminders: {
      current(): Promise<{ lastOpenMs: number | null; notified: string[]; checks: number }>;
    };
    /**
     * The sealed queue's device side (chunk 49): the opaque-id secret (base64url, null before the
     * first sync with the layer on) and the kv sync record.
     */
    sealedQueue: { current(): Promise<{ secret: string | null; sync: unknown }> };
    /** The device's theme (chunk 44 S9): what is applied, and the device selectors' writer. */
    theme: {
      current(): Promise<ThemeNow>;
      set(selectors: Partial<Record<Selector, string | null>>): Promise<void>;
    };
  };
  sync: { flush(): Promise<unknown> };
  /** The zone check run on open and on visibility: a changed zone replaces the sealed queue. */
  zoneCheck(): Promise<unknown>;
  layout: {
    instances(): Promise<LayoutInstance[]>;
    source(): Promise<ResolvedLayout['source']>;
    /** The pages the host draws outside the layout (chunk 26 A6). */
    builtinPages(): Promise<string[]>;
  };
  widgets: { list(): Promise<{ name: string; version: number | string }[]> };
}

let plugins: PluginHost | undefined;

/** The app's plugin host: core-plugins, then the app's built-in widgets (DESIGN §10.1). */
function appPlugins(): PluginHost {
  plugins ??= loadPlugins([
    { name: 'core-plugins', register: corePlugins },
    { name: 'app-widgets', register: appWidgets },
  ]);
  return plugins;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The resolved `calendar.home_tz` for a view's files (chunk 46 S1), as the drawn data resolves it
 * (`#/safe`: the defaults, so none): the resolver's `homeTz`.
 */
function homeTzFor(files: Record<string, unknown>, user: string): string | undefined {
  return homeTzOf(resolveFor(appPlugins(), files, user, parseRoute(location.hash).safe).stack);
}

function tripRows(collections: Record<string, Record<string, unknown>>): TripRow[] {
  const trips = collections['trips'] ?? {};
  return Object.keys(trips)
    .sort()
    .map((id) => {
      const t = trips[id];
      const field = (k: string): string => (isObj(t) && typeof t[k] === 'string' ? t[k] : '');
      return { id, name: field('name') || id, start: field('start'), end: field('end') };
    });
}

/**
 * The diagnostics fields from IndexedDB (plan v0.1 C15; DESIGN §21 phase 1): the stored persist
 * answer, the outbox, the current bundle's quarantine list and skipped count for this user, the
 * last flush, the token's expiry and a refused token, on the (bridge-patchable) clock.
 */
/**
 * The ticks without an occurrence on recurring Tasks, every trip of the current view resolved
 * (plan-v0.2 C18; SQ7-08). None when there is no view or it doesn't load.
 */
async function readStaleTicks(): Promise<StaleTick[]> {
  const v = await currentView();
  if (v.kind !== 'view' || !v.loaded.ok) return [];
  const loaded = v.loaded;
  const ticks = loaded.collections['ticks'] ?? {};
  const nowMs = Date.now();
  const homeTz = homeTzFor(v.files, v.user);
  return Object.keys(loaded.collections['trips'] ?? {})
    .sort()
    .flatMap((id) =>
      staleTicks(id, resolveOne(loaded, id, nowMs, homeTz).derived.tasks, ticks[id]),
    );
}

/** The live transport as diagnostics reads it: its dropped count, and a refusal at start. */
function liveDiagnostics(live: Live): DiagnosticsTransport {
  const refused = live.refusal();
  return refused === undefined
    ? { droppedMessages: live.dropped() }
    : { droppedMessages: live.dropped(), refused };
}

/** The diagnostics' push input: the Doorbell's status and kv `pushSub` (C22b-15). */
type PushDiagnostics = NonNullable<Parameters<typeof diagnosticsOf>[0]['push']>;

/**
 * The diagnostics; with a relay join code stored, the live transport's dropped count (B-6); with
 * a push block stored, the Doorbell (C22b-15).
 */
async function readDiagnostics(
  live: Live,
  push: () => Promise<PushDiagnostics | null>,
): Promise<Diagnostics> {
  const [persisted, records, stored, src, lastSync, tokenExpires, authFailed, stale, code, bell] =
    await Promise.all([
      getKv('persisted'),
      outboxRecords(),
      getStoredBundle(),
      getKv('source').then(toSource),
      getKv('lastSync'),
      getKv('tokenExpires'),
      getKv('authFailed'),
      readStaleTicks(),
      readJoinCode(),
      push(),
    ]);
  const overlay = src === null ? undefined : stored?.bundle.overlays[src.user];
  return diagnosticsOf({
    persisted: typeof persisted === 'boolean' ? persisted : null,
    outbox: records,
    quarantine: Object.keys(overlay?.quarantine.ops ?? {}),
    skippedMachineOps: overlay?.skippedMachineOps ?? 0,
    lastSync: typeof lastSync === 'string' ? lastSync : null,
    tokenExpires: typeof tokenExpires === 'string' ? tokenExpires : null,
    authFailed: authFailed === true,
    nowMs: Date.now(),
    staleTicks: stale,
    transport: code?.relay === undefined ? null : liveDiagnostics(live),
    push: bell,
  });
}

/** What the host draws from, read once per data change; a route change only redraws. */
interface Data {
  status: 'not-paired' | 'no-data' | 'view';
  user: string | undefined;
  /** The combined view's files (`{}` with none). */
  files: Record<string, unknown>;
  /** The loaded collections (`{}` with none). */
  collections: Record<string, Record<string, unknown>>;
  /** The successful load (absent with no data). */
  loaded?: LoadOk;
  /** GitHub refused the token (design:D109): the re-pair banner. */
  authFailed: boolean;
  /** The stored join code has a push block: Settings' pairing link names notifications. */
  pushPaired: boolean;
  /** Notifications are on on this device: Settings offers the push-only settings (C28 UX-01). */
  notificationsOn: boolean;
}

/** Each data read's name index, built once per folded bundle, not per draw (chunk 26 B1). */
const nameIndexes = new WeakMap<Data, NameIndex>();

function namesOf(data: Data, records: (c: string) => Record<string, unknown>): NameIndex {
  let idx = nameIndexes.get(data);
  if (idx === undefined) {
    idx = buildNameIndex(
      Object.fromEntries(Object.keys(data.collections).map((c) => [c, records(c)])),
    );
    nameIndexes.set(data, idx);
  }
  return idx;
}

async function readData(): Promise<Data> {
  const v = await currentView();
  const authFailed = (await getKv('authFailed')) === true;
  const pushPaired = (await readJoinCode())?.push !== undefined;
  const notificationsOn = (await getKv(NOTIFICATIONS_KEY)) === true;
  if (v.kind === 'not-paired') {
    return {
      status: 'not-paired',
      user: undefined,
      files: {},
      collections: {},
      authFailed,
      pushPaired,
      notificationsOn,
    };
  }
  if (v.kind === 'no-data' || !v.loaded.ok) {
    const user = v.kind === 'view' ? v.user : undefined;
    return {
      status: 'no-data',
      user,
      files: {},
      collections: {},
      authFailed,
      pushPaired,
      notificationsOn,
    };
  }
  return {
    status: 'view',
    user: v.user,
    files: v.files,
    collections: v.loaded.collections,
    loaded: v.loaded,
    authFailed,
    pushPaired,
    notificationsOn,
  };
}

/** Each data read's param-extended settings registry, built once per folded bundle. */
const registries = new WeakMap<Data, SettingsRegistry>();

/**
 * The settings registry for `data` (chunk 43 S1): the built-ins extended by the generated settings
 * of the Views and scorers loaded (built-in, catalog and user). The pages, their writes' checks and
 * the stack all read it.
 */
function registryOf(data: Data): SettingsRegistry {
  let reg = registries.get(data);
  if (reg === undefined) {
    const host = appPlugins();
    const records = (c: string): Record<string, unknown> => ({
      ...host.defaults(c),
      ...(data.collections[c] ?? {}),
    });
    reg = withParamSettings(host.settings, { view: records('views'), scorer: records('scorers') });
    registries.set(data, reg);
  }
  return reg;
}

/**
 * The settings stack and layout for `data` on the current route (`#/safe`: defaults only), with the
 * device level's theme selectors (chunk 44 S3).
 */
function resolvedNow(data: Data, device: DeviceInput): Resolved {
  const safe = parseRoute(location.hash).safe;
  return resolveFor(appPlugins(), data.files, data.user, safe, registryOf(data), device);
}

/** The layers a synced value sits in (S5 "Use my default"): all but built-in and the device's. */
const SYNCED_LAYERS: ReadonlySet<string> = new Set([
  'catalog',
  'user-profiles',
  'user',
  'trip-profiles',
  'trip',
]);

function download(fileName: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

async function exportNow(): Promise<void> {
  const device = await getKv('device');
  const src = toSource(await getKv('source'));
  const records = await outboxRecords();
  const out = exportOutbox({
    device: typeof device === 'string' ? device : '',
    actor: src?.user ?? '',
    records,
    nowMs: Date.now(),
  });
  download(out.fileName, out.text);
}

/** Starts the shell in `root` and returns its calls. */
export interface ShellOptions {
  /** The geolocation the location provider reads (a fake in test builds; else `navigator`'s). */
  location?: LocationParts;
}

export function startShell(root: HTMLElement, opts: ShellOptions = {}): Shell {
  /**
   * A pairing link's text (spec Part B.1), in memory only until the pairing screen takes it; the
   * screen hands it to `finish` alone. Never logged, stored or put in an attribute.
   */
  let linkText: string | null = null;
  let linkSeq = 0;
  /**
   * Takes a pairing link out of the URL at once (`replaceState` to the same path and search with
   * `#/pair`), before any render, fetch or IndexedDB access; framed, its text is discarded.
   */
  const intakeLink = (): void => {
    const split = splitPairLink(location.href);
    if (split === null) {
      // Left the pairing route before the screen took it: the text goes.
      if (location.hash !== PAIR_HASH) linkText = null;
      return;
    }
    history.replaceState(history.state, '', split.cleanUrl);
    if (isFramed()) return;
    // An empty or badly encoded link is handed over as '': the screen then says it is damaged
    // (review UX3) instead of the link vanishing silently.
    linkText = split.text ?? '';
    linkSeq += 1;
  };
  intakeLink();
  const takeLink = (): string | null => {
    const text = linkText;
    linkText = null;
    return text;
  };
  mountApp(root);
  /**
   * The browser's install offer (chunk 46 S2 step 5; BUILD §5.4), captured from the start: the
   * event fires before pairing. The not-paired guide and the first-run page offer it.
   */
  const installPrompt = browserInstallPrompt(window);
  installPrompt.onChange(() => {
    drawSoon();
  });
  const installNow = (): (() => void) | undefined =>
    installPrompt.available()
      ? () => {
          void installPrompt.prompt().catch(() => undefined);
        }
      : undefined;
  /** The device theme record (S3), read once at start; this tab's writes keep it current. */
  let deviceTheme: DeviceTheme = { selectors: {}, overrides: {} };
  const themeLoaded = getKv(THEME_KV).then(
    (raw) => {
      deviceTheme = asDeviceTheme(raw);
    },
    () => undefined,
  );
  const darkQuery =
    typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined;
  const deviceInput = (): DeviceInput => ({
    values: deviceLevel(deviceTheme),
    prefersDark: darkQuery?.matches === true,
  });
  const resolved = (d: Data): Resolved => resolvedNow(d, deviceInput());
  const safeNow = (): boolean => parseRoute(location.hash).safe;
  /** The theme for the drawn data; `#/safe` shows the defaults, so no device overrides (SC-1). */
  const themeOf = (d: Data, r: Resolved): ThemeState =>
    themeNow({
      registry: registryOf(d),
      stack: r.stack,
      profiles: r.profiles,
      overrides: safeNow() ? {} : deviceTheme.overrides,
      prefersDark: darkQuery?.matches === true,
    });
  let lastCache: string | undefined;
  /**
   * Applies the theme to the page and writes the boot script's cache when it changed (S3). Safe
   * mode writes no cache (SC-1): the device's own theme comes back on the next normal start.
   */
  const applyNow = (t: ThemeState): void => {
    applyTheme(document.documentElement, t);
    if (safeNow()) return;
    const cache = bootCache(t);
    if (cache === lastCache) return;
    try {
      localStorage.setItem(BOOT_CACHE_KEY, cache);
      lastCache = cache;
    } catch {
      // Storage blocked: the boot script then finds no cache, and the app applies at start.
    }
  };
  const onExport = (): void => {
    void exportNow();
  };
  let data: Data | undefined;
  /**
   * Stuff To Do's "Where you are" (chunk 47, spec call 7): a Location id chosen as the context
   * location, or undefined (the Location Service's fix). Held for this app session only: a stale
   * "I'm over there" never outlives a reload.
   */
  let whereOverride: string | undefined;
  /** A Location's `geo` as a point, when it has one. */
  const placeGeo = (d: Data, id: string): LatLon | undefined => {
    const geo = (d.collections['locations']?.[id] as Record<string, unknown> | undefined)?.['geo'];
    if (!isObj(geo)) return undefined;
    const { lat, lon } = geo;
    return typeof lat === 'number' && typeof lon === 'number' ? { lat, lon } : undefined;
  };
  /** The context location: the override's place while set, else the Location Service's last fix. */
  const hereNow = (d: Data): LatLon | undefined => {
    if (whereOverride !== undefined) return placeGeo(d, whereOverride);
    if (!locationService.enabledNow()) return undefined;
    const last = locationService.keptFixes().at(-1);
    return last === undefined ? undefined : { lat: last.lat, lon: last.lon };
  };
  /** A View evaluated outside a trip page (chunk 47): undefined with no loaded data. */
  const viewOf = (d: Data, viewName: string, showAll: boolean) => {
    if (d.loaded === undefined) return undefined;
    const host = appPlugins();
    const records = (c: string): Record<string, unknown> => ({
      ...host.defaults(c),
      ...(d.collections[c] ?? {}),
    });
    const views = records('views');
    const r = appView({
      loaded: d.loaded,
      views,
      scorers: records('scorers'),
      viewName,
      nowMs: Date.now(),
      deviceZone: deviceZone(),
      stack: resolved(d).stack,
      location: hereNow(d),
      showAll,
    });
    // Due reminders rise to the top of a things-to-do View (chunk 48; DESIGN §14.1 In-app).
    const view = views[viewName];
    if (!r.ok || !isObj(view) || view['source'] !== 'things-to-do') return r;
    return { ...r, sections: raiseReminders(r.sections, reminders.dueItems()) };
  };
  /**
   * Capture (chunk 47, spec call 8): one `set` of the trip's `optional_activities`, its merged list
   * (presets included) plus the Activity, through the outbox (core `captureOptional`; C26-COR-01).
   * Captures run one at a time, each on a fresh read (C26-COR-03).
   */
  const capture = serialCapture({
    read: readData,
    plan: (d: Data, trip: string, activity: string) => {
      if (d.loaded === undefined) return undefined;
      const p = captureOptional(d.loaded, trip, activity);
      if (!p.ok) return undefined;
      return {
        target: { collection: 'trips', key: { id: trip } },
        field: 'optional_activities',
        op: 'set',
        value: p.value,
        ...('base' in p ? { base: p.base } : {}),
      };
    },
    enqueue: (intent) => enqueueOne(intent),
  });
  /** Whether an Activity can be captured into a trip on the drawn data (the widget's offer). */
  const captureStatus = (d: Data, trip: string, activity: string): CaptureStatus => {
    if (d.loaded === undefined) return 'refused';
    const p = captureOptional(d.loaded, trip, activity);
    return p.ok ? 'open' : p.reason === 'listed' ? 'listed' : 'refused';
  };
  let diagnostics: Diagnostics | undefined;
  let mounted = false;
  /** The pairing form's prefill from `config.json` (C16-R10), once it has arrived. */
  let prefill: PairingHooks['prefill'];
  /** The first-run guide's data repo, split from the prefill's (null until it names one). */
  let guideRepo: { owner: string; repo: string } | null = null;
  /** An activity's shown name in the drawn data. */
  const activityName = (activity: string): string => {
    const rec =
      data?.collections['activities']?.[activity] ?? appPlugins().defaults('activities')[activity];
    return displayName(rec) ?? activity;
  };
  /** The open check-in prompt (S5), if any. */
  let checkin: CheckinPrompt | undefined;
  let drawQueued = false;
  /** A redraw after the current task (the Location Service reports from inside a draw too). */
  const drawSoon = (): void => {
    if (drawQueued) return;
    drawQueued = true;
    queueMicrotask(() => {
      drawQueued = false;
      draw();
    });
  };
  /**
   * The Location Service (S4): its context is the drawn data (the cached view, so visits and
   * "Don't ask" include ops still in the outbox).
   */
  const locationService = new LocationService({
    provider: browserLocation(opts.location),
    kv: { get: getKv, set: setKv },
    visibility: document,
    context: () => {
      if (data === undefined) return undefined;
      return locationContext(data, resolved(data).stack, Date.now(), deviceZone());
    },
    onPrompt: (candidate, fix) => {
      openCheckinSheet(candidate, fix);
    },
    onChange: drawSoon,
    onFix: () => {
      void reminders.check().catch(() => undefined);
    },
  });
  /**
   * The in-app reminder layer (chunk 48; DESIGN §14.1): checks on open, on each fix, on a clock
   * change and every 30 s; notifies through the service worker's registration, tagged with the
   * occurrence id.
   */
  const reminders = new ReminderLayer({
    kv: { get: getKv, set: setKv },
    input: () => {
      const d = data;
      if (d?.loaded === undefined) return undefined;
      const { stack } = resolved(d);
      const last = locationService.enabledNow() ? locationService.keptFixes().at(-1) : undefined;
      return {
        load: d.loaded,
        deviceZone: deviceZone(),
        homeTz: homeTzOf(stack),
        location: last === undefined ? null : { lat: last.lat, lon: last.lon },
        settings: Object.fromEntries(
          REMINDER_SETTING_KEYS.map((k) => [k, resolveSetting(stack, k)?.value]),
        ),
        builtinTasks: meta.tasks,
      };
    },
    notify: async ({ tag, title, body }) => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
        return false;
      }
      const reg = await (navigator as Partial<Navigator>).serviceWorker?.getRegistration();
      if (reg === undefined) return false;
      await reg.showNotification(title, { body, tag });
      return true;
    },
    onChange: drawSoon,
  });
  reminders.start();
  /**
   * The sealed queue and the digest schedule (chunk 49, C28 calls 7, 8, 11): the page writes a
   * snapshot of the resolved reminder settings (the service worker can't resolve them), then
   * runs one sync (`device-view.ts`). Runs one at a time; a call while one runs queues one more.
   * On open, on visibility, after each data or settings change, and from the bridge's zone check.
   */
  let sealedRun: Promise<{ ok: boolean }> = Promise.resolve({ ok: true });
  function sealedSync(): Promise<{ ok: boolean }> {
    // A run that rejected (say setKv) doesn't stop the later ones (review C3).
    sealedRun = sealedRun
      .catch(() => ({ ok: false }))
      .then(async () => {
        const d = data;
        if (d?.loaded === undefined || !d.pushPaired) return { ok: true };
        const { stack } = resolved(d);
        const homeTz = homeTzOf(stack);
        const snapshot: ReminderSnapshot = {
          settings: Object.fromEntries(
            SEALED_SETTING_KEYS.map((k) => [k, resolveSetting(stack, k)?.value]),
          ),
          ...(homeTz === undefined ? {} : { homeTz }),
        };
        await setKv(REMINDER_SNAPSHOT_KEY, snapshot);
        void registerPeriodic(snapshot);
        return runSealedSync({
          fetch: (url, init) => fetch(url, init),
          pushManager: pagePushManager,
          nowMs: () => Date.now(),
        });
      });
    return sealedRun.catch(() => ({ ok: false }));
  }
  /** Best effort (call 8): a periodic refresh while the digest or sealed layer is on. */
  async function registerPeriodic(snapshot: ReminderSnapshot): Promise<void> {
    try {
      const on =
        snapshot.settings['reminders.layers.digest'] === true ||
        snapshot.settings['reminders.layers.sealed'] === true;
      const reg = await (navigator as Partial<Navigator>).serviceWorker?.getRegistration();
      const periodic = (
        reg as
          | {
              periodicSync?: {
                register(tag: string, opts: { minInterval: number }): Promise<void>;
                unregister(tag: string): Promise<void>;
              };
            }
          | undefined
      )?.periodicSync;
      if (periodic === undefined) return;
      if (on) await periodic.register(SEALED_SYNC_PERIODIC_TAG, { minInterval: PERIODIC_MS });
      else await periodic.unregister(SEALED_SYNC_PERIODIC_TAG);
    } catch {
      // Unsupported or refused: the sync on open and on push still runs.
    }
  }
  /** Whether the calendar export leaves reminder alarms to the sealed queue (call 12). */
  const sealedCovers = async (stack: Resolved['stack']): Promise<boolean> => {
    if (resolveSetting(stack, 'reminders.layers.sealed')?.value !== true) return false;
    if ((await loadedConfig).config.push === undefined) return false;
    if ((await readJoinCode())?.push === undefined) return false;
    return (await getKv(NOTIFICATIONS_KEY)) === true;
  };
  /**
   * "Add to calendar" (chunk 48; DESIGN §14.2 In-app, §5.2 "When trip dates change"): the `.ics`
   * from `toICS()` as of now, the resolved `calendar.*` settings and the trip's export record
   * (kept in kv: its dates and SEQUENCE when last exported), shared or downloaded.
   */
  let exportState: ExportState = {};
  // An export waits for the stored record: one taken before it is read would restart SEQUENCE.
  const exportsRead = getKv(EXPORT_STATE_KEY)
    .then((v) => {
      exportState = readExportState(v);
      drawSoon();
    })
    .catch(() => undefined);
  const tripDates = (d: Data, trip: string): TripDates | undefined => {
    const r = d.loaded?.collections['trips']?.[trip];
    if (!isObj(r)) return undefined;
    const { start, end } = r;
    return typeof start === 'string' && typeof end === 'string' ? { start, end } : undefined;
  };
  const exportIcs = async (
    trip: string,
    item: { kind: 'task' | EventKind; id: string } | undefined,
    mode: ExportMode,
  ) => {
    await exportsRead;
    const d = data;
    const dates = d === undefined ? undefined : tripDates(d, trip);
    if (d?.loaded === undefined || dates === undefined) return;
    const { stack } = resolved(d);
    const plan = planExport(exportState, trip, dates, item === undefined ? mode : 'item');
    const sealedQueue = await sealedCovers(stack);
    const text = toICS(d.loaded, {
      trip,
      ...(item === undefined ? {} : { items: [item] }),
      nowMs: Date.now(),
      deviceZone: deviceZone(),
      homeTz: homeTzOf(stack),
      settings: Object.fromEntries(
        CALENDAR_SETTING_KEYS.map((k) => [k, resolveSetting(stack, k)?.value]),
      ),
      sequence: plan.sequence,
      builtinTasks: meta.tasks,
      ...(sealedQueue ? { sealedQueue: true } : {}),
    });
    const nav = navigator as Partial<Navigator>;
    const name = icsFileName(trip, item?.id);
    const handed = await handOver(
      { name, text },
      {
        share: typeof nav.share === 'function' ? nav.share.bind(navigator) : undefined,
        canShare: typeof nav.canShare === 'function' ? nav.canShare.bind(navigator) : undefined,
        download,
      },
    );
    // UX-08: a download says where the file went; a share sheet was its own answer.
    if (handed === 'downloaded') {
      notice = downloadedNotice(name);
      drawSoon();
    }
    if (handed === false || plan.next === exportState) return;
    exportState = plan.next;
    await setKv(EXPORT_STATE_KEY, exportState);
    drawSoon();
  };
  /**
   * The trip an event exports with (UX-01): a Scheduled Activity's, the first trip (by id) whose
   * events hold it; an Activity's with its own `at`, the first trip listing it in its merged
   * `optional_activities`. Read once per data, with the trips whose whole export holds an item.
   */
  const calendarIndex = new WeakMap<
    Data,
    { found: Map<string, string | undefined>; exportable: Set<string> }
  >();
  const calendarOf = (
    d: Data,
  ): { found: Map<string, string | undefined>; exportable: Set<string> } | undefined => {
    if (d.loaded === undefined) return undefined;
    let index = calendarIndex.get(d);
    if (index === undefined) {
      const found = new Map<string, string | undefined>();
      const exportable = new Set<string>();
      index = { found, exportable };
      calendarIndex.set(d, index);
      const load = d.loaded;
      const homeTz = homeTzOf(resolved(d).stack);
      const all = resolveTrips({
        load,
        nowMs: Date.now(),
        deviceZone: deviceZone(),
        ...(homeTz === undefined ? {} : { homeTz }),
        builtinTasks: meta.tasks,
      });
      const activities = load.collections['activities'] ?? {};
      for (const [trip, r] of Object.entries(all)) {
        if (hasCalendarItems(r, activities)) exportable.add(trip);
        for (const e of r.derived.events) {
          if (!found.has(`scheduled\u0000${e}`)) found.set(`scheduled\u0000${e}`, trip);
        }
        const optional = r.trip['optional_activities'];
        for (const o of Array.isArray(optional) ? (optional as unknown[]) : []) {
          const a = isObj(o) ? o['activity'] : o;
          if (typeof a !== 'string') continue;
          const rec = activities[a];
          if (!isObj(rec) || typeof rec['at'] !== 'string') continue;
          if (!found.has(`activity\u0000${a}`)) found.set(`activity\u0000${a}`, trip);
        }
      }
    }
    return index;
  };
  const eventTrip = (kind: EventKind, id: string): string | undefined => {
    const d = data;
    if (d === undefined) return undefined;
    return calendarOf(d)?.found.get(`${kind}\u0000${id}`);
  };
  const calendarActions: CalendarActions = {
    datesChanged: (trip) => {
      const dates = data === undefined ? undefined : tripDates(data, trip);
      return dates !== undefined && datesChanged(exportState, trip, dates);
    },
    hasItems: (trip) => {
      const d = data;
      return d !== undefined && calendarOf(d)?.exportable.has(trip) === true;
    },
    exportTrip: (trip, reexport = false) => {
      void exportIcs(trip, undefined, reexport ? 'reexport' : 'trip').catch(() => undefined);
    },
    exportTask: (trip, task) => {
      void exportIcs(trip, { kind: 'task', id: task }, 'item').catch(() => undefined);
    },
    eventTrip,
    exportEvent: (kind, id) => {
      const trip = eventTrip(kind, id);
      if (trip === undefined) return;
      void exportIcs(trip, { kind, id }, 'item').catch(() => undefined);
    },
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    void reminders.check().catch(() => undefined);
    void sealedSync();
  });
  /**
   * The hook the service calls when a prompt is due (S5): holds the prompt and draws the sheet.
   * Closing it must call `locationService.closeSheet()` (or `snooze`, which closes).
   */
  function openCheckinSheet(candidate: CheckinCandidate, fix: Fix): void {
    checkin = { candidate, fix, name: activityName(candidate.activity) };
    drawSoon();
  }
  const checkinNotNow = (): void => {
    const open = checkin;
    checkin = undefined;
    if (open !== undefined) void locationService.snooze(open.candidate);
    drawSoon();
  };
  /** The check-in confirmation (role status above main), cleared on the next route change. */
  let notice: string | undefined;
  /** The last visit id made here, so ids made in one ms still increase. */
  let lastVisitId: string | null = null;
  /**
   * Queues one visit through the multi-intent check-then-enqueue path (COR-1): the visit lands
   * whole or not at all. `[]` once queued, else the problems.
   */
  const queueVisit = async (
    activity: string,
    fields: { at: string; source: string; trip?: string; fix?: Fix } & Omit<ManualVisit, 'at'>,
    /** The confirmation once queued (UX-12: each path sets its own, once). */
    confirm: string,
  ): Promise<string[]> => {
    const user = data?.user;
    if (user === undefined) return ['Not paired'];
    lastVisitId = nextUlid(lastVisitId, Date.now());
    const { fix, ...rest } = fields;
    const problems = await enqueueChecked(
      visitIntents({
        id: lastVisitId,
        activity,
        user,
        ...rest,
        ...(fix === undefined ? {} : { fix: { lat: fix.lat, lon: fix.lon, acc_m: fix.acc_m } }),
      }),
    );
    if (problems.length === 0) {
      notice = confirm;
      drawSoon();
    }
    return problems;
  };
  const checkinCheckIn = async (enjoyment: number | undefined): Promise<string[]> => {
    const open = checkin;
    if (open === undefined) return [];
    const { candidate, fix } = open;
    const problems = await queueVisit(
      candidate.activity,
      {
        at: localInstant(Date.now()),
        source: 'geo-prompt',
        ...(candidate.trip === undefined ? {} : { trip: candidate.trip }),
        fix,
        ...(enjoyment === undefined ? {} : { enjoyment }),
      },
      `Checked in at ${activityName(candidate.activity)}`,
    );
    if (problems.length === 0) closeCheckin();
    return problems;
  };
  const checkinDontAsk = async (): Promise<string[]> => {
    const open = checkin;
    const user = data?.user;
    if (open === undefined) return [];
    if (user === undefined) return ['Not paired'];
    const problems = await enqueueChecked([dontAskIntent(user, open.candidate.activity, true)]);
    if (problems.length === 0) {
      // UX-07: the close is confirmed, with where to undo it.
      notice = `Won't ask about ${open.name} again. Change this in Settings › Location & check-ins.`;
      closeCheckin();
    }
    return problems;
  };
  /** Closes the sheet without a snooze (after Check in or Don't ask). */
  function closeCheckin(): void {
    checkin = undefined;
    locationService.closeSheet();
    drawSoon();
  }
  const checkinActions: CheckinActions = {
    checkIn: (activity) =>
      queueVisit(
        activity,
        { at: localInstant(Date.now()), source: 'manual' },
        `Checked in at ${activityName(activity)}`,
      ),
    addVisit: (activity, visit) =>
      queueVisit(
        activity,
        { ...visit, source: 'manual' },
        `Added a visit to ${activityName(activity)}`,
      ),
  };
  const askAgain = async (activity: string): Promise<string[]> => {
    const user = data?.user;
    if (user === undefined) return ['Not paired'];
    try {
      await enqueueOne(dontAskIntent(user, activity, false));
      return [];
    } catch (err) {
      return [err instanceof Error ? err.message : String(err)];
    }
  };
  /** Draws the cached data on the current route, synchronously (a hash change only redraws). */
  const draw = (): void => {
    if (data === undefined) return;
    const route = parseRoute(location.hash);
    const host = appPlugins();
    const now = resolved(data);
    const { layout, userSettings, stack } = now;
    const current = data;
    const theme = themeOf(current, now);
    applyNow(theme);
    const records = (c: string): Record<string, unknown> => ({
      ...host.defaults(c),
      ...(current.collections[c] ?? {}),
    });
    const names = namesOf(current, records);
    locationService.setSettings({
      enabled: resolveSetting(stack, 'location.enabled')?.value === true,
      highAccuracy: resolveSetting(stack, 'location.high_accuracy')?.value !== false,
    });
    if (!mounted) {
      root.textContent = '';
      mounted = true;
    }
    // The pairing screen stands alone: no menu, no layout (and nothing at all when framed).
    if (location.hash === PAIR_HASH) {
      render(
        pairingVNode({
          ...pairingHooks,
          ...(prefill === undefined ? {} : { prefill }),
          paired: current.status !== 'not-paired',
          link: { seq: linkSeq, take: takeLink },
        }),
        root,
      );
      return;
    }
    // The first-run page (chunk 46 S2) stands alone too: a setup step after pairing on screen.
    if (route.kind === 'page' && route.page === FIRST_RUN_PAGE && current.status !== 'not-paired') {
      const install = installNow();
      const homeTz = resolveSetting(stack, HOME_TZ_KEY)?.value;
      render(
        firstRunVNode({
          location: {
            permission: locationService.permissionNow(),
            enabled: resolveSetting(stack, 'location.enabled')?.value === true,
            request: () => {
              void locationService.request();
            },
          },
          ...(pairingHooks.notifications === undefined
            ? {}
            : { notifications: pairingHooks.notifications }),
          steppers: resolveSetting(stack, 'ui.rating_steppers')?.value === true,
          homeTz: {
            prefill: homeTzPrefill(homeTz, deviceZone()),
            // Any level, not only the user's: an untouched Done must not pin a catalog or trip
            // value at user level (C25b COR-4).
            resolved: typeof homeTz === 'string' && homeTz !== '',
          },
          ...(install === undefined ? {} : { install }),
          apply: (intents) => applySettings(intents),
          setKv: (key, value) => setKv(key, value),
          go: (hash) => {
            location.hash = hash;
          },
        }),
        root,
      );
      return;
    }
    const guideInstall = current.status === 'not-paired' ? installNow() : undefined;
    render(
      shellVNode({
        status: current.status,
        ...(guideRepo === null ? {} : { repo: guideRepo }),
        ...(guideInstall === undefined ? {} : { install: guideInstall }),
        route,
        layout,
        widgets: host.widgets(),
        ctx: {
          trips: tripRows(current.collections),
          activeTrips:
            current.loaded === undefined
              ? []
              : activeTripIds(current.loaded, {
                  nowMs: Date.now(),
                  deviceZone: deviceZone(),
                  homeTz: homeTzOf(stack),
                }),
          view: (viewName, showAll = false) => viewOf(current, viewName, showAll),
          where: {
            places: Object.keys(current.collections['locations'] ?? {})
              .filter((id) => placeGeo(current, id) !== undefined)
              .map((id) => ({ id, name: names.record('locations', id) ?? id }))
              .sort((a, b) => a.name.localeCompare(b.name)),
            override: whereOverride,
            set: (id) => {
              whereOverride = id;
              drawSoon();
            },
          },
          capture,
          captureStatus: (trip, activity) => captureStatus(current, trip, activity),
          collections: Object.keys(current.collections).sort(),
          records,
          names,
          userSettings,
          saveSettings: (text) => saveSettings(text),
          settingsPages: {
            registry: registryOf(current),
            resolve: (key) => resolveSetting(stack, key),
            apply: (intents) => applySettings(intents),
            exportFile: () => {
              void exportSettingsNow();
            },
            importText: (text) => importSettings(text),
            theme: themePage(current, now, theme),
            location: {
              permission: locationService.permissionNow(),
              request: () => {
                void locationService.request();
              },
              checkAgain: () => {
                void locationService.checkAgain();
              },
              muted:
                current.user === undefined
                  ? []
                  : mutedPlaces(current.files, current.user).map((activity) => ({
                      activity,
                      name: activityName(activity),
                    })),
              askAgain,
            },
          },
          pushPaired: current.pushPaired,
          notificationsOn: current.notificationsOn,
          trip: (id) => {
            const { loaded, user } = current;
            if (loaded === undefined || user === undefined) return undefined;
            return tripPage({
              loaded,
              files: current.files,
              user,
              views: records('views'),
              id,
              nowMs: Date.now(),
              deviceZone: deviceZone(),
              stack,
            });
          },
          setting: (key) => resolveSetting(stack, key)?.value,
          enqueue: async (intent) => {
            await enqueueOne(intent);
          },
          checkins: checkinActions,
          calendar: calendarActions,
        },
        onExport,
        authFailed: current.authFailed,
        ...(diagnostics === undefined
          ? {}
          : {
              diagnostics: diagnosticsRows(diagnostics, Date.now()),
              locationBlock: locationBlock(
                locationDiagnostics(locationService, activityName, deviceZone()),
              ),
            }),
        ...(notice === undefined ? {} : { notice }),
        reminders: {
          items: reminders
            .bannerItems()
            .map((i) => ({ id: i.id, text: i.title, trip: i.tripName, missed: i.missed })),
          dismiss: (id) => {
            void reminders.dismiss(id);
          },
        },
        overlay:
          checkin === undefined
            ? null
            : h(CheckinSheet, {
                key: `checkin:${checkin.candidate.activity}:${String(checkin.fix.atMs)}`,
                prompt: checkin,
                onCheckIn: checkinCheckIn,
                onNotNow: checkinNotNow,
                onDontAsk: checkinDontAsk,
              }),
      }),
      root,
    );
  };
  /** On the diagnostics page, reads its fields again and redraws (each visit shows them fresh). */
  let reads = 0;
  const readDiagnosticsPage = async (): Promise<void> => {
    const route = parseRoute(location.hash);
    if (route.kind !== 'page' || route.page !== DIAGNOSTICS_PAGE) return;
    const mine = ++reads;
    const next = await readDiagnostics(live, pushDiagnostics);
    if (mine !== reads) return;
    diagnostics = next;
    draw();
  };
  let reading = 0;
  const paint = async (): Promise<void> => {
    const mine = ++reading;
    const next = await readData();
    await themeLoaded;
    // A later read supersedes this one.
    if (mine !== reading) return;
    data = next;
    draw();
    // A check on open and after each data change (a tick drops a due one).
    void reminders.check().catch(() => undefined);
    // The sealed queue and digest follow the data and settings (C28 call 7).
    void sealedSync();
    await readDiagnosticsPage();
  };
  // Mode auto follows the system live (S3).
  darkQuery?.addEventListener('change', () => {
    draw();
  });
  window.addEventListener('hashchange', () => {
    // UX-02: a confirmation belongs to the route it was made on.
    notice = undefined;
    intakeLink();
    draw();
    void readDiagnosticsPage();
  });
  // The service worker's flush (Background Sync) says when it settles: what it changed (the
  // outbox, a refused token) is read and drawn again.
  (navigator as Partial<Navigator>).serviceWorker?.addEventListener(
    'message',
    (event: MessageEvent<unknown>) => {
      const msg = event.data as { type?: unknown } | null;
      // C22b-12: a data-updated push swapped a new bundle in.
      if (msg?.type === FLUSHED_MESSAGE || msg?.type === BUNDLE_UPDATED_MESSAGE) {
        void paint().catch(() => undefined);
      }
    },
  );

  // Where Background Sync is unavailable (no SyncManager, no active worker within the timeout, or
  // `register` refused): flush now when online, else on the next `online`; a failed flush waits
  // for the next `online` too (C11-06).
  let flushOnOnline = false;
  const flushNowOrOnline = (): void => {
    if (!navigator.onLine) {
      flushOnOnline = true;
      return;
    }
    void flush()
      .catch(() => {
        flushOnOnline = true;
      })
      .finally(() => void paint().catch(() => undefined));
  };
  window.addEventListener('online', () => {
    if (!flushOnOnline) return;
    flushOnOnline = false;
    flushNowOrOnline();
  });
  /** One-off Background Sync for the outbox, or the fallback above. */
  const requestFlush = async (): Promise<void> => {
    if ((await background.requestSync(SYNC_TAG)) === 'unsupported') flushNowOrOnline();
  };
  /**
   * Asks for a flush when any op is undelivered: at start and after pairing changes, so ops a
   * dropped sync registration left behind (capped retries, a 401 until re-pairing) still go.
   */
  const flushPending = async (): Promise<void> => {
    if ((await outboxRecords()).some((r) => !r.delivered)) await requestFlush();
  };

  /**
   * What the pairing screen stores (residue R4-07): the token (and its expiry, for C15's
   * diagnostics) and the source the shell reads; then the first bundle is swapped in, painted, and
   * the start route shown.
   */
  /** One fetch of `config.json` (C16-R10; C20 B-5): the runtime config and the allowlist. */
  const loadedConfig = loadConfig();

  /** A message on the relay's `bundle` topic: validated, then the held-bundle decision (H14). */
  const offerRelayBundle = async (msg: unknown): Promise<void> => {
    const checked = await checkBundle(msg);
    if (!checked.ok) return;
    const src = toSource(await getKv('source'));
    const device = await ensureDevice();
    const swapped = await swapBundle(checked.bundle, null, src?.user ?? '', device, null, {
      source: 'mqtt',
    });
    if (swapped) await paint();
  };
  /** The live layer (C20 part B): mqtt.js loads only once a relay join code is stored (H15). */
  const live = new Live({
    locks: (navigator as Partial<Navigator>).locks,
    visibility: document,
    joinCode: readJoinCode,
    topicRoot: async () => (await loadedConfig).topicRoot,
    device: ensureDevice,
    makeTransport: async (device) => {
      // mqtt.js's browser ESM build has a default export only: `connect` is on it.
      const { connect } = (await import('mqtt')).default;
      return new MqttTransport({ connect, device });
    },
    // The stored code's hosts are checked again at start, as pairing checks them (C20-SEC-3).
    allowlist: async () => (await loadedConfig).allowlist,
    onBundle: offerRelayBundle,
    unacked: unackedOps,
    acked: recordAcked,
  });
  /** The Doorbell (C22b-10), built per call: the worker registration and config may arrive late. */
  const doorbell = async (): Promise<Doorbell> =>
    webPushDoorbell({
      pushManager: await pagePushManager(),
      permission: pagePermission(),
      config: (await loadedConfig).config,
      joinPush: async () => (await readJoinCode())?.push ?? null,
      fetch: (url, init) => fetch(url, init),
      kv: { get: getKv, set: setKv },
      // Each (re-)POST carries the digest schedule from the last settings snapshot (C28 call 11).
      schedule: snapshotSchedule(() => Date.now()),
      // Turned off: the sender's sealed queue and digest emptied first (review PS3).
      beforeDisable: () =>
        runSealedClear({
          fetch: (url, init) => fetch(url, init),
          pushManager: pagePushManager,
          nowMs: () => Date.now(),
        }),
    });
  /**
   * The Doorbell's calls in order, the latest one's status kept so an error's reason outlives the
   * call (C22b-16), and a slow resync can't overwrite a later "Turn on" (C22b round 1, COR-01).
   */
  const bell = doorbellCalls(doorbell);
  /** The Doorbell's status, or null when the stored join code has no push block. */
  const pushStatusNow = async (): Promise<DoorbellStatus | null> => {
    if ((await readJoinCode())?.push === undefined) return null;
    return bell.status();
  };
  async function pushDiagnostics(): Promise<PushDiagnostics | null> {
    const status = await pushStatusNow();
    if (status === null) return null;
    const sub = await getKv(PUSH_SUB_KEY);
    return { status, sub: typeof sub === 'string' ? sub : null };
  }
  const pairingHooks: PairingHooks = {
    joinCode: {
      allowlist: async () => (await loadedConfig).allowlist,
      async stored() {
        await ready;
        return (await readJoinCode()) !== null;
      },
      async store(code) {
        await ready;
        await storeJoinCode(code);
        // Re-pairing replaces the code: the transport starts again from it (H15).
        void live.restart().catch(() => undefined);
        // A new code may carry a new push sender token: re-POST under it (C22b-11), before the
        // pairing screen reads the Notifications status again (C22b round 1, UX-04).
        bell.forget();
        void bell.resync();
        // (Without a push block there is nothing to wait for: the status is 'unavailable'.) The
        // wait is time-limited: a stalled push server must not hold back "joined" (round 2).
        if (code.push !== undefined) await bell.settled();
        // Data again: whether the code has a push block names Settings' link (UX-05).
        void paint().catch(() => undefined);
      },
    },
    notifications: {
      async status() {
        await ready;
        return pushStatusNow();
      },
      async enable() {
        // The permission prompt first, while the tap still counts as a user gesture (C22b round 1).
        await askInGesture(pagePermission());
        await ready;
        const status = await bell.enable();
        // Settings offers the push-only settings with notifications on (C28 UX-01): read again.
        void paint().catch(() => undefined);
        return status;
      },
      async disable() {
        await ready;
        const status = await bell.disable();
        void paint().catch(() => undefined);
        return status;
      },
    },
    async finish({ src, token, expires }) {
      await ready;
      await setKv('token', token);
      await setKv('tokenExpires', expires);
      await setKv('source', src);
      await setKv('authFailed', false);
      const device = await ensureDevice();
      await refreshBundle(device, true);
      await paint();
      // The first pairing on this device goes on to the first-run page (chunk 46 S2).
      location.hash = afterPairingHash(await getKv(FIRST_RUN_KV));
      void flushPending().catch(() => undefined);
    },
  };

  // The deployment's config.json (C16-R10), fetched by the page at start and never awaited by
  // the render path (DESIGN §10): the pairing form and the not-paired guide use it, and redraw
  // when it arrives.
  void loadedConfig.then(({ config }) => {
    prefill = prefillOf(config);
    guideRepo = prefill === undefined ? null : parseRepo(prefill.repo);
    if (prefill !== undefined && (location.hash === PAIR_HASH || data?.status === 'not-paired')) {
      draw();
    }
  });

  const started = (async () => {
    const device = await ensureDevice();
    // Again on every start (DESIGN §10): a tab gets false, the installed app true.
    void storage
      .persist()
      .then((persisted) => setKv('persisted', persisted))
      .catch(() => undefined);
    try {
      // A stored bundle that won't paint must not stop the refresh that can replace it.
      const painted = await paint().then(
        () => true,
        () => false,
      );
      // After the first render (H15): the live layer, when a relay join code is stored.
      void live.start().catch(() => undefined);
      // Beside it (C22b-11): re-POST the push subscription, healing a token a re-pair rotated.
      void bell.resync();
      await refreshBundle(device, !painted);
      await paint();
    } finally {
      void flushPending().catch(() => undefined);
    }
  })();
  const ready = started.catch(() => undefined);

  /** The UI's and the bridge's enqueue: stamp, store, ask for a flush, repaint. */
  async function enqueueOne(intent: unknown): Promise<Op> {
    await ready;
    const op = await enqueue(intent);
    // One-off Background Sync; where it is absent, a flush now or on the next `online`.
    await requestFlush();
    void live.pump();
    await paint();
    return op;
  }

  /**
   * The raw-JSON settings save (S4, S5; residue R4-28): one op per changed key through the outbox,
   * or every problem and nothing enqueued.
   */
  async function saveSettings(text: string): Promise<string[]> {
    await ready;
    const now = await readData();
    const plan = planRawEdit({
      text,
      current: resolved(now).userSettings,
      registry: registryOf(now),
    });
    if (!plan.ok) return plan.problems;
    const refused = foldRefusals(plan.intents, fieldRegistry(), registryOf(now));
    if (refused.length > 0) return refused;
    await enqueueAll(plan.intents);
    return [];
  }

  /**
   * The multi-intent check-then-enqueue path (COR-1): any intent the fold would refuse refuses
   * them all and nothing is enqueued; else all are enqueued. `[]` once queued, else the problems.
   */
  async function enqueueChecked(intents: readonly ImportOpIntent[]): Promise<string[]> {
    await ready;
    // The check-in ops' keys are all strings (a visit's ULID; a user and an activity).
    const ops = intents.map((i) => ({
      ...i,
      target: {
        collection: i.target.collection,
        key: Object.fromEntries(Object.entries(i.target.key).map(([k, v]) => [k, String(v)])),
      },
    }));
    const refused = foldRefusals(ops, fieldRegistry(), registryOf(await readData()));
    if (refused.length > 0) return refused;
    await enqueueAll(ops);
    return [];
  }

  /** Enqueues intents in order, then one flush request and one repaint. */
  async function enqueueAll(intents: readonly unknown[]): Promise<void> {
    for (const intent of intents) await enqueue(intent);
    if (intents.length > 0) {
      await requestFlush();
      void live.pump();
      await paint();
    }
  }

  /**
   * The latest settings change's write and repaint (C28): the bridge's `sealedQueue.current()`
   * waits for it, so a read after a toggle sees the sync that toggle started.
   */
  let settingsApplied: Promise<unknown> = Promise.resolve();
  /**
   * A generated settings page's change (chunk 43 S4, S5): each `set` checked at the user level
   * against the param-extended registry; any problem refuses them all, and nothing is enqueued.
   */
  function applySettings(intents: readonly SettingIntent[]): Promise<string[]> {
    const run = applySettingsNow(intents);
    settingsApplied = run.catch(() => undefined);
    return run;
  }
  async function applySettingsNow(intents: readonly SettingIntent[]): Promise<string[]> {
    await ready;
    const changes: Record<string, unknown> = {};
    for (const i of intents) if (i.op === 'set') changes[i.field] = i.value;
    const registry = registryOf(await readData());
    const problems = validateSettingsChange(registry, 'user', changes);
    if (problems.length > 0) return problems.map((p) => problemText(registry, p));
    // COR-1: what the fold would refuse is refused here, before anything is enqueued.
    const refused = foldRefusals(intents, fieldRegistry(), registry);
    if (refused.length > 0) return refused;
    await enqueueAll(intents);
    return [];
  }

  /** Downloads the user level's settings and layouts (chunk 43 S6). */
  async function exportSettingsNow(): Promise<void> {
    await ready;
    const device = await getKv('device');
    const now = resolved(await readData());
    const out = exportSettings({
      device: typeof device === 'string' ? device : '',
      settings: now.userSettings,
      layouts: now.userLayouts,
      nowMs: Date.now(),
    });
    download(out.fileName, out.text);
  }

  /** Imports a settings export (chunk 43 S6): merged through the intent path, or refused whole. */
  async function importSettings(text: string): Promise<ImportPlan> {
    await ready;
    const now = await readData();
    const plan = planImport({
      text,
      registry: registryOf(now),
      current: resolved(now).userSettings,
    });
    if (plan.error !== undefined) return plan;
    // COR-1: an intent the fold would refuse refuses the import whole; nothing is enqueued.
    const refused = foldRefusals(plan.intents, fieldRegistry(), registryOf(now));
    if (refused.length > 0) {
      return {
        intents: [],
        applied: 0,
        layoutChanges: 0,
        refused: [],
        error: `Nothing was imported: ${refused.join('; ')}.`,
      };
    }
    await enqueueAll(plan.intents);
    return plan;
  }

  /**
   * Changes the device theme record and redraws (which applies it and writes the cache): a
   * read-modify-write (review SC-2), so another tab's selectors and overrides survive. The record
   * is read again here; when that read fails, nothing is written and the call rejects (as a failed
   * `setKv` does), so a failed read never overwrites the stored record. Writes run one at a time
   * in call order (SC-R2-1), so two overlapping writes in this tab both land; a failed write
   * rejects its own call and the next one still runs.
   */
  let themeWrites: Promise<unknown> = Promise.resolve();
  function writeTheme(change: (fresh: DeviceTheme) => DeviceTheme): Promise<void> {
    const run = themeWrites.then(async () => {
      await themeLoaded;
      const next = change(asDeviceTheme(await getKv(THEME_KV)));
      await setKv(THEME_KV, next);
      deviceTheme = next;
      draw();
    });
    themeWrites = run.catch(() => undefined);
    return run;
  }

  /** UI › Theme's calls (S5, S6) for the drawn data and theme. */
  function themePage(d: Data, r: Resolved, t: ThemeState): ThemePageContext {
    const pair = pairOf(t.scheme, t.mode);
    const name = r.profiles[t.scheme]?.name;
    // `#/safe` applies no device picks or overrides, so the page shows none (review SC-R2-2).
    const safe = safeNow();
    const selector = (key: string): Selector => {
      const s = selectorOf(key);
      if (s === undefined) throw new Error(`${key} is not a theme selector`);
      return s;
    };
    return {
      now: publicTheme(t),
      readOnly: safe,
      schemeName:
        typeof name === 'string' && name !== ''
          ? name
          : (registryOf(d).get(SELECTOR_KEYS.scheme)?.enum_labels?.[t.scheme] ?? t.scheme),
      device: (key) => {
        const s = selectorOf(key);
        return s === undefined || safe ? undefined : deviceTheme.selectors[s];
      },
      synced: (key) => r.stack.layers.some((l) => SYNCED_LAYERS.has(l.layer) && l.values.has(key)),
      setSelector: (key, value) => writeTheme((f) => withSelector(f, selector(key), value)),
      clearSelectors: () => writeTheme((f) => ({ ...f, selectors: {} })),
      overrides: safe ? {} : { ...(deviceTheme.overrides[pair] ?? {}) },
      setOverride: (key, value) => writeTheme((f) => withOverride(f, pair, key, value)),
      resetOverrides: () => writeTheme((f) => withoutPair(f, pair)),
      contrastWarnings: deviceTheme.contrastWarnings !== false,
      setContrastWarnings: (on) => writeTheme((f) => ({ ...f, contrastWarnings: on })),
      exportFile: () => {
        const out = exportTheme({
          selectors: { scheme: t.scheme, mode: t.modeSetting, density: t.density },
          overrides: deviceTheme.overrides,
          nowMs: Date.now(),
        });
        download(out.fileName, out.text);
      },
      planImport: (text) => planThemeImport({ text, registry: registryOf(d) }),
      // The file's (scheme, mode) pairs replace this device's; the others stay.
      applyImport: (plan: ThemeImportPlan) => writeTheme((f) => withImport(f, plan)),
    };
  }

  /** The cached data once the start-up read settled (re-read when nothing is cached). */
  const settled = async (): Promise<Data> => {
    await ready;
    data ??= await readData();
    return data;
  };

  return {
    token: {
      async set(value: string): Promise<void> {
        await setKv('token', value);
        void flushPending().catch(() => undefined);
      },
      async get(): Promise<string | null> {
        const value = await getKv('token');
        return typeof value === 'string' ? value : null;
      },
    },
    source: {
      async set(src: unknown): Promise<void> {
        const value = toSource(src);
        if (value === null) throw new Error('a github source needs owner, repo and user');
        await setKv('source', value);
        void flushPending().catch(() => undefined);
      },
      get: () => getKv('source'),
    },
    outbox: { enqueue: enqueueOne },
    state: {
      ready: () => ready,
      async device(): Promise<string | null> {
        const value = await getKv('device');
        return typeof value === 'string' ? value : null;
      },
      async outbox() {
        return (await outboxRecords()).map((r) => ({ op: r.op, delivered: r.delivered }));
      },
      diagnostics: () => readDiagnostics(live, pushDiagnostics),
      transport: () => Promise.resolve(live.state()),
      async bundle() {
        const stored = await getStoredBundle();
        if (stored === undefined) return null;
        const key = bundleOrderKey(stored.bundle);
        return {
          source: stored.source ?? 'git',
          version: stored.version,
          generation: key.generation,
          watermark: key.watermark,
        };
      },
      settings: {
        async resolve(key: string): Promise<ResolvedSetting | null> {
          return resolveSetting(resolved(await settled()).stack, key) ?? null;
        },
      },
      location: { current: () => locationService.current() },
      reminders: { current: () => reminders.current() },
      sealedQueue: {
        async current() {
          // What the last settings change started: its repaint, then the sync it queued.
          await settled();
          await settingsApplied;
          await sealedRun.catch(() => undefined);
          const secret = await getKv(SEALED_SECRET_KEY);
          return {
            secret: typeof secret === 'string' ? secret : null,
            sync: (await getKv(SEALED_SYNC_KEY)) ?? null,
          };
        },
      },
      async viewSections(viewId: string) {
        const r = viewOf(await settled(), viewId, false);
        if (r === undefined) throw new Error(`no data to evaluate ${viewId} on`);
        if (!r.ok) throw new Error(`${r.error.code} at ${r.error.path}: ${r.error.message}`);
        return { sections: r.sections, hidden: r.hidden };
      },
      theme: {
        async current(): Promise<ThemeNow> {
          const d = await settled();
          return publicTheme(themeOf(d, resolved(d)));
        },
        async set(selectors): Promise<void> {
          await settled();
          for (const s of Object.keys(selectors)) {
            if (!Object.hasOwn(SELECTOR_KEYS, s)) throw new Error(`no theme selector ${s}`);
          }
          await writeTheme((f) => {
            let next = f;
            for (const [s, v] of Object.entries(selectors)) {
              next = withSelector(next, s as Selector, v ?? undefined);
            }
            return next;
          });
        },
      },
      async resolvedTrip(id: string) {
        const v = await currentView();
        if (v.kind !== 'view') throw new Error(`no data to resolve ${id} from`);
        if (!v.loaded.ok) throw new Error('the bundle did not load');
        const ticks = v.files[`${v.user}/state/ticks.json`];
        // Each rating dimension's subtree for the trip, beside the ticks (GAP-B8).
        const ratings: Record<string, unknown> = {};
        for (const [dim, doc] of Object.entries(ratingFiles(v.files, v.user))) {
          if (isObj(doc) && Object.hasOwn(doc, id)) ratings[dim] = doc[id];
        }
        return {
          id,
          resolved: resolveOne(v.loaded, id, Date.now(), homeTzFor(v.files, v.user)),
          ticks: isObj(ticks) ? (ticks[id] ?? null) : null,
          ratings,
        };
      },
    },
    sync: { flush: () => flush() },
    zoneCheck: async () => {
      await settled();
      return sealedSync();
    },
    layout: {
      instances: async () => resolved(await settled()).layout.instances,
      source: async () => resolved(await settled()).layout.source,
      builtinPages: () => Promise.resolve([...BUILTIN_PAGES]),
    },
    widgets: {
      list: () =>
        Promise.resolve(
          appPlugins()
            .widgets()
            .map((w) => ({ name: w.spec.name, version: w.spec.version })),
        ),
    },
  };
}
