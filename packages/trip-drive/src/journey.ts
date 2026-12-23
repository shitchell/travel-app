/**
 * `trip-drive journey <file.yaml>` (plan v0.1 C12; BUILD-v2 5.3; BUILD 5.3; design:D196): replays
 * a scripted session through one `trip-drive` session, asserting through faces A and B at each
 * step, and running axe at its named checkpoints (BUILD 6 deferred table, a11y; residue R-02) and
 * comparing a screenshot per colour scheme there with its baseline (visual, C13; `./visual.ts`);
 * a journey naming `matrix: theme-variants` also runs each checkpoint in the theme variants
 * (chunk 44 S10; `./theme-matrix.ts`).
 * The runner reports each screenshot's differing pixels; the visual gate (`scripts/gates/visual`)
 * holds them to its threshold, so a visual difference alone doesn't fail the journey.
 *
 * The file's shape and every step form are documented in `tests/e2e/journeys.spec.ts`. Every
 * step is checked before any runs, so a file with a step the runner doesn't know runs nothing.
 * The first failing step ends the journey; the ones after it are not run and not listed.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, devices, type Browser, type Page } from '@playwright/test';
import { parse } from 'yaml';
import { EXPIRE_PAT_BINDING } from '@trip/test-bridge';
import { appReady, pairApp, startDemoApp, type DemoApp } from './demo-app.js';
import {
  BROWSER_ENV,
  THROTTLE_PROFILES,
  attachSession,
  isThrottleProfile,
  openSession,
  type Direction,
  type Session,
  type ThrottleProfile,
} from './index.js';
import { serveDir, type BlankServer } from './serve.js';
import { checkTarget, describeTarget, type Target } from './target.js';
import { VISUAL_ARGS, compareCheckpoint, visualEnv, type VisualResult } from './visual.js';
import {
  checkpointShots,
  parseMatrix,
  withThemeVariant,
  type ThemeBridge,
  type ThemeSnapshot,
  type ThemeVariant,
} from './theme-matrix.js';

/**
 * The colour schemes every checkpoint runs in, default theme (BUILD 5.3); the theme variants a
 * matrix journey adds: `./theme-matrix.ts`.
 */
export { SCHEMES } from './theme-matrix.js';
/** The axe impacts that fail a checkpoint (the a11y gate's threshold, `scripts/gates/a11y`). */
export const BLOCKING_IMPACTS = ['serious', 'critical'];

/**
 * Chunk 46 (L0): an init script swallowing the browser's own `beforeinstallprompt` before the app
 * sees it (a capture listener on `window`, registered before any page script). Whether Chrome fires
 * it depends on the host (headless CI likely never does), so a journey never shows the install
 * button and its checkpoints are the same everywhere; `tests/e2e/first-run-page.spec.ts` tests the
 * button with a synthetic event, outside the journey runner.
 */
export const SWALLOW_INSTALL_PROMPT =
  "window.addEventListener('beforeinstallprompt', (e) => e.stopImmediatePropagation(), true);";

/** The workspace root, from this package's built (or source) module. */
const WORKSPACE = fileURLToPath(new URL('../../../', import.meta.url));

export interface Violation {
  id: string;
  impact: string;
  nodes: number;
}
export interface CheckpointResult {
  name: string;
  /** The `prefers-color-scheme` it ran in. */
  scheme: string;
  /** The scheme for the default theme, else the theme variant's name (`aqua-dark`, ...). */
  variant: string;
  violations: Violation[];
  /** The screenshot against its baseline (`tests/e2e/visual/<journey>/<checkpoint>-<variant>.png`). */
  visual: VisualResult;
}
export interface StepResult {
  index: number;
  step: string;
  ok: boolean;
  error?: string;
}
export interface JourneyReport {
  journey: string;
  file: string;
  ok: boolean;
  steps: StepResult[];
  failed: { index: number; step: string; error: string } | null;
  checkpoints: CheckpointResult[];
}

export interface JourneyOptions {
  /** The workspace whose test build and fixture data `app: demo` serves (default: this one). */
  root?: string;
}

/** How an `expect bridge` compares: deep equal, deep not-equal, or deep subset. */
type BridgeMode = 'equals' | 'not-equals' | 'match';
const BRIDGE_MODES: BridgeMode[] = ['equals', 'not-equals', 'match'];

type Expectation =
  | { kind: 'visible'; target: Target }
  | { kind: 'screen'; text: string }
  | { kind: 'bridge'; path: string; args: unknown[]; mode: BridgeMode; value: unknown }
  | { kind: 'puts' | 'served'; count: number; since?: string }
  | { kind: 'controlled'; value: boolean }
  | { kind: 'sync-tags'; tags: string[] };

const EXPECT_KINDS = ['visible', 'screen', 'bridge', 'puts', 'served', 'controlled', 'sync-tags'];

type Step =
  | { kind: 'tap' | 'scroll-to' | 'long-press'; target: Target }
  | { kind: 'fill' | 'select'; target: Target; value: string }
  | { kind: 'swipe'; target: Target; direction: Direction }
  | { kind: 'drag'; from: Target; to: Target }
  | {
      kind:
        | 'tab'
        | 'back'
        | 'pull-to-refresh'
        | 'offline'
        | 'online'
        | 'kill'
        | 'clear-storage'
        | 'reload'
        | 'pair'
        | 'fold';
    }
  | { kind: 'fire-sync'; tag: string }
  | { kind: 'throttle'; profile: ThrottleProfile }
  | { kind: 'open'; hash: string }
  | { kind: 'call'; path: string; args: unknown[]; save?: string }
  | { kind: 'expect'; expect: Expectation; within: number }
  | { kind: 'mark'; name: string }
  | { kind: 'checkpoint'; name: string };

interface Parsed {
  step: Step;
  /** How the report names the step, e.g. `tap button "Go"`. */
  label: string;
}

const BARE = new Set([
  'tab',
  'back',
  'pull-to-refresh',
  'offline',
  'online',
  'kill',
  'clear-storage',
  'reload',
  'pair',
  'fold',
  'fire-sync',
]);
const APP_ONLY = new Set(['pair', 'fold', 'mark']);
const DIRECTIONS = new Set(['left', 'right', 'up', 'down']);
/** How often an `expect` with `within` is retried (ms). */
const RETRY_MS = 250;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function short(v: unknown): string {
  const json = JSON.stringify(v) as string | undefined;
  return json ?? String(v);
}

/** A one-line name for a raw step, used even when it doesn't parse. */
function rawLabel(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!isRecord(raw)) return short(raw);
  const [kind] = Object.keys(raw);
  if (kind === undefined) return '{}';
  const arg = raw[kind];
  if (kind === 'expect' && isRecord(arg)) {
    const [what] = Object.keys(arg);
    if (what === undefined) return 'expect';
    const val = arg[what];
    if (what === 'visible') return `expect visible ${describeTarget(val)}`;
    if (what === 'bridge' && typeof val === 'string') return `expect bridge ${val}`;
    return `expect ${what} ${short(val)}`;
  }
  if (kind === 'drag' && isRecord(arg)) {
    return `drag ${describeTarget(arg['from'])} to ${describeTarget(arg['to'])}`;
  }
  if (isRecord(arg) && typeof arg['role'] === 'string') {
    const extra = arg['value'] ?? arg['direction'];
    const target = describeTarget({ role: arg['role'], name: arg['name'] });
    return `${kind} ${target}${extra === undefined ? '' : ` ${short(extra)}`}`;
  }
  if (arg === undefined || arg === null) return kind;
  return `${kind} ${typeof arg === 'string' ? arg : short(arg)}`;
}

function targetOf(arg: unknown, extra: string[] = []): Target {
  if (!isRecord(arg)) return checkTarget(arg);
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(arg)) if (!extra.includes(k)) rest[k] = v;
  return checkTarget(rest);
}

function onlyKeys(obj: Record<string, unknown>, allowed: string[], what: string): void {
  const bad = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (bad.length > 0) throw new Error(`${what}: unexpected key(s) ${bad.join(', ')}`);
}

function parseExpect(arg: unknown): { expect: Expectation; within: number } {
  if (!isRecord(arg)) throw new Error('expect: needs a map');
  const within = arg['within'] ?? 0;
  if (typeof within !== 'number' || within < 0) throw new Error('expect: within is a number (ms)');
  const kinds = EXPECT_KINDS.filter((k) => k in arg);
  const kind = kinds[0];
  if (kinds.length !== 1 || kind === undefined) {
    throw new Error(`expect: needs exactly one of ${EXPECT_KINDS.join(', ')}`);
  }
  if (kind === 'visible') {
    onlyKeys(arg, ['visible', 'within'], 'expect visible');
    return { expect: { kind, target: checkTarget(arg['visible']) }, within };
  }
  if (kind === 'screen') {
    onlyKeys(arg, ['screen', 'within'], 'expect screen');
    const text = arg['screen'];
    if (typeof text !== 'string' || text === '') throw new Error('expect screen: needs text');
    return { expect: { kind, text }, within };
  }
  if (kind === 'puts' || kind === 'served') {
    onlyKeys(arg, [kind, 'since', 'within'], `expect ${kind}`);
    const count = arg[kind];
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new Error(`expect ${kind}: needs a count`);
    }
    const since = arg['since'];
    if (since === undefined) return { expect: { kind, count }, within };
    if (typeof since !== 'string' || since === '') {
      throw new Error(`expect ${kind}: since is a mark's name`);
    }
    return { expect: { kind, count, since }, within };
  }
  if (kind === 'controlled') {
    onlyKeys(arg, ['controlled', 'within'], 'expect controlled');
    const value = arg['controlled'];
    if (typeof value !== 'boolean') throw new Error('expect controlled: is true or false');
    return { expect: { kind, value }, within };
  }
  if (kind === 'sync-tags') {
    onlyKeys(arg, ['sync-tags', 'within'], 'expect sync-tags');
    const tags = arg['sync-tags'];
    if (!Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) {
      throw new Error('expect sync-tags: needs a list of tags');
    }
    return { expect: { kind, tags }, within };
  }
  onlyKeys(arg, ['bridge', 'args', ...BRIDGE_MODES, 'within'], 'expect bridge');
  const path = arg['bridge'];
  if (typeof path !== 'string' || path === '') throw new Error('expect bridge: needs a path');
  const args = arg['args'] ?? [];
  if (!Array.isArray(args)) throw new Error('expect bridge: args is a list');
  const modes = BRIDGE_MODES.filter((m) => m in arg);
  const mode = modes[0];
  if (modes.length !== 1 || mode === undefined) {
    throw new Error(`expect bridge: needs exactly one of ${BRIDGE_MODES.join(', ')}`);
  }
  return { expect: { kind: 'bridge', path, args, mode, value: arg[mode] }, within };
}

/** Parses one raw step; throws naming what is wrong. `app`: the journey has `app: demo`. */
export function parseStep(raw: unknown, app: boolean): Parsed {
  const label = rawLabel(raw);
  let kind: string;
  let arg: unknown;
  let rest: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    kind = raw;
    if (!BARE.has(kind)) throw new Error(`unknown step kind ${JSON.stringify(kind)}`);
  } else if (isRecord(raw)) {
    const keys = Object.keys(raw);
    const first = keys[0];
    if (first === undefined) throw new Error('an empty step');
    kind = first;
    arg = raw[first];
    rest = Object.fromEntries(keys.slice(1).map((k) => [k, raw[k]]));
  } else {
    throw new Error(`a step is a word or a one-key map, not ${short(raw)}`);
  }
  if (APP_ONLY.has(kind) && !app) throw new Error(`${kind}: only in a journey with app: demo`);
  if (kind !== 'call') onlyKeys(rest, [], kind);
  const step = ((): Step => {
    switch (kind) {
      case 'tab':
      case 'back':
      case 'pull-to-refresh':
      case 'offline':
      case 'online':
      case 'kill':
      case 'clear-storage':
      case 'reload':
      case 'pair':
      case 'fold':
        if (arg !== undefined && arg !== null) throw new Error(`${kind}: takes no argument`);
        return { kind };
      case 'fire-sync': {
        const tag = arg ?? 'outbox';
        if (typeof tag !== 'string' || tag === '') throw new Error('fire-sync: the tag is a word');
        return { kind, tag };
      }
      case 'tap':
      case 'scroll-to':
      case 'long-press':
        return { kind, target: checkTarget(arg) };
      case 'fill':
      case 'select': {
        const value = isRecord(arg) ? arg['value'] : undefined;
        if (typeof value !== 'string') throw new Error(`${kind}: needs a string value`);
        return { kind, target: targetOf(arg, ['value']), value };
      }
      case 'swipe': {
        const direction = isRecord(arg) ? arg['direction'] : undefined;
        if (typeof direction !== 'string' || !DIRECTIONS.has(direction)) {
          throw new Error('swipe: direction is left, right, up or down');
        }
        return { kind, target: targetOf(arg, ['direction']), direction: direction as Direction };
      }
      case 'drag': {
        if (!isRecord(arg)) throw new Error('drag: needs from and to');
        onlyKeys(arg, ['from', 'to'], 'drag');
        return { kind, from: checkTarget(arg['from']), to: checkTarget(arg['to']) };
      }
      case 'call': {
        onlyKeys(rest, ['args', 'save'], 'call');
        if (typeof arg !== 'string' || arg === '') throw new Error('call: needs a bridge path');
        const args = rest['args'] ?? [];
        if (!Array.isArray(args)) throw new Error('call: args is a list');
        const save = rest['save'];
        if (save === undefined) return { kind, path: arg, args };
        if (typeof save !== 'string' || save === '') throw new Error('call: save is a name');
        return { kind, path: arg, args, save };
      }
      case 'throttle':
        if (!isThrottleProfile(arg)) {
          throw new Error(
            `throttle: the profile is one of ${Object.keys(THROTTLE_PROFILES).join(', ')}, not ${short(arg)}`,
          );
        }
        return { kind, profile: arg };
      case 'open':
        if (typeof arg !== 'string' || !arg.startsWith('#')) {
          throw new Error(`open: takes a hash route (a string starting with #), not ${short(arg)}`);
        }
        return { kind, hash: arg };
      case 'expect':
        return { kind, ...parseExpect(arg) };
      case 'checkpoint':
      case 'mark':
        if (typeof arg !== 'string' || arg === '') throw new Error(`${kind}: needs a name`);
        return { kind, name: arg };
      default:
        throw new Error(`unknown step kind ${JSON.stringify(kind)}`);
    }
  })();
  return { step, label };
}

/** `$name` strings, anywhere in `value`, replaced by the saved variable. */
function substitute(value: unknown, vars: Map<string, unknown>): unknown {
  if (typeof value === 'string' && value.startsWith('$') && value.length > 1) {
    const name = value.slice(1);
    if (!vars.has(name)) throw new Error(`no saved value $${name}`);
    return vars.get(name);
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
  }
  return value;
}

/** `actual` holds everything `expected` names (maps by key, lists element by element). */
function matches(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((e, i) => matches(actual[i], e))
    );
  }
  if (isRecord(expected)) {
    return isRecord(actual) && Object.entries(expected).every(([k, e]) => matches(actual[k], e));
  }
  return isDeepStrictEqual(actual, expected);
}

/** Calls `window.__trip.<path>(...args)` in the page and returns its (JSON) result. */
async function callBridge(page: Page, path: string, args: unknown[]): Promise<unknown> {
  return page.evaluate(
    async ({ path, args }) => {
      let owner: unknown = undefined;
      let at: unknown = (window as unknown as { __trip?: unknown }).__trip;
      if (at === undefined) throw new Error('the test bridge (window.__trip) is not installed');
      for (const key of path.split('.')) {
        owner = at;
        at = (at as Record<string, unknown> | undefined)?.[key];
      }
      if (typeof at !== 'function') throw new Error(`window.__trip.${path} is not a function`);
      return await (at as (...a: unknown[]) => unknown).apply(owner, args);
    },
    { path, args },
  );
}

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

class Runner {
  readonly checkpoints: CheckpointResult[] = [];
  private readonly vars = new Map<string, unknown>();
  /** The demo server's counts at each `mark` (and at the start, as the unnamed mark). */
  private readonly marks = new Map<string, { puts: number; served: number }>();
  private readonly start: { puts: number; served: number };

  constructor(
    private readonly session: Session,
    private readonly demoApp: DemoApp | undefined,
    private readonly root: string,
    private readonly file: string,
    /** The theme variants each checkpoint also runs in (the header's `matrix:`). */
    private readonly variants: readonly ThemeVariant[] = [],
  ) {
    this.start = this.counts();
  }

  private counts(): { puts: number; served: number } {
    return { puts: this.demoApp?.puts().length ?? 0, served: this.demoApp?.served().length ?? 0 };
  }

  private get page(): Page {
    return this.session.page;
  }

  private demo(kind: string): DemoApp {
    if (this.demoApp === undefined) throw new Error(`${kind}: only in a journey with app: demo`);
    return this.demoApp;
  }

  /** One check of an expectation: undefined when it holds, else why not. */
  private async check(e: Expectation): Promise<string | undefined> {
    switch (e.kind) {
      case 'visible': {
        const l = this.page.getByRole(e.target.role as Parameters<Page['getByRole']>[0], {
          name: e.target.name,
          exact: true,
        });
        const n = await l.count();
        if (n !== 1) return `${String(n)} controls are ${describeTarget(e.target)}`;
        return (await l.isVisible()) ? undefined : `${describeTarget(e.target)} is not visible`;
      }
      case 'screen': {
        const tree = await this.page.locator(':root').ariaSnapshot();
        return tree.includes(e.text) ? undefined : `the screen does not contain ${short(e.text)}`;
      }
      case 'puts':
      case 'served': {
        const app = this.demo(`expect ${e.kind}`);
        const from = e.since === undefined ? this.start : this.marks.get(e.since);
        if (from === undefined) throw new Error(`expect ${e.kind}: no mark ${short(e.since)}`);
        const n =
          e.kind === 'puts' ? app.puts().length - from.puts : app.served().length - from.served;
        if (n === e.count) return undefined;
        const what = e.kind === 'puts' ? 'the mock took' : 'the server answered';
        const unit = e.kind === 'puts' ? 'PUT(s)' : 'request(s)';
        const since = e.since === undefined ? '' : ` since mark ${e.since}`;
        return `${what} ${String(n)} ${unit}${since}, not ${String(e.count)}`;
      }
      case 'controlled': {
        const controlled = await this.page.evaluate(
          () => 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null,
        );
        if (controlled === e.value) return undefined;
        return controlled
          ? 'a service worker controls the page'
          : 'no service worker controls the page';
      }
      case 'sync-tags': {
        const tags = await this.page.evaluate(async () => {
          if (!('serviceWorker' in navigator)) return [];
          const reg = (await navigator.serviceWorker.getRegistration()) as
            (ServiceWorkerRegistration & { sync?: { getTags(): Promise<string[]> } }) | undefined;
          return reg?.sync === undefined ? [] : reg.sync.getTags();
        });
        const got = [...tags].sort();
        const want = [...e.tags].sort();
        if (isDeepStrictEqual(got, want)) return undefined;
        return `the registered sync tags are ${short(got)}, not ${short(want)}`;
      }
      case 'bridge': {
        const args = substitute(e.args, this.vars) as unknown[];
        const actual = await callBridge(this.page, e.path, args);
        const want = substitute(e.value, this.vars);
        switch (e.mode) {
          case 'equals':
            if (isDeepStrictEqual(actual, want)) return undefined;
            return `${e.path} returned ${short(actual)}, not ${short(want)}`;
          case 'not-equals':
            if (!isDeepStrictEqual(actual, want)) return undefined;
            return `${e.path} returned ${short(actual)}, which equals ${short(want)} (not-equals)`;
          case 'match':
            if (matches(actual, want)) return undefined;
            return `${e.path} returned ${short(actual)}, which does not match ${short(want)}`;
        }
      }
    }
  }

  /** `window.__trip.state.theme`, for the theme variants. */
  private themeBridge(): ThemeBridge {
    return {
      current: async () =>
        (await callBridge(this.page, 'state.theme.current', [])) as ThemeSnapshot,
      set: async (selectors) => {
        await callBridge(this.page, 'state.theme.set', [selectors]);
      },
    };
  }

  private async checkpoint(name: string): Promise<void> {
    const found: string[] = [];
    try {
      for (const shot of checkpointShots(this.variants)) {
        const scheme = shot.colorScheme;
        const take = async (): Promise<void> => {
          await this.page.emulateMedia({ colorScheme: scheme });
          // Two frames, so the theme's restyle has painted.
          await this.page.evaluate(
            () =>
              new Promise<void>((done) => {
                requestAnimationFrame(() => {
                  requestAnimationFrame(() => {
                    done();
                  });
                });
              }),
          );
          const res = await new AxeBuilder({ page: this.page }).analyze();
          const violations = res.violations.map((v) => ({
            id: v.id,
            impact: v.impact ?? 'unknown',
            nodes: v.nodes.length,
          }));
          const png = await this.session.screenshot({ scheme });
          const visual = compareCheckpoint(this.root, this.file, name, shot.variant, png);
          this.checkpoints.push({ name, scheme, variant: shot.variant, violations, visual });
          for (const v of violations) {
            if (BLOCKING_IMPACTS.includes(v.impact)) {
              found.push(`${shot.variant}: ${v.id} (${v.impact}, ${String(v.nodes)} node(s))`);
            }
          }
        };
        if (shot.theme === undefined) await take();
        else await withThemeVariant(this.themeBridge(), shot.theme, take);
      }
    } finally {
      await this.page.emulateMedia({ colorScheme: 'light' });
    }
    if (found.length > 0) {
      throw new Error(`axe found serious or critical issues at ${name}: ${found.join('; ')}`);
    }
  }

  async run(step: Step): Promise<void> {
    const s = this.session;
    switch (step.kind) {
      case 'tap':
        return s.tap(step.target);
      case 'open':
        // Then two frames, so the page's hashchange handlers have run.
        await this.page.evaluate(async (hash) => {
          location.hash = hash;
          await new Promise<void>((done) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                done();
              });
            });
          });
        }, step.hash);
        if (this.demoApp !== undefined) await appReady(this.page);
        return;
      case 'scroll-to':
        return s.scrollTo(step.target);
      case 'long-press':
        return s.longPress(step.target);
      case 'fill':
        return s.fill(step.target, step.value);
      case 'select':
        return s.select(step.target, step.value);
      case 'swipe':
        return s.swipe(step.target, step.direction);
      case 'drag':
        return s.drag(step.from, step.to);
      case 'tab':
        return s.tab();
      case 'back':
        return s.back();
      case 'pull-to-refresh':
        return s.pullToRefresh();
      case 'offline':
        return s.offline();
      case 'online':
        return s.online();
      case 'throttle':
        return s.throttle(step.profile);
      case 'kill':
        await s.kill();
        if (this.demoApp !== undefined) await appReady(this.page);
        return;
      case 'clear-storage':
        return s.clearStorage();
      case 'reload':
        await this.page.reload();
        if (this.demoApp !== undefined) await appReady(this.page);
        return;
      case 'pair':
        return pairApp(s, this.demo('pair'));
      case 'fold':
        await this.demo('fold').fold();
        return;
      case 'fire-sync':
        return s.fireSync(step.tag);
      case 'call': {
        const args = substitute(step.args, this.vars) as unknown[];
        const result = await callBridge(this.page, step.path, args);
        if (step.save !== undefined) this.vars.set(step.save, result);
        return;
      }
      case 'expect': {
        const deadline = Date.now() + step.within;
        for (;;) {
          const why = await this.check(step.expect);
          if (why === undefined) return;
          if (Date.now() >= deadline) {
            throw new Error(step.within > 0 ? `${why} (within ${String(step.within)} ms)` : why);
          }
          await sleep(RETRY_MS);
        }
      }
      case 'mark':
        this.demo('mark');
        this.marks.set(step.name, this.counts());
        return;
      case 'checkpoint':
        return this.checkpoint(step.name);
    }
  }
}

function message(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.trim() === '' ? 'failed' : text;
}

/** Checks the file's header; returns why it is bad, or undefined. */
function headerProblem(doc: Record<string, unknown>): string | undefined {
  const { journey, app, page, steps } = doc;
  const { data } = doc;
  const extra = Object.keys(doc).filter(
    (k) => !['journey', 'app', 'page', 'data', 'matrix', 'timezone', 'steps'].includes(k),
  );
  if (extra.length > 0) return `unexpected key(s) ${extra.join(', ')}`;
  if (typeof journey !== 'string' || journey === '') return 'journey: needs a name';
  if ((app === undefined) === (page === undefined)) return 'needs exactly one of app, page';
  if (app !== undefined && app !== 'demo') return 'app: is demo';
  if (page !== undefined && (typeof page !== 'string' || page === '')) {
    return 'page: is a path relative to the journey file';
  }
  if (data !== undefined) {
    if (typeof data !== 'string' || data === '') {
      return 'data: is a directory relative to the journey file';
    }
    if (app === undefined) return 'data: overlays the demo data, so it needs app: demo';
  }
  const { timezone } = doc;
  if (timezone !== undefined) {
    if (typeof timezone !== 'string' || timezone === '') return 'timezone: is an IANA zone name';
    if (app === undefined) return 'timezone: sets the app context, so it needs app: demo';
  }
  if (!Array.isArray(steps) || steps.length === 0) return 'steps: needs a list of steps';
  try {
    parseMatrix(doc['matrix'], app !== undefined);
  } catch (err) {
    return message(err);
  }
  return undefined;
}

/** Replays the journey file at `file` and returns its report (never throws). */
export async function runJourney(file: string, opts: JourneyOptions = {}): Promise<JourneyReport> {
  const root = opts.root ?? WORKSPACE;
  const report: JourneyReport = {
    journey: '',
    file,
    ok: false,
    steps: [],
    failed: null,
    checkpoints: [],
  };
  const fail = (index: number, step: string, error: string): JourneyReport => {
    report.failed = { index, step, error };
    report.ok = false;
    return report;
  };

  // The file and every step, checked before anything runs.
  let doc: unknown;
  try {
    doc = parse(readFileSync(resolve(file), 'utf8'));
  } catch (err) {
    return fail(0, 'journey file', message(err));
  }
  if (!isRecord(doc)) return fail(0, 'journey file', 'a journey file is a map');
  if (typeof doc['journey'] === 'string') report.journey = doc['journey'];
  const problem = headerProblem(doc);
  if (problem !== undefined) return fail(0, 'journey file', problem);
  const app = doc['app'] !== undefined;
  const variants = parseMatrix(doc['matrix'], app);
  // Chunk 46 S3: the context's zone, so a checkpoint showing the device zone is host-independent.
  const timezoneId = typeof doc['timezone'] === 'string' ? doc['timezone'] : undefined;
  let overlay: string | undefined;
  if (typeof doc['data'] === 'string') {
    overlay = resolve(dirname(resolve(file)), doc['data']);
    if (!existsSync(overlay) || !statSync(overlay).isDirectory()) {
      return fail(0, 'journey file', `data: no such directory ${overlay}`);
    }
  }
  const steps = doc['steps'] as unknown[];
  const parsed: Parsed[] = [];
  const marked = new Set<string>();
  for (const [i, raw] of steps.entries()) {
    try {
      const p = parseStep(raw, app);
      if (p.step.kind === 'mark') marked.add(p.step.name);
      const exp = p.step.kind === 'expect' ? p.step.expect : undefined;
      if ((exp?.kind === 'puts' || exp?.kind === 'served') && exp.since !== undefined) {
        if (!marked.has(exp.since)) {
          throw new Error(`expect ${exp.kind}: no earlier mark ${short(exp.since)}`);
        }
      }
      parsed.push(p);
    } catch (err) {
      const label = rawLabel(raw);
      report.steps.push({ index: i + 1, step: label, ok: false, error: message(err) });
      return fail(i + 1, label, message(err));
    }
  }

  let browser: Browser | undefined;
  let demo: DemoApp | undefined;
  let fixtures: BlankServer | undefined;
  let session: Session | undefined;
  try {
    try {
      if (app) {
        demo = await startDemoApp(root, overlay);
        // A persistent (on-the-record) context: Chromium disables Background Sync off the record
        // (residue C11-13).
        const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
        const context = await chromium.launchPersistentContext('', {
          channel: 'chromium',
          env: visualEnv(BROWSER_ENV),
          args: VISUAL_ARGS,
          viewport,
          userAgent,
          deviceScaleFactor,
          ...(timezoneId === undefined ? {} : { timezoneId }),
        });
        await context.addInitScript(SWALLOW_INSTALL_PROMPT);
        for (const p of context.pages()) await p.close();
        await context.grantPermissions(['background-sync']);
        // Face B `world.expirePat` (design:D109; plan v0.1 C15): a binding, not a request, so it
        // works offline too; the mock answers 401 to the token from then on.
        const mock = demo.mock;
        await context.exposeFunction(EXPIRE_PAT_BINDING, (token: unknown) => {
          if (typeof token !== 'string' || token === '') throw new Error('expirePat: no token');
          mock.expireToken(token);
        });
        session = await attachSession(context, demo.url);
        await appReady(session.page);
      } else {
        const abs = resolve(dirname(resolve(file)), doc['page'] as string);
        fixtures = await serveDir(dirname(abs));
        browser = await chromium.launch({ env: visualEnv(BROWSER_ENV), args: VISUAL_ARGS });
        session = await openSession({
          browser,
          baseURL: fixtures.url,
          path: encodeURIComponent(basename(abs)),
        });
      }
    } catch (err) {
      return fail(0, 'start', message(err));
    }

    const runner = new Runner(session, demo, root, file, variants);
    for (const [i, { step, label }] of parsed.entries()) {
      try {
        await runner.run(step);
        report.steps.push({ index: i + 1, step: label, ok: true });
      } catch (err) {
        report.steps.push({ index: i + 1, step: label, ok: false, error: message(err) });
        report.checkpoints = runner.checkpoints;
        return fail(i + 1, label, message(err));
      }
    }
    report.checkpoints = runner.checkpoints;
    report.ok = true;
    return report;
  } finally {
    await session?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await demo?.close().catch(() => undefined);
    await fixtures?.close().catch(() => undefined);
  }
}

/** A human-readable summary of a report (the bin's output without `--json`). */
export function formatReport(r: JourneyReport): string {
  const lines = [`journey ${r.journey || r.file}: ${r.ok ? 'passed' : 'FAILED'}`];
  for (const s of r.steps) {
    const why = s.error === undefined ? '' : `: ${s.error}`;
    lines.push(`  ${s.ok ? 'ok  ' : 'FAIL'} ${String(s.index)}. ${s.step}${why}`);
  }
  if (r.failed?.index === 0) lines.push(`  FAIL ${r.failed.step}: ${r.failed.error}`);
  for (const c of r.checkpoints) {
    const v = c.violations.map((x) => `${x.id} (${x.impact})`).join(', ') || 'no findings';
    const d =
      c.visual.diffPixels === null ? 'no baseline' : `${String(c.visual.diffPixels)} px differ`;
    lines.push(`  checkpoint ${c.name} [${c.variant}]: ${v}; visual: ${d}`);
  }
  return `${lines.join('\n')}\n`;
}
