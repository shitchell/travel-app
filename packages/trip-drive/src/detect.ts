/**
 * `walk`'s finding detectors (chunk 24, issue #24; design:D196): pure functions over a route's
 * accessibility snapshot (the full `ariaSnapshot()` text) or over facts walk collects from the
 * page, so they run without a browser. The app nests the page's own `main` inside the shell's
 * `main`; the snapshot detectors read only the innermost one, the page's content.
 */

export type Rule =
  | 'empty-main'
  | 'context-less-page'
  | 'repeated-text'
  | 'unreachable-page'
  | 'unreachable-pairing'
  | 'raw-id'
  | 'unlabeled-input'
  | 'untappable-link';

/**
 * Where a finding was seen when it isn't the paired app reached by taps: `not-paired` (the
 * not-paired shell and what its taps reach) or `teleported` (a screen opened by its URL so it is
 * checked whatever the taps reach: the pairing screen).
 */
export type Where = 'not-paired' | 'teleported';

export interface Finding {
  rule: Rule;
  route: string;
  detail: string;
  where?: Where;
}

/**
 * The app's known empty-state texts: the host's widget empty state (`HOST_TEXT.empty`) and the
 * shell's no-data text. `empty-main` is structural (see `detectEmptyMain`); these are only an
 * extra signal named in the detail.
 */
export const EMPTY_STATE_TEXTS: readonly string[] = ['Nothing here yet', 'No data yet'];

/** Text this long or longer is content in itself, not a short empty-state or status line. */
export const SHORT_TEXT_MAX = 80;

/** The pairing screen's route. */
export const PAIRING_HASH = '#/pair';

/** One line of an aria snapshot, parsed: `- role "name" [attrs]: text`, with its children. */
export interface SnapNode {
  role: string;
  name: string;
  text: string;
  children: SnapNode[];
}

const LINE = /^(\s*)- (.*)$/;
const QUOTED = /^"((?:[^"\\]|\\.)*)"/;

function unquote(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
    return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** Parses one entry's text (after `- `) into role, name and inline text. */
function parseEntry(body: string): Omit<SnapNode, 'children'> {
  let rest = body;
  // A YAML-quoted key: `'link "a: b"': text` or `'link "a: b"'`.
  const quotedKey = /^'((?:[^']|'')*)'(.*)$/.exec(rest);
  if (quotedKey !== null) {
    const key = (quotedKey[1] ?? '').replace(/''/g, "'");
    const after = quotedKey[2] ?? '';
    return parseEntry(after.startsWith(':') ? `${key}${after}` : key);
  }
  const role = /^[^\s":[]+/.exec(rest)?.[0] ?? '';
  rest = rest.slice(role.length).trimStart();
  let name = '';
  const q = QUOTED.exec(rest);
  if (q !== null) {
    name = unquote(q[0]);
    rest = rest.slice(q[0].length).trimStart();
  }
  while (rest.startsWith('[')) {
    const end = rest.indexOf(']');
    if (end === -1) break;
    rest = rest.slice(end + 1).trimStart();
  }
  const text = rest.startsWith(':') ? unquote(rest.slice(1)) : '';
  return { role, name, text };
}

/** Parses a whole aria snapshot into its top-level nodes. */
export function parseSnapshot(snapshot: string): SnapNode[] {
  const roots: SnapNode[] = [];
  const stack: { indent: number; node: SnapNode }[] = [];
  for (const line of snapshot.split('\n')) {
    const m = LINE.exec(line);
    if (m === null) continue;
    const indent = (m[1] ?? '').length;
    const node: SnapNode = { ...parseEntry(m[2] ?? ''), children: [] };
    while (stack.length > 0 && (stack[stack.length - 1]?.indent ?? 0) >= indent) stack.pop();
    const parent = stack[stack.length - 1]?.node;
    (parent === undefined ? roots : parent.children).push(node);
    stack.push({ indent, node });
  }
  return roots;
}

/** The innermost `main` (one with no `main` inside it), or undefined when there is none. */
export function innermostMain(snapshot: string): SnapNode | undefined {
  const find = (nodes: SnapNode[]): SnapNode | undefined => {
    for (const n of nodes) {
      const inner = find(n.children);
      if (inner !== undefined) return inner;
      if (n.role === 'main') return n;
    }
    return undefined;
  };
  return find(parseSnapshot(snapshot));
}

function isProp(n: SnapNode): boolean {
  return n.role.startsWith('/');
}

/**
 * Roles that only group what they hold: `empty-main` looks inside them. Everything that is not
 * one of these, a heading or a short text block (a list, table, link, input, definition list,
 * button, image...) is content.
 */
const CONTAINER_ROLES = new Set([
  'region',
  'article',
  'group',
  'generic',
  'section',
  'main',
  'document',
  'form',
]);

/** Short text blocks: a paragraph, bare text, a status or alert line. */
const TEXT_ROLES = new Set(['paragraph', 'text', 'status', 'alert', 'note']);

const isEmptyState = (text: string): boolean => EMPTY_STATE_TEXTS.includes(text.trim());

/**
 * Tallies a subtree (skipping nav and headings): `content` counts anything beyond headings and
 * short text, `empty` the known empty-state texts, `short` the other short texts.
 */
function tally(
  nodes: SnapNode[],
  acc = { content: 0, empty: 0, short: 0 },
): { content: number; empty: number; short: number } {
  for (const n of nodes) {
    if (isProp(n) || n.role === 'navigation' || n.role === 'heading') continue;
    if (CONTAINER_ROLES.has(n.role) || TEXT_ROLES.has(n.role)) {
      const text = (n.text !== '' ? n.text : TEXT_ROLES.has(n.role) ? n.name : '').trim();
      if (text !== '') {
        if (isEmptyState(text)) acc.empty++;
        else if (text.length < SHORT_TEXT_MAX) acc.short++;
        else acc.content++;
      }
      tally(n.children, acc);
    } else {
      acc.content++;
    }
  }
  return acc;
}

/**
 * `empty-main`: structurally, the page's main holds no list, table, link (beyond nav), input,
 * definition list or other control: only headings and short text (under `SHORT_TEXT_MAX`
 * characters). The known empty-state texts are named in the detail when present, but rewording
 * them doesn't clear the finding. With
 * `needsContext` (a menu page that is really a record's page, e.g. `#/p/trip`) the finding is
 * `context-less-page` and says the page needs a record context.
 */
export function detectEmptyMain(
  route: string,
  snapshot: string,
  opts: { needsContext?: boolean } = {},
): Finding[] {
  const main = innermostMain(snapshot);
  if (main === undefined) return [];
  const { content, empty, short } = tally(main.children);
  if (content > 0) return [];
  const parts = ['only headings'];
  if (empty > 0) parts.push(`empty-state text (${String(empty)} × a known empty-state text)`);
  if (short > 0) parts.push(`${String(short)} short text block${short === 1 ? '' : 's'}`);
  const what =
    parts.length === 1
      ? 'only headings'
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1] ?? ''}`;
  if (opts.needsContext === true) {
    return [
      {
        rule: 'context-less-page',
        route,
        detail: `the page shows ${what}: it needs a record context (reached from the menu without one)`,
      },
    ];
  }
  return [{ rule: 'empty-main', route, detail: `the page's main holds ${what}, nothing else` }];
}

/**
 * A collection's index page (`#/c/<collection>`, not a record's) whose collection has no records
 * in the folded data: its empty state is right, so `empty-main` skips it (review F3).
 */
export function isEmptyCollectionIndex(hash: string, counts: Record<string, number>): boolean {
  const collection = /^#\/c\/([^/]+)$/.exec(hash)?.[1];
  return collection !== undefined && counts[decodeURIComponent(collection)] === 0;
}

/** Text with at least two letters (a dash or a digit repeated is not a finding). */
const nonTrivial = (text: string): boolean => (text.match(/\p{L}/gu) ?? []).length >= 2;

/**
 * The text a block shows: its inline text, or for a leaf (no children but props) its name. A
 * container's name (a list labelled by the heading above it) is not shown again, so it is ''.
 */
function shownText(n: SnapNode): string {
  if (n.text !== '') return n.text.trim();
  return n.children.every(isProp) ? n.name.trim() : '';
}

/**
 * `repeated-text`: the same non-trivial text shown by adjacent blocks (siblings) of the page's
 * main. An input named by the text beside it (a task's checkbox and its label) is that text's
 * label, not a second showing of it, so input controls don't count toward a run.
 */
export function detectRepeatedText(route: string, snapshot: string): Finding[] {
  const main = innermostMain(snapshot);
  if (main === undefined) return [];
  const out: Finding[] = [];
  const visit = (nodes: SnapNode[]): void => {
    const blocks = nodes.filter((n) => !isProp(n));
    let i = 0;
    while (i < blocks.length) {
      const text = shownText(blocks[i] as SnapNode);
      let j = i + 1;
      while (j < blocks.length && shownText(blocks[j] as SnapNode) === text) j++;
      const shown = blocks.slice(i, j).filter((n) => !INPUT_ROLES.has(n.role)).length;
      if (shown > 1 && nonTrivial(text)) {
        out.push({
          rule: 'repeated-text',
          route,
          detail: `"${text}" appears in ${String(shown)} adjacent blocks`,
        });
      }
      i = j;
    }
    for (const n of blocks) visit(n.children);
  };
  visit(main.children);
  return out;
}

/** `unreachable-page`: each registered page no tap path from home reached. */
export function detectUnreachablePages(registered: string[], reached: string[]): Finding[] {
  const seen = new Set(reached);
  return registered
    .filter((hash) => !seen.has(hash))
    .map((hash) => ({
      rule: 'unreachable-page' as const,
      route: hash,
      detail: `the app registers ${hash}, but no tap path from home reaches it`,
    }));
}

/** `unreachable-pairing`: from the not-paired shell (`#/`), no tap reached the pairing screen. */
export function detectUnreachablePairing(reachedFromUnpaired: string[]): Finding[] {
  if (reachedFromUnpaired.includes(PAIRING_HASH)) return [];
  return [
    {
      rule: 'unreachable-pairing',
      route: '#/',
      detail: `no tap from the not-paired shell reaches the pairing screen (${PAIRING_HASH})`,
    },
  ];
}

function hasDisplayName(record: Record<string, unknown>): boolean {
  return ['name', 'title'].some((k) => typeof record[k] === 'string' && record[k] !== '');
}

/** An id that is one plain word: no dot, dash, digit or `~` sets it apart from prose. */
const BARE_WORD = /^\p{Ll}+$/u;

/** Where `raw-id` splits text into candidate ids: anything but letters, digits and `._~#-`. */
const ID_SPLIT = /[^\p{L}\p{N}._~#-]+/u;

/** The candidate ids in a text: split on `ID_SPLIT`, a sentence's trailing full stops trimmed. */
export function idTokens(text: string): string[] {
  return text
    .split(ID_SPLIT)
    .map((t) => t.replace(/\.+$/, ''))
    .filter((t) => t !== '');
}

/**
 * The collections the app and the fold write themselves: their keys are machine keys, not names,
 * so `raw-id` skips their pages (chunk 31 B6). The same list as the app's `MACHINE_COLLECTIONS`
 * (`packages/app/src/names.ts`); trip-drive doesn't depend on the app or core.
 */
export const MACHINE_COLLECTIONS: readonly string[] = ['ops', 'quarantine', 'watermark', 'clock'];

/** Whether `route` is a machine collection's page or one of its records' (`#/[safe/]c/<c>[/…]`). */
export function isMachineCollectionRoute(route: string): boolean {
  const m = /^#\/(?:safe\/)?c\/([^/]+)(?:\/|$)/.exec(route);
  return m !== null && MACHINE_COLLECTIONS.includes(m[1] ?? '');
}

/** Whether `n` is a term reading exactly "ID". */
const isIdTerm = (n: SnapNode | undefined): boolean =>
  n !== undefined && n.role === 'term' && (n.text.trim() || n.name.trim()) === 'ID';

/**
 * `raw-id`: visible text in the page's main that is the id of a record with a name or title, or
 * a link whose whole text is a collection id with a `-` or `.` in it ("phrase-categories": a raw
 * name in place of a label). A definition after an "ID" term is the id shown as an id, not raw. `collections` is the folded data's collection names.
 */
export function detectRawIds(
  route: string,
  snapshot: string,
  records: Record<string, Record<string, unknown>>,
  collections: readonly string[] = [],
): Finding[] {
  if (isMachineCollectionRoute(route)) return [];
  const main = innermostMain(snapshot);
  if (main === undefined) return [];
  const found = new Set<string>();
  const rawCollections = new Set<string>();
  const visit = (nodes: SnapNode[]): void => {
    let prev: SnapNode | undefined;
    for (const n of nodes) {
      if (isProp(n)) continue;
      const after = prev;
      prev = n;
      // The id shown as the id, labelled so (a record page's "ID" term, chunk 31 UX31-2), is not
      // an id in place of a name.
      if (n.role === 'definition' && isIdTerm(after)) continue;
      if (n.role === 'link' && /[-.]/.test(n.name) && collections.includes(n.name.trim())) {
        rawCollections.add(n.name.trim());
      }
      for (const text of [n.name, n.text]) {
        const whole = text.trim();
        for (const token of idTokens(text)) {
          const record = Object.hasOwn(records, token) ? records[token] : undefined;
          if (record === undefined || !hasDisplayName(record)) continue;
          // A one-word id (kit `sleep`) inside longer text is the word, not the id ("Plain sleep
          // mask"); it is an id shown raw only when it is the block's whole text.
          if (BARE_WORD.test(token) && token !== whole) continue;
          found.add(token);
        }
      }
      visit(n.children);
    }
  };
  visit(main.children);
  return [
    ...[...found].map((id) => ({
      rule: 'raw-id' as const,
      route,
      detail: `shows the record id "${id}" where the record has a name or title`,
    })),
    ...[...rawCollections].map((name) => ({
      rule: 'raw-id' as const,
      route,
      detail: `a link's whole text is the collection id "${name}", not a label`,
    })),
  ];
}

/** The input roles `unlabeled-input` checks. */
export const INPUT_ROLES = new Set([
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'spinbutton',
  'slider',
]);

/** What walk knows of an input: its accessible name and description, and DOM facts. */
export interface InputFacts {
  role: string;
  name: string;
  description: string;
  /** The `type` attribute (`password`...), '' when not an `<input>` or unset. */
  type?: string;
  /** The `name` attribute, '' when unset. */
  nameAttr?: string;
  /** Visible help text near the field (beside it in its block, or a text block next to it). */
  help?: string;
}

/**
 * A field that takes a secret: `type=password`, or an accessible name or `name` attribute that
 * says token, key, secret, payload or PAT. `pat` is matched as a word, so "path" doesn't count.
 */
export function isSecretLike(input: InputFacts): boolean {
  if ((input.type ?? '').toLowerCase() === 'password') return true;
  return [input.name, input.nameAttr ?? ''].some((s) =>
    /token|key|secret|payload|\bpat\b/i.test(s),
  );
}

/**
 * `unlabeled-input`: an input with no accessible name; or whose name is one bare word with no
 * accessible description (a "Token" field that doesn't say what token); or a secret-like field
 * (`isSecretLike`) with no accessible description and no visible help text near it (a "Token
 * payload" field that doesn't say what to paste or where to get it).
 */
export function detectUnlabeledInputs(route: string, inputs: InputFacts[]): Finding[] {
  const out: Finding[] = [];
  for (const input of inputs) {
    if (!INPUT_ROLES.has(input.role)) continue;
    const name = input.name.trim();
    const described = input.description.trim() !== '';
    if (name === '') {
      out.push({
        rule: 'unlabeled-input',
        route,
        detail: `a ${input.role} with no accessible name`,
      });
    } else if (!/\s/.test(name) && !described) {
      out.push({
        rule: 'unlabeled-input',
        route,
        detail: `${input.role} "${name}": a bare one-word name with no description`,
      });
    } else if (isSecretLike(input) && !described && (input.help ?? '').trim() === '') {
      out.push({
        rule: 'unlabeled-input',
        route,
        detail: `${input.role} "${name}" takes a secret but has no description and no help text near it`,
      });
    }
  }
  return out;
}

/** `untappable-link`: a link walk saw but could not tap (an accessibility problem in itself). */
export function detectUntappableLink(route: string, name: string, why: string): Finding {
  return { rule: 'untappable-link', route, detail: `link "${name}" could not be tapped: ${why}` };
}
