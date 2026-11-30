// guard-readonly (BUILD 7.2, PreToolUse Bash|Edit|Write): a reviewer-lens is read-only. It
// denies the agent every Edit/Write, and every Bash command that writes a file, mutates git or
// gh, or changes dependencies or formatting.

import { Deny, bashCommand, editTarget, guard } from './hook.mjs';
import { basename, walk, writeTargets } from './shell.mjs';
import { ghReadOnly, gitReadOnly, parseGit, scanMutating } from './classify.mjs';

const PM = new Set(['pnpm', 'npm', 'yarn', 'npx', 'pnpx']);
const PM_WRITES = new Set(['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade',
  'ci', 'link', 'unlink', 'dedupe', 'prune', 'patch', 'patch-commit', 'publish', 'format', 'import', 'rebuild']); // prettier-ignore

function mutation(c) {
  const t = c.words.map((w) => w.text);
  const program = basename(t[0] ?? '');
  if (writeTargets(c).writes) return 'it writes a file';
  if (program === 'git') {
    const g = parseGit(c.words);
    if (
      !g.infoOnly &&
      !gitReadOnly(
        g.sub,
        g.args.map((w) => w.text),
      )
    )
      return `git ${g.sub} changes the repo`;
    if (g.args.some((w) => w.text === '--output' || w.text.startsWith('--output='))) {
      return `git ${g.sub} --output writes a file`;
    }
  }
  if (program === 'gh' && !ghReadOnly(t.slice(1)))
    return `gh ${t.slice(1, 3).join(' ')} changes GitHub`;
  if (PM.has(program)) {
    const sub = t.slice(1).find((x) => !x.startsWith('-'));
    if (sub && PM_WRITES.has(sub)) return `${program} ${sub} changes dependencies or files`;
  }
  if (t.some((x) => basename(x) === 'prettier') && t.some((x) => x === '--write' || x === '-w'))
    return 'prettier --write rewrites files';
  if (t.some((x) => basename(x) === 'eslint') && t.some((x) => x.startsWith('--fix')))
    return 'eslint --fix rewrites files';
  return null;
}

guard('readonly', (input) => {
  const file = editTarget(input);
  const command = file === null ? bashCommand(input) : null;
  if (input.agent_type !== 'reviewer-lens') return;
  if (file !== null)
    throw new Deny(`reviewer-lens is read-only: ${input.tool_name} of ${file} is denied`);
  if (command === null) return;
  const w = walk(command, typeof input.cwd === 'string' ? input.cwd : process.cwd());
  for (const c of w.commands) {
    const why = mutation(c);
    if (why) throw new Deny(`reviewer-lens is read-only, and this command is denied: ${why}`);
  }
  if (w.opaque.length) {
    for (const text of w.texts) {
      const m = scanMutating(text);
      if (m)
        throw new Deny(
          `reviewer-lens is read-only: "${m}" (in a shape the guard can't parse) is denied`,
        );
    }
  }
});
