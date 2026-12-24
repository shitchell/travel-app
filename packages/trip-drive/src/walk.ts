/**
 * `trip-drive walk <data dir>` (chunk 24, issue #24; design:D196): serves the test build against
 * the mock seeded with a data dir, then walks the app the way a person would. Before pairing it
 * taps everything the not-paired shell offers, breadth first to a depth of `MAX_DEPTH`, looking
 * for the pairing screen, and runs the detectors (`detect.ts`) on every screen it reaches there
 * (findings marked `where: 'not-paired'`); it also opens the pairing screen by its URL and runs
 * them there (`where: 'teleported'`), so the screen is checked even if a tap stops reaching it
 * (since chunk 25 the not-paired guide's "Pair this device" link does). After pairing it discovers
 * routes by tapping links from home (the menu, then each page's links; a collection's records are
 * sampled, its first one), never from a fixed list, again to `MAX_DEPTH`, and runs the detectors
 * on every route it reaches. Pages the app registers that no tap reached are reported too.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '@trip/cli';
import { chromium, type CDPSession, type Page } from '@playwright/test';
import {
  detectEmptyMain,
  detectRawIds,
  INPUT_ROLES,
  isEmptyCollectionIndex,
  detectRepeatedText,
  detectUnlabeledInputs,
  detectUnreachablePages,
  detectUnreachablePairing,
  detectUntappableLink,
  PAIRING_HASH,
  parseSnapshot,
  type Finding,
  type InputFacts,
  type SnapNode,
  type Where,
} from './detect.js';
import { appReady, pairApp, startDataApp } from './demo-app.js';
import { readDataDir } from './fold-build.js';
import { BROWSER_ENV, frameTree, openSession, type Session } from './index.js';
import type { Target } from './target.js';

/**
 * The layout page `#/t/<trip>` draws for a trip (the app's route.ts). No tap reaches `#/p/trip`
 * (chunk 26 A1: it left the menu), so walk opens it by its URL (teleported) and doesn't count it
 * unreachable; drawn with no trip and nothing else, walk reports it as `context-less-page`.
 */
export const CONTEXT_PAGES: readonly string[] = ['trip'];
/** How many taps from home walk follows (before pairing and after). */
export const MAX_DEPTH = 3;

export interface WalkRoute {
  hash: string;
  /** The names of the links tapped from home to get here. */
  path: string[];
  screen: string;
  findings: Finding[];
}

export interface WalkReport {
  dataDir: string;
  user: string;
  /** The not-paired shell: its screen, the routes its taps reached, and each one's findings. */
  unpaired: { screen: string; reached: string[]; routes: WalkRoute[] };
  /** Screens opened by URL to check them whatever the taps reach (pairing, context pages). */
  teleported: WalkRoute[];
  routes: WalkRoute[];
  /** Pages the app registers (layout pages and built-ins), as hashes. */
  registered: string[];
  /** Links walk saw but could not tap (each an accessibility problem in itself). */
  untapped: { route: string; name: string; why: string }[];
  findings: Finding[];
  ok: boolean;
}

/** The users a data dir holds: `catalog/users.json`'s keys and the `~name` directories. */
export function dataUsers(dir: string): string[] {
  const users = new Set<string>();
  const catalog = join(dir, 'catalog', 'users.json');
  if (existsSync(catalog)) {
    const parsed = JSON.parse(readFileSync(catalog, 'utf8')) as Record<string, unknown>;
    for (const key of Object.keys(parsed)) if (key.startsWith('~')) users.add(key);
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('~')) users.add(entry.name);
  }
  return [...users].sort();
}

/** The user to pair as: `--user` (with or without its `~`), else the data dir's sole user. */
export function pickUser(dir: string, user: string | undefined): string {
  if (user !== undefined) return user.startsWith('~') ? user : `~${user}`;
  const users = dataUsers(dir);
  if (users.length === 1 && users[0] !== undefined) return users[0];
  throw new UsageError(
    users.length === 0
      ? `${dir} names no user (catalog/users.json or a ~name directory); pass --user`
      : `${dir} has several users (${users.join(', ')}); pass --user`,
  );
}

export class UsageError extends Error {}

/** Every record in a data dir's JSON files, by id (a file's keys other than `$…`). */
export function dataRecords(
  files: Record<string, string>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [path, text] of Object.entries(files)) {
    if (!path.endsWith('.json')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (id.startsWith('$')) continue;
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        out[id] = value as Record<string, unknown>;
      }
    }
  }
  return out;
}

/** The links in a snapshot: name, href and enclosing named landmark, in document order. */
export function snapshotLinks(snapshot: string): WalkLink[] {
  const out: WalkLink[] = [];
  const visit = (nodes: SnapNode[], scope: WalkLink['in']): void => {
    for (const n of nodes) {
      if (n.role === 'link') {
        const url = n.children.find((c) => c.role === '/url')?.text ?? '';
        if (n.name !== '')
          out.push({ name: n.name, url, ...(scope === undefined ? {} : { in: scope }) });
      }
      const inner = LANDMARKS.has(n.role) && n.name !== '' ? { role: n.role, name: n.name } : scope;
      visit(n.children, inner);
    }
  };
  visit(parseSnapshot(snapshot), undefined);
  return out;
}

/** A link a snapshot shows: its name, its address, and the named landmark it is in (if any). */
export interface WalkLink {
  name: string;
  url: string;
  in?: { role: string; name: string };
}

/** The roles a link's tap is scoped to when its name alone is ambiguous (chunk 47). */
const LANDMARKS = new Set([
  'navigation',
  'region',
  'main',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'form',
]);

/**
 * The tap target for `link`: by name, or, when another link on the screen has that name and goes
 * elsewhere (chunk 47: the Menu's "Stuff To Do" page and Settings' "Stuff To Do" section), by
 * name in its landmark.
 */
export function linkTarget(link: WalkLink, all: readonly WalkLink[]): Target {
  const clash = all.some((l) => l.name === link.name && l.url !== link.url);
  if (!clash || link.in === undefined) return { role: 'link', name: link.name };
  return { role: 'link', name: link.name, in: link.in };
}

/** The named controls a snapshot offers to tap (links and buttons). */
function tappables(snapshot: string): { role: 'link' | 'button'; name: string }[] {
  const out: { role: 'link' | 'button'; name: string }[] = [];
  const visit = (nodes: SnapNode[]): void => {
    for (const n of nodes) {
      if ((n.role === 'link' || n.role === 'button') && n.name !== '') {
        out.push({ role: n.role, name: n.name });
      }
      visit(n.children);
    }
  };
  visit(parseSnapshot(snapshot));
  return out;
}

/** Which links to follow from a route: from a record nothing; from a collection, its first
 * record and any other link; elsewhere every link. */
function toFollow(hash: string, links: WalkLink[]): WalkLink[] {
  const parts = hash.split('/');
  if (parts[1] === 'c' && parts.length >= 4) return [];
  if (parts[1] === 'c' && parts.length === 3) {
    const prefix = `${hash}/`;
    const firstRecord = links.find((l) => l.url.startsWith(prefix));
    return links.filter((l) => !l.url.startsWith(prefix) || l === firstRecord);
  }
  return links;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
  await page.waitForTimeout(100);
}

/** Moves to `hash` (one already reached by taps) and lets the page draw. */
async function go(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    if (location.hash !== h && !(h === '#/' && location.hash === '')) location.hash = h;
  }, hash);
  await settle(page);
}

const currentHash = (page: Page): Promise<string> =>
  page.evaluate(() => (location.hash === '' ? '#/' : location.hash));

interface AXNode {
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
  backendDOMNodeId?: number;
}

/**
 * In the page, on an input element: its `type` and `name` attributes and the visible help text
 * near it: the text of its block (its parent, or the label's parent when the label wraps it)
 * other than labels, controls and headings, plus a neighbouring text block (a `p`, `small`,
 * `div` or `span` holding no control or heading).
 */
const INPUT_DOM_FACTS = `function () {
  const el = this;
  const CONTROLS = 'input,textarea,select,button,a,label,h1,h2,h3,h4,h5,h6,video,img';
  const visible = (n) => typeof n.checkVisibility !== 'function' || n.checkVisibility();
  const clean = (n) => {
    const c = n.cloneNode(true);
    for (const x of c.querySelectorAll(CONTROLS)) x.remove();
    return (c.textContent || '').replace(/\\s+/g, ' ').trim();
  };
  let block = el.parentElement;
  if (block && block.tagName === 'LABEL') block = block.parentElement;
  const parts = [];
  if (block) {
    parts.push(clean(block));
    for (const sib of [block.previousElementSibling, block.nextElementSibling]) {
      if (!sib || !visible(sib) || !/^(P|SMALL|DIV|SPAN)$/.test(sib.tagName)) continue;
      if (sib.querySelector(CONTROLS) !== null) continue;
      parts.push((sib.textContent || '').replace(/\\s+/g, ' ').trim());
    }
  }
  return {
    type: el.getAttribute('type') || '',
    nameAttr: el.getAttribute('name') || '',
    help: parts.filter((p) => p !== '').join(' / '),
  };
}`;

/** The page's inputs: accessible name and description (CDP's accessibility tree) and DOM facts. */
async function axInputs(cdp: CDPSession): Promise<InputFacts[]> {
  const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: AXNode[] };
  const out: InputFacts[] = [];
  for (const n of nodes) {
    if (n.ignored === true) continue;
    const facts: InputFacts = {
      role: n.role?.value ?? '',
      name: n.name?.value ?? '',
      description: n.description?.value ?? '',
    };
    if (INPUT_ROLES.has(facts.role) && n.backendDOMNodeId !== undefined) {
      try {
        const { object } = (await cdp.send('DOM.resolveNode', {
          backendNodeId: n.backendDOMNodeId,
        })) as { object: { objectId?: string } };
        if (object.objectId !== undefined) {
          const res = (await cdp.send('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: INPUT_DOM_FACTS,
            returnByValue: true,
          })) as { result: { value?: { type: string; nameAttr: string; help: string } } };
          Object.assign(facts, res.result.value ?? {});
        }
      } catch {
        // A node gone between the two calls: its accessible facts alone.
      }
    }
    out.push(facts);
  }
  return out;
}

/** What the screen detectors need beyond the route and its snapshot. */
interface ScreenContext {
  cdp: CDPSession;
  records: Record<string, Record<string, unknown>>;
  /** Each collection in the folded data, with its record count. */
  collections: Record<string, number>;
}

/** Every screen detector on one route, its findings marked `where` when given. */
async function screenFindings(
  hash: string,
  screen: string,
  ctx: ScreenContext,
  where?: Where,
): Promise<Finding[]> {
  const pageId = /^#\/p\/([^/]+)$/.exec(hash)?.[1];
  const needsContext = pageId !== undefined && CONTEXT_PAGES.includes(decodeURIComponent(pageId));
  // A collection index with no records in the folded data is rightly empty; a record page
  // showing only its heading is still a finding.
  const emptyCollection = isEmptyCollectionIndex(hash, ctx.collections);
  const findings = [
    ...(emptyCollection ? [] : detectEmptyMain(hash, screen, { needsContext })),
    ...detectRepeatedText(hash, screen),
    ...detectRawIds(hash, screen, ctx.records, Object.keys(ctx.collections)),
    ...detectUnlabeledInputs(hash, await axInputs(ctx.cdp)),
  ];
  return where === undefined ? findings : findings.map((f) => ({ ...f, where }));
}

/** Loads `hash` afresh (not paired, so nothing to keep) and waits for the app. */
async function load(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    location.hash = h;
  }, hash);
  await page.reload();
  await appReady(page);
  await settle(page);
}

/**
 * Walks the not-paired shell breadth first from `#/`, to `MAX_DEPTH` taps, each tap from a fresh
 * load of the route it is on; runs the screen detectors on each route reached.
 */
async function walkUnpaired(
  session: Session,
  ctx: ScreenContext,
): Promise<{ screen: string; reached: string[]; routes: WalkRoute[]; findings: Finding[] }> {
  const page = session.page;
  await appReady(page);
  const routes: WalkRoute[] = [];
  const findings: Finding[] = [];
  const queued = new Set<string>(['#/']);
  const queue: { hash: string; path: string[] }[] = [{ hash: '#/', path: [] }];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { hash, path } = next;
    await load(page, hash);
    const screen = await frameTree(page.mainFrame());
    routes.push({
      hash,
      path,
      screen,
      findings: await screenFindings(hash, screen, ctx, 'not-paired'),
    });
    if (path.length >= MAX_DEPTH) continue;
    for (const target of tappables(screen)) {
      await load(page, hash);
      try {
        await session.tap(target, { timeout: 3_000 });
      } catch (err) {
        if (target.role === 'link') {
          findings.push({
            ...detectUntappableLink(hash, target.name, firstLine(err)),
            where: 'not-paired',
          });
        }
        continue;
      }
      await settle(page);
      const reached = await currentHash(page);
      if (queued.has(reached)) continue;
      queued.add(reached);
      queue.push({ hash: reached, path: [...path, target.name] });
    }
  }
  const home = routes[0];
  return {
    screen: home?.screen ?? '',
    reached: [...queued],
    routes,
    findings: [...findings, ...routes.flatMap((r) => r.findings)],
  };
}

const firstLine = (err: unknown): string =>
  err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err);

/** Each collection in the folded data (the bundle the app loads) and its record count. */
async function foldedCollections(
  files: Record<string, unknown>,
  user: string,
): Promise<Record<string, number>> {
  const dir = mkdtempSync(join(tmpdir(), 'trip-walk-folded-'));
  try {
    for (const [path, doc] of Object.entries(files)) {
      const file = join(dir, ...path.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
    }
    const res = await run(['resolve', dir, '--json', '--user', user]);
    if (res.code !== 0) {
      throw new Error(`trip resolve on the folded data exited ${String(res.code)}: ${res.stderr}`);
    }
    const out = JSON.parse(res.stdout) as { collections?: Record<string, Record<string, unknown>> };
    const counts: Record<string, number> = {};
    for (const [name, recs] of Object.entries(out.collections ?? {})) {
      counts[name] = Object.keys(recs).length;
    }
    return counts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface WalkOptions {
  root: string;
  dataDir: string;
  user?: string | undefined;
}

export async function runWalk(opts: WalkOptions): Promise<WalkReport> {
  const user = pickUser(opts.dataDir, opts.user);
  const files = readDataDir(opts.dataDir);
  const records = dataRecords(files);
  const app = await startDataApp(opts.root, files);
  const browser = await chromium.launch({ env: BROWSER_ENV });
  try {
    const collections = await foldedCollections(app.lastFold?.bundle.files ?? {}, user);
    const session = await openSession({ browser, baseURL: app.url });
    const page = session.page;
    const unpairedCdp = await session.context.newCDPSession(page);
    const unpairedCtx: ScreenContext = { cdp: unpairedCdp, records, collections };
    const unpairedWalk = await walkUnpaired(session, unpairedCtx);
    const unpaired = {
      screen: unpairedWalk.screen,
      reached: unpairedWalk.reached,
      routes: unpairedWalk.routes,
    };
    // The pairing screen, opened by its URL: checked even when no tap reaches it (since chunk 25
    // the not-paired guide links to it; `detectUnreachablePairing` flags losing that link).
    await load(page, PAIRING_HASH);
    const pairScreen = await frameTree(page.mainFrame());
    const teleported: WalkRoute[] = [
      {
        hash: PAIRING_HASH,
        path: [],
        screen: pairScreen,
        findings: await screenFindings(PAIRING_HASH, pairScreen, unpairedCtx, 'teleported'),
      },
    ];
    await unpairedCdp.detach();
    await load(page, '#/');
    await pairApp(session, app, user);
    const cdp = await session.context.newCDPSession(page);
    const ctx: ScreenContext = { cdp, records, collections };

    const instances = (await page.evaluate(() =>
      (
        window as unknown as { __trip: { layout: { instances(): Promise<unknown[]> } } }
      ).__trip.layout.instances(),
    )) as { page?: unknown }[];
    // The pages the app draws outside the layout, from the app itself (chunk 26 A6).
    const builtin = await page.evaluate<unknown[]>(() =>
      (
        window as unknown as { __trip: { layout: { builtinPages(): Promise<unknown[]> } } }
      ).__trip.layout.builtinPages(),
    );
    const pages = new Set<string>(builtin.filter((p): p is string => typeof p === 'string'));
    for (const inst of instances) if (typeof inst.page === 'string') pages.add(inst.page);
    const registered = [...pages].map((p) => `#/p/${encodeURIComponent(p)}`);

    const routes: WalkRoute[] = [];
    const untapped: WalkReport['untapped'] = [];
    const untappable: Finding[] = [];
    /** Hashes already queued or walked. */
    const queued = new Set<string>(['#/']);
    /** Hrefs already followed (or queued): not tapped again. */
    const known = new Set<string>(['#/']);
    const queue: { hash: string; path: string[] }[] = [{ hash: '#/', path: [] }];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { hash, path } = next;
      await go(page, hash);
      const screen = await frameTree(page.mainFrame());
      const findings = await screenFindings(hash, screen, ctx);
      routes.push({ hash, path, screen, findings });
      if (path.length >= MAX_DEPTH) continue;

      const links = snapshotLinks(screen);
      for (const link of toFollow(hash, links)) {
        if (link.url !== '' && known.has(link.url)) continue;
        await go(page, hash);
        try {
          await session.tap(linkTarget(link, links), { timeout: 3_000 });
        } catch (err) {
          untapped.push({ route: hash, name: link.name, why: firstLine(err) });
          untappable.push(detectUntappableLink(hash, link.name, firstLine(err)));
          continue;
        }
        const reached = await currentHash(page);
        if (link.url !== '') known.add(link.url);
        if (queued.has(reached)) continue;
        queued.add(reached);
        known.add(reached);
        queue.push({ hash: reached, path: [...path, link.name] });
      }
    }

    // Context pages no tap reached: opened by URL and checked, never counted unreachable.
    const isContext = (hash: string): boolean =>
      CONTEXT_PAGES.some((p) => hash === `#/p/${encodeURIComponent(p)}`);
    for (const hash of registered.filter(isContext)) {
      if (queued.has(hash)) continue;
      await go(page, hash);
      const screen = await frameTree(page.mainFrame());
      teleported.push({
        hash,
        path: [],
        screen,
        findings: await screenFindings(hash, screen, ctx, 'teleported'),
      });
    }

    const findings = [
      ...detectUnreachablePairing(unpaired.reached),
      ...unpairedWalk.findings,
      ...teleported.flatMap((r) => r.findings),
      ...routes.flatMap((r) => r.findings),
      ...untappable,
      ...detectUnreachablePages(
        registered.filter((h) => !isContext(h)),
        routes.map((r) => r.hash),
      ),
    ];
    await session.close();
    return {
      dataDir: opts.dataDir,
      user,
      unpaired,
      teleported,
      routes,
      registered,
      untapped,
      findings,
      ok: findings.length === 0,
    };
  } finally {
    await browser.close();
    await app.close();
  }
}

const indent = (text: string, by = '    '): string =>
  text
    .split('\n')
    .map((l) => by + l)
    .join('\n');

const findingLine = (f: Finding): string =>
  `${f.rule} ${f.route}${f.where === undefined ? '' : ` (${f.where})`}: ${f.detail}`;

function routeBlock(out: string[], r: WalkRoute, how: string): void {
  out.push(`== ${r.hash}  (${how})`);
  out.push(indent(r.screen));
  out.push(r.findings.length === 0 ? '  findings: none' : '  findings:');
  for (const f of r.findings) out.push(`    ${findingLine(f)}`);
  out.push('');
}

const tapPath = (r: WalkRoute): string => `home${r.path.map((p) => ` > ${p}`).join('')}`;

/** The report as text: the not-paired shell, then each route, then every finding. */
export function formatWalk(report: WalkReport): string {
  const out: string[] = [`walk ${report.dataDir} as ${report.user}`, ''];
  out.push(`not paired, reached: ${report.unpaired.reached.join(', ')}`, '');
  for (const r of report.unpaired.routes) routeBlock(out, r, `not paired: ${tapPath(r)}`);
  for (const r of report.teleported) routeBlock(out, r, 'teleported: opened by URL');
  for (const r of report.routes) routeBlock(out, r, tapPath(r));
  out.push(`registered pages: ${report.registered.join(', ')}`);
  for (const u of report.untapped)
    out.push(`could not tap link "${u.name}" on ${u.route}: ${u.why}`);
  out.push(`findings (${String(report.findings.length)}):`);
  for (const f of report.findings) out.push(`  ${findingLine(f)}`);
  out.push(report.ok ? 'ok' : 'NOT OK');
  return `${out.join('\n')}\n`;
}
