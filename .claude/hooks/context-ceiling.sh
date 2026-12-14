#!/usr/bin/env bash
# PostToolUse hook (every tool; build:D19): tell an agent when its context has grown past the
# hand-off ceiling, so it hands off to a fresh agent instead of re-reading a huge context on every
# turn. Cost is roughly turns x context size; one agent riding to 300-450k was the largest
# avoidable spend in C0-C11 (build:D19's rationale has the numbers).
#
# Context = the latest assistant message's input + cache_read + cache_creation tokens, read from
# the agent's own transcript: the main session's is `transcript_path`; a subagent's is
# <dir of transcript_path>/<session_id>/subagents/agent-<agent_id>.jsonl. The transcript is
# written asynchronously, so the reading can lag a turn; that's fine for a ceiling.
#
# It says so once when the ceiling is crossed, then again every TRIP_CONTEXT_NAG more tokens, through
# additionalContext. The main session's text depends on TRIP_DRIVER (plan v0.2 C17): set (a driver
# unit), L0 hands off through STATE.md and the driver starts a fresh L0; unset (an interactive
# session, L0 or an oversight or usage review), it writes the hand-off at the next step boundary
# (STATE.md's Next action for an L0, a hand-off note in the reply otherwise) and tells the owner
# to start a fresh session from it. A subagent is told to commit and return a hand-off summary. Below the ceiling, or on anything it can't read, it
# prints nothing and exits 0: a ceiling must never break a tool call.
#
#   TRIP_CONTEXT_CEILING  tokens (default 150000)
#   TRIP_CONTEXT_NAG      tokens between repeats once over (default 25000)
#   TRIP_CONTEXT_STATE    directory for the last-warned marks (default ${XDG_RUNTIME_DIR:-/tmp}/trip-context-ceiling)

set -uo pipefail

ceiling=${TRIP_CONTEXT_CEILING:-150000}
nag=${TRIP_CONTEXT_NAG:-25000}
state_dir=${TRIP_CONTEXT_STATE:-${XDG_RUNTIME_DIR:-/tmp}/trip-context-ceiling}

input=$(cat)
read -r session agent transcript < <(jq -r '[.session_id // "", .agent_id // "", .transcript_path // ""] | map(if . == "" then "-" else . end) | @tsv' <<<"$input" 2>/dev/null) || exit 0
[[ $session != - && $transcript != - ]] || exit 0
[[ $session =~ ^[A-Za-z0-9._-]+$ ]] || exit 0

if [[ $agent == - ]]; then
    file=$transcript
    who=main
else
    [[ $agent =~ ^[A-Za-z0-9._-]+$ ]] || exit 0
    file="$(dirname -- "$transcript")/$session/subagents/agent-$agent.jsonl"
    who=$agent
fi
[[ -f $file ]] || exit 0

ctx=$(tail -n 400 -- "$file" | jq -n 'last(inputs | select(.type == "assistant" and .message.usage != null) | .message.usage | (.input_tokens // 0) + (.cache_read_input_tokens // 0) + (.cache_creation_input_tokens // 0)) // 0' 2>/dev/null) || exit 0
[[ $ctx =~ ^[0-9]+$ ]] || exit 0
((ctx >= ceiling)) || exit 0

level=$(((ctx - ceiling) / nag))
mkdir -p -- "$state_dir" 2>/dev/null || exit 0
mark="$state_dir/$session.$who"
last=$(cat -- "$mark" 2>/dev/null || echo -1)
[[ $last =~ ^-?[0-9]+$ ]] || last=-1
((level > last)) || exit 0
echo "$level" >"$mark"

k=$((ctx / 1000))
if [[ $who == main && -z ${TRIP_DRIVER:-} ]]; then
    msg="[context-ceiling] Your context is ${k}k tokens, over the ${ceiling} hand-off ceiling (build:D19). Every further turn re-reads all of it. At the next step boundary (not mid-edit), write the hand-off: as L0, update .ai/STATE.md's Next action (the chunk, the pipeline step reached, the worktree and branch, the commits so far, and what the next step needs); as any other session, put a hand-off note in your reply (what is done, what is left, the exact next step). Then tell the owner to start a fresh session from it, and stop."
elif [[ $who == main ]]; then
    msg="[context-ceiling] Your context is ${k}k tokens, over the ${ceiling} hand-off ceiling (build:D19). Every further turn re-reads all of it. At the next step boundary (not mid-edit): update .ai/STATE.md so a fresh L0 can resume (Next action names the chunk, the pipeline step reached, the worktree and branch, the commits so far, and what the next step needs), then end the session. The driver starts a fresh L0 on the same next action."
else
    msg="[context-ceiling] Your context is ${k}k tokens, over the ${ceiling} hand-off ceiling (build:D19). Every further turn re-reads all of it. Finish the step you're in, commit what is done (git add -- <paths>; git commit -F <file>), and return now with a hand-off: what is done (commits), what is left, and the exact next step, so a fresh agent can continue from it."
fi
jq -cn --arg c "$msg" '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $c}}'
exit 0
