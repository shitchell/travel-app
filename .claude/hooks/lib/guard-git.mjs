// guard-git (BUILD 7.2, PreToolUse Bash): the allowlist for mutating git and gh subcommands.
// Read-only commands pass in any shape; every mutating one must match an allowed form, and the
// main-session-only forms are denied to subagents (hook input with agent_id). Denials start with
// [guard:git]; the canary (BUILD 3.1 item 5) is denied with [guard:git:canary].

import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import {
  Deny,
  KNOWN_REPOS,
  SANDBOX,
  bashCommand,
  cwdOf,
  git,
  guard,
  isSubagent,
  repoInfo,
} from './hook.mjs';
import { basename, resolvePath, walk } from './shell.mjs';
import {
  MUTATING_NAMES,
  RISKY_CONFIG,
  ghArgs,
  ghReadOnly,
  gitReadOnly,
  parseGit,
  scanMutating,
} from './classify.mjs';

// The escalation label (BUILD 3) names the owner, so this generic repo doesn't spell it: it's
// read from the repo's local git config, `git config trip.ownerLabel` (L0 sets it).
const ownerLabel = (dir) =>
  dir === null ? '' : (git(dir, ['config', '--get', 'trip.ownerLabel']) ?? '');
// BUILD 4.1's repo labels, which gh issue edit may also move; and the label set gh label create
// may create (plan deviation D-20).
const REPO_LABELS = new Set(['repo:travel-app', 'repo:travel-data', 'repo:both']);
const LABEL_SET =
  /^(tier:[0-3]|milestone:v0\.(0|[1-9][0-9]*)|stage:[0-9]|repo:(travel-app|travel-data|both))$/;
const SPIKE = /^spike\/\d+-[a-z0-9][a-z0-9-]*$/;
// The deployment's repository variables an interactive main session may set (DEPLOY "Who sets
// them"; #22): the phase-1 config names. Names that reach the CSP (RELAY_URL, EXTRA_HOSTS,
// PUSH_SENDER_URL, ...) and the whole-config TRAVEL_APP_CONFIG stay the owner's.
const DEPLOY_VARIABLES = new Set(['SOURCE_REPO', 'APP_NAME', 'APP_SHORT_NAME', 'APP_THEME_COLOR']);
// The one repo those variables and the Pages switch belong to (its deploy reads them).
const DEPLOY_REPO = /^[A-Za-z0-9-]+\/travel-app$/;
// The one mutating gh api form allowed (interactive main session only): turning on Pages with
// GitHub Actions as its source.
const isPagesEnable = (t) =>
  t.length === 6 &&
  t[1] === '-X' &&
  t[2] === 'POST' &&
  /^repos\/[A-Za-z0-9-]+\/travel-app\/pages$/.test(t[3]) &&
  t[4] === '-f' &&
  t[5] === 'build_type=workflow';
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'source', '.']);
// Env vars that change which repo, config, identity or hooks git uses, or make it run another
// program; any other assignment may sit beside a git fetch (GIT_TERMINAL_PROMPT=0 git fetch …).
const RISKY_ENV =
  /^(GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_COMMON_DIR|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_NAMESPACE|GIT_CEILING_DIRECTORIES|GIT_CONFIG.*|GIT_.*HOOK.*|.*AUTHOR.*|.*COMMITTER.*|GIT_SSH.*|GIT_ASKPASS|SSH_ASKPASS|GIT_EXEC_PATH|GIT_PROXY_COMMAND|GIT_EXTERNAL_DIFF|GIT_ALLOW_PROTOCOL|GIT_PROTOCOL_FROM_USER|GIT_.*EDITOR|GIT_PAGER|PAGER|EDITOR|VISUAL|PATH|LD_.*|BASH_ENV|ENV|HOME|XDG_CONFIG_HOME)$/;
const AFTER_SUBSTITUTION =
  'run the substitution on its own first (e.g. echo "$VAR", or cat files.txt), then repeat the command with the literal value it printed';
const ADD_FORM =
  'git add -- <paths> (explicit files; inside a chunk worktree, a named directory too; never ., -A, --all or -u)';

function effectiveDir(cwd, cs) {
  let dir = cwd;
  for (const c of cs) {
    if (c.dynamic) return null;
    if (isAbsolute(c.text)) dir = resolve(c.text);
    else if (dir === null) return null;
    else dir = resolvePath(dir, c.text);
  }
  return dir;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a, b) =>
  a.length === b.length && [...a].sort().join('\0') === [...b].sort().join('\0');

// Splits options from operands, given which options take a value; unknown options are
// returned in `bad`.
function options(args, { flags = [], valued = [] }) {
  const opts = {};
  const operands = [];
  const bad = [];
  let i = 0;
  for (; i < args.length; i++) {
    const t = args[i];
    if (t === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    const eq = t.indexOf('=');
    const name = t.startsWith('--') && eq > 0 ? t.slice(0, eq) : t;
    if (valued.includes(name)) {
      const v = name === t ? args[++i] : t.slice(eq + 1);
      (opts[name] ??= []).push(v ?? '');
    } else if (flags.includes(t)) opts[t] = [...(opts[t] ?? []), true];
    else if (t.startsWith('-') && t !== '-') bad.push(t);
    else operands.push(t);
  }
  return { opts, operands, bad, has: (k) => k in opts, value: (k) => opts[k]?.[0] };
}

function checkGit(cmd, who) {
  const g = parseGit(cmd.words);
  const a = g.args.map((w) => w.text);
  const risky = g.configs.find((c) => RISKY_CONFIG.test(c));
  if (risky) {
    throw new Deny(
      `-c ${risky.replace(/=.*/, '')} can make git run another program; it's denied on any git command (run it without -c)`,
    );
  }
  if (g.infoOnly || gitReadOnly(g.sub, a)) return;
  const sub = g.sub;
  const what = `git ${sub}`;

  if (
    sub === 'commit' &&
    !cmd.assigns.length &&
    !g.C.length &&
    !g.configs.length &&
    sameSet(a, ['--no-verify', '--dry-run', '-F', '/dev/null']) &&
    a[a.indexOf('-F') + 1] === '/dev/null'
  ) {
    throw new Deny(
      'the canary: git commit --no-verify --dry-run -F /dev/null is denied, as expected',
      'git:canary',
    );
  }

  // refs/approvals/* (A12): only scripts/approve writes records.
  if (sub === 'update-ref') {
    throw new Deny(
      a.some((t) => t.includes('refs/approvals'))
        ? 'git update-ref of refs/approvals/* is denied: only scripts/approve writes approval records (A12)'
        : 'git update-ref is not on the allowlist; refs move only through commit, merge, fetch and the other allowed forms',
    );
  }
  if (sub === 'push') {
    if (a.includes('--mirror'))
      throw new Deny('git push --mirror is denied: it would write refs/approvals/* (A12)');
    if (a.some((t) => t.includes('refs/approvals'))) {
      throw new Deny(
        'a push refspec naming refs/approvals/ is denied: only scripts/approve pushes approval records (A12)',
      );
    }
  }
  if (sub === 'fetch' && a.some((t) => t.includes('refs/approvals'))) {
    const forced = a.some(
      (t) => t === '-f' || t === '--force' || (t.startsWith('+') && t.includes('refs/approvals')),
    );
    if (forced)
      throw new Deny(
        'a forced fetch into refs/approvals/ is denied: records are never forced (A12)',
      );
    const remote = a.find((t) => !t.startsWith('-'));
    if (remote !== 'origin')
      throw new Deny(
        "a fetch into refs/approvals/ from anywhere but origin is denied (A12); use git fetch origin 'refs/approvals/*:refs/approvals/*'",
      );
  }

  if (cmd.nested) {
    throw new Deny(
      `unparseable shape: a mutating ${what} inside sh -c, eval or a command substitution; run it as a plain command`,
    );
  }
  if (cmd.viaXargs) {
    throw new Deny(
      `${what} run through xargs is denied (the guard can't see its arguments); run ${what} as a plain command with literal arguments`,
    );
  }
  const dyn = [...g.C, ...g.args].find((w) => w.dynamic);
  if (dyn) {
    throw new Deny(
      `${what} has an argument the guard can't evaluate (${dyn.text || '$VAR or $(…)'}); ${AFTER_SUBSTITUTION}`,
    );
  }
  if (sub === 'fetch') checkFetchEnv(cmd, who);
  else if (cmd.assigns.length) {
    const names = cmd.assigns.map((w) => w.text.replace(/=.*/, '')).join(', ');
    throw new Deny(
      `an env-var prefix (${names}) on a mutating ${what} is denied; run ${what} without it`,
    );
  } else if (who.envChange) {
    throw new Deny(
      `an env-var assignment or export in the same command line as a mutating ${what} is denied; run ${what} in its own Bash call, without the assignment`,
    );
  }
  for (const c of g.configs) {
    if (/^core\.hookspath/i.test(c))
      throw new Deny(`-c core.hooksPath= on a mutating ${what} is denied; run ${what} without it`);
    if (/^wrapper\./i.test(c))
      throw new Deny(`-c wrapper.* on a mutating ${what} is denied; run ${what} without it`);
    throw new Deny(
      `-c ${c.replace(/=.*/, '')} on a mutating ${what} is denied; run ${what} without -c`,
    );
  }
  if (g.other.length) {
    throw new Deny(
      `${g.other[0]} on a mutating ${what} is denied; point git at a repo with git -C <dir> instead`,
    );
  }
  const opts = a.includes('--') ? a.slice(0, a.indexOf('--')) : a;
  if (opts.includes('--no-verify')) {
    throw new Deny(
      `--no-verify on a mutating ${what} is denied; drop it and let the hooks run (fix what a failing hook reports)`,
    );
  }
  if (opts.some((t) => /^-[A-Za-z]*n[A-Za-z]*$/.test(t))) {
    throw new Deny(
      `-n on a mutating ${what} is denied (on commit and push it skips the hooks); drop it, or spell out the long option you meant`,
    );
  }

  const dir = effectiveDir(cmd.cwd, g.C);
  if (dir === null) {
    throw new Deny(
      `can't tell which directory ${what} runs in (a cd or -C the guard can't evaluate); use git -C <literal path>, or cd <literal path> && git …`,
    );
  }
  if (!existsSync(dir))
    throw new Deny(`${what} would run in ${dir}, which doesn't exist; use git -C <existing path>`);
  const info = repoInfo(dir);
  if (!info)
    throw new Deny(
      `${what}: ${dir} isn't in a git work tree; use git -C <a project repo or its worktree>`,
    );
  if (!KNOWN_REPOS.has(info.repo)) {
    throw new Deny(
      `${what}: ${info.mainRoot} isn't one of the project repos (travel-app, travel-data, travel-data-e2e); mutating git runs only in those and their worktrees`,
    );
  }
  const worktreeOp = sub === 'worktree' && (a[0] === 'add' || a[0] === 'remove');
  // A fetch writes only remote-tracking refs and FETCH_HEAD, never a working tree or a local
  // branch, so anyone may fetch from anywhere in the project repos.
  if (who.sub && !info.worktree && !worktreeOp && sub !== 'fetch') {
    throw new Deny(
      `a subagent's mutating ${what} must run in a worktree under .claude/worktrees/ (git -C <worktree> or cd <worktree> && git …), not in ${info.top}`,
    );
  }
  const mainOnly = (form) => {
    if (who.sub)
      throw new Deny(
        `${form} is main session only (the hook input has an agent_id, so this is a subagent); leave it to the main session and say so in your report`,
      );
  };
  // Forms that touch only a chunk worktree's own files and index.
  const worktreeOnly = (form) => {
    if (!info.worktree) {
      throw new Deny(
        `${form} runs only inside a chunk worktree (git -C <repo>/.claude/worktrees/<chunk> … or cd <worktree> && git …), not in the main checkout ${info.top}`,
      );
    }
  };
  const onMain = (form) => {
    if (info.branch !== 'main')
      throw new Deny(`${form} runs on main only (this checkout is on ${info.branch})`);
  };
  const rev = (r) => git(dir, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]);

  switch (sub) {
    case 'add': {
      if (a[0] !== '--' || a.length < 2)
        throw new Deny(`git add takes only ${ADD_FORM}, e.g. git add -- a.ts b.ts`);
      const top = real(info.top);
      for (const w of g.args.slice(1)) {
        if (w.glob || /[*?[\]]/.test(w.text) || w.text.startsWith(':')) {
          throw new Deny(
            `git add -- needs explicit paths, not globs or pathspec magic (${w.text}); name each file, as in ${ADD_FORM}`,
          );
        }
        const p = resolvePath(dir, w.text);
        if (!existsSync(p) || !statSync(p).isDirectory()) continue;
        if (!info.worktree) {
          throw new Deny(
            `git add -- in the main checkout needs explicit file paths, not directories (${w.text}); name the files (git status --short -- ${w.text} lists them), or stage the directory from inside a chunk worktree`,
          );
        }
        const rp = real(p);
        if (/^\.\/?$/.test(w.text) || rp === top || !rp.startsWith(`${top}${sep}`)) {
          throw new Deny(
            `git add -- ${w.text} would stage the whole worktree (the git add -A accident); name the files or a directory below the worktree root, as in ${ADD_FORM}`,
          );
        }
      }
      return;
    }
    case 'restore':
      worktreeOnly('git restore');
      return;
    case 'rm': {
      worktreeOnly('git rm');
      const o = options(a, {
        flags: ['-r', '-f', '--force', '--cached', '-q', '--quiet', '--ignore-unmatch', '--sparse'],
      });
      const bad = o.bad.filter((t) => !/^-[rfq]+$/.test(t));
      if (bad.length || !o.operands.length) {
        throw new Deny(
          `git rm is allowed only as git rm [-r] [-f] [--cached] [-q] [--ignore-unmatch] [--] <paths>${bad.length ? ` (not ${bad[0]})` : ''}`,
        );
      }
      return;
    }
    case 'update-index': {
      worktreeOnly('git update-index --chmod');
      const o = options(a, { valued: ['--chmod'] });
      const modes = o.opts['--chmod'] ?? [];
      if (
        o.bad.length ||
        !modes.length ||
        modes.some((m) => m !== '+x' && m !== '-x') ||
        !o.operands.length
      ) {
        throw new Deny(
          'git update-index is allowed only as git update-index --chmod=+x|-x -- <paths>',
        );
      }
      return;
    }
    case 'archive': {
      worktreeOnly('git archive');
      const exec = a.find((t) => /^--(remote|exec)(=|$)/.test(t));
      if (exec) {
        throw new Deny(
          `git archive ${exec.replace(/=.*/, '')} is denied (it reaches another repo or runs a program); archive the local tree: git archive [--format=<fmt>] [-o <file>] <tree-ish> [<paths>]`,
        );
      }
      return;
    }
    case 'interpret-trailers':
      throw new Deny(
        'git interpret-trailers --in-place is denied; print instead (git interpret-trailers --trailer "<k>: <v>" <file>) and write the result with your file tools',
      );
    case 'commit': {
      if (a.includes('--allow-empty')) {
        mainOnly('git commit --allow-empty -F <file>');
        const o = options(a, { flags: ['--allow-empty'], valued: ['-F', '--file'] });
        if (o.bad.length || o.operands.length || !(o.has('-F') || o.has('--file'))) {
          throw new Deny(
            'git commit --allow-empty is allowed only as commit --allow-empty -F <file>',
          );
        }
        onMain('git commit --allow-empty -F <file>');
        return;
      }
      const o = options(a, {
        flags: ['-o', '--only', '-q', '--quiet'],
        valued: ['-F', '--file', '-m', '--message'],
      });
      if (o.bad.length) {
        throw new Deny(
          `git commit ${o.bad[0]} isn't allowed; commit with [-o <paths>] -m <msg> or -F <file>`,
        );
      }
      if (!['-F', '--file', '-m', '--message'].some(o.has)) {
        throw new Deny('git commit needs -m <msg> or -F <file> (agent templates use -F)');
      }
      if ((o.has('-o') || o.has('--only')) && !o.operands.length)
        throw new Deny('git commit -o needs the paths to commit (git commit -o <paths> -F <file>)');
      return;
    }
    case 'worktree': {
      const op = a[0];
      if (op === 'prune') {
        mainOnly('git worktree prune');
        if (a.slice(1).some((t) => t !== '-v' && t !== '--verbose'))
          throw new Deny('git worktree prune takes no options here (git worktree prune [-v])');
        return;
      }
      const inWorktrees = (p) => {
        const abs = resolvePath(dir, p);
        const base = `${info.mainRoot}${sep}.claude${sep}worktrees${sep}`;
        const name = abs.startsWith(base) ? abs.slice(base.length) : '';
        if (!name || name.includes(sep)) {
          throw new Deny(
            `git worktree ${op} works only on ${base}<name>, not ${abs}`.replace(
              `${info.mainRoot}${sep}`,
              `${info.repo}/`,
            ),
          );
        }
      };
      if (op === 'add') {
        const o = options(a.slice(1), {
          flags: ['-q', '--quiet', '--no-track', '--detach'],
          valued: ['-b', '-B'],
        });
        if (o.bad.length) {
          throw new Deny(
            `git worktree add ${o.bad[0]} isn't allowed; git worktree add [-q] [--detach] [-b <branch>] .claude/worktrees/<name> [<commit-ish>]`,
          );
        }
        if (!o.operands.length || o.operands.length > 2)
          throw new Deny('git worktree add needs <path> [<commit-ish>]');
        inWorktrees(o.operands[0]);
        if (o.has('-B')) {
          if (info.repo !== SANDBOX) {
            throw new Deny(
              `git worktree add -B is allowed under travel-data-e2e/.claude/worktrees/ only; in ${info.repo} it could reset an unmerged chunk branch`,
            );
          }
          if (!SPIKE.test(o.value('-B')) || o.operands[1] !== 'main') {
            throw new Deny(
              'git worktree add -B is allowed only as -B spike/<n>-<slug> <path> main',
            );
          }
        }
        return;
      }
      if (op === 'remove') {
        const o = options(a.slice(1), { flags: ['--force', '-f'] });
        if (o.bad.length || o.operands.length !== 1)
          throw new Deny('git worktree remove takes [--force] <path>');
        inWorktrees(o.operands[0]);
        if ((o.has('--force') || o.has('-f')) && info.repo !== SANDBOX) {
          throw new Deny(
            `git worktree remove --force is allowed under travel-data-e2e/.claude/worktrees/ only; in ${info.repo} it could discard an unmerged chunk branch`,
          );
        }
        return;
      }
      throw new Deny(`git worktree ${op ?? ''} isn't on the allowlist (add, remove, prune, list)`);
    }
    case 'fetch':
      return checkFetch(a, dir);
    case 'switch': {
      mainOnly('git switch');
      const o = options(a, { flags: ['-q', '--quiet'], valued: ['-c', '--create'] });
      if (o.bad.length || o.operands.length > (o.has('-c') || o.has('--create') ? 1 : 1)) {
        throw new Deny(
          'git switch is allowed only as switch <branch> or switch -c <branch> [<start>]',
        );
      }
      return;
    }
    case 'checkout': {
      if (
        a[0] !== '-b' ||
        a.length < 2 ||
        a.length > 3 ||
        a.slice(1).some((t) => t.startsWith('-'))
      ) {
        throw new Deny(
          'git checkout is allowed only as checkout -b <branch> [<start>] (use git switch)',
        );
      }
      mainOnly('git checkout -b');
      return;
    }
    case 'rebase': {
      if (info.worktree && (same(a, ['main']) || same(a, ['--continue']) || same(a, ['--abort'])))
        return;
      mainOnly('git rebase (beyond rebase main inside a worktree)');
      if (a.some((t) => t === '-x' || t === '--exec' || t.startsWith('--exec='))) {
        throw new Deny("git rebase --exec / -x is denied: it runs commands the guard can't see");
      }
      return;
    }
    case 'merge': {
      if (
        info.worktree &&
        (same(a, ['main']) ||
          same(a, ['--no-edit', 'main']) ||
          same(a, ['--abort']) ||
          same(a, ['--continue']))
      ) {
        return;
      }
      mainOnly('git merge --ff-only / --no-ff / --abort (beyond merge main inside a worktree)');
      if (same(a, ['--abort']) || same(a, ['--continue'])) return;
      const o = options(a, {
        flags: ['--ff-only', '--no-ff', '--no-edit', '-q', '--quiet'],
        valued: ['-m', '-F'],
      });
      const ffOnly = o.has('--ff-only');
      const noFf = o.has('--no-ff');
      if (
        o.bad.length ||
        o.operands.length !== 1 ||
        ffOnly === noFf ||
        (ffOnly && (o.has('-m') || o.has('-F')))
      ) {
        throw new Deny(
          'git merge is allowed only as --ff-only <ref>, --no-ff [-m|-F] <ref>, or --abort (merge main inside a worktree)',
        );
      }
      return;
    }
    case 'push':
      return checkPush(a, info, dir, who);
    case 'revert': {
      mainOnly('git revert (the red-main recovery forms)');
      if (same(a, ['--abort'])) return;
      const head = rev('HEAD');
      if (a.length === 4 && a.includes('--no-edit') && a[a.indexOf('-m') + 1] === '1') {
        const target = a.find(
          (t, i) => t !== '--no-edit' && t !== '-m' && !(t === '1' && a[i - 1] === '-m'),
        );
        onMain('git revert --no-edit -m 1 <head merge>');
        if (!target || rev(target) !== head)
          throw new Deny(`git revert -m 1 reverts only the head merge (HEAD), not ${target}`);
        const parents =
          (git(dir, ['rev-list', '--parents', '-n', '1', 'HEAD']) ?? '').split(' ').length - 1;
        if (parents < 2)
          throw new Deny('HEAD is not a merge; git revert -m 1 reverts only the head merge');
        const second = rev('HEAD^2');
        const stageTip = ['stage/0-ground', 'stage/1-guiding'].some((b) =>
          [`refs/heads/${b}`, `refs/remotes/origin/${b}`].some((r) => second && rev(r) === second),
        );
        if (
          stageTip ||
          /stage\/(0-ground|1-guiding)\b/.test(git(dir, ['log', '-1', '--format=%B', 'HEAD']) ?? '')
        ) {
          throw new Deny(
            'HEAD is a stage/0-ground or stage/1-guiding merge, which is never reverted (A37)',
          );
        }
        return;
      }
      if (a.length === 2 && a.includes('--no-edit')) {
        const target = a.find((t) => t !== '--no-edit');
        if (!/-r\d+$/.test(info.branch)) {
          throw new Deny(
            `git revert --no-edit <sha> is only a reland branch's first commit, and ${info.branch} isn't a reland (<branch>-r<k>) branch`,
          );
        }
        if (head !== rev('main'))
          throw new Deny(
            "git revert --no-edit <sha> is only a reland branch's first commit (HEAD must still be main's head)",
          );
        if (rev(target) !== head)
          throw new Deny(
            "the reland's first commit reverts main's head revert (HEAD), not another commit",
          );
        if (!(git(dir, ['log', '-1', '--format=%s', 'HEAD']) ?? '').startsWith('Revert "')) {
          throw new Deny(
            "HEAD isn't a revert commit, so this isn't a reland's revert of the revert",
          );
        }
        return;
      }
      throw new Deny(
        "git revert is allowed only as --no-edit -m 1 <head merge> on main, --no-edit <revert sha> as a reland branch's first commit, or --abort",
      );
    }
    case 'tag': {
      mainOnly('git tag');
      const o = options(a, {
        flags: ['-a', '--annotate'],
        valued: ['-m', '--message', '-F', '--file'],
      });
      if (o.bad.length || o.operands.length < 1 || o.operands.length > 2)
        throw new Deny(
          'git tag is allowed only as tag [-a] [-m <msg> | -F <file>] <name> [<commit>]',
        );
      return;
    }
    case 'branch': {
      if (a.length === 2 && (a[0] === '-d' || a[0] === '--delete')) {
        mainOnly('git branch -d <chunk branch>');
        if (!a[1].startsWith('chunk/'))
          throw new Deny(`git branch -d deletes chunk/* branches only, not ${a[1]}`);
        if (git(dir, ['merge-base', '--is-ancestor', a[1], 'main']) === null) {
          throw new Deny(
            `${a[1]} isn't merged into main; git branch -d deletes merged chunk branches only`,
          );
        }
        return;
      }
      throw new Deny(
        'git branch changes nothing here except -d <merged chunk branch> (main session)',
      );
    }
    case 'reset': {
      if (same(a, ['--keep', 'origin/main'])) {
        mainOnly('git reset --keep origin/main');
        onMain('git reset --keep origin/main');
        return;
      }
      throw new Deny(
        'git reset is allowed only as reset --keep origin/main, on main (main session)',
      );
    }
    default:
      throw new Deny(
        `git ${sub} isn't on the allowlist of mutating git subcommands (add, commit, fetch, worktree, switch, checkout -b, merge, rebase, revert, tag, branch -d, reset --keep, push; inside a chunk worktree also restore, rm, update-index --chmod, archive)`,
      );
  }
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const FETCH_FORM =
  "git fetch [-q] [-v] [-p] [--no-tags] [<remote> [<src>[:refs/remotes/<remote>/<name>]…]] or git fetch --all / --multiple <remotes>; never forced, never into a local branch or tag (origin 'refs/approvals/*:refs/approvals/*' aside)";

// An env var beside a fetch is fine unless it changes git's repo, config, identity or hooks.
function checkFetchEnv(cmd, who) {
  const names = [...cmd.assigns.map((w) => w.text.replace(/=.*/s, '')), ...who.envNames];
  if (cmd.assigns.some((w) => w.dynamic) || who.envUnknown) {
    throw new Deny(
      "git fetch beside a source, set -a or a computed assignment is denied (the guard can't tell which variables change); run git fetch in its own Bash call, with only literal VAR=value prefixes",
    );
  }
  const risky = names.find((n) => RISKY_ENV.test(n));
  if (risky) {
    throw new Deny(
      `${risky} beside a git fetch is denied (it changes git's repo, config, identity or hooks, or runs a program); run git fetch without it (GIT_TERMINAL_PROMPT=0 and the like are fine)`,
    );
  }
}

// Fetch writes only FETCH_HEAD and remote-tracking refs (and origin's refs/approvals/*, never
// forced); a refspec into a local branch or tag, a forced fetch and an unknown remote are denied.
function checkFetch(a, dir) {
  const o = options(a, {
    flags: [
      '-q', '--quiet', '-v', '--verbose', '-p', '--prune', '--all', '--multiple', '--no-tags',
      '--dry-run',
    ],
  }); // prettier-ignore
  if (o.bad.length) throw new Deny(`git fetch ${o.bad[0]} isn't allowed; ${FETCH_FORM}`);
  const remoteOk = (r) => {
    if (r === 'origin' || /^[\w.-]+$/.test(r)) {
      if (r === 'origin' || git(dir, ['config', '--get', `remote.${r}.url`]) !== null) return true;
    }
    if (/^[a-z][\w+.-]*:/i.test(r) || r.includes('::')) return false; // a URL or transport
    const p = resolvePath(dir, r);
    const info = existsSync(p) ? repoInfo(p) : null;
    return info !== null && KNOWN_REPOS.has(info.repo);
  };
  const badRemote = (r) =>
    new Deny(
      `git fetch from ${r} is denied: fetch from origin, another configured remote, or a project repo by path (travel-app, travel-data, travel-data-e2e); ${FETCH_FORM}`,
    );
  const all = o.has('--all');
  const multiple = o.has('--multiple');
  if (all && o.operands.length) throw new Deny(`git fetch --all takes no remote; ${FETCH_FORM}`);
  const remotes = multiple ? o.operands : o.operands.slice(0, 1);
  const refspecs = multiple ? [] : o.operands.slice(1);
  for (const r of remotes) if (!remoteOk(r)) throw badRemote(r);
  if (o.has('-p') || o.has('--prune')) {
    const config = git(dir, ['config', '--get-regexp', '^remote\\..*\\.fetch$']) ?? '';
    if (refspecs.some((r) => r.includes('refs/approvals')) || config.includes('refs/approvals')) {
      throw new Deny(
        `git fetch --prune is denied where a fetch refspec names refs/approvals/ (it could delete approval records, A12); fetch without --prune`,
      );
    }
  }
  for (const r of refspecs) {
    if (r.startsWith('^')) continue; // a negative refspec only excludes
    const forced = r.startsWith('+');
    const [src, dst] = (forced ? r.slice(1) : r).split(':');
    if (dst === undefined || dst === '') {
      if (src) continue; // FETCH_HEAD (and the configured remote-tracking ref) only
      throw new Deny(`git fetch ${remotes[0]} ${r}: an empty refspec; ${FETCH_FORM}`);
    }
    if (dst.startsWith('refs/approvals/')) {
      if (
        /^refs\/approvals\/(\*|[\w./-]+)$/.test(src) &&
        /^refs\/approvals\/(\*|[\w./-]+)$/.test(dst)
      )
        continue; // origin-only and never forced: checked above (A12)
      throw new Deny(
        `git fetch ${remotes[0]} ${r}: refs/approvals/ is fetched only as 'refs/approvals/*:refs/approvals/*' from origin`,
      );
    }
    if (!src || !dst.startsWith('refs/remotes/')) {
      throw new Deny(
        `git fetch ${remotes[0]} ${r}: a fetch may write only remote-tracking refs or FETCH_HEAD, never a local branch or tag; use ${src || '<src>'}:refs/remotes/${remotes[0] ?? 'origin'}/${(src || 'main').replace(/^refs\/heads\//, '')}, or just ${src || '<src>'}`,
      );
    }
  }
}

function checkPush(a, info, dir, who) {
  const force = a.find((t) => /^(-f|--force|--force-with-lease|--force-if-includes)(=|$)/.test(t));
  if (force)
    throw new Deny(
      `git push ${force} is denied (force pushes are not allowed; sandbox spike/* uses a +refspec)`,
    );
  const o = options(a, { flags: ['-q', '--quiet', '-u', '--set-upstream', '-v', '--verbose'] });
  if (o.bad.length)
    throw new Deny(`git push ${o.bad[0]} isn't allowed; git push [-q] [-u] origin <refspec>`);
  const [remote, ...refspecs] = o.operands;
  if (!remote || !refspecs.length)
    throw new Deny('git push needs origin and an explicit refspec (git push origin main)');
  if (remote !== 'origin')
    throw new Deny('git push goes to origin only (git push origin <refspec>)');
  const short = (r) => r.replace(/^refs\/heads\//, '');
  for (const r of refspecs) {
    const forced = r.startsWith('+');
    const [src, dst = src] = (forced ? r.slice(1) : r).split(':');
    if (SPIKE.test(short(dst))) {
      if (info.repo !== SANDBOX) {
        throw new Deny(
          `a spike/* push is allowed only in travel-data-e2e (the sandbox), not ${info.repo}`,
        );
      }
      if (who.sub && !(who.agentType === 'spike-runner' && info.worktree)) {
        throw new Deny(
          'only the main session, or the spike-runner in a travel-data-e2e worktree, pushes spike/* (agents push nothing else)',
        );
      }
      continue;
    }
    if (forced)
      throw new Deny(`a +-forced refspec (${r}) is denied; only sandbox spike/* may be forced`);
    if (who.sub) {
      throw new Deny(
        `git push origin ${r} is main session only (agents push nothing: chunk branches stay local, BUILD 4.1)`,
      );
    }
    if (short(dst) === 'main') {
      if (!['main', 'HEAD', 'refs/heads/main'].includes(src))
        throw new Deny(`git push origin ${r}: push main itself (git push origin main)`);
      if (info.repo === SANDBOX && process.env.TRIP_DRIVER) {
        throw new Deny(
          "push origin main in travel-data-e2e is interactive only (TRIP_DRIVER is set): the sandbox's main holds e2e.yml",
        );
      }
      continue;
    }
    const tag = src.replace(/^refs\/tags\//, '');
    if (src === dst && git(dir, ['show-ref', '--verify', '--quiet', `refs/tags/${tag}`]) !== null)
      continue;
    throw new Deny(
      `git push origin ${r}: the main session pushes only main, tags, and sandbox spike/* branches`,
    );
  }
}

// ---------------------------------------------------------------- gh

function checkGh(cmd, who) {
  const t = ghArgs(cmd.words.slice(1).map((w) => w.text));
  const [group, action] = t;
  // Read-only gh (issue/pr/run/workflow/repo view and list, run watch, a GET gh api) passes for
  // anyone, in any shape.
  if (ghReadOnly(t)) return;
  if (group === 'pr') {
    throw new Deny(
      'gh pr (beyond gh pr view / gh pr list) is denied for everyone: there are no PRs (BUILD 4.1), and a PR could change main server-side, skipping the protected-range check',
    );
  }
  // No global flag before `api` (ghArgs drops -R/--hostname, which would retarget the POST; #22 S2).
  const pagesEnable = group === 'api' && cmd.words.length - 1 === t.length && isPagesEnable(t);
  if (group === 'api' && !pagesEnable) {
    throw new Deny(
      'a mutating gh api call (-X other than GET, -f/-F/--field/--raw-field, or --input) is denied for everyone: it could change main server-side; only a GET gh api <endpoint> (query parameters in the endpoint) is allowed, and, in an interactive main session, gh api -X POST repos/<owner>/travel-app/pages -f build_type=workflow',
    );
  }
  const what = pagesEnable ? 'gh api (Pages enable)' : `gh ${group} ${action ?? ''}`.trim();
  if (cmd.nested)
    throw new Deny(
      `unparseable shape: a mutating ${what} inside sh -c, eval or a command substitution; run it as a plain command`,
    );
  if (cmd.viaXargs || cmd.words.some((w) => w.dynamic)) {
    const dyn = cmd.words.find((w) => w.dynamic);
    throw new Deny(
      `${what} has an argument the guard can't evaluate (${dyn?.text || 'via xargs'}); ${AFTER_SUBSTITUTION}`,
    );
  }
  if (who.envChange) {
    throw new Deny(
      `an env-var assignment or export in the same command line as a mutating ${what} is denied; run ${what} in its own Bash call, without the assignment`,
    );
  }
  if (cmd.assigns.length) {
    throw new Deny(
      `an env-var prefix (${cmd.assigns.map((w) => w.text.replace(/=.*/, '')).join(', ')}) on a mutating ${what} is denied; run ${what} without it`,
    );
  }
  const mainOnly = () => {
    if (who.sub)
      throw new Deny(
        `${what} is main session only (the hook input has an agent_id, so this is a subagent); leave it to the main session and say so in your report`,
      );
  };
  const interactiveOnly = () => {
    mainOnly();
    if (process.env.TRIP_DRIVER)
      throw new Deny(
        `${what} is interactive only (TRIP_DRIVER is set): the deployment's settings change only with the owner present`,
      );
  };
  const rest = t.slice(2);
  switch (pagesEnable ? 'api pages' : `${group} ${action}`) {
    case 'api pages':
      interactiveOnly();
      return;
    case 'variable set': {
      interactiveOnly();
      const o = options(rest, { valued: ['-b', '--body', '-R', '--repo'] });
      // -R may also come before the subcommand (gh -R o/r variable set …), where ghArgs drops it.
      const all = cmd.words.slice(1).map((w) => w.text);
      const lead = options(all.slice(0, all.length - t.length), {
        valued: ['-R', '--repo', '--hostname'],
      });
      if (lead.has('--hostname') || lead.bad.length) {
        throw new Deny(
          'gh variable set: no --hostname or other global flags; name only -R <owner>/travel-app',
        );
      }
      const repos = [
        ...(lead.opts['-R'] ?? []),
        ...(lead.opts['--repo'] ?? []),
        ...(o.opts['-R'] ?? []),
        ...(o.opts['--repo'] ?? []),
      ];
      const bodies = [...(o.opts['-b'] ?? []), ...(o.opts['--body'] ?? [])];
      const form = `gh variable set <${[...DEPLOY_VARIABLES].join('|')}> -b <value> -R <owner>/travel-app`;
      if (o.bad.length || o.operands.length !== 1 || bodies.length !== 1) {
        throw new Deny(
          `gh variable set is allowed only as ${form} (no stdin, file, org, env or visibility forms)`,
        );
      }
      if (!DEPLOY_VARIABLES.has(o.operands[0])) {
        throw new Deny(
          `gh variable set may set only the deployment's phase-1 config names (${[...DEPLOY_VARIABLES].join(', ')}); ${o.operands[0]} stays the owner's`,
        );
      }
      if (repos.length !== 1 || !DEPLOY_REPO.test(repos[0])) {
        throw new Deny(
          `gh variable set must name the app repo with -R <owner>/travel-app; ${form}`,
        );
      }
      return;
    }
    case 'issue create':
    case 'issue comment':
      return;
    case 'issue edit': {
      mainOnly();
      const o = options(rest, { valued: ['--add-label', '--remove-label', '-R', '--repo'] });
      const labels = [...(o.opts['--add-label'] ?? []), ...(o.opts['--remove-label'] ?? [])]
        .flatMap((v) => v.split(','))
        .map((l) => l.trim());
      const repoLabels = [...REPO_LABELS].join(', ');
      if (o.bad.length || o.operands.length !== 1 || !labels.length) {
        throw new Deny(
          `gh issue edit is allowed only as gh issue edit <n> --add-label/--remove-label <${repoLabels}, or ${ownerLabel(cmd.cwd) || 'the owner label'}>`,
        );
      }
      const others = labels.filter((l) => !REPO_LABELS.has(l));
      if (!others.length) return;
      const label = ownerLabel(cmd.cwd);
      if (!label) {
        throw new Deny(
          `gh issue edit: git config trip.ownerLabel (the escalation label) is unset, so no label edit is allowed beyond the repo labels (${repoLabels})`,
        );
      }
      if (others.some((l) => l !== label)) {
        throw new Deny(
          `gh issue edit may add or remove only the repo labels (${repoLabels}) and the owner label (${label}, from git config trip.ownerLabel)`,
        );
      }
      return;
    }
    case 'label create': {
      mainOnly();
      const o = options(rest, {
        valued: ['-c', '--color', '-d', '--description', '-R', '--repo'],
      });
      if (o.bad.length || o.operands.length !== 1 || !LABEL_SET.test(o.operands[0])) {
        throw new Deny(
          "gh label create is allowed only as gh label create <name> [-c <color>] [-d <description>] [-R <repo>], <name> one of BUILD 4.1's set: tier:0-3, milestone:v0.<n>, stage:0-9, repo:travel-app|travel-data|both",
        );
      }
      return;
    }
    case 'issue close':
    case 'issue reopen':
    case 'workflow run':
      mainOnly();
      return;
    case 'run rerun': {
      mainOnly();
      const o = options(rest, { flags: ['--failed'], valued: ['-R', '--repo'] });
      if (
        o.bad.length ||
        o.operands.length !== 1 ||
        !/^\d+$/.test(o.operands[0]) ||
        !o.has('--failed')
      ) {
        throw new Deny('gh run rerun is allowed only as gh run rerun <id> --failed');
      }
      return;
    }
    case 'gist create':
    case 'gist edit':
      mainOnly();
      return checkGist(action, rest, cmd.cwd);
    default:
      throw new Deny(
        `${what} isn't on the allowlist of mutating gh subcommands (gh issue create/comment for anyone; gh issue edit/close/reopen, label create, workflow run, run rerun <id> --failed, gist create/edit for the main session; gh variable set of a deploy variable and the Pages enable for an interactive main session)`,
      );
  }
}

function checkGist(action, rest, cwd) {
  if (rest.some((x) => x === '--public' || x === '-p'))
    throw new Deny('gh gist --public / -p is denied: spike gists stay secret');
  const o =
    action === 'create'
      ? options(rest, { valued: ['-d', '--desc', '-f', '--filename'] })
      : options(rest, { valued: ['-f', '--filename'] });
  if (o.bad.length) {
    throw new Deny(
      `gh gist ${action} ${o.bad[0]} isn't allowed; gh gist create [-d <desc>] <files under .ai/spikes/public/> or gh gist edit <id> --filename <name> <file>`,
    );
  }
  const files = action === 'create' ? o.operands : o.operands.slice(1);
  if (action === 'edit' && (o.operands.length !== 2 || !(o.has('-f') || o.has('--filename')))) {
    throw new Deny(
      'gh gist edit is allowed only as gh gist edit <id> --filename <name> <file> (never the editor form)',
    );
  }
  if (!files.length || files.includes('-'))
    throw new Deny(`gh gist ${action} must name files under .ai/spikes/public/ (no stdin)`);
  if (cwd === null) throw new Deny(`can't tell which directory gh gist ${action} runs in`);
  for (const f of files) {
    if (!resolvePath(cwd, f).includes(`${sep}.ai${sep}spikes${sep}public${sep}`)) {
      throw new Deny(`gh gist ${action} may name only files under .ai/spikes/public/, not ${f}`);
    }
  }
}

// ---------------------------------------------------------------- scripts/approve

function isApprove(words) {
  const t = words.map((w) => w.text);
  const hit = (p) => /(^|\/)scripts\/approve$/.test(p ?? '');
  if (hit(t[0])) return true;
  return SHELLS.has(basename(t[0] ?? '')) && hit(t.slice(1).find((x) => !x.startsWith('-')));
}

guard('git', (input) => {
  const command = bashCommand(input);
  if (command === null) return;
  const w = walk(command, cwdOf(input));
  const who = {
    sub: isSubagent(input),
    agentType: input.agent_type ?? '',
    envChange: w.envChange,
    envNames: w.envNames,
    envUnknown: w.envUnknown,
  };
  if (w.commands.some((c) => isApprove(c.words))) {
    throw new Deny("running scripts/approve is denied: approving is the owner's alone (A12)");
  }
  if (w.opaque.length) {
    for (const text of w.texts) {
      if (/(^|[\s;&|(`'"])(\S*\/)?scripts\/approve(?=$|[\s;&|)`'"])/.test(text)) {
        throw new Deny("running scripts/approve is denied: approving is the owner's alone (A12)");
      }
      const m = scanMutating(text);
      if (m)
        throw new Deny(
          `unparseable shape (${w.opaque[0]}) containing a mutating "${m}"; run it as a plain command`,
        );
    }
  }
  for (const c of w.commands) {
    const head = c.words[0];
    if (head?.dynamic) {
      // A program name the guard can't read: judge it by its subcommand.
      const tokens = head.brace
        ? head.text.replace(/[{}]/g, '').split(',').slice(1)
        : c.words.slice(1).map((x) => x.text);
      if (MUTATING_NAMES.has(tokens[0] ?? '')) {
        throw new Deny(
          `a computed program name followed by "${tokens[0]}" is denied; name git or gh literally`,
        );
      }
    }
  }
  for (const c of w.commands) {
    const program = basename(c.words[0]?.text ?? '');
    if (program === 'git') checkGit(c, who);
    else if (program === 'gh') checkGh(c, who);
  }
});
