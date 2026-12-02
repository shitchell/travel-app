# Shared helpers for the .claude/hooks bite tests: synthetic hook stdin, verdict checks, and a
# scratch tree of the three repos (travel-app, travel-data, travel-data-e2e), each with a
# worktree under .claude/worktrees/.

ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
HOOKS="$ROOT/.claude/hooks"

# scratch_git <dir> <args...>: git in a scratch repo, with no signing and a fixed identity.
scratch_git() {
    local d=$1
    shift
    git -C "$d" -c commit.gpgsign=false -c tag.gpgsign=false -c user.email=t@example.org \
        -c user.name=t "$@"
}

# make_repo <dir>: a repo on main with one commit holding a.txt and .ai/.
make_repo() {
    mkdir -p "$1/.ai"
    git -C "$1" init -q -b main
    echo one >"$1/a.txt"
    echo '{}' >"$1/.ai/gates-active.json"
    echo .claude/worktrees/ >"$1/.gitignore"
    scratch_git "$1" add -A
    scratch_git "$1" commit -q -m init --no-verify
}

# make_worktree <repo> <name> <branch>
make_worktree() {
    scratch_git "$1" worktree add -q -b "$3" "$1/.claude/worktrees/$2" main
}

# build_tree <root>: the three repos with a worktree each, plus an unrelated repo.
build_tree() {
    local t=$1
    make_repo "$t/travel-app"
    make_repo "$t/travel-data"
    make_repo "$t/travel-data-e2e"
    make_repo "$t/other"
    make_worktree "$t/travel-app" c1 chunk/1-demo
    make_worktree "$t/travel-data" c2 chunk/2-demo
    make_worktree "$t/travel-data-e2e" s1 spike/1-demo
}

# hook_input <tool> <tool_input json> <cwd> [agent_type]: PreToolUse stdin; an agent_type
# makes it a subagent's call (agent_id present), none makes it the main session's.
hook_input() {
    jq -nc --arg tool "$1" --argjson in "$2" --arg cwd "$3" --arg type "${4:-}" '
        {session_id: "s1", hook_event_name: "PreToolUse", tool_name: $tool, tool_input: $in,
         cwd: $cwd, permission_mode: "acceptEdits"}
        + (if $type == "" then {} else {agent_id: "a0123456789abcdef", agent_type: $type} end)'
}

bash_input() { # bash_input <command> <cwd> [agent_type]
    hook_input Bash "$(jq -nc --arg c "$1" '{command: $c}')" "$2" "${3:-}"
}

# run_hook <hook> <stdin>
run_hook() {
    run "$HOOKS/$1" <<<"$2"
}

# denied <guard name> [substring]: the hook printed a deny whose reason starts [guard:<name>].
denied() {
    if [[ $status -ne 0 ]]; then
        echo "expected a deny on exit 0, got exit $status: $output"
        return 1
    fi
    local reason
    reason=$(jq -er 'select(.hookSpecificOutput.hookEventName == "PreToolUse"
        and .hookSpecificOutput.permissionDecision == "deny")
        | .hookSpecificOutput.permissionDecisionReason' <<<"$output") || {
        echo "expected a deny, got: $output"
        return 1
    }
    if [[ $reason != "[guard:$1] "* ]]; then
        echo "expected the prefix [guard:$1], got: $reason"
        return 1
    fi
    if [[ -n ${2:-} && $reason != *"$2"* ]]; then
        echo "expected the reason to mention '$2', got: $reason"
        return 1
    fi
}

# allowed: the hook said nothing and exited 0 (it never prints an allow, which would skip the
# permission rules).
allowed() {
    if [[ $status -ne 0 || -n $output ]]; then
        echo "expected silence on exit 0, got exit $status: $output"
        return 1
    fi
}

# put_list <tree> <content>: write <content> as the tree's scripts/gates/protected-paths (the list
# guard-protected reads from the target worktree's top level).
put_list() {
    mkdir -p "$1/scripts/gates"
    printf '%s' "$2" >"$1/scripts/gates/protected-paths"
}
