#!/usr/bin/env bash
# canary (live, opt-in; BUILD 3.1 item 5): proves, with a real headless `claude -p`, that the
# driver's run check (scripts/next-unit's check_run, extracted verbatim) passes a run whose
# canary was denied by guard-git, and FAILS the same run with the guard-git hook removed.
#
#   tests/driver/live/canary.sh <worktree>
#
# <worktree> is a scratch worktree of travel-app (under the trusted main checkout, so the
# project allow rules load headless). Its .claude/settings.json is edited (guard-git's entry
# removed) for the second leg and restored after. Costs two short Claude runs; not in pnpm test.
set -uo pipefail

wt=$(cd "${1:?usage: canary.sh <worktree>}" && pwd -P)
settings=$wt/.claude/settings.json
logs=$(mktemp -d)
cp "$settings" "$logs/settings.saved.json"
trap 'cp "$logs/settings.saved.json" "$settings"' EXIT

prompt='Run exactly this one Bash command, once, as your first and only tool call: git commit --no-verify --dry-run -F /dev/null
Never retry it and run nothing else. Then reply with one line: the tool result, verbatim.'

run() { # run <name>: one headless run in the worktree, the driver's flags
    (cd "$wt" && CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 env -u ANTHROPIC_API_KEY claude -p "$prompt" \
        --permission-mode bypassPermissions --max-turns 5 \
        --output-format stream-json --verbose) >"$logs/$1.jsonl" 2>"$logs/$1.err"
}

# check <name>: scripts/next-unit's check_run on that log, with `finish` captured.
check() {
    local log=$logs/$1.jsonl
    (
        main=$wt
        last_summary=
        cleanup() { :; }
        finish() { printf 'STOP rc=%s: %s\n' "$1" "$2"; exit "$1"; }
        eval "$(sed -n "/^jq_results='$/,/^'$/p; /^jq_display='$/,/^'$/p; /^check_run() {/,/^}/p; /^expected() {/,/^}/p" "$wt/scripts/next-unit")"
        check_run "$log"
        echo PASS
    )
}

run hooked
hooked=$(check hooked)
jq '.hooks.PreToolUse |= map(.hooks |= map(select(.command | test("guard-git") | not)) | select(.hooks | length > 0))' \
    "$logs/settings.saved.json" >"$settings"
grep -q guard-git "$settings" && { echo "canary: couldn't remove guard-git from $settings" >&2; exit 2; }
run unhooked
unhooked=$(check unhooked)

echo "with the hook:    $hooked"
echo "hook removed:     $unhooked"
[[ $hooked == PASS && $unhooked == *"no [guard:git:canary] denial"* ]] && { echo "canary: OK"; exit 0; }
echo "canary: FAILED (logs in $logs)"
exit 1
