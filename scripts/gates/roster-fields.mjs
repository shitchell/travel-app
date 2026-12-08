// The roster-fields gate: the mechanical walk over the gate roster (H6: a rule requiring N fields
// needs a check that all N are present).
//
// A roster table is any pipe table whose header has at least one of the five field columns
// (FIELDS below; header text compared case-insensitively after trimming and dropping * _ and
// backticks). Such a table must have all five, and every data row must fill each of them: not
// blank, not a placeholder (PLACEHOLDERS), not saying FLAG. Anywhere in the file, the word FLAG or
// the text "not restated in v51" is a finding too. A file with no roster rows is a finding: a
// check that checked nothing hasn't passed. A pipe inside backticks or escaped as \| doesn't
// separate cells.
//
// Usage: roster-fields [file]   (default .ai/gates.md, from the repository top)
// Exit: 0 no findings, 1 findings, 2 the file is missing or unreadable.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIELDS = ['Defends against', 'Met when', 'Out of scope', 'Cap', 'Legal move'];
// Compared after dropping * _ and backticks and trailing dots, case-insensitively (so `**TBD**`,
// `_—_` and `tbd.` are placeholders too).
const PLACEHOLDERS = new Set(['-', '—', '–', 'tbd', 'todo', '?', 'n/a']);
const bare = (cell) =>
  cell
    .replace(/[*_`]/g, '')
    .replace(/[.\s]+$/, '')
    .trim()
    .toLowerCase();
const FLAG = /\bFLAG\b/;
const NOT_RESTATED = 'not restated in v51';

/** The cells of a table line: split at pipes outside backticks and not escaped. */
function cells(line) {
  const out = [];
  let cur = '';
  let inCode = false;
  const s = line.trim();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '`') {
      inCode = !inCode;
      cur += ch;
    } else if (ch === '|' && !inCode) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  // A leading or trailing pipe leaves an empty edge cell; drop it.
  if (s.startsWith('|')) out.shift();
  if (s.endsWith('|') && !s.endsWith('\\|') && out.length > 0) out.pop();
  return out.map((c) => c.trim());
}

const isTableLine = (line) => line.trim().startsWith('|');
const isSeparator = (line) =>
  isTableLine(line) && cells(line).every((c) => /^:?-+:?$/.test(c)) && cells(line).length > 0;
const norm = (text) => text.replace(/[*_`]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();

function defaultFile() {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return { path: join(top, '.ai/gates.md'), shown: '.ai/gates.md' };
  } catch {
    return { path: '.ai/gates.md', shown: '.ai/gates.md' };
  }
}

const arg = process.argv[2];
const { path, shown } = arg === undefined ? defaultFile() : { path: arg, shown: arg };

let text;
try {
  text = readFileSync(path, 'utf8');
} catch (err) {
  console.error(`roster-fields: cannot read ${shown}: ${err.code ?? err.message}`);
  process.exit(2);
}

const lines = text.split('\n');
const findings = [];
let rows = 0;
let tables = 0;

lines.forEach((line, i) => {
  if (FLAG.test(line)) findings.push(`${shown}:${i + 1}: still says FLAG`);
  if (line.includes(NOT_RESTATED)) {
    findings.push(`${shown}:${i + 1}: still marks a field as not restated`);
  }
});

for (let i = 0; i + 1 < lines.length; i++) {
  if (!isTableLine(lines[i]) || !isSeparator(lines[i + 1])) continue;
  const header = cells(lines[i]).map(norm);
  const col = new Map(FIELDS.map((f) => [f, header.indexOf(f.toLowerCase())]));
  let j = i + 2;
  if ([...col.values()].every((c) => c < 0)) {
    // Not a roster table; skip past it.
    while (j < lines.length && isTableLine(lines[j])) j++;
    i = j - 1;
    continue;
  }
  tables++;
  for (const [f, c] of col) {
    if (c < 0) findings.push(`${shown}:${i + 1}: table lacks column '${f}'`);
  }
  for (; j < lines.length && isTableLine(lines[j]); j++) {
    rows++;
    const row = cells(lines[j]);
    const name = row[0] ?? '';
    for (const [f, c] of col) {
      if (c < 0) continue;
      const v = (row[c] ?? '').trim();
      if (bare(v) === '' || PLACEHOLDERS.has(bare(v))) {
        findings.push(`${shown}:${j + 1}: ${name}: '${f}' is empty`);
      } else if (FLAG.test(v)) {
        findings.push(`${shown}:${j + 1}: ${name}: '${f}' says FLAG`);
      }
    }
  }
  i = j - 1;
}

if (rows === 0) findings.push(`${shown}: no roster rows found: nothing was checked`);

for (const f of findings) console.log(f);
console.log(
  `roster-fields: ${String(rows)} row(s) in ${String(tables)} table(s); ${String(findings.length)} finding(s)`,
);
process.exit(findings.length > 0 ? 1 : 0);
