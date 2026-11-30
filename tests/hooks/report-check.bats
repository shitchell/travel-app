#!/usr/bin/env bats
# report-check.sh (SubagentStop): schema-checks a chunk-supervisor's report file, blocks at most
# twice per agent, then lets the stop through and records report-invalid for L0 (BUILD 4.3).

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    HOOK="$ROOT/.claude/hooks/report-check.sh"
    FIX="$ROOT/tests/fixtures/hooks"
    PROJECT="$BATS_TEST_TMPDIR/project"
    REPORTS="$PROJECT/.ai/reports"
    mkdir -p "$REPORTS"
    export CLAUDE_PROJECT_DIR="$PROJECT"
}

# stop_input <agent_type> <agent_id> <message>
stop_input() {
    jq -cn --arg t "$1" --arg id "$2" --arg m "$3" --arg cwd "$PROJECT" '{
        session_id: "s1", transcript_path: "/dev/null", cwd: $cwd,
        hook_event_name: "SubagentStop", stop_hook_active: false,
        agent_id: $id, agent_type: $t, agent_transcript_path: "/dev/null",
        last_assistant_message: $m
    }'
}

stop() { # stop <agent_id> <message>
    run --separate-stderr "$HOOK" <<<"$(stop_input chunk-supervisor "$1" "$2")"
}

is_block() {
    [ "$status" -eq 0 ]
    [ "$(jq -r .decision <<<"$output")" = block ]
    [[ "$(jq -r .reason <<<"$output")" == "[guard:report-check]"* ]]
}

@test "fixtures: the valid reports pass the schema and the invalid ones don't" {
    for f in "$FIX"/chunk-report.valid-*.json; do
        run node "$ROOT/.claude/hooks/lib/validate-report.mjs" "$f"
        echo "$f: $output"
        [ "$status" -eq 0 ]
    done
    run node "$ROOT/.claude/hooks/lib/validate-report.mjs" "$FIX/chunk-report.invalid-types.json"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == */tier* ]]
    [[ $output == */commits/0* ]]
    [[ $output == *extra* ]]
    [[ $output == */hypotheses* ]]
    run node "$ROOT/.claude/hooks/lib/validate-report.mjs" "$FIX/chunk-report.invalid-finding.json"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == */findings/0* ]]
    [[ $output == *disposition* ]]
    [[ $output == */gates/0/result* ]]
    [[ $output == *lessonsQueued* ]]
}

@test "another agent type is ignored, even with no report" {
    for t in Explore general-purpose ""; do
        run --separate-stderr "$HOOK" <<<"$(stop_input "$t" a1 'done')"
        [ "$status" -eq 0 ]
        [ -z "$output" ]
        [ -z "$stderr" ]
    done
    [ ! -e "$REPORTS/.report-check" ]
}

@test "a valid report lets the stop through, silently" {
    cp "$FIX/chunk-report.valid-minimal.json" "$REPORTS/s0-example.json"
    stop a1 'Ready. Report: .ai/reports/s0-example.json'
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    cp "$FIX/chunk-report.valid-full.json" "$REPORTS/s0-example.json"
    stop a1 "Report written to $PROJECT/.ai/reports/s0-example.json."
    [ "$status" -eq 0 ]
    [ -z "$output" ]
}

@test "an invalid report blocks twice, then the stop goes through and report-invalid is recorded" {
    cp "$FIX/chunk-report.invalid-types.json" "$REPORTS/s0-example.json"
    stop a1 'Report: .ai/reports/s0-example.json'
    echo "$output"
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *"block 1 of 2"* ]]
    [[ "$(jq -r .reason <<<"$output")" == */tier* ]]
    stop a1 'Report: .ai/reports/s0-example.json'
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *"block 2 of 2"* ]]
    [ ! -e "$REPORTS/s0-example.report-invalid.json" ]

    stop a1 'Report: .ai/reports/s0-example.json'
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(jq -r '.decision // empty' <<<"$output")" = "" ]
    record="$REPORTS/s0-example.report-invalid.json"
    [ -f "$record" ]
    [ "$(jq -r .status "$record")" = report-invalid ]
    [ "$(jq -r .chunk "$record")" = s0-example ]
    [ "$(jq -r .agentId "$record")" = a1 ]
    [ "$(jq -r .reportPath "$record")" = "$REPORTS/s0-example.json" ]
    jq -e '.errors | length > 0 and all(type == "string")' "$record"
}

@test "the block count is per agent" {
    cp "$FIX/chunk-report.invalid-types.json" "$REPORTS/s0-example.json"
    stop a1 'Report: .ai/reports/s0-example.json'
    stop a1 'Report: .ai/reports/s0-example.json'
    stop a2 'Report: .ai/reports/s0-example.json'
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *"block 1 of 2"* ]]
}

@test "fixing the report after a block passes and clears the count and any report-invalid record" {
    cp "$FIX/chunk-report.invalid-types.json" "$REPORTS/s0-example.json"
    stop a1 'Report: .ai/reports/s0-example.json'
    is_block
    echo '{}' >"$REPORTS/s0-example.report-invalid.json"
    cp "$FIX/chunk-report.valid-minimal.json" "$REPORTS/s0-example.json"
    stop a1 'Report: .ai/reports/s0-example.json'
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    [ ! -e "$REPORTS/.report-check/a1" ]
    [ ! -e "$REPORTS/s0-example.report-invalid.json" ]
}

@test "a named report that doesn't exist blocks" {
    stop a1 'Report: .ai/reports/s0-example.json'
    echo "$output"
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *"$REPORTS/s0-example.json"* ]]
    [[ "$(jq -r .reason <<<"$output")" == *"no such file"* ]]
}

@test "a report that isn't JSON blocks" {
    echo 'not json' >"$REPORTS/s0-example.json"
    stop a1 'Report: .ai/reports/s0-example.json'
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *"not valid JSON"* ]]
}

@test "a report whose chunk field doesn't match its file name blocks" {
    cp "$FIX/chunk-report.valid-minimal.json" "$REPORTS/other.json"
    stop a1 'Report: .ai/reports/other.json'
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *"chunk"*"s0-example"*"other"* ]]
}

@test "a reply that names no report blocks; the third stop records report-invalid under the agent id" {
    stop a9 'All done.'
    echo "$output"
    is_block
    [[ "$(jq -r .reason <<<"$output")" == *".ai/reports/<chunk>.json"* ]]
    stop a9 'Still done.'
    is_block
    stop a9 'Done.'
    [ "$status" -eq 0 ]
    record="$REPORTS/a9.report-invalid.json"
    [ -f "$record" ]
    [ "$(jq -r .chunk "$record")" = null ]
    [ "$(jq -r .agentId "$record")" = a9 ]
}

@test "without CLAUDE_PROJECT_DIR the report resolves against the input cwd" {
    unset CLAUDE_PROJECT_DIR
    cp "$FIX/chunk-report.valid-minimal.json" "$REPORTS/s0-example.json"
    stop a1 'Report: .ai/reports/s0-example.json'
    [ "$status" -eq 0 ]
    [ -z "$output" ]
}

@test "malformed stdin blocks (exit 2, prefixed reason on stderr)" {
    for bad in 'not json' '[]' '"x"' '{}' \
        '{"agent_type":"chunk-supervisor","last_assistant_message":"x"}' \
        '{"agent_type":"chunk-supervisor","agent_id":"a1"}' \
        '{"agent_type":"chunk-supervisor","agent_id":"../a1","last_assistant_message":"x"}'; do
        run --separate-stderr "$HOOK" <<<"$bad"
        echo "$bad -> $status $stderr"
        [ "$status" -eq 2 ]
        [ -z "$output" ]
        [[ $stderr == "[guard:report-check]"* ]]
    done
}
