// guard-state (BUILD 3, 7.2, PreToolUse Edit|Write|Bash): STATE.md has one writer, the main
// session (L0). A subagent (hook input with agent_id) may not write .ai/STATE.md or
// .ai/state-archive/.

import { Deny, guard, isSubagent } from './hook.mjs';
import { targetsOf } from './paths.mjs';

const STATE = /(^|\/)\.ai\/(STATE\.md|state-archive(\/|$))/;

guard('state', (input) => {
  const { paths, unknown } = targetsOf(input);
  if (!isSubagent(input)) return;
  const hit =
    paths.find((p) => STATE.test(p)) ?? unknown.find((t) => /STATE\.md|state-archive/.test(t));
  if (hit) {
    throw new Deny(
      `STATE.md has one writer, the main session (L0); this is a subagent (${input.agent_type ?? 'unknown type'}), ` +
        `so writing ${hit} is denied. Put what L0 needs in your report or reply instead`,
    );
  }
});
