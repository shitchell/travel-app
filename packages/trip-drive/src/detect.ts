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
  | 'unlabeled-input';

export interface Finding {
  rule: Rule;
  route: string;
  detail: string;
}

/** The app's empty-state texts (a widget with nothing to show). */
export const EMPTY_STATE_TEXTS: readonly string[] = ['Nothing here yet'];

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

/** Roles that are content in themselves, whatever their text. */
const CONTENT_ROLES = new Set([
  'link',
  'button',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'switch',
  'slider',
  'spinbutton',
  'img',
  'cell',
  'rowheader',
  'columnheader',
  'gridcell',
  'option',
  'tab',
  'menuitem',
]);

const isEmptyState = (text: string): boolean => EMPTY_STATE_TEXTS.includes(text.trim());

/** Counts a subtree's content (skipping headings and nav) and its empty-state texts. */
function tally(
  nodes: SnapNode[],
  acc = { content: 0, empty: 0 },
): { content: number; empty: number } {
  for (const n of nodes) {
    if (isProp(n) || n.role === 'navigation') continue;
    if (n.role === 'heading') continue;
    if (CONTENT_ROLES.has(n.role)) acc.content++;
    else if (n.text !== '' && isEmptyState(n.text)) acc.empty++;
    else if (n.text.trim() !== '') acc.content++;
    tally(n.children, acc);
  }
  return acc;
}

/**
 * `empty-main`: the page's main holds nothing but headings and empty-state text. With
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
  const { content, empty } = tally(main.children);
  if (content > 0) return [];
  const what =
    empty > 0
      ? `only headings and empty-state text (${String(empty)} × "${EMPTY_STATE_TEXTS.join('" / "')}")`
      : 'only headings';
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

/** `raw-id`: visible text in the page's main that is the id of a record with a name or title. */
export function detectRawIds(
  route: string,
  snapshot: string,
  records: Record<string, Record<string, unknown>>,
): Finding[] {
  const main = innermostMain(snapshot);
  if (main === undefined) return [];
  const found = new Set<string>();
  const visit = (nodes: SnapNode[]): void => {
    for (const n of nodes) {
      if (isProp(n)) continue;
      for (const text of [n.name, n.text]) {
        const whole = text.trim();
        for (const token of text.split(/[\s,;:()]+/)) {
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
  return [...found].map((id) => ({
    rule: 'raw-id' as const,
    route,
    detail: `shows the record id "${id}" where the record has a name or title`,
  }));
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

/**
 * `unlabeled-input`: an input with no accessible name, or whose name is one bare word with no
 * accessible description (a "Token" field that doesn't say what token).
 */
export function detectUnlabeledInputs(
  route: string,
  inputs: { role: string; name: string; description: string }[],
): Finding[] {
  const out: Finding[] = [];
  for (const input of inputs) {
    if (!INPUT_ROLES.has(input.role)) continue;
    const name = input.name.trim();
    if (name === '') {
      out.push({
        rule: 'unlabeled-input',
        route,
        detail: `a ${input.role} with no accessible name`,
      });
    } else if (!/\s/.test(name) && input.description.trim() === '') {
      out.push({
        rule: 'unlabeled-input',
        route,
        detail: `${input.role} "${name}": a bare one-word name with no description`,
      });
    }
  }
  return out;
}
