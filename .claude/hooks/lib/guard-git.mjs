// guard-git (BUILD 7.2, PreToolUse Bash): the allowlist for mutating git and gh subcommands.
// Read-only commands pass in any shape; every mutating one must match an allowed form, and the
// main-session-only forms are denied to subagents (hook input with agent_id). Denials start with
// [guard:git]; the canary (BUILD 3.1 item 5) is denied with [guard:git:canary].

import { existsSync, statSync } from 'node:fs';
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
  ghApiMutating,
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
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'source', '.']);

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
      `-c ${risky.replace(/=.*/, '')} can make git run another program; it's denied on any git command`,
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
        : 'git update-ref is not on the allowlist',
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
      throw new Deny('a fetch into refs/approvals/ from anywhere but origin is denied (A12)');
  }

  if (cmd.nested) {
    throw new Deny(
      `unparseable shape: a mutating ${what} inside sh -c, eval or a command substitution; run it as a plain command`,
    );
  }
  if (cmd.viaXargs || [...g.C, ...g.args].some((w) => w.dynamic)) {
    throw new Deny(
      `${what} has an argument the guard can't evaluate ($VAR or $(…)); spell out the literal value`,
    );
  }
  if (cmd.assigns.length) {
    const names = cmd.assigns.map((w) => w.text.replace(/=.*/, '')).join(', ');
    throw new Deny(`an env-var prefix (${names}) on a mutating ${what} is denied`);
  }
  if (who.envChange) {
    throw new Deny(
      `an env-var assignment or export in the same command line as a mutating ${what} is denied`,
    );
  }
  for (const c of g.configs) {
    if (/^core\.hookspath/i.test(c))
      throw new Deny(`-c core.hooksPath= on a mutating ${what} is denied`);
    if (/^wrapper\./i.test(c)) throw new Deny(`-c wrapper.* on a mutating ${what} is denied`);
    throw new Deny(`-c ${c.replace(/=.*/, '')} on a mutating ${what} is denied`);
  }
  if (g.other.length) throw new Deny(`${g.other[0]} on a mutating ${what} is denied`);
  const opts = a.includes('--') ? a.slice(0, a.indexOf('--')) : a;
  if (opts.includes('--no-verify')) throw new Deny(`--no-verify on a mutating ${what} is denied`);
  if (opts.some((t) => /^-[A-Za-z]*n[A-Za-z]*$/.test(t)))
    throw new Deny(`-n on a mutating ${what} is denied`);

  const dir = effectiveDir(cmd.cwd, g.C);
  if (dir === null) {
    throw new Deny(
      `can't tell which directory ${what} runs in (a cd or -C the guard can't evaluate); use git -C <literal path>`,
    );
  }
  if (!existsSync(dir)) throw new Deny(`${what} would run in ${dir}, which doesn't exist`);
  const info = repoInfo(dir);
  if (!info) throw new Deny(`${what}: ${dir} isn't in a git work tree`);
  if (!KNOWN_REPOS.has(info.repo)) {
    throw new Deny(
      `${what}: ${info.mainRoot} isn't one of the project repos (travel-app, travel-data, travel-data-e2e)`,
    );
  }
  const worktreeOp = sub === 'worktree' && (a[0] === 'add' || a[0] === 'remove');
  if (who.sub && !info.worktree && !worktreeOp) {
    throw new Deny(
      `a subagent's mutating ${what} must run in a worktree under .claude/worktrees/ (git -C <worktree> or cd <worktree> && git …), not in ${info.top}`,
    );
  }
  const mainOnly = (form) => {
    if (who.sub)
      throw new Deny(
        `${form} is main session only (the hook input has an agent_id, so this is a subagent)`,
      );
  };
  const onMain = (form) => {
    if (info.branch !== 'main')
      throw new Deny(`${form} runs on main only (this checkout is on ${info.branch})`);
  };
  const rev = (r) => git(dir, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]);

  switch (sub) {
    case 'add': {
      if (a[0] !== '--' || a.length < 2)
        throw new Deny('git add takes only -- <explicit file paths> (git add -- a.ts b.ts)');
      for (const w of g.args.slice(1)) {
        if (w.glob || /[*?[\]]/.test(w.text) || w.text.startsWith(':')) {
          throw new Deny(
            `git add -- needs explicit file paths, not globs or pathspec magic (${w.text})`,
          );
        }
        const p = resolvePath(dir, w.text);
        if (existsSync(p) && statSync(p).isDirectory()) {
          throw new Deny(`git add -- needs explicit file paths, not directories (${w.text})`);
        }
      }
      return;
    }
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
        throw new Deny('git commit -o needs the paths to commit');
      return;
    }
    case 'worktree': {
      const op = a[0];
      if (op === 'prune') {
        mainOnly('git worktree prune');
        if (a.slice(1).some((t) => t !== '-v' && t !== '--verbose'))
          throw new Deny('git worktree prune takes no options here');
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
        if (o.bad.length) throw new Deny(`git worktree add ${o.bad[0]} isn't allowed`);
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
    case 'fetch': {
      mainOnly('git fetch origin');
      const o = options(a, { flags: ['-q', '--quiet', '-v', '--verbose'] });
      if (o.bad.length)
        throw new Deny(
          `git fetch ${o.bad[0]} isn't allowed (fetch origin [main | refs/approvals/*], never forced)`,
        );
      if (o.operands[0] !== 'origin') throw new Deny('git fetch fetches from origin only');
      for (const r of o.operands.slice(1)) {
        const ok =
          /^(refs\/heads\/)?main$/.test(r) ||
          /^\+?(refs\/heads\/)?main:refs\/remotes\/origin\/main$/.test(r) ||
          /^refs\/approvals\/(\*|[\w./-]+):refs\/approvals\/(\*|[\w./-]+)$/.test(r);
        if (!ok)
          throw new Deny(
            `git fetch origin ${r}: only main and refs/approvals/* (never forced) are fetched`,
          );
      }
      return;
    }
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
      throw new Deny(`git ${sub} isn't on the allowlist of mutating git subcommands`);
  }
}

function checkPush(a, info, dir, who) {
  const force = a.find((t) => /^(-f|--force|--force-with-lease|--force-if-includes)(=|$)/.test(t));
  if (force)
    throw new Deny(
      `git push ${force} is denied (force pushes are not allowed; sandbox spike/* uses a +refspec)`,
    );
  const o = options(a, { flags: ['-q', '--quiet', '-u', '--set-upstream', '-v', '--verbose'] });
  if (o.bad.length) throw new Deny(`git push ${o.bad[0]} isn't allowed`);
  const [remote, ...refspecs] = o.operands;
  if (!remote || !refspecs.length) throw new Deny('git push needs origin and an explicit refspec');
  if (remote !== 'origin') throw new Deny('git push goes to origin only');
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
  if (group === 'pr') {
    throw new Deny(
      'gh pr is denied for everyone: there are no PRs (BUILD 4.1), and a PR could change main server-side, skipping the protected-range check',
    );
  }
  if (group === 'api' && ghApiMutating(t.slice(1))) {
    throw new Deny(
      'a mutating gh api call (-X other than GET, -f/-F/--field/--raw-field, or --input) is denied for everyone: it could change main server-side',
    );
  }
  if (ghReadOnly(t)) return;
  const what = `gh ${group} ${action ?? ''}`.trim();
  if (cmd.nested)
    throw new Deny(
      `unparseable shape: a mutating ${what} inside sh -c, eval or a command substitution`,
    );
  if (cmd.viaXargs || cmd.words.some((w) => w.dynamic))
    throw new Deny(`${what} has an argument the guard can't evaluate; spell out the literal value`);
  if (who.envChange) {
    throw new Deny(
      `an env-var assignment or export in the same command line as a mutating ${what} is denied`,
    );
  }
  if (cmd.assigns.length) {
    throw new Deny(
      `an env-var prefix (${cmd.assigns.map((w) => w.text.replace(/=.*/, '')).join(', ')}) on a mutating ${what} is denied`,
    );
  }
  const mainOnly = () => {
    if (who.sub)
      throw new Deny(
        `${what} is main session only (the hook input has an agent_id, so this is a subagent)`,
      );
  };
  const rest = t.slice(2);
  switch (`${group} ${action}`) {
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
    case 'run list':
    case 'run watch':
    case 'run view':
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
      throw new Deny(`${what} isn't on the allowlist of mutating gh subcommands`);
  }
}

function checkGist(action, rest, cwd) {
  if (rest.some((x) => x === '--public' || x === '-p'))
    throw new Deny('gh gist --public / -p is denied: spike gists stay secret');
  const o =
    action === 'create'
      ? options(rest, { valued: ['-d', '--desc', '-f', '--filename'] })
      : options(rest, { valued: ['-f', '--filename'] });
  if (o.bad.length) throw new Deny(`gh gist ${action} ${o.bad[0]} isn't allowed`);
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
  const who = { sub: isSubagent(input), agentType: input.agent_type ?? '', envChange: w.envChange };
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
