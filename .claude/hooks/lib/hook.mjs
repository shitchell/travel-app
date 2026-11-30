// Shared plumbing for the PreToolUse guards: read the hook's stdin, tell the main session from
// a subagent, look up a directory's repo, and deny. A guard never prints an allow (that would
// skip the permission rules); it says nothing instead. Any error denies (fail closed), and the
// settings entries set "onFailure": "block", so a crash blocks too.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

/** A denial; `guardName` overrides the guard's name in the prefix (the canary's git:canary). */
export class Deny extends Error {
  constructor(message, guardName = '') {
    super(message);
    this.guardName = guardName;
  }
}

/** Prints a PreToolUse deny with the [guard:<name>] prefix and exits 0. */
export function deny(name, reason) {
  const out = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[guard:${name}] ${reason}`,
    },
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exit(0);
}

/**
 * Runs `check(input)` for guard `name`: it returns nothing to allow, or throws Deny(reason).
 * Malformed input and unexpected errors deny.
 */
export function guard(name, check) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    deny(name, 'malformed hook input (not JSON); failing closed');
  }
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Deny('malformed hook input (not a JSON object); failing closed');
    }
    if ('agent_id' in input && (typeof input.agent_id !== 'string' || !input.agent_id)) {
      throw new Deny('malformed hook input (agent_id is not a non-empty string); failing closed');
    }
    if ('agent_type' in input && typeof input.agent_type !== 'string') {
      throw new Deny('malformed hook input (agent_type is not a string); failing closed');
    }
    if (
      input.tool_input !== undefined &&
      (typeof input.tool_input !== 'object' || !input.tool_input)
    ) {
      throw new Deny('malformed hook input (tool_input is not an object); failing closed');
    }
    check(input);
  } catch (e) {
    if (e instanceof Deny) deny(e.guardName || name, e.message);
    deny(name, `internal error, failing closed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** True inside a subagent: agent_id appears in hook input only there. */
export const isSubagent = (input) => typeof input.agent_id === 'string';

export const cwdOf = (input) =>
  typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();

/** The Bash command, or a Deny for a Bash/Monitor call without one; null for other tools. */
export function bashCommand(input) {
  const tool = input.tool_name;
  if (typeof tool !== 'string')
    throw new Deny('malformed hook input (no tool_name); failing closed');
  if (tool !== 'Bash' && tool !== 'Monitor') return null;
  const cmd = input.tool_input?.command;
  if (typeof cmd !== 'string') {
    throw new Deny(`malformed hook input (${tool} call without a command string); failing closed`);
  }
  return cmd;
}

/** The Edit/Write/NotebookEdit target path, or a Deny when it's missing; null for other tools. */
export function editTarget(input) {
  const tool = input.tool_name;
  if (typeof tool !== 'string')
    throw new Deny('malformed hook input (no tool_name); failing closed');
  if (!['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) return null;
  const p = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof p !== 'string' || !p) {
    throw new Deny(`malformed hook input (${tool} call without a file_path); failing closed`);
  }
  return p;
}

const gitEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
};

/** git in `dir`; returns stdout (trimmed), or null when git fails. */
export function git(dir, args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: gitEnv(),
    }).trim();
  } catch {
    return null;
  }
}

/** The nearest existing directory at or above `p`. */
export function existingDir(p) {
  let d = p;
  while (!existsSync(d) || !statSync(d).isDirectory()) {
    const up = dirname(d);
    if (up === d) return d;
    d = up;
  }
  return d;
}

/**
 * What repo `dir` is in: {top, mainRoot, repo (the main checkout's directory name), worktree
 * (its name under .claude/worktrees/, or null), branch}, or null outside a git work tree.
 */
export function repoInfo(dir) {
  const out = git(dir, [
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-common-dir',
    '--abbrev-ref',
    'HEAD',
  ]);
  if (!out) return null;
  const [top, common, branch] = out.split('\n');
  if (!top || !common) return null;
  const mainRoot = basename(common) === '.git' ? dirname(common) : common;
  const repoPath = relative(join(mainRoot, '.claude', 'worktrees'), top);
  const worktree =
    repoPath && !repoPath.startsWith('..') && !repoPath.includes(sep) ? repoPath : null;
  return { top, mainRoot, repo: basename(mainRoot), worktree, branch: branch ?? 'HEAD' };
}

export const KNOWN_REPOS = new Set(['travel-app', 'travel-data', 'travel-data-e2e']);
export const SANDBOX = 'travel-data-e2e';
