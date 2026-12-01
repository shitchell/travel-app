// The genericness gate (BUILD 6): tracked text may use only allowlisted identifier vocabulary.
//
// It's a total check, not a denylist. Every token in every checked file (and every file path)
// must be allowed:
//   - words (letter runs, whole or else split at camelCase; hex runs of 16+ are hashes and
//     skipped, as are UUIDs, which cairn stamps on every library element's provenance):
//     in base-words.txt or vocabulary.txt, directly or after dropping a common suffix
//     (s, es, ed, d, ing, er, ly);
//   - hosts (in URLs, or bare names under a common TLD), IPv4 addresses, emails and `~name`
//     forms: listed in identifiers.txt (`*.domain` and `*@domain` entries match a whole domain);
//   - absolute home paths (anything under /home, /Users or C:\Users): never allowed.
// Short letter runs (under three letters) can't identify anyone and aren't checked.
//
// A file holding a NUL byte fails unless its extension is a known binary type (BINARY_OK).
// Exempt: tests/fixtures/genericness/** and the third-party notice files *.LICENSE in
// genericness.d/. The lockfile gets the identifier checks only (its hashes aren't words).
//
// Usage: genericness [--staged] [--no-exempt] [--suggest] [--] [path...]
//   no paths:   every tracked and untracked-but-not-ignored file
//   --staged:   staged files (or the given paths), read from the index
//   --no-exempt: check exempt paths too (the gate's own bite tests use it)
//   --suggest:  also print the unknown words and identifiers, one per line, for vocabulary review
// Exit: 0 clean, 1 findings, 2 usage or git error.

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const vocabDir = join(here, 'genericness.d');

const EXEMPT = [
  /^tests\/fixtures\/genericness\//,
  /^scripts\/gates\/genericness\.d\/[^/]+\.LICENSE$/,
];
// Binary formats the gate can't read; any other file holding a NUL byte (UTF-16 text, say) fails.
const BINARY_OK = /\.(png|jpe?g|gif|webp|ico|avif|woff2?|ttf|otf|pdf|zip|gz|tgz)$/i;
const IDENTIFIERS_ONLY = [/(^|\/)pnpm-lock\.yaml$/];
const SUFFIXES = ['s', 'es', 'ed', 'd', 'ing', 'er', 'ly'];
const TLDS =
  'com|org|net|io|dev|app|ai|cloud|co|me|xyz|us|uk|de|eu|fr|nl|tw|ph|jp|cn|ca|au|gg|tech|biz|info';

const HOME_PATH =
  /(?:\/home\/[^/\s'"`)\]]+|\/Users\/[^/\s'"`)\]]+|[A-Za-z]:\\+Users\\+[^\\\s'"`]+)/g;
const URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`)\]]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const DOMAIN = new RegExp(
  `\\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})\\b(?![\\w-]|\\.[\\w-])`,
  'gi',
);
const TILDE = /(?<![\w~])~([A-Za-z][\w-]*)(?=\/)/g;
const HEX = /\b[0-9a-f]{16,}\b/gi; // hashes and shas, not words
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi; // ids, not words
const ESCAPE = /\\[nrt](?=[a-z])/g; // "\necho" in a printf string is "echo"
const LETTERS = /[A-Za-z]+/g;
const WORD_PART = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;

function die(msg) {
  process.stderr.write(`genericness: ${msg}\n`);
  process.exit(2);
}

function readList(name) {
  const set = new Set();
  for (const raw of readFileSync(join(vocabDir, name), 'utf8').split('\n')) {
    const line = raw.replace(/#.*/, '').trim().toLowerCase();
    if (line) set.add(line);
  }
  return set;
}

const words = readList('base-words.txt');
for (const w of readList('vocabulary.txt')) words.add(w);
const identifiers = readList('identifiers.txt');

function wordAllowed(word) {
  if (words.has(word)) return true;
  for (const s of SUFFIXES) {
    if (word.length - s.length >= 3 && word.endsWith(s) && words.has(word.slice(0, -s.length))) {
      return true;
    }
  }
  return false;
}

function hostAllowed(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (identifiers.has(h)) return true;
  const labels = h.split('.');
  for (let i = 1; i < labels.length; i++) {
    if (identifiers.has(`*.${labels.slice(i).join('.')}`)) return true;
  }
  return false;
}

function emailAllowed(email) {
  const e = email.toLowerCase();
  return identifiers.has(e) || identifiers.has(`*@${e.slice(e.indexOf('@') + 1)}`);
}

// Checks one line; returns [{kind, token}], blanking each identifier once judged.
function checkLine(text, { wordsToo }) {
  const found = [];
  let line = text;
  const take = (re, judge) => {
    line = line.replace(re, (m, ...groups) => {
      const verdict = judge(m, groups);
      if (verdict) found.push(verdict);
      return ' ';
    });
  };
  take(HOME_PATH, (m) => ({ kind: 'absolute home path', token: m }));
  take(URL, (m) => {
    let host;
    try {
      host = new globalThis.URL(m).hostname;
    } catch {
      host = m.replace(/^[^:]+:\/\//, '').split(/[/:?#]/)[0] ?? '';
    }
    host = host.replace(/^\[|\]$/g, '');
    if (!host || hostAllowed(host)) return null;
    return { kind: 'host not in identifiers.txt', token: host };
  });
  take(EMAIL, (m) => (emailAllowed(m) ? null : { kind: 'email not in identifiers.txt', token: m }));
  take(IPV4, (m) => (hostAllowed(m) ? null : { kind: 'IP not in identifiers.txt', token: m }));
  take(DOMAIN, (m) => (hostAllowed(m) ? null : { kind: 'host not in identifiers.txt', token: m }));
  take(TILDE, (m) =>
    identifiers.has(m.toLowerCase()) ? null : { kind: '~name not in identifiers.txt', token: m },
  );
  if (wordsToo) {
    line = line.replace(UUID, ' ').replace(HEX, ' ').replace(ESCAPE, ' ');
    for (const run of line.match(LETTERS) ?? []) {
      if (run.length >= 3 && wordAllowed(run.toLowerCase())) continue; // e.g. "MapLibre" whole
      for (const part of run.match(WORD_PART) ?? []) {
        const w = part.toLowerCase();
        if (w.length >= 3 && !wordAllowed(w))
          found.push({ kind: 'word not in vocabulary', token: w });
      }
    }
  }
  return found;
}

function git(args, opts = {}) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  } catch (e) {
    die(`git ${args.join(' ')} failed: ${e.message}`);
  }
}

// ---- arguments
const args = process.argv.slice(2);
let staged = false;
let exempt = true;
let suggest = false;
const paths = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--staged') staged = true;
  else if (a === '--no-exempt') exempt = false;
  else if (a === '--suggest') suggest = true;
  else if (a === '--') (paths.push(...args.slice(i + 1)), (i = args.length));
  else if (a.startsWith('-')) die(`unknown option ${a}`);
  else paths.push(a);
}

const top = git(['rev-parse', '--show-toplevel']).trim();
const toRepoPath = (p) => relative(top, resolve(p)).split('\\').join('/');

let files;
if (paths.length) files = paths.map(toRepoPath);
else if (staged)
  files = git(['-C', top, 'diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']).split(
    '\0',
  );
else
  files = git(['-C', top, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']).split(
    '\0',
  );
files = [...new Set(files.filter(Boolean))].sort();

// ---- content: [text | null for binary or missing]
function content(path) {
  if (staged) {
    const entry = git(['-C', top, 'ls-files', '-s', '--', path]).trim();
    if (!entry) return null;
    const [mode, blob] = entry.split(/\s+/);
    const buf = execFileSync('git', ['-C', top, 'cat-file', 'blob', blob]);
    return mode === '120000' ? buf.toString('utf8') : textOf(buf);
  }
  const abs = join(top, path);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return null; // deleted in the working tree
  }
  if (st.isSymbolicLink()) return readlinkSync(abs);
  if (!st.isFile()) return null;
  return textOf(readFileSync(abs));
}

const BINARY = Symbol('binary');
function textOf(buf) {
  return buf.includes(0) ? BINARY : buf.toString('utf8');
}

// ---- check
const findings = [];
for (const path of files) {
  if (exempt && EXEMPT.some((re) => re.test(path))) continue;
  for (const f of checkLine(path, { wordsToo: true })) findings.push({ path, line: 0, ...f });
  const text = content(path);
  if (text === BINARY) {
    if (!BINARY_OK.test(path)) {
      findings.push({
        path,
        line: 0,
        kind: 'unreadable (binary or not UTF-8) and not a known binary type',
        token: path,
      });
    }
    continue;
  }
  if (text === null) continue;
  const wordsToo = !IDENTIFIERS_ONLY.some((re) => re.test(path));
  text.split('\n').forEach((line, i) => {
    for (const f of checkLine(line, { wordsToo })) findings.push({ path, line: i + 1, ...f });
  });
}

for (const f of findings) {
  const where = f.line ? `${f.path}:${f.line}` : `${f.path} (path)`;
  process.stdout.write(`${where}: ${f.kind}: "${f.token}"\n`);
}
if (suggest && findings.length) {
  const tokens = [...new Set(findings.map((f) => f.token.toLowerCase()))].sort();
  process.stdout.write(`\n# unknown tokens (${tokens.length}):\n${tokens.join('\n')}\n`);
}
if (findings.length) {
  process.stdout.write(
    `genericness: ${findings.length} finding(s) in ${new Set(findings.map((f) => f.path)).size} file(s). ` +
      'Generic words go in scripts/gates/genericness.d/vocabulary.txt, generic hosts in identifiers.txt; ' +
      'owner-specific ones must go.\n',
  );
  process.exit(1);
}
process.stdout.write(`genericness: ${files.length} path(s) clean\n`);
