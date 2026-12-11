// The genericness gate (BUILD 6; build:D20): keep owner-specific material out of tracked text.
//
// It prevents accidents; it isn't a cage. Two rules (build:D20 has the measurements and the why):
//   - identifiers stay a total allowlist: hosts (in URLs, or bare names under a common TLD), IPv4
//     addresses, emails and `~name` forms must be listed in identifiers.txt (`*.domain` and
//     `*@domain` entries match a whole domain; an entry holding `://` is an exact URL and allows
//     that one URL, never its host); absolute home paths (anything under /home, /Users
//     or C:\Users) are never allowed. These are the channels a deployment's details leak through.
//   - words are a denylist of the owner's own terms. A word (a letter run, whole or split at
//     camelCase, also after dropping a common suffix: s, es, ed, d, ing, er, ly) fails only when
//     it is one of the owner-specific words: those in the private lists (travel-data's
//     export-docs.owners and the left side of export-docs.scrub, minus words already in
//     base-words.txt or vocabulary.txt), read live when the private lists are on this machine,
//     and always from genericness.d/deny.sha256, their SHA-256 hashes, committed so CI (which
//     can't see travel-data) checks them too without the repo spelling them out. Before D20 every
//     word had to be on the vocabulary list, and in C0-C11 that blocked 157 Edits and Writes, every
//     one of them on a generic technical word (crc, zlib, regex, nullable...).
// Hex runs of 16+ and UUIDs are skipped; short letter runs (under three letters) aren't checked.
//
// Private lists: --private <dir>, else $TRIP_GENERICNESS_PRIVATE, else
// <main checkout>/../travel-data/docs/design/v0. Missing lists are fine (the hashes still apply).
// When they're present and hold a word deny.sha256 lacks, the run prints a note (it doesn't fail):
// run `genericness --sync-deny` to rewrite deny.sha256 from them.
//
// A file holding a NUL byte fails unless its extension is a known binary type (BINARY_OK).
// Exempt: tests/fixtures/genericness/** and the third-party notice files *.LICENSE in
// genericness.d/. The lockfile gets the identifier checks only (its hashes aren't words).
//
// Usage: genericness [--staged] [--no-exempt] [--suggest] [--private <dir>] [--] [path...]
//        genericness --sync-deny [--private <dir>]
//   no paths:   every tracked and untracked-but-not-ignored file
//   --staged:   staged files (or the given paths), read from the index
//   --no-exempt: check exempt paths too (the gate's own bite tests use it)
//   --suggest:  also print the findings' tokens, one per line
//   --sync-deny: rewrite genericness.d/deny.sha256 from the private lists (which must exist)
// Exit: 0 clean, 1 findings, 2 usage or git error.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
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

const sha256 = (w) => createHash('sha256').update(w).digest('hex');
const DENY_FILE = join(vocabDir, 'deny.sha256');
const PRIVATE_LISTS = ['export-docs.owners', 'export-docs.scrub'];

function readHashes() {
  const set = new Set();
  if (!existsSync(DENY_FILE)) return set;
  for (const raw of readFileSync(DENY_FILE, 'utf8').split('\n')) {
    const line = raw.replace(/#.*/, '').trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(line)) set.add(line);
  }
  return set;
}

/** The owner-specific words in the private lists, or null when the lists aren't here. */
function privateWords(dir) {
  const files = PRIVATE_LISTS.map((f) => join(dir, f)).filter((f) => existsSync(f));
  if (!files.length) return null;
  const out = new Set();
  for (const f of files) {
    for (const raw of readFileSync(f, 'utf8').split('\n')) {
      let line = raw.replace(/#.*/, '');
      if (f.endsWith('.scrub')) line = line.split('=>')[0];
      for (const run of line.match(LETTERS) ?? []) {
        for (const w of [run, ...(run.match(WORD_PART) ?? [])].map((x) => x.toLowerCase())) {
          if (w.length >= 3 && !wordAllowed(w)) out.add(w);
        }
      }
    }
  }
  return out;
}

const denyHashes = readHashes();
function wordDenied(word) {
  if (denyHashes.has(sha256(word))) return true;
  if (wordAllowed(word)) return false; // a known word is never a denied stem plus a suffix
  for (const s of SUFFIXES) {
    if (
      word.length - s.length >= 3 &&
      word.endsWith(s) &&
      denyHashes.has(sha256(word.slice(0, -s.length)))
    )
      return true;
  }
  return false;
}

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
    if (identifiers.has(m.toLowerCase())) return null; // an exact-URL entry: this URL only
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
      const whole = run.toLowerCase();
      if (whole.length >= 3 && wordDenied(whole)) {
        found.push({ kind: 'owner-specific word', token: whole });
        continue;
      }
      for (const part of run.match(WORD_PART) ?? []) {
        const w = part.toLowerCase();
        if (w.length >= 3 && w !== whole && wordDenied(w))
          found.push({ kind: 'owner-specific word', token: w });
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
let syncDeny = false;
let privateDir = process.env.TRIP_GENERICNESS_PRIVATE || '';
const paths = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--staged') staged = true;
  else if (a === '--no-exempt') exempt = false;
  else if (a === '--suggest') suggest = true;
  else if (a === '--sync-deny') syncDeny = true;
  else if (a === '--private') {
    privateDir = args[++i] ?? die('--private needs a directory');
  } else if (a === '--') (paths.push(...args.slice(i + 1)), (i = args.length));
  else if (a.startsWith('-')) die(`unknown option ${a}`);
  else paths.push(a);
}

const top = git(['rev-parse', '--show-toplevel']).trim();
if (!privateDir) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const mainRoot = basename(common) === '.git' ? dirname(common) : common;
  privateDir = join(mainRoot, '..', 'travel-data', 'docs', 'design', 'v0');
}
const live = privateWords(privateDir);
if (syncDeny) {
  if (!live) die(`no private lists (${PRIVATE_LISTS.join(', ')}) in ${privateDir}`);
  const hashes = [...new Set([...live].map(sha256))].sort();
  writeFileSync(
    DENY_FILE,
    '# SHA-256 of each owner-specific word (lowercase), from the private lists in travel-data\n' +
      '# (export-docs.owners, export-docs.scrub). Generated: scripts/gates/genericness --sync-deny.\n' +
      '# Hashes, so CI can check them without this public repo spelling the words out (build:D20).\n' +
      hashes.join('\n') +
      '\n',
  );
  process.stdout.write(
    `genericness: wrote ${hashes.length} hash(es) to ${relative(top, DENY_FILE)}\n`,
  );
  process.exit(0);
}
let behind = 0;
for (const w of live ?? []) {
  const h = sha256(w);
  if (!denyHashes.has(h)) {
    behind++;
    denyHashes.add(h);
  }
}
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
  process.stdout.write(`\n# tokens (${tokens.length}):\n${tokens.join('\n')}\n`);
}
if (behind) {
  process.stdout.write(
    `genericness: note: the private lists hold ${behind} word(s) that deny.sha256 lacks, so CI won't ` +
      'catch them; run scripts/gates/genericness --sync-deny and commit deny.sha256\n',
  );
}
if (findings.length) {
  process.stdout.write(
    `genericness: ${findings.length} finding(s) in ${new Set(findings.map((f) => f.path)).size} file(s). ` +
      'Owner-specific material belongs in travel-data, not here: say "the owner" or "the deployment" instead. ' +
      'A generic host goes in scripts/gates/genericness.d/identifiers.txt.\n',
  );
  process.exit(1);
}
process.stdout.write(`genericness: ${files.length} path(s) clean\n`);
