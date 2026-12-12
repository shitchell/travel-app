/**
 * `walk`'s finding detectors (chunk 24 part 1; design:D196): pure functions over a route's
 * accessibility snapshot (the full `ariaSnapshot()` text `session.screen()` prints first) or over
 * facts walk collects from the page, so they run without a browser. Each finding is
 * `{ rule, route, detail }`. The snapshots below are the app's real output on the e2e fixture data
 * (2026-12-11), trimmed: the app nests the page's own `main` inside the shell's `main`, and only
 * the innermost one is the page's content.
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_STATE_TEXTS,
  detectEmptyMain,
  detectRawIds,
  detectRepeatedText,
  detectUnlabeledInputs,
  detectUnreachablePages,
  detectUnreachablePairing,
  PAIRING_HASH,
  type Finding,
} from './detect.js';

const lines = (...l: string[]): string => l.join('\n');

const SHELL_TOP = [
  '- document:',
  '  - main:',
  '    - heading "Trip" [level=1]',
  '    - navigation "Menu":',
  '      - list:',
  '        - listitem:',
  '          - link "Home":',
  '            - /url: "#/p/home"',
  '        - listitem:',
  '          - link "Trips":',
  '            - /url: "#/p/trips"',
  '        - listitem:',
  '          - link "Trip":',
  '            - /url: "#/p/trip"',
  '    - main:',
];
const SHELL_BOTTOM = ['    - button "Export outbox"'];
const page = (...main: string[]): string => lines(...SHELL_TOP, ...main, ...SHELL_BOTTOM);

/** The past trip with nothing listed: a heading and two empty states. */
const PAST_TRIP = page(
  '      - region "Harbor visit":',
  '        - heading "Harbor visit" [level=2]',
  '        - paragraph: Nothing here yet',
  '        - paragraph: Nothing here yet',
);
/** The menu's Trip page with no trip chosen: same shape, page heading "Trip" (as the shell's h1). */
const TRIP_MENU_PAGE = page(
  '      - region "Trip":',
  '        - heading "Trip" [level=2]',
  '        - paragraph: Nothing here yet',
  '        - paragraph: Nothing here yet',
);
const HOME = page(
  '      - region "Home":',
  '        - heading "Home" [level=2]',
  '        - list "Trips":',
  '          - listitem:',
  '            - link "Harbor visit":',
  '              - /url: "#/t/2026-11-harbor-visit"',
  '            - text: 2026-11-06 – 2026-11-12',
);

const rules = (fs: Finding[]): string[] => fs.map((f) => f.rule);

describe('EMPTY_STATE_TEXTS', () => {
  it("includes the app's empty-state text 'Nothing here yet'", () => {
    expect(EMPTY_STATE_TEXTS).toContain('Nothing here yet');
  });
});

describe('detectEmptyMain', () => {
  it('flags a main holding only a heading and empty-state text (the past trip page)', () => {
    const fs = detectEmptyMain('#/t/2026-11-harbor-visit', PAST_TRIP);
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ rule: 'empty-main', route: '#/t/2026-11-harbor-visit' });
    expect(typeof fs[0]?.detail).toBe('string');
    expect(fs[0]?.detail.length).toBeGreaterThan(0);
  });

  it("does not count the shell's heading, menu or Export button as the page's content", () => {
    // The outer main has a nav full of links; the page is still empty.
    expect(rules(detectEmptyMain('#/p/trip', TRIP_MENU_PAGE))).toEqual(['empty-main']);
  });

  it('does not flag a page whose main lists real content (home with a trip link)', () => {
    expect(detectEmptyMain('#/p/home', HOME)).toEqual([]);
  });

  it('does not flag a page with an empty state beside real content', () => {
    const mixed = page(
      '      - region "Harbor visit":',
      '        - heading "Harbor visit" [level=2]',
      '        - paragraph: Nothing here yet',
      '        - list "Tasks":',
      '          - listitem:',
      '            - checkbox "Pack the bag"',
    );
    expect(detectEmptyMain('#/t/2026-11-harbor-visit', mixed)).toEqual([]);
  });

  it('with needsContext, flags the page as context-less: the detail says it needs a record context', () => {
    const fs = detectEmptyMain('#/p/trip', TRIP_MENU_PAGE, { needsContext: true });
    expect(fs).toHaveLength(1);
    expect(fs[0]?.route).toBe('#/p/trip');
    expect(['empty-main', 'context-less-page']).toContain(fs[0]?.rule);
    expect(fs[0]?.detail).toMatch(/context/i);
  });
});

describe('detectRepeatedText', () => {
  it("flags the same text in two adjacent blocks of main (the trip page's two empty states)", () => {
    const fs = detectRepeatedText('#/t/2026-11-harbor-visit', PAST_TRIP);
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ rule: 'repeated-text', route: '#/t/2026-11-harbor-visit' });
    expect(fs[0]?.detail).toContain('Nothing here yet');
  });

  it("does not pair main's heading with the shell's h1 of the same text ('Trip')", () => {
    const fs = detectRepeatedText('#/p/trip', TRIP_MENU_PAGE);
    expect(fs).toHaveLength(1);
    expect(fs[0]?.detail).toContain('Nothing here yet');
  });

  it('does not flag distinct adjacent texts', () => {
    expect(detectRepeatedText('#/p/home', HOME)).toEqual([]);
  });

  it('does not flag trivial repeated text (a dash, a digit)', () => {
    const trivial = page(
      '      - region "Stats":',
      '        - heading "Stats" [level=2]',
      '        - paragraph: –',
      '        - paragraph: –',
      '        - paragraph: "1"',
      '        - paragraph: "1"',
    );
    expect(detectRepeatedText('#/p/stats', trivial)).toEqual([]);
  });

  it('does not flag the same text in two non-adjacent blocks', () => {
    const apart = page(
      '      - region "Harbor visit":',
      '        - heading "Harbor visit" [level=2]',
      '        - paragraph: Nothing here yet',
      '        - list "Tasks":',
      '          - listitem:',
      '            - checkbox "Pack the bag"',
      '        - paragraph: Nothing here yet',
    );
    expect(detectRepeatedText('#/t/2026-11-harbor-visit', apart)).toEqual([]);
  });

  it("does not flag a checkbox beside the text that labels it (a task's tick and its text)", () => {
    const task = page(
      '      - region "Lake visit":',
      '        - list "Tasks":',
      '          - listitem:',
      '            - checkbox "Charge every device"',
      '            - text: Charge every device',
    );
    expect(detectRepeatedText('#/t/2029-04-lake-visit', task)).toEqual([]);
  });

  it('still flags two text blocks repeating beside a checkbox of the same name', () => {
    const twice = page(
      '      - region "Lake visit":',
      '        - list "Tasks":',
      '          - listitem:',
      '            - checkbox "Charge every device"',
      '            - text: Charge every device',
      '            - text: Charge every device',
    );
    expect(rules(detectRepeatedText('#/t/2029-04-lake-visit', twice))).toEqual(['repeated-text']);
  });
});

describe('detectUnreachablePages', () => {
  it('flags a registered page no tap path reached (diagnostics), with that page as the route', () => {
    const fs = detectUnreachablePages(
      ['#/p/home', '#/p/trips', '#/p/diagnostics'],
      ['#/p/home', '#/p/trips', '#/t/2026-11-harbor-visit'],
    );
    expect(fs).toEqual([
      expect.objectContaining({ rule: 'unreachable-page', route: '#/p/diagnostics' }),
    ]);
    expect(fs[0]?.detail.length).toBeGreaterThan(0);
  });

  it('flags nothing when every registered page was reached', () => {
    expect(detectUnreachablePages(['#/p/home', '#/p/trips'], ['#/p/trips', '#/p/home'])).toEqual(
      [],
    );
  });
});

describe('detectUnreachablePairing', () => {
  it("is '#/pair'", () => {
    expect(PAIRING_HASH).toBe('#/pair');
  });

  it('flags the not-paired shell when no tap from it reaches the pairing screen', () => {
    const fs = detectUnreachablePairing(['#/']);
    expect(fs).toEqual([expect.objectContaining({ rule: 'unreachable-pairing', route: '#/' })]);
    expect(fs[0]?.detail.length).toBeGreaterThan(0);
  });

  it('flags nothing when a tap from the not-paired shell reached the pairing screen', () => {
    expect(detectUnreachablePairing(['#/', '#/pair'])).toEqual([]);
  });
});

describe('detectRawIds', () => {
  const records = {
    'kit.bag.main': { name: 'Main bag' },
    'generic.lamp-small': { title: 'Small lamp' },
    'note.untitled': { text: 'no name or title field' },
  };

  it('flags visible text that is the id of a record which has a name', () => {
    const snap = page(
      '      - region "Kits":',
      '        - heading "Kits" [level=2]',
      '        - list:',
      '          - listitem: kit.bag.main',
    );
    const fs = detectRawIds('#/c/kits', snap, records);
    expect(fs).toEqual([
      expect.objectContaining({
        rule: 'raw-id',
        route: '#/c/kits',
        detail: expect.stringContaining('kit.bag.main') as string,
      }),
    ]);
  });

  it('flags an id shown in place of a title field, as a link name too', () => {
    const snap = page(
      '      - region "Models":',
      '        - link "generic.lamp-small":',
      '          - /url: "#/r/models/generic.lamp-small"',
    );
    expect(rules(detectRawIds('#/c/models', snap, records))).toEqual(['raw-id']);
  });

  it('does not flag the id of a record with no name or title field', () => {
    const snap = page('      - region "Notes":', '        - paragraph: note.untitled');
    expect(detectRawIds('#/c/notes', snap, records)).toEqual([]);
  });

  it('does not flag ids that appear only in link URLs, nor names shown properly', () => {
    const snap = page(
      '      - region "Kits":',
      '        - link "Main bag":',
      '          - /url: "#/r/kits/kit.bag.main"',
    );
    expect(detectRawIds('#/c/kits', snap, records)).toEqual([]);
  });

  it('does not flag a one-word id inside longer text (kit "sleep" in "Plain sleep mask")', () => {
    const snap = page(
      '      - region "Trip":',
      '        - list "Sleep kit":',
      '          - listitem: Sleep mask Plain sleep mask',
    );
    expect(detectRawIds('#/t/2026-09-coast-walk', snap, { sleep: { name: 'Sleep kit' } })).toEqual(
      [],
    );
  });

  it('flags a one-word id that is the whole text of a block or link', () => {
    const snap = page(
      '      - region "Kits":',
      '        - link "sleep":',
      '          - /url: "#/c/kits/sleep"',
    );
    expect(rules(detectRawIds('#/c/kits', snap, { sleep: { name: 'Sleep kit' } }))).toEqual([
      'raw-id',
    ]);
  });
});

describe('detectUnlabeledInputs', () => {
  it('flags a textbox with no accessible name', () => {
    const fs = detectUnlabeledInputs('#/pair', [{ role: 'textbox', name: '', description: '' }]);
    expect(fs).toEqual([expect.objectContaining({ rule: 'unlabeled-input', route: '#/pair' })]);
  });

  it('flags a combobox and a checkbox with no accessible name', () => {
    const fs = detectUnlabeledInputs('#/p/settings', [
      { role: 'combobox', name: '', description: '' },
      { role: 'checkbox', name: '', description: '' },
    ]);
    expect(rules(fs)).toEqual(['unlabeled-input', 'unlabeled-input']);
  });

  it("flags a bare one-word name with no description ('Token')", () => {
    const fs = detectUnlabeledInputs('#/pair', [
      { role: 'textbox', name: 'Token', description: '' },
    ]);
    expect(fs).toHaveLength(1);
    expect(fs[0]?.detail).toContain('Token');
  });

  it('does not flag a one-word name that has a description', () => {
    expect(
      detectUnlabeledInputs('#/pair', [
        {
          role: 'textbox',
          name: 'Token',
          description: 'Paste the code shown on your other device',
        },
      ]),
    ).toEqual([]);
  });

  it('does not flag a descriptive multi-word name, nor non-input roles with no name', () => {
    expect(
      detectUnlabeledInputs('#/p/settings', [
        { role: 'textbox', name: 'Settings JSON', description: '' },
        { role: 'button', name: '', description: '' },
      ]),
    ).toEqual([]);
  });
});
