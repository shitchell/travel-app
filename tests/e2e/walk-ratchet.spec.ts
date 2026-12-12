/**
 * The walk ratchet (chunk 24 part 2, issue #24; design:D196): `trip-drive walk` on the realistic
 * fixture, its findings compared with `tests/e2e/fixtures/walk-known-findings.json`.
 *
 * The fixture (`tests/e2e/fixtures/data-realistic/`) is shaped like a deployment's data repo, in
 * generic words: a `~demo` overlay with 93 roles in 12 categories (catalog names, categories and
 * tags; the overlay's statuses and notes), 101 models with names and masses, an owned unit per
 * model, five kits (one nesting two others), three task templates, rating dimensions, and three
 * trips: "Coast walk" (past, 2026-09, packing kits `carry` and `sleep`, with usage and importance
 * ratings on items from those kits), "Hill weekend" (past, 2026-10, no kits listed, its items tied
 * to it only by usage ratings: the shape whose page showed empty for the owner) and "Lake visit"
 * (upcoming, 2029-04, kits and three tasks from the templates).
 *
 * The list is today's truth, one entry per rule + route + `where` (the not-paired shell or a
 * screen opened by URL because no tap reaches it; walk may report one rule several times on a
 * route, e.g. one raw-id per record), each with the issue that will fix it: #26
 * (look and layout: Diagnostics in the menu, the raw collection index behind "All data", names in
 * place of ids). A finding not on the list fails; a listed one walk no longer reports fails too, so
 * the fix that clears it also removes it from the list.
 *
 * `empty-main` is structural, so rewording an empty state doesn't clear the past trip's entry;
 * and each trip page must show its items as a list (the past trip by its ratings since #26 C3), so
 * the only way to clear that entry is a real list of the trip's items.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { innermostMain, type SnapNode } from '../../packages/trip-drive/src/detect.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 300_000 });

const DATA = 'tests/e2e/fixtures/data-realistic';
const KNOWN_FILE = join(ROOT, 'tests', 'e2e', 'fixtures', 'walk-known-findings.json');

interface Finding {
  rule: string;
  route: string;
  detail: string;
  where?: string;
}
interface WalkReport {
  routes: { hash: string; path: string[]; screen: string }[];
  findings: Finding[];
  ok: boolean;
}
interface Known {
  rule: string;
  route: string;
  where?: string;
  issue: number;
}

const key = (f: { rule: string; route: string; where?: string | undefined }): string =>
  `${f.rule} ${f.route}${f.where === undefined ? '' : ` (${f.where})`}`;

const TRIPS = [
  ['#/t/2026-09-coast-walk', 'Coast walk'],
  ['#/t/2026-10-hill-weekend', 'Hill weekend'],
  ['#/t/2029-04-lake-visit', 'Lake visit'],
] as const;

/** The fixture's item names: every model's and every role's `name`. */
function itemNames(): Set<string> {
  const names = new Set<string>();
  for (const file of ['~demo/models.json', '~demo/roles.json', 'catalog/roles.json']) {
    const doc = JSON.parse(readFileSync(join(ROOT, DATA, file), 'utf8')) as Record<string, unknown>;
    for (const [id, rec] of Object.entries(doc)) {
      if (id.startsWith('$') || typeof rec !== 'object' || rec === null) continue;
      const name = (rec as { name?: unknown }).name;
      if (typeof name === 'string' && name !== '') names.add(name);
    }
  }
  return names;
}

/** The lists in a subtree, each with its items' text. */
function lists(nodes: SnapNode[], out: string[][] = []): string[][] {
  for (const n of nodes) {
    if (n.role === 'list') {
      out.push(n.children.filter((c) => c.role === 'listitem').map((c) => c.text));
    }
    lists(n.children, out);
  }
  return out;
}
const known = (JSON.parse(readFileSync(KNOWN_FILE, 'utf8')) as { findings: Known[] }).findings;

let walkRun: Promise<{ code: number; report: WalkReport }> | undefined;
/** One walk per worker, shared by its tests. */
function walkOnce(): Promise<{ code: number; report: WalkReport }> {
  walkRun ??= spawnRoot('pnpm', ['exec', 'trip-drive', 'walk', DATA, '--json'], 280_000).then(
    (res) => {
      try {
        return { code: res.code, report: JSON.parse(res.stdout) as WalkReport };
      } catch {
        throw new Error(
          `trip-drive walk ${DATA} --json printed no JSON (exit ${String(res.code)})\n` +
            `stderr: ${res.stderr.slice(0, 2000)}`,
        );
      }
    },
  );
  return walkRun;
}

test.describe('the walk ratchet on the realistic fixture', () => {
  test('the known-findings list: one entry per rule + route, each citing #26', () => {
    expect(new Set(known.map(key)).size).toBe(known.length);
    for (const k of known) expect([26], key(k)).toContain(k.issue);
    // #25 fixed these (chunk 25): a tap reaches pairing, the token field is described, and the
    // not-paired main holds the first-run guide. None of them is listed any more.
    for (const gone of [
      'unreachable-pairing #/',
      'unlabeled-input #/pair (teleported)',
      'empty-main #/ (not-paired)',
    ]) {
      expect(known.map(key)).not.toContain(gone);
    }
    // #26 Part A clears these: Diagnostics is in the menu (A1), and the menu no longer reaches
    // #/p/trip, which shows one line and a Trips link instead of the widgets' empty states (A5).
    for (const gone of [
      'unreachable-page #/p/diagnostics',
      'context-less-page #/p/trip',
      'repeated-text #/p/trip',
    ]) {
      expect(known.map(key)).not.toContain(gone);
    }
    // #26 Part B clears these: names, not ids, everywhere a name exists (B1-B4, B6), and a record
    // page with nothing in it says so (B5). No raw-id entry and no record-page empty-main remain.
    expect(known.filter((k) => k.rule === 'raw-id').map(key)).toEqual([]);
    expect(
      known.filter((k) => k.rule === 'empty-main' && k.route.startsWith('#/c/')).map(key),
    ).toEqual([]);
    // #26 Part C clears the past trip's page (it lists its rated items, each widget with its own
    // empty text) and ruling R-B1 the collection index's links that shared a menu link's name.
    for (const gone of [
      'empty-main #/t/2026-10-hill-weekend',
      'repeated-text #/t/2026-10-hill-weekend',
      'untappable-link #/p/data',
    ]) {
      expect(known.map(key)).not.toContain(gone);
    }
  });

  test('walk reaches the past trips and the upcoming one by taps from home', async () => {
    const { code, report } = await walkOnce();
    // Exit 1 while any finding is listed; with the list empty (#26 E2), a clean walk exits 0.
    expect(code).toBe(known.length === 0 ? 0 : 1);
    expect(report.ok).toBe(known.length === 0);
    for (const [hash, name] of TRIPS) {
      const route = report.routes.find((r) => r.hash === hash);
      expect(route, `walk did not reach ${hash}`).toBeDefined();
      expect(route?.path).toContain(name);
    }
  });

  test('each trip page lists its items by name in its main (the past trip "Hill weekend" by its ratings, #26 C3)', async () => {
    const { report } = await walkOnce();
    const names = itemNames();
    for (const [hash] of TRIPS) {
      const route = report.routes.find((r) => r.hash === hash);
      expect(route, `walk did not reach ${hash}`).toBeDefined();
      const main = innermostMain(route?.screen ?? '');
      const named = lists(main?.children ?? []).filter((items) =>
        items.some((text) => [...names].some((n) => text.includes(n))),
      );
      expect(named.length, `${hash}: a list of item names in the page's main`).toBeGreaterThan(0);
    }
  });

  test('walk reports no finding the list lacks (a new UI problem: fix it or list it with its issue)', async () => {
    const { report } = await walkOnce();
    const listed = new Set(known.map(key));
    const unlisted = report.findings.filter((f) => !listed.has(key(f)));
    expect(unlisted, 'findings not in walk-known-findings.json').toEqual([]);
  });

  test('every listed finding is still reported (one that is gone: remove it from the list)', async () => {
    const { report } = await walkOnce();
    const reported = new Set(report.findings.map(key));
    const gone = known.filter((k) => !reported.has(key(k)));
    expect(gone, 'listed in walk-known-findings.json but no longer reported').toEqual([]);
  });
});
