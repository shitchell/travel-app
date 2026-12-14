// guard-host (PreToolUse Bash; plan v0.2 C17 deliverable 4; S7S-01): a headless unit
// (TRIP_DRIVER set) doesn't reach other hosts. It denies `ssh` with any destination, and `scp` or
// `rsync` with a remote operand (`host:...`, `user@host:...`, `host::module` or a `scp://` /
// `rsync://` URL), alone, inside a compound command, `sh -c`, `eval` or $(...). Local rsync and
// everything in a session without TRIP_DRIVER pass. It decides on parsed command words, so quoted
// text (`echo "ssh host"`) isn't a command and passes. An operand it can't read (a variable, a
// substitution) or a call through xargs is denied (fail closed), and so is a shape the parser
// can't follow that mentions one of the three programs. Denials start with [guard:host].

import { Deny, bashCommand, cwdOf, guard } from './hook.mjs';
import { basename, walk } from './shell.mjs';

const ALLOWED =
  'a headless (driver) unit does not reach other hosts. Report the need to L0 (in your reply or ' +
  'report); the interactive unit does it';

const PROGRAMS = new Set(['ssh', 'scp', 'rsync']);
// [user@]host:path, host::module, or a scp:// / rsync:// URL; a "/" before the first ":" makes it
// a local path (as scp and rsync read it).
const REMOTE = /^(?:(?:scp|rsync|ssh):\/\/|[^/:]+::?)/;

/** The remote operand of an scp/rsync command, or null. */
function remoteOperand(words) {
  for (const w of words.slice(1)) {
    if (w.text.startsWith('-')) continue;
    // A computed operand can't be read, so it's taken as remote (fail closed).
    if (REMOTE.test(w.text) || w.dynamic) return w.text;
  }
  return null;
}

guard('host', (input) => {
  if (!process.env.TRIP_DRIVER) return;
  const command = bashCommand(input);
  if (command === null) return;
  const w = walk(command, cwdOf(input));
  if (w.opaque.length) {
    for (const text of w.texts) {
      const m = /(^|[\s;&|(`'"])(?:\S*\/)?(ssh|scp|rsync)(?=$|[\s;&|)`'"])/.exec(text);
      if (m) {
        throw new Deny(
          `unparseable shape (${w.opaque[0]}) containing "${m[2]}": ${ALLOWED}, not this unit.`,
        );
      }
    }
  }
  for (const c of w.commands) {
    const program = basename(c.words[0]?.text ?? '');
    if (!PROGRAMS.has(program)) continue;
    if (c.viaXargs) {
      throw new Deny(
        `${program} run through xargs (operands the guard can't read) is denied here: ${ALLOWED}, not this unit.`,
      );
    }
    if (program === 'ssh') {
      if (c.words.slice(1).some((x) => !x.text.startsWith('-'))) {
        throw new Deny(`ssh to another host is denied here: ${ALLOWED}, not this unit.`);
      }
      continue;
    }
    const remote = remoteOperand(c.words);
    if (remote !== null) {
      throw new Deny(
        `${program} with the remote operand "${remote}" is denied here: ${ALLOWED}, not this unit.`,
      );
    }
  }
});
