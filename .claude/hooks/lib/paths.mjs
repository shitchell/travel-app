// Write targets for the path guards: an Edit/Write's file_path, or the files a Bash command
// writes as far as the parser can see (redirections, tee, cp, mv, rm, sed -i, chmod, …).

import { Deny, bashCommand, cwdOf, editTarget } from './hook.mjs';
import { resolvePath, walk, writeTargets } from './shell.mjs';

/**
 * What the tool call writes: `paths` (absolute), and `unknown`, the literal parts of Bash write
 * targets the guard couldn't evaluate ("$PWD/x" gives "/x").
 */
export function targetsOf(input) {
  const cwd = cwdOf(input);
  const file = editTarget(input);
  if (file !== null) return { paths: [resolvePath(cwd, file)], unknown: [] };
  const command = bashCommand(input);
  if (command === null) return { paths: [], unknown: [] };
  const t = walk(command, cwd).commands.map((c) => writeTargets(c));
  return { paths: t.flatMap((x) => x.paths), unknown: t.flatMap((x) => x.unknownTexts) };
}

export { Deny };
