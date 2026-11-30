#!/usr/bin/env bash
# SubagentStop hook (BUILD 4.3, 7.2): a chunk-supervisor may stop only once the report its reply
# names (.ai/reports/<chunk>.json, relative to the project dir) passes
# .ai/schemas/chunk-report.schema.json. Any other agent type is ignored.
#
# An invalid, missing or unnamed report blocks the stop, at most twice per agent_id (the count is
# kept in .ai/reports/.report-check/<agent_id>). The third stop goes through and records
# .ai/reports/<chunk>.report-invalid.json for L0 (named for the agent_id when the chunk is
# unknown). A valid report clears the count and any earlier report-invalid record.
#
# Malformed stdin fails closed: exit 2 with the reason on stderr, which blocks the stop.

set -uo pipefail

NAME=report-check
MAX_BLOCKS=2
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

fail_closed() {
    printf '[guard:%s] %s\n' "$NAME" "$1" >&2
    exit 2
}

input=$(cat)
jq -e 'type == "object"' >/dev/null 2>&1 <<<"$input" || fail_closed "stdin is not a JSON object"
jq -e 'has("agent_type") and (.agent_type | type == "string")' >/dev/null <<<"$input" ||
    fail_closed "stdin has no string agent_type"
[[ $(jq -r .agent_type <<<"$input") == chunk-supervisor ]] || exit 0

agent_id=$(jq -r 'if (.agent_id | type) == "string" then .agent_id else "" end' <<<"$input")
[[ $agent_id =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] ||
    fail_closed "stdin has no usable agent_id (letters, digits, '.', '_', '-')"
jq -e '.last_assistant_message | type == "string"' >/dev/null <<<"$input" ||
    fail_closed "stdin has no string last_assistant_message"

project=${CLAUDE_PROJECT_DIR:-$(jq -r '.cwd // empty' <<<"$input")}
[[ -n $project && -d $project ]] || fail_closed "no project dir (CLAUDE_PROJECT_DIR or cwd)"

reports="$project/.ai/reports"
state="$reports/.report-check/$agent_id"

# The reply's mention of its report; the one nearest the end wins.
named=$(jq -r .last_assistant_message <<<"$input" |
    grep -oE '\.ai/reports/[A-Za-z0-9][A-Za-z0-9._-]*\.json' |
    grep -vE '\.report-invalid\.json$' | tail -n 1)

chunk=''
report=''
if [[ -z $named ]]; then
    errors="the reply names no report; write it and end the reply with its path, .ai/reports/<chunk>.json"
else
    chunk=$(basename "$named" .json)
    report="$project/$named"
    errors=$(node "$HERE/lib/validate-report.mjs" "$report" "$chunk" 2>&1)
    case $? in
        0)
            rm -f -- "$state" "$reports/$chunk.report-invalid.json"
            exit 0
            ;;
        1) ;;
        *) errors="the report validator failed: $errors" ;;
    esac
fi

count=$(cat -- "$state" 2>/dev/null)
[[ $count =~ ^[0-9]+$ ]] || count=0

if ((count < MAX_BLOCKS)); then
    count=$((count + 1))
    mkdir -p -- "${state%/*}" && printf '%s\n' "$count" >"$state"
    jq -cn --arg r "[guard:$NAME] ${report:-the chunk report} is not a valid chunk report (block $count of $MAX_BLOCKS; after that the stop goes through as report-invalid). Fix it, then stop again:
$errors" '{decision: "block", reason: $r}'
    exit 0
fi

# Out of blocks: let the stop through and tell L0.
record="$reports/${chunk:-$agent_id}.report-invalid.json"
mkdir -p -- "$reports"
jq -n --arg chunk "$chunk" --arg id "$agent_id" --arg path "$report" --arg errors "$errors" '{
    status: "report-invalid",
    chunk: (if $chunk == "" then null else $chunk end),
    agentId: $id,
    reportPath: (if $path == "" then null else $path end),
    errors: ($errors | split("\n") | map(select(. != "")))
}' >"$record"
jq -cn --arg m "[guard:$NAME] chunk report still invalid after $MAX_BLOCKS blocks; recorded $record for L0" \
    '{systemMessage: $m}'
exit 0
