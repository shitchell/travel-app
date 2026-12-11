// Read-only classification of git and gh commands, shared by guard-git and guard-readonly
// (BUILD 7.2): everything read-only is allowed in any shape, so only mutations are policed.

// ---------------------------------------------------------------- read-only classification

const RO_GIT = new Set([
  'status', 'log', 'show', 'diff', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'ls-remote',
  'cat-file', 'blame', 'annotate', 'describe', 'shortlog', 'grep', 'merge-base', 'for-each-ref',
  'show-ref', 'name-rev', 'check-ignore', 'check-attr', 'check-ref-format', 'var', 'version',
  'help', 'count-objects', 'fsck', 'whatchanged', 'range-diff', 'cherry', 'verify-commit',
  'verify-tag', 'show-branch', 'diff-tree', 'diff-index', 'diff-files', 'column',
]); // prettier-ignore

const positionals = (args, valued) => {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (valued.includes(t)) i++;
    else if (!t.startsWith('-')) out.push(t);
  }
  return out;
};

const BRANCH_WRITES = ['-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f',
  '--force', '-u', '--unset-upstream', '--edit-description', '-t', '--track', '--no-track',
  '--create-reflog']; // prettier-ignore
const LIST_VALUED = ['--contains', '--no-contains', '--merged', '--no-merged', '--points-at',
  '--format', '--sort']; // prettier-ignore
const TAG_WRITES = ['-d', '--delete', '-a', '--annotate', '-s', '--sign', '-u', '--local-user', '-f',
  '--force', '-m', '--message', '-F', '--file', '-e', '--edit']; // prettier-ignore
const CONFIG_GET = ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l',
  '--get-color', '--get-colorbool']; // prettier-ignore
const CONFIG_SET = ['--unset', '--unset-all', '--add', '--replace-all', '--rename-section',
  '--remove-section', '-e', '--edit']; // prettier-ignore

/** True when `git <sub> <args…>` (args as strings) changes nothing. */
export function gitReadOnly(sub, args) {
  if (!sub) return true;
  if (args.includes('--help') || args.includes('-h')) return true;
  if (RO_GIT.has(sub)) return true;
  const a0 = args[0];
  switch (sub) {
    case 'branch':
      if (args.some((t) => BRANCH_WRITES.includes(t) || t.startsWith('--set-upstream-to')))
        return false;
      if (args.some((t) => ['-l', '--list', '--show-current'].includes(t))) return true;
      return positionals(args, LIST_VALUED).length === 0;
    case 'tag':
      if (args.some((t) => TAG_WRITES.includes(t))) return false;
      if (args.some((t) => t === '-l' || t === '--list')) return true;
      return positionals(args, LIST_VALUED).length === 0;
    case 'remote':
      return !a0 || a0 === '-v' || a0 === '--verbose' || a0 === 'show' || a0 === 'get-url';
    case 'config':
      if (args.some((t) => CONFIG_SET.includes(t))) return false;
      if (a0 === 'get' || a0 === 'list') return true;
      if (args.some((t) => CONFIG_GET.includes(t))) return true;
      return positionals(args, ['-f', '--file', '--type', '--blob']).length === 1;
    case 'stash':
      return a0 === 'list' || a0 === 'show';
    case 'worktree':
      return a0 === 'list';
    case 'reflog':
      return !a0 || a0 === 'show' || a0 === 'exists' || a0.startsWith('-');
    case 'notes':
      return a0 === 'list' || a0 === 'show';
    case 'symbolic-ref':
      return (
        !args.some((t) => t === '-d' || t === '--delete') && positionals(args, ['-m']).length <= 1
      );
    case 'submodule':
      return !a0 || a0 === 'status' || a0 === 'summary';
    case 'interpret-trailers':
      // Without --in-place it only prints the message with its trailers.
      return !args.some((t) => t === '--in-place');
    default:
      return false;
  }
}

const GH_RO = {
  issue: ['list', 'view', 'status'],
  repo: ['view'],
  auth: ['status'],
  label: ['list'],
  release: ['list', 'view'],
  workflow: ['list', 'view'],
  run: ['list', 'view', 'watch'],
  pr: ['list', 'view'],
  gist: ['list', 'view'],
  cache: ['list'],
  variable: ['list', 'get'],
  search: '*',
};

/** True when `gh api <args>` would send anything but a GET. */
export function ghApiMutating(args) {
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (['-f', '-F', '--field', '--raw-field', '--input'].includes(t)) return true;
    if (/^--(field|raw-field|input)=/.test(t) || /^-[fF]./.test(t)) return true;
    let m = null;
    if (t === '-X' || t === '--method') m = args[i + 1] ?? '';
    else if (/^-X./.test(t)) m = t.slice(2);
    else if (t.startsWith('--method=')) m = t.slice('--method='.length);
    if (m !== null && m.toUpperCase() !== 'GET') return true;
  }
  return false;
}

/** Drops gh's global flags (-R/--repo, --hostname) that may precede the command group. */
export function ghArgs(args) {
  let i = 0;
  while (i < args.length) {
    const t = args[i];
    if (t === '-R' || t === '--repo' || t === '--hostname') i += 2;
    else if (/^(-R.|--repo=|--hostname=)/.test(t)) i++;
    else break;
  }
  return args.slice(i);
}

// -c keys that make even a read-only git command run another program.
export const RISKY_CONFIG =
  /^(core\.(pager|editor|sshcommand|fsmonitor|hookspath|askpass|gitproxy)|alias\.|pager\.|sequence\.editor|diff\.external|diff\..*\.(command|textconv)|credential\.|gpg\.|filter\.|uploadpack\.|protocol\.)/i;

// Subcommand names that change things (git's and gh's), for a command whose program name the
// guard can't read ($G push, $(echo git) push, {git,push}).
export const MUTATING_NAMES = new Set(['push', 'commit', 'merge', 'rebase', 'reset', 'revert',
  'fetch', 'pull', 'tag', 'branch', 'checkout', 'switch', 'add', 'rm', 'mv', 'clean', 'stash',
  'update-ref', 'worktree', 'cherry-pick', 'am', 'apply', 'restore', 'gc', 'prune', 'config',
  'remote', 'notes', 'filter-branch', 'replace', 'symbolic-ref', 'clone', 'init', 'pr', 'issue',
  'api', 'gist', 'run', 'workflow', 'repo', 'release', 'label', 'secret']); // prettier-ignore

/** True when `gh <args>` (args after "gh", as strings) changes nothing. */
export function ghReadOnly(rawArgs) {
  const args = ghArgs(rawArgs);
  const [group, action] = args;
  if (!group || group.startsWith('-') || group === 'help' || group === 'version') return true;
  if (group === 'api') return !ghApiMutating(args.slice(1));
  const ro = GH_RO[group];
  return ro === '*' || (Array.isArray(ro) && ro.includes(action));
}

// ---------------------------------------------------------------- the text scan (opaque shapes)

const stripQuotes = (t) => t.replace(/^['"]|['"]$/g, '');

/** Finds a mutating git/gh command in text the parser couldn't follow; returns it, or null. */
export function scanMutating(text) {
  // The capture stops at `(` too, so a `$(…)` after a read-only prefix is scanned on its own
  // (#22 S1: `gh issue list $(git push …)` hid the push inside the read-only match).
  const re = /(?:^|[\s;&|(`'"$])(?:[^\s;&|(`'"$]*\/)?(git|gh)[ \t]+([^\n;&|`()]*)/g;
  for (const m of text.matchAll(re)) {
    const tokens = m[2].trim().split(/\s+/).map(stripQuotes).filter(Boolean);
    if (m[1] === 'gh') {
      if (!ghReadOnly(tokens)) return `gh ${tokens.slice(0, 2).join(' ')}`;
      continue;
    }
    let i = 0;
    while (i < tokens.length && tokens[i].startsWith('-'))
      i += tokens[i] === '-C' || tokens[i] === '-c' ? 2 : 1;
    if (!gitReadOnly(tokens[i], tokens.slice(i + 1))) return `git ${tokens[i] ?? ''}`.trim();
  }
  return null;
}

export function parseGit(words) {
  const g = { C: [], configs: [], other: [], infoOnly: false, sub: null, args: [] };
  let i = 1;
  while (i < words.length) {
    const t = words[i].text;
    if (t === '-C') {
      g.C.push(words[i + 1] ?? { text: '', dynamic: true });
      i += 2;
    } else if (t === '-c') {
      g.configs.push(words[i + 1]?.text ?? '');
      i += 2;
    } else if (/^--(git-dir|work-tree|namespace|exec-path|config-env|super-prefix)$/.test(t)) {
      g.other.push(t);
      i += 2;
    } else if (t.startsWith('-')) {
      if (/^--(git-dir|work-tree|namespace|exec-path|config-env|super-prefix)=/.test(t)) {
        g.other.push(t.replace(/=.*/, ''));
      }
      if (t === '--version' || t === '--help') g.infoOnly = true;
      i++;
    } else {
      g.sub = t;
      g.args = words.slice(i + 1);
      break;
    }
  }
  return g;
}
