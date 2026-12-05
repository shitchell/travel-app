// guard-protected (BUILD 7.2, PreToolUse Bash|Edit|Write): denies writes to the protected
// paths (BUILD 6) in travel-app and travel-data when the target file's own worktree is on main
// (the branch is resolved from the target's directory, not the hook's cwd, so chunk worktrees
// draft freely), and every write under a git dir's refs/approvals/ or to packed-refs (A12).
// The protected set is the target repo's own scripts/gates/protected-paths, read from that
// worktree's top level with approval-lib.sh's syntax and glob semantics (al_glob_match); a
// missing list protects nothing (the enforcing gate fails closed on its own), and any other read
// error throws, which denies. For v0 that list is empty (only guiding .gvp/ elements need an
// approval), so machinery edits on main pass; the A12 denials hold regardless of the list.
// Fast feedback against accidents; the enforcing gate is pre-push's approval check.

import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Deny, cwdOf, existingDir, guard, repoInfo } from './hook.mjs';
import { targetsOf } from './paths.mjs';

const GUARDED_REPOS = new Set(['travel-app', 'travel-data']);
const LIST_PATH = 'scripts/gates/protected-paths';

/** al_glob_match: the pattern source (not anchored) for one protected-path glob; compile it with
 * the `s` flag, so `.*` crosses newlines as bash's ERE does. */
export function globSource(p) {
  const cs = [...p];
  let out = '';
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c === '*' && cs[i + 1] === '*') {
      out += '.*';
      i++;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (/^[A-Za-z0-9/_-]$/.test(c) || c.codePointAt(0) > 0x7f) out += c;
    else if (c === '\\' || c === '^' || c === ']') out += `\\${c}`;
    else out += `[${c}]`;
  }
  return out;
}

/** The globs in <top>'s protected-paths (trimmed; blank and # lines dropped); [] when missing. */
export function listPatterns(top) {
  let text;
  try {
    text = readFileSync(join(top, LIST_PATH), 'utf8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return [];
    throw e;
  }
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** True for a path under a git dir's refs/approvals/, or a git dir's packed-refs. */
export function approvalsPath(abs) {
  const parts = abs.split(sep);
  const g = parts.findIndex((s) => s === '.git' || s.endsWith('.git'));
  if (g < 0) return false;
  const rest = parts.slice(g + 1);
  if (rest[rest.length - 1] === 'packed-refs') return true;
  return rest.some((s, i) => s === 'refs' && rest[i + 1] === 'approvals');
}

function check(abs) {
  if (approvalsPath(abs)) {
    throw new Deny(
      `writing ${abs} is denied: only scripts/approve writes approval records under refs/approvals/ (A12)`,
    );
  }
  const info = repoInfo(existingDir(dirname(abs)));
  if (!info || !GUARDED_REPOS.has(info.repo) || info.branch !== 'main') return;
  const repoPath = relative(info.top, abs).split(sep).join('/');
  if (repoPath.startsWith('..')) return;
  const globs = listPatterns(info.top);
  if (!globs.some((g) => new RegExp(`^(${globSource(g)})$`, 's').test(repoPath))) return;
  throw new Deny(
    `${repoPath} is a protected path (BUILD 6) and ${info.repo}'s checkout at ${info.top} is on main; ` +
      'draft the change in a chunk worktree (.claude/worktrees/<chunk>), which merges with an approval',
  );
}

const NAMES_APPROVALS = /refs\/approvals|packed-refs/;

/** Patterns matching a target text that names a path in the hook cwd's repo list (if guarded). */
function namesProtected(cwd) {
  const info = repoInfo(existingDir(cwd));
  if (!info || !GUARDED_REPOS.has(info.repo)) return [];
  return listPatterns(info.top).flatMap((g) => {
    const out = [new RegExp(`(^|/)(${globSource(g)})(/|$)`, 's')];
    if (g.endsWith('/**')) out.push(new RegExp(`(^|/)(${globSource(g.slice(0, -3))})$`, 's'));
    return out;
  });
}

guard('protected', (input) => {
  const { paths, unknown } = targetsOf(input);
  for (const abs of paths) check(abs);
  if (unknown.length === 0) return;
  const named = namesProtected(cwdOf(input));
  const hit = unknown.find((t) => NAMES_APPROVALS.test(t) || named.some((re) => re.test(t)));
  if (hit !== undefined) {
    throw new Deny(
      `a write target the guard can't evaluate (…${hit}) names a protected path or refs/approvals/; spell out the literal path`,
    );
  }
});
