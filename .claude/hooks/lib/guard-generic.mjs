// guard-generic (BUILD 7.2, PreToolUse Edit|Write; travel-app only): runs the genericness gate
// (scripts/gates/genericness.mjs: the identifier allowlist and the owner-word denylist, build:D20,
// with its own exemptions) on the text an Edit or
// Write would leave in a travel-app file, and denies it when that adds a finding. The target
// tree's own copy of the gate runs, on a scratch copy of the file at the same repo path.

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { Deny, cwdOf, editTarget, existingDir, git, guard, repoInfo } from './hook.mjs';
import { resolvePath } from './shell.mjs';

const isString = (v) => typeof v === 'string';

/** The file's text after the Edit/Write, or a Deny when the input is malformed. */
function newText(input, abs) {
  const ti = input.tool_input;
  if (input.tool_name === 'Write') {
    if (!isString(ti.content))
      throw new Deny('malformed hook input (a Write without string content); failing closed');
    return ti.content;
  }
  if (!isString(ti.old_string) || !isString(ti.new_string)) {
    throw new Deny('malformed hook input (an Edit without old_string/new_string); failing closed');
  }
  if (!existsSync(abs)) return null;
  const old = readFileSync(abs, 'utf8');
  if (!old.includes(ti.old_string)) return null; // the Edit itself will fail
  return ti.replace_all === true
    ? old.split(ti.old_string).join(ti.new_string)
    : old.replace(ti.old_string, () => ti.new_string);
}

/**
 * Runs the gate on `text` at repo path `repoPath`; returns the findings as `kind: "token"` strings.
 * The gate and its lists are copied into the scratch tree first and the file is written over that
 * copy, so an Edit of a list itself (adding a word to vocabulary.txt, as the denial says to) is
 * judged by the list it leaves, not refused for the very word it adds.
 */
function findings(gate, repoPath, text, privateDir) {
  const tmp = mkdtempSync(join(tmpdir(), 'guard-generic-'));
  try {
    spawnSync('git', ['init', '-q', tmp], { stdio: 'ignore' });
    const gates = join(tmp, 'scripts', 'gates');
    mkdirSync(gates, { recursive: true });
    cpSync(gate, join(gates, basename(gate)));
    cpSync(join(dirname(gate), 'genericness.d'), join(gates, 'genericness.d'), { recursive: true });
    const file = join(tmp, repoPath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    const r = spawnSync(
      process.execPath,
      [join(gates, basename(gate)), '--private', privateDir, '--', repoPath],
      { cwd: tmp, encoding: 'utf8' },
    );
    if (r.status === 0) return [];
    if (r.status !== 1)
      throw new Deny(
        `the genericness gate failed (exit ${r.status}): ${(r.stderr || '').trim()}; failing closed`,
      );
    return r.stdout
      .split('\n')
      .map((l) => /: ([^:]+: ".*")$/.exec(l)?.[1])
      .filter(Boolean);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

guard('generic', (input) => {
  const file = editTarget(input);
  if (file === null || !['Edit', 'Write'].includes(input.tool_name)) return;
  const abs = resolvePath(cwdOf(input), file);
  const text = newText(input, abs);
  const info = repoInfo(existingDir(dirname(abs)));
  if (!info || info.repo !== 'travel-app' || text === null) return;
  const repoPath = relative(info.top, abs).split(sep).join('/');
  if (repoPath.startsWith('..') || repoPath.startsWith('.git/')) return;
  if (git(info.top, ['check-ignore', '-q', '--no-index', '--', repoPath]) !== null) return; // ignored
  const gate = join(info.top, 'scripts', 'gates', 'genericness.mjs');
  if (!existsSync(gate))
    throw new Deny(
      `the genericness gate is missing from ${info.top}; can't check (failing closed)`,
    );
  // The scratch tree has no sibling travel-data, so name the private lists' real place (build:D20).
  const privateDir =
    process.env.TRIP_GENERICNESS_PRIVATE ||
    join(info.mainRoot, '..', 'travel-data', 'docs', 'design', 'v0');
  const after = findings(gate, repoPath, text, privateDir);
  if (!after.length) return;
  const before = existsSync(abs)
    ? findings(gate, repoPath, readFileSync(abs, 'utf8'), privateDir)
    : [];
  const added = after.filter((f) => {
    const i = before.indexOf(f);
    if (i < 0) return true;
    before.splice(i, 1);
    return false;
  });
  if (!added.length) return;
  throw new Deny(
    `this ${input.tool_name} adds what the genericness gate rejects in ${repoPath}: ${added.slice(0, 8).join('; ')}` +
      `${added.length > 8 ? ` (+${added.length - 8} more)` : ''}. Owner-specific material belongs in travel-data: ` +
      'say "the owner" or "the deployment" here. A generic host goes in scripts/gates/genericness.d/identifiers.txt',
  );
});
