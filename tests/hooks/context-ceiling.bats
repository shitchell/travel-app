#!/usr/bin/env bats
# context-ceiling.sh (PostToolUse, every tool; build:D19): warn an agent once its context passes
# the hand-off ceiling, once per TRIP_CONTEXT_NAG step, and stay silent (exit 0) otherwise. The
# main session's text depends on TRIP_DRIVER (plan v0.2 C17): set, the driver starts a fresh L0;
# unset (an interactive session), write the hand-off and tell the owner to start a fresh session.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    HOOK="$ROOT/.claude/hooks/context-ceiling.sh"
    export TRIP_CONTEXT_STATE="$BATS_TEST_TMPDIR/state"
    export TRIP_CONTEXT_CEILING=150000 TRIP_CONTEXT_NAG=25000
    DIR="$BATS_TEST_TMPDIR/project"
    SESSION=session-1
    MAIN="$DIR/$SESSION.jsonl"
    SUB="$DIR/$SESSION/subagents/agent-a1b2.jsonl"
    mkdir -p "$(dirname "$SUB")"
    : >"$MAIN"
    : >"$SUB"
    unset TRIP_DRIVER
}

# turn <file> <cache_read>: append an assistant message with that much cached context.
turn() {
    jq -cn --argjson r "$2" '{type: "assistant", message: {usage: {input_tokens: 10, cache_read_input_tokens: $r, cache_creation_input_tokens: 0, output_tokens: 5}}}' >>"$1"
    echo '{"type":"user","message":{"content":"x"}}' >>"$1"
}

main_in() { jq -cn --arg s "$SESSION" --arg t "$MAIN" '{session_id: $s, transcript_path: $t, tool_name: "Bash"}'; }
sub_in() { jq -cn --arg s "$SESSION" --arg t "$MAIN" '{session_id: $s, transcript_path: $t, agent_id: "a1b2", agent_type: "implementer", tool_name: "Bash"}'; }

@test "under the ceiling: silent, exit 0" {
    turn "$MAIN" 100000
    run "$HOOK" <<<"$(main_in)"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
}

@test "main session over the ceiling with TRIP_DRIVER=1: the driver text (hand off through STATE.md; the driver starts a fresh L0), once" {
    export TRIP_DRIVER=1
    turn "$MAIN" 160000
    run "$HOOK" <<<"$(main_in)"
    [ "$status" -eq 0 ]
    jq -e '.hookSpecificOutput.hookEventName == "PostToolUse"' <<<"$output"
    jq -e '.hookSpecificOutput.additionalContext | test("160k") and test("STATE.md")
        and test("The driver starts a fresh L0")' <<<"$output"
    run "$HOOK" <<<"$(main_in)"
    [ -z "$output" ]
}

@test "main session over the ceiling without TRIP_DRIVER: the interactive text (hand-off, then tell the owner to start a fresh session), once" {
    turn "$MAIN" 160000
    run "$HOOK" <<<"$(main_in)"
    [ "$status" -eq 0 ]
    jq -e '.hookSpecificOutput.hookEventName == "PostToolUse"' <<<"$output"
    # Stable phrases: the step boundary, STATE.md's Next action for an L0, a hand-off note in
    # the reply otherwise, and the owner starting a fresh session; never the driver's line.
    jq -e '.hookSpecificOutput.additionalContext | test("160k") and test("next step boundary")
        and test("Next action") and test("hand-off note") and test("owner")
        and test("start a fresh session") and (test("driver starts") | not)' <<<"$output"
    run "$HOOK" <<<"$(main_in)"
    [ -z "$output" ]
}

@test "repeats only after another NAG step" {
    turn "$MAIN" 160000
    run "$HOOK" <<<"$(main_in)"
    [ -n "$output" ]
    turn "$MAIN" 170000
    run "$HOOK" <<<"$(main_in)"
    [ -z "$output" ]
    turn "$MAIN" 176000
    run "$HOOK" <<<"$(main_in)"
    jq -e '.hookSpecificOutput.additionalContext | test("176k")' <<<"$output"
}

@test "a subagent reads its own transcript, not the parent's, and is told to return a hand-off" {
    turn "$MAIN" 400000
    turn "$SUB" 50000
    run "$HOOK" <<<"$(sub_in)"
    [ -z "$output" ]
    turn "$SUB" 155000
    run "$HOOK" <<<"$(sub_in)"
    jq -e '.hookSpecificOutput.additionalContext | test("155k") and test("hand-off") and (test("STATE.md") | not)' <<<"$output"
}

@test "the latest assistant message wins, not the largest" {
    turn "$MAIN" 300000
    turn "$MAIN" 20000
    run "$HOOK" <<<"$(main_in)"
    [ -z "$output" ]
}

@test "unreadable input or a missing transcript never breaks the tool call" {
    run "$HOOK" <<<'not json'
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    run "$HOOK" <<<'{"session_id":"s","transcript_path":"/nonexistent.jsonl"}'
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    run "$HOOK" <<<'{"session_id":"../x","transcript_path":"/etc/hostname"}'
    [ "$status" -eq 0 ]
    [ -z "$output" ]
}
