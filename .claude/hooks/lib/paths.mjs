// Write targets for the path guards: an Edit/Write's file_path, or the files a Bash command
// writes as far as the parser can see (redirections, tee, cp, mv, rm, sed -i, chmod, …).

import { Deny, bashCommand, cwdOf, editTarget } from './hook.mjs';
import { resolvePath, walk, writeTargets } from './shell.mjs';

/** Absolute paths the tool call writes, or null for a tool that writes nothing. */
export function targetsOf(input) {
  const cwd = cwdOf(input);
  const file = editTarget(input);
  if (file !== null) return [resolvePath(cwd, file)];
  const command = bashCommand(input);
  if (command === null) return null;
  return walk(command, cwd).commands.flatMap((c) => writeTargets(c).paths);
}

export { Deny };
