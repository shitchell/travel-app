// export-docs: generates docs/ from the design's DESIGN.md and GLOSSARY.md (stage 0 step 3, F-05).
//
// Usage: export-docs [--owner <name>]... [--out <dir>] [<source dir>]
//   <source dir>  holds DESIGN.md and GLOSSARY.md (symlinks are followed). Default:
//                 ../travel-data/docs/design/v0, relative to the main checkout, so a worktree
//                 resolves the same sibling data repo.
//   --owner       an owner name to replace with "the owner" (repeatable). Names are also read from
//                 <source dir>/export-docs.owners (one per line, # comments), so they never need
//                 to be written into this repo.
//                 <source dir>/export-docs.scrub, if present, maps other identifying text (say, the
//                 places of a real trip) to generic text: one `<text> => <replacement>` per line
//                 (# comment lines; an empty replacement deletes). It stays with the private source.
//   --out         output directory (default: <repo>/docs)
//
// Scrubbing:
//   - export-docs.scrub entries are replaced first: exact and case-sensitive, whole words at the
//     edges, the longest <text> winning where two overlap;
//   - owner names (case-insensitive, whole words; "Name's" too) become "the owner" ("The owner"
//     at a sentence or cell start);
//   - references to the private design docs (DECISIONS, DEPLOY, BUILD, VERSIONING) are removed:
//     a parenthetical naming one goes, otherwise the prose sentence naming one goes, and a line
//     left empty goes;
//   - DESIGN-v*.md becomes DESIGN.md (the exported name); trailing whitespace is trimmed.
// Anything left over (a reference in a table, a name the rules missed, a scrub <text> in any case) fails the export (exit 1),
// so the rules are fixed rather than docs/ being hand-edited. Exit 2 on usage errors.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const FILES = ['DESIGN.md', 'GLOSSARY.md'];
const PRIVATE = 'DECISIONS|DEPLOY|BUILD|VERSIONING';
// `DECISIONS-v*.md`, `DEPLOY-v12.md`, `v0/VERSIONING.md`, `DECISIONS-*.md`, DECISIONS-v12, ...
const REF = new RegExp(
  `\`?(?:v\\d+/)?\\b(?:${PRIVATE})(?:(?:-[\\w*]+)?\\.md\\b|-v?[\\d*]+\\b|-\\*)\`?`,
  'g',
);
const hasRef = (s) => new RegExp(REF.source).test(s);

function die(msg, code = 2) {
  process.stderr.write(`export-docs: ${msg}\n`);
  process.exit(code);
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();

// ---- arguments
const owners = [];
let out = '';
let src = '';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--owner') owners.push(argv[++i] ?? die('--owner needs a name'));
  else if (a === '--out') out = argv[++i] ?? die('--out needs a directory');
  else if (a.startsWith('-')) die(`unknown option ${a}`);
  else if (src) die('more than one source dir');
  else src = a;
}
const top = git('rev-parse', '--show-toplevel');
if (!src) {
  const mainCheckout = dirname(resolve(top, git('rev-parse', '--git-common-dir')));
  src = resolve(mainCheckout, '../travel-data/docs/design/v0');
}
src = resolve(src);
out = resolve(out || join(top, 'docs'));
for (const f of FILES) if (!existsSync(join(src, f))) die(`${join(src, f)} not found`);

const ownersFile = join(src, 'export-docs.owners');
if (existsSync(ownersFile)) {
  for (const raw of readFileSync(ownersFile, 'utf8').split('\n')) {
    const name = raw.replace(/#.*/, '').trim();
    if (name) owners.push(name);
  }
}
if (!owners.length) die(`no owner names: pass --owner <name> or write ${ownersFile}`);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Word guards only where the edge is a word character, so `"name": "X"` entries work too.
const word = (s) =>
  `${/^\w/.test(s) ? '(?<![\\w-])' : ''}${esc(s)}${/\w$/.test(s) ? '(?![\\w-])' : ''}`;

const scrubMap = new Map();
const scrubFile = join(src, 'export-docs.scrub');
if (existsSync(scrubFile)) {
  readFileSync(scrubFile, 'utf8')
    .split('\n')
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const m = /^(.*?)\s*=>\s*(.*)$/.exec(line);
      if (!m || !m[1]) die(`${scrubFile}:${i + 1}: expected '<text> => <replacement>'`);
      scrubMap.set(m[1], m[2]);
    });
}
const scrubKeys = [...scrubMap.keys()].sort((a, b) => b.length - a.length);
const SCRUB = scrubKeys.length ? new RegExp(scrubKeys.map(word).join('|'), 'g') : null;
const SCRUB_LEFT = scrubKeys.length ? new RegExp(scrubKeys.map(word).join('|'), 'i') : null;
const scrubLocal = (line) => (SCRUB ? line.replace(SCRUB, (m) => scrubMap.get(m)) : line);
const OWNER = new RegExp(`(?<![\\w-])(?:${owners.map(esc).join('|')})('s)?(?![\\w-])`, 'gi');

// ---- transforms
const PREFIX = /^(\s*(?:>\s*)*(?:(?:[-*+]|\d+\.)\s+)?)(.*)$/;

function dropRefParens(text) {
  // Removes the innermost parenthetical naming a private doc, repeatedly.
  let s = text;
  for (;;) {
    const m = /\(([^()]*)\)/g;
    let hit = null;
    for (let r = m.exec(s); r; r = m.exec(s)) {
      if (hasRef(r[1] ?? '')) {
        hit = r;
        break;
      }
    }
    if (!hit) return s;
    const start = hit.index > 0 && s[hit.index - 1] === ' ' ? hit.index - 1 : hit.index;
    s = s.slice(0, start) + s.slice(hit.index + hit[0].length);
  }
}

function dropRefSentences(body) {
  const sentences = body.split(/(?<=[.!?]["'”)*`]*)\s+(?=[A-Z*`"([_])/);
  return sentences.filter((s) => !hasRef(s)).join(' ');
}

function ownerToThe(line) {
  return line.replace(OWNER, (m, poss, offset) => {
    const before = line.slice(0, offset);
    const start =
      /^\s*(?:>\s*)*(?:(?:[-*+]|\d+\.)\s+)?(?:\*\*)?$/.test(before) ||
      /[.!?]["'”)*`]*\s+(?:\*\*)?$/.test(before) ||
      /\|\s*$/.test(before);
    return `${start ? 'The' : 'the'} owner${poss ? "'s" : ''}`;
  });
}

function scrub(text) {
  const lines = [];
  let fence = false;
  for (const raw of text.split('\n')) {
    let line = scrubLocal(raw);
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    line = line.replace(/`?DESIGN-v\*\.md`?/g, (m) => m.replace('DESIGN-v*.md', 'DESIGN.md'));
    if (hasRef(line)) {
      line = dropRefParens(line);
      const isProse = !fence && !/^\s*\|/.test(line) && !/^\s*#/.test(line);
      if (isProse && hasRef(line)) {
        const [, prefix = '', body = ''] = PREFIX.exec(line) ?? [];
        const kept = dropRefSentences(body);
        if (!kept.trim()) continue; // the whole line was about a private doc
        line = prefix + kept;
      }
    }
    lines.push(ownerToThe(line).trimEnd()); // no trailing whitespace
  }
  return lines.join('\n');
}

// ---- run
mkdirSync(out, { recursive: true });
const leftovers = [];
for (const f of FILES) {
  const result = scrub(readFileSync(join(src, f), 'utf8'));
  result.split('\n').forEach((line, i) => {
    if (hasRef(line) || new RegExp(OWNER.source, 'i').test(line) || SCRUB_LEFT?.test(line)) {
      leftovers.push(`${f}:${i + 1}: ${line.trim()}`);
    }
  });
  const header = `<!-- Generated by scripts/export-docs from ${f}; never edit by hand: regenerate. -->\n\n`;
  writeFileSync(join(out, f), header + result);
}
if (leftovers.length) {
  process.stderr.write(`export-docs: left over after scrubbing (fix the source or the rules):\n`);
  process.stderr.write(leftovers.map((l) => `  ${l}`).join('\n') + '\n');
  process.exit(1);
}
process.stdout.write(`export-docs: wrote ${FILES.map((f) => join(out, f)).join(', ')}\n`);
