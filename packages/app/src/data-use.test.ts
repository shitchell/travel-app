/**
 * Chunk 50 (plan C29), the "how we use your data" page's pure parts (spec
 * `.ai/reports/50-data-use-page-spec.md` S1-S3, S5; DESIGN §10.2, §15.1, §15.9).
 *
 * The interface these tests fix (`packages/app/src/data-use.ts`):
 *
 *   NOT_IN_THIS_VERSION                  → the five phase-3 ids (plan D2-26), in that order
 *   groupOutsideSends(list, allowlist)   → { used, notSetUp, notInThisVersion }: DataUseRow[] each,
 *                                          each in the list's own order; a row is
 *                                          `{id, party, when, reads, status, origins}`
 *   loadOutsideSends(fetchFn?)           → fetches `./outside-sends.json` (`cache: 'no-cache'`);
 *                                          rejects with LOAD_ERROR on any failure, never `[]`
 *   LOAD_ERROR                           → "The list of who can see your data couldn't be loaded."
 *   GROUP_TITLES                         → the three group headings (used's wording the
 *                                          implementer's; the other two the spec's)
 *   STATUS_TEXT                          → `status` → its plain-words line
 *
 * Grouping (S2): an id in NOT_IN_THIS_VERSION is "not used by this version" whatever the config
 * says; any other entry is "used" when its `hosts` is `[]` or names a key some allowlist entry has,
 * else "not set up". Group-2 rows carry the allowlist's origins for their keys, `'self'` excluded,
 * de-duplicated, in allowlist order; groups 1 and 3 carry `origins: []`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { layoutInstances, loadPlugins } from '@trip/core';
import type { AllowlistEntry } from '@trip/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  GROUP_DESCRIPTIONS,
  GROUP_TITLES,
  LEAD_TEXT,
  LOAD_ERROR,
  NOT_IN_THIS_VERSION,
  NOT_IN_THIS_VERSION_STATUS,
  SELF_ORIGIN_TEXT,
  STATUS_TEXT,
  groupOutsideSends,
  loadOutsideSends,
  reachedAtText,
} from './data-use.js';
import type { DataUseRow } from './data-use.js';
import type { OutsideSendsEntry } from './deploy/outside-sends.js';
import { parseDeployConfig } from './deploy/index.js';
import { runtimeAllowlist } from './runtime-config.js';
import { register } from './widgets/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const LIST = readJson('defaults/outside-sends.json') as OutsideSendsEntry[];
const EXAMPLE = readJson('tests/fixtures/deploy/example-config.json');

/** A config as the build writes it to `config.json` (parsed, schema defaults applied). */
const served = (raw: unknown): unknown =>
  JSON.parse(JSON.stringify(parseDeployConfig(raw))) as unknown;
/** The allowlist the page reads from the empty config's served `config.json`. */
const EMPTY_AL = runtimeAllowlist(served({}));
/** The allowlist the page reads from the example config's served `config.json`. */
const EXAMPLE_AL = runtimeAllowlist(served(EXAMPLE));

const FIVE = ['calendar-feed', 'place-search', 'geocoding', 'map-tiles', 'seeders'];

const ids = (rows: readonly { id: string }[]): string[] => rows.map((r) => r.id);

/** An entry not in the default list (a fixture's extra entry). */
const extra = (id: string, hosts: string[]): OutsideSendsEntry => ({
  id,
  party: `Fixture party ${id}`,
  hosts,
  when: 'in the fixture',
  reads: 'what the fixture says',
  status: 'named-limit',
});

describe('NOT_IN_THIS_VERSION (plan D2-26)', () => {
  it('is exactly the five phase-3 ids', () => {
    expect([...NOT_IN_THIS_VERSION]).toEqual(FIVE);
  });

  it('every one of the five is an id of defaults/outside-sends.json', () => {
    const listed = new Set(ids(LIST));
    for (const id of NOT_IN_THIS_VERSION) expect(listed, id).toContain(id);
  });
});

describe('groupOutsideSends: the default list with the empty config (S5 a)', () => {
  const g = groupOutsideSends(LIST, EMPTY_AL);

  it('"not used by this version" holds the five, in list order, though the config names seeders and tiles hosts', () => {
    // The empty config's served form carries the schema's seeders and tiles defaults.
    expect(EMPTY_AL.map((e) => e.key)).toEqual(expect.arrayContaining(['tiles', 'seeders.photon']));
    expect(ids(g.notInThisVersion)).toEqual(FIVE);
  });

  it('"used" holds the data host, the static host, the push service and browser location, in list order', () => {
    expect(ids(g.used)).toEqual(['data-host', 'static-host', 'push-service', 'browser-location']);
  });

  it('"not set up" holds the relay, the push sender, extra hosts and plugin hosts', () => {
    expect(ids(g.notSetUp)).toEqual(['relay', 'push-sender', 'extra-hosts', 'plugins']);
  });

  it("a used row carries its allowlist origins, 'self' excluded: the data host reached at the GitHub API, the static host at none", () => {
    const byId = new Map(g.used.map((r) => [r.id, r]));
    expect(byId.get('data-host')?.origins).toEqual(['https://api.github.com']);
    expect(byId.get('static-host')?.origins).toEqual([]);
    expect(byId.get('push-service')?.origins).toEqual([]);
    expect(byId.get('browser-location')?.origins).toEqual([]);
  });

  it("the static host, whose host is 'self', is reached at this app's own address; the others are not (UX7)", () => {
    const byId = new Map(g.used.map((r) => [r.id, r]));
    expect(byId.get('static-host')?.reachedSelf).toBe(true);
    expect(reachedAtText(byId.get('static-host') as DataUseRow)).toBe(SELF_ORIGIN_TEXT);
    expect(reachedAtText(byId.get('data-host') as DataUseRow)).toBe('https://api.github.com');
    for (const id of ['data-host', 'push-service', 'browser-location']) {
      expect(byId.get(id)?.reachedSelf, id).toBe(false);
    }
    expect(reachedAtText(byId.get('push-service') as DataUseRow)).toBeNull();
  });

  it('groups 1 and 3 show no origins', () => {
    for (const r of [...g.notInThisVersion, ...g.notSetUp]) {
      expect(r.origins, r.id).toEqual([]);
      expect(r.reachedSelf, r.id).toBe(false);
      expect(reachedAtText(r), r.id).toBeNull();
    }
  });

  it('a row carries the entry’s party, when, reads and status unchanged', () => {
    for (const r of [...g.used, ...g.notSetUp, ...g.notInThisVersion]) {
      const e = LIST.find((x) => x.id === r.id);
      expect(r, r.id).toMatchObject({
        id: e?.id,
        party: e?.party,
        when: e?.when,
        reads: e?.reads,
        status: e?.status,
      });
    }
  });
});

describe('groupOutsideSends: the default list with the example config (S5 b)', () => {
  const g = groupOutsideSends(LIST, EXAMPLE_AL);
  const used = new Map(g.used.map((r) => [r.id, r]));

  it('the relay and the push sender are now "used", with their origins', () => {
    expect(used.get('relay')?.origins).toEqual(['wss://relay.example.org']);
    expect(used.get('push-sender')?.origins).toEqual(['https://push.example.org']);
  });

  it('extra hosts and plugin hosts are "used" too (the example names both); nothing is "not set up"', () => {
    expect(used.get('extra-hosts')?.origins).toEqual(['https://maps.example.org']);
    expect(used.get('plugins')?.origins).toEqual(['https://seed.example.org']);
    expect(g.notSetUp).toEqual([]);
  });

  it('"used" keeps the list order', () => {
    expect(ids(g.used)).toEqual([
      'data-host',
      'static-host',
      'relay',
      'push-service',
      'push-sender',
      'browser-location',
      'extra-hosts',
      'plugins',
    ]);
  });

  it('the five stay "not used by this version" though the config names their hosts and the CSP allows them', () => {
    const keys = EXAMPLE_AL.map((e) => e.key);
    for (const k of ['seeders.photon', 'seeders.nominatim', 'seeders.openMeteo', 'tiles']) {
      expect(keys, k).toContain(k);
    }
    expect(ids(g.notInThisVersion)).toEqual(FIVE);
    expect(ids(g.used).filter((id) => FIVE.includes(id))).toEqual([]);
  });
});

describe('groupOutsideSends: an entry not in the default list (S5 c)', () => {
  const LIST_X = [...LIST, extra('fixture-hostless', []), extra('fixture-relayed', ['relay.url'])];

  it('a hostless extra entry is "used", after the default entries', () => {
    expect(ids(groupOutsideSends(LIST_X, EMPTY_AL).used).at(-1)).toBe('fixture-hostless');
    expect(ids(groupOutsideSends(LIST_X, EXAMPLE_AL).used)).toContain('fixture-hostless');
  });

  it('an extra entry on relay.url is "not set up" with the empty config, "used" with the relay origin under the example', () => {
    expect(ids(groupOutsideSends(LIST_X, EMPTY_AL).notSetUp)).toContain('fixture-relayed');
    const row = groupOutsideSends(LIST_X, EXAMPLE_AL).used.find((r) => r.id === 'fixture-relayed');
    expect(row?.origins).toEqual(['wss://relay.example.org']);
    expect(row?.party).toBe('Fixture party fixture-relayed');
  });

  it('an id of the five the list lacks is simply absent', () => {
    const g = groupOutsideSends(
      LIST.filter((e) => e.id !== 'map-tiles'),
      EXAMPLE_AL,
    );
    expect(ids(g.notInThisVersion)).toEqual([
      'calendar-feed',
      'place-search',
      'geocoding',
      'seeders',
    ]);
  });
});

describe('groupOutsideSends: origins of a used row', () => {
  it("are de-duplicated and in allowlist order, not the entry's hosts order", () => {
    const allowlist: AllowlistEntry[] = [
      { origin: "'self'", key: 'self' },
      { origin: 'https://a.example.org', key: 'extraHosts' },
      { origin: 'wss://b.example.org', key: 'relay.url' },
      { origin: 'https://a.example.org', key: 'plugins' },
    ];
    const g = groupOutsideSends(
      [extra('multi', ['self', 'relay.url', 'plugins', 'extraHosts'])],
      allowlist,
    );
    expect(g.used[0]?.origins).toEqual(['https://a.example.org', 'wss://b.example.org']);
    expect(reachedAtText(g.used[0] as DataUseRow)).toBe(
      [SELF_ORIGIN_TEXT, 'https://a.example.org', 'wss://b.example.org'].join(', '),
    );
  });
});

describe('groupOutsideSends: the three groups partition the list', () => {
  const allowlists: (readonly AllowlistEntry[])[] = [EMPTY_AL, EXAMPLE_AL, []];
  const keys = [
    'self',
    'source',
    'relay.url',
    'push.senderUrl',
    'tiles',
    'extraHosts',
    'plugins',
    'other',
  ];
  const entry = fc.record({
    id: fc.string({ minLength: 1, maxLength: 12 }),
    hosts: fc.subarray(keys),
  });

  it('every entry appears exactly once, and each group keeps the list order', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(entry, { selector: (e) => e.id, maxLength: 20 }),
        fc.boolean(),
        fc.constantFrom(...allowlists),
        (raw, withDefaults, allowlist) => {
          const list = [...(withDefaults ? LIST : []), ...raw.map((e) => extra(e.id, e.hosts))]
            // the ids stay unique when the defaults are prepended
            .filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i);
          const g = groupOutsideSends(list, allowlist);
          const all = [...ids(g.used), ...ids(g.notSetUp), ...ids(g.notInThisVersion)];
          expect([...all].sort()).toEqual(ids(list).sort());
          const order = new Map(list.map((e, i) => [e.id, i]));
          for (const group of [g.used, g.notSetUp, g.notInThisVersion]) {
            const at = group.map((r) => order.get(r.id) ?? -1);
            expect(at).toEqual([...at].sort((a, b) => a - b));
          }
          for (const r of g.notInThisVersion) expect(FIVE).toContain(r.id);
          for (const r of [...g.used, ...g.notSetUp]) expect(FIVE).not.toContain(r.id);
        },
      ),
    );
  });
});

describe('loadOutsideSends (S1)', () => {
  const answer = (status: number, body: string) => () =>
    Promise.resolve(new Response(body, { status }));

  it("fetches ./outside-sends.json relative to the page, with cache: 'no-cache'", async () => {
    const asked: [unknown, unknown][] = [];
    await loadOutsideSends((input, init) => {
      asked.push([input, init]);
      return Promise.resolve(new Response(JSON.stringify(LIST)));
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.[0]).toBe('./outside-sends.json');
    expect(asked[0]?.[1]).toMatchObject({ cache: 'no-cache' });
  });

  it('returns the served list unchanged, extra entries included', async () => {
    const list = [...LIST, extra('fixture-hostless', [])];
    expect(await loadOutsideSends(answer(200, JSON.stringify(list)))).toEqual(list);
  });

  const first = LIST[0] as OutsideSendsEntry;
  const without = (k: keyof OutsideSendsEntry): unknown => [
    Object.fromEntries(Object.entries(first).filter(([key]) => key !== k)),
  ];
  it.each([
    ['a 404', answer(404, 'not found')],
    ['a 500', answer(500, JSON.stringify(LIST))],
    ['not JSON', answer(200, '[{"id": ')],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
    ['an object, not an array', answer(200, JSON.stringify({ list: LIST }))],
    ['an empty array (an empty page would claim nobody sees anything)', answer(200, '[]')],
    ['an entry that is not an object', answer(200, JSON.stringify([...LIST, 'relay']))],
    ['an entry without id', answer(200, JSON.stringify(without('id')))],
    ['an entry without party', answer(200, JSON.stringify(without('party')))],
    ['an entry without when', answer(200, JSON.stringify(without('when')))],
    ['an entry without reads', answer(200, JSON.stringify(without('reads')))],
    ['an entry without hosts', answer(200, JSON.stringify(without('hosts')))],
    ['an entry without status', answer(200, JSON.stringify(without('status')))],
    ['an entry whose id is not a string', answer(200, JSON.stringify([{ ...first, id: 7 }]))],
    [
      'an entry whose hosts is not an array',
      answer(200, JSON.stringify([{ ...first, hosts: 'source' }])),
    ],
  ])('rejects with the load error on %s, never an empty list', async (_what, fetchFn) => {
    await expect(loadOutsideSends(fetchFn)).rejects.toThrow(LOAD_ERROR);
  });

  it('the load error is the spec’s sentence', () => {
    expect(LOAD_ERROR).toBe("The list of who can see your data couldn't be loaded.");
  });
});

describe('the page text (S3)', () => {
  it('names the groups: "Not set up on this deployment", "Not used by this version", and a distinct used heading', () => {
    expect(GROUP_TITLES.notSetUp).toBe('Not set up on this deployment');
    expect(GROUP_TITLES.notInThisVersion).toBe('Not used by this version');
    expect(GROUP_TITLES.used.trim()).not.toBe('');
    expect(new Set(Object.values(GROUP_TITLES)).size).toBe(3);
  });

  it('says under each group heading what it means (UX2)', () => {
    expect(Object.keys(GROUP_DESCRIPTIONS).sort()).toEqual(Object.keys(GROUP_TITLES).sort());
    expect(GROUP_DESCRIPTIONS.used).toMatch(/can see/i);
    expect(GROUP_DESCRIPTIONS.notSetUp).toMatch(/receive nothing/i);
    expect(GROUP_DESCRIPTIONS.notInThisVersion).toMatch(/never contacts/i);
    expect(new Set(Object.values(GROUP_DESCRIPTIONS)).size).toBe(3);
  });

  it('the lead names the build and says which parties could and which actually can see your data (UX2)', () => {
    expect(LEAD_TEXT).toMatch(/build/i);
    expect(LEAD_TEXT).toMatch(/could see your data/i);
    expect(LEAD_TEXT).toMatch(/actually can/i);
  });

  it('a "not used by this version" row says the app never contacts them, never that it can be turned on (UX1)', () => {
    expect(NOT_IN_THIS_VERSION_STATUS).toMatch(/^Not in this version/);
    expect(NOT_IN_THIS_VERSION_STATUS).toMatch(/never contacts/i);
    expect(NOT_IN_THIS_VERSION_STATUS).not.toMatch(/turn it on/i);
    expect(Object.values(STATUS_TEXT)).not.toContain(NOT_IN_THIS_VERSION_STATUS);
  });

  it('words each status in plain words, one distinct line per status', () => {
    expect(Object.keys(STATUS_TEXT).sort()).toEqual(['browser', 'named-limit', 'opt-in']);
    // Plain words, not the design's "named limit" (UX3).
    expect(STATUS_TEXT['named-limit']).toMatch(/trusted for now/i);
    expect(STATUS_TEXT['named-limit']).not.toMatch(/named limit/i);
    expect(STATUS_TEXT['opt-in']).toMatch(/turn it on/i);
    expect(STATUS_TEXT.browser).toMatch(/browser/i);
    expect(new Set(Object.values(STATUS_TEXT)).size).toBe(3);
  });
});

describe('the data-use page is layout data (S3; DESIGN §15.1)', () => {
  const layout = readJson('defaults/layouts/default.json') as {
    pages: Record<string, { title: string; widgets: unknown[] }>;
    tabs: string[];
    menu: string[];
  };

  it('defaults/layouts/default.json has page data-use, "How we use your data", with the one DataUse widget', () => {
    expect(layout.pages['data-use']).toEqual({
      title: 'How we use your data',
      widgets: [{ id: 'data-use', w: 'DataUse', props: {} }],
    });
  });

  it('is in neither tabs nor menu (it is reached from Settings › Privacy)', () => {
    expect(layout.tabs).not.toContain('data-use');
    expect(layout.menu).not.toContain('data-use');
  });

  it('the built-in widgets register DataUse, and the layout instance names it', () => {
    const names = loadPlugins([{ name: 'app-widgets', register }])
      .widgets()
      .map((w) => w.spec.name);
    expect(names).toContain('DataUse');
    expect(layoutInstances(layout).map((i) => i.w)).toContain('DataUse');
  });
});
