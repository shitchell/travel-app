/**
 * `trip-drive walk <data dir>` (chunk 24, issue #24; design:D196): serves the test build against
 * the mock seeded with a data dir, then walks the app the way a person would. Before pairing it
 * taps everything the not-paired shell offers, looking for the pairing screen; after pairing it
 * discovers routes by tapping links from home (the menu, then each page's links; a collection's
 * records are sampled, its first one), never from a fixed list, and runs the detectors
 * (`detect.ts`) on every route it reaches. Pages the app registers that no tap reached are
 * reported too.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type CDPSession, type Page } from '@playwright/test';
import {
  detectEmptyMain,
  detectRawIds,
  detectRepeatedText,
  detectUnlabeledInputs,
  detectUnreachablePages,
  detectUnreachablePairing,
  parseSnapshot,
  type Finding,
  type SnapNode,
} from './detect.js';
import { appReady, pairApp, startDataApp } from './demo-app.js';
import { readDataDir } from './fold-build.js';
import { BROWSER_ENV, frameTree, openSession, type Session } from './index.js';

/** Built-in pages the app draws outside the layout (`DIAGNOSTICS_PAGE` in the app's host view). */
export const BUILTIN_PAGES: readonly string[] = ['diagnostics'];
/**
 * The layout page `#/t/<trip>` draws for a trip (the app's route.ts): reached from the menu as
 * `#/p/trip` it has no trip to show, so walk reports it as `context-less-page`.
 */
export const CONTEXT_PAGES: readonly string[] = ['trip'];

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
  /** The not-paired shell: its screen and the routes its taps reached. */
  unpaired: { screen: string; reached: string[] };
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

/** The links in a snapshot: name and href, in document order. */
export function snapshotLinks(snapshot: string): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = [];
  const visit = (nodes: SnapNode[]): void => {
    for (const n of nodes) {
      if (n.role === 'link') {
        const url = n.children.find((c) => c.role === '/url')?.text ?? '';
        if (n.name !== '') out.push({ name: n.name, url });
      }
      visit(n.children);
    }
  };
  visit(parseSnapshot(snapshot));
  return out;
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
function toFollow(hash: string, links: { name: string; url: string }[]): typeof links {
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
}

/** The page's inputs with their accessible name and description (CDP's accessibility tree). */
async function axInputs(
  cdp: CDPSession,
): Promise<{ role: string; name: string; description: string }[]> {
  const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: AXNode[] };
  return nodes
    .filter((n) => n.ignored !== true)
    .map((n) => ({
      role: n.role?.value ?? '',
      name: n.name?.value ?? '',
      description: n.description?.value ?? '',
    }));
}

/** Taps each control on the not-paired shell, from a fresh load each time; the hashes reached. */
async function walkUnpaired(session: Session): Promise<{ screen: string; reached: string[] }> {
  const page = session.page;
  await appReady(page);
  const screen = await frameTree(page.mainFrame());
  const reached = new Set<string>(['#/']);
  for (const target of tappables(screen)) {
    try {
      await session.tap(target, { timeout: 3_000 });
      await settle(page);
      reached.add(await currentHash(page));
    } catch {
      // Not tappable: nothing reached through it.
    }
    await page.evaluate(() => {
      location.hash = '#/';
    });
    await page.reload();
    await appReady(page);
  }
  return { screen, reached: [...reached] };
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
    const session = await openSession({ browser, baseURL: app.url });
    const unpaired = await walkUnpaired(session);
    await pairApp(session, app, user);
    const page = session.page;
    const cdp = await session.context.newCDPSession(page);

    const instances = (await page.evaluate(() =>
      (
        window as unknown as { __trip: { layout: { instances(): Promise<unknown[]> } } }
      ).__trip.layout.instances(),
    )) as { page?: unknown }[];
    const pages = new Set<string>(BUILTIN_PAGES);
    for (const inst of instances) if (typeof inst.page === 'string') pages.add(inst.page);
    const registered = [...pages].map((p) => `#/p/${encodeURIComponent(p)}`);

    const routes: WalkRoute[] = [];
    const untapped: WalkReport['untapped'] = [];
    /** Hashes already queued or walked. */
    const queued = new Set<string>(['#/']);
    /** Hrefs already followed (or queued): not tapped again. */
    const known = new Set<string>(['#/']);
    const queue: { hash: string; path: string[] }[] = [{ hash: '#/', path: [] }];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { hash, path } = next;
      await go(page, hash);
      const screen = await frameTree(page.mainFrame());
      const pageId = /^#\/p\/([^/]+)$/.exec(hash)?.[1];
      const needsContext =
        pageId !== undefined && CONTEXT_PAGES.includes(decodeURIComponent(pageId));
      const findings = [
        ...detectEmptyMain(hash, screen, { needsContext }),
        ...detectRepeatedText(hash, screen),
        ...detectRawIds(hash, screen, records),
        ...detectUnlabeledInputs(hash, await axInputs(cdp)),
      ];
      routes.push({ hash, path, screen, findings });

      for (const link of toFollow(hash, snapshotLinks(screen))) {
        if (link.url !== '' && known.has(link.url)) continue;
        await go(page, hash);
        try {
          await session.tap({ role: 'link', name: link.name }, { timeout: 3_000 });
        } catch (err) {
          untapped.push({
            route: hash,
            name: link.name,
            why: err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err),
          });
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

    const findings = [
      ...detectUnreachablePairing(unpaired.reached),
      ...routes.flatMap((r) => r.findings),
      ...detectUnreachablePages(
        registered,
        routes.map((r) => r.hash),
      ),
    ];
    await session.close();
    return {
      dataDir: opts.dataDir,
      user,
      unpaired,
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

const findingLine = (f: Finding): string => `${f.rule} ${f.route}: ${f.detail}`;

/** The report as text: the not-paired shell, then each route, then every finding. */
export function formatWalk(report: WalkReport): string {
  const out: string[] = [`walk ${report.dataDir} as ${report.user}`, ''];
  out.push(`== #/ (not paired) reached: ${report.unpaired.reached.join(', ')}`);
  out.push(indent(report.unpaired.screen), '');
  for (const r of report.routes) {
    out.push(`== ${r.hash}  (home${r.path.map((p) => ` > ${p}`).join('')})`);
    out.push(indent(r.screen));
    out.push(r.findings.length === 0 ? '  findings: none' : '  findings:');
    for (const f of r.findings) out.push(`    ${findingLine(f)}`);
    out.push('');
  }
  out.push(`registered pages: ${report.registered.join(', ')}`);
  for (const u of report.untapped)
    out.push(`could not tap link "${u.name}" on ${u.route}: ${u.why}`);
  out.push(`findings (${String(report.findings.length)}):`);
  for (const f of report.findings) out.push(`  ${findingLine(f)}`);
  out.push(report.ok ? 'ok' : 'NOT OK');
  return `${out.join('\n')}\n`;
}
