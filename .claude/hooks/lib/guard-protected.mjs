// guard-protected (BUILD 7.2, PreToolUse Bash|Edit|Write): denies writes to the protected
// paths (BUILD 6) in travel-app and travel-data when the target file's own worktree is on main
// (the branch is resolved from the target's directory, not the hook's cwd, so chunk worktrees
// draft freely), and every write under a git dir's refs/approvals/ or to packed-refs (A12).
// Fast feedback against accidents; the enforcing gate is pre-push's approval check.

import { dirname, relative, sep } from 'node:path';
import { Deny, existingDir, guard, repoInfo } from './hook.mjs';
import { targetsOf } from './paths.mjs';

const PROTECTED = [
  /^\.github\/workflows\//,
  /^lefthook\.yml$/,
  /^\.claude\/settings\.json$/,
  /^\.claude\/hooks\//,
  /^\.claude\/agents\//,
  /^scripts\/gates\//,
  /^scripts\/approve$/,
];
const GUARDED_REPOS = new Set(['travel-app', 'travel-data']);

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
  if (repoPath.startsWith('..') || !PROTECTED.some((re) => re.test(repoPath))) return;
  throw new Deny(
    `${repoPath} is a protected path (BUILD 6) and ${info.repo}'s checkout at ${info.top} is on main; ` +
      'draft the change in a chunk worktree (.claude/worktrees/<chunk>), which merges with an approval',
  );
}

// The same paths, matched anywhere in a target's literal text.
const NAMES_PROTECTED =
  /(^|\/)(lefthook\.yml|\.claude\/settings\.json|scripts\/approve)$|(^|\/)(\.claude\/(hooks|agents)|\.github\/workflows|scripts\/gates)(\/|$)|refs\/approvals|packed-refs/;

guard('protected', (input) => {
  const { paths, unknown } = targetsOf(input);
  for (const abs of paths) check(abs);
  const hit = unknown.find((t) => NAMES_PROTECTED.test(t));
  if (hit !== undefined) {
    throw new Deny(
      `a write target the guard can't evaluate (…${hit}) names a protected path or refs/approvals/; spell out the literal path`,
    );
  }
});
