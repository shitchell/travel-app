#!/usr/bin/env bats
# scripts/review-session <brief> (plan v0.2 C17 deliverable 3; token report 6 recommendation 4):
# starts an interactive `claude` for an oversight or usage review from the main checkout, the
# working tree of `git rev-parse --git-common-dir` for the checkout holding the script, whatever
# the caller's cwd, so the project's hooks (the context ceiling) load. The brief it passes is the
# caller's argument with a fixed paragraph prepended telling the session to delegate log
# crunching (JSONL accounting) to a subagent.
# A stub `claude` on PATH records its cwd (pwd -P) and each argument, NUL-separated.

bats_require_minimum_version 1.5.0

setup() {
    local v
    for v in $(compgen -e | grep '^GIT_' || true); do unset "$v"; done
    unset LEFTHOOK LEFTHOOK_EXCLUDE
    export GIT_CONFIG_NOSYSTEM=1 GIT_PASSTHROUGH=true

    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    SCRIPT="$ROOT/scripts/review-session"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    export STUB_CWD="$BATS_TEST_TMPDIR/claude.cwd" STUB_ARGS="$BATS_TEST_TMPDIR/claude.args"
    mkdir -p "$STUBS" "$BATS_TEST_TMPDIR/elsewhere"
    cat >"$STUBS/claude" <<'STUB'
#!/usr/bin/env bash
pwd -P >"$STUB_CWD"
printf '%s\0' "$@" >"$STUB_ARGS"
exit 0
STUB
    chmod +x "$STUBS/claude"
    export PATH="$STUBS:$PATH"
    ELSEWHERE=$(cd "$BATS_TEST_TMPDIR/elsewhere" && pwd -P)
}

# main_tree_of <dir>: the working tree of <dir>'s git common dir, physical path.
main_tree_of() {
    local common
    common=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir)
    (cd "$common/.." && pwd -P)
}

# fixture_repo <dir>: a repo holding scripts/review-session (committed) and a worktree of it at
# <dir>/.claude/worktrees/w1.
fixture_repo() {
    mkdir -p "$1/scripts"
    git -C "$1" init -q -b main
    cp "$SCRIPT" "$1/scripts/review-session"
    echo .claude/worktrees/ >"$1/.gitignore"
    git -C "$1" add -A
    git -C "$1" -c commit.gpgsign=false -c user.email=t@example.org -c user.name=t \
        commit -q -m init --no-verify
    git -C "$1" worktree add -q -b w1 "$1/.claude/worktrees/w1" main
}

# arg_with <text>: prints the one recorded argument containing <text> (fails if none or several).
arg_with() {
    node -e '
        const fs = require("fs");
        const args = fs.readFileSync(process.argv[1], "utf8").split("\0").slice(0, -1);
        const hits = args.filter((a) => a.includes(process.argv[2]));
        if (hits.length !== 1) { console.error(`expected one arg with the brief, got ${hits.length}: ${JSON.stringify(args)}`); process.exit(1); }
        process.stdout.write(hits[0]);
    ' "$STUB_ARGS" "$1"
}

@test "the launcher exists and is executable" {
    [ -f "$SCRIPT" ]
    [ -x "$SCRIPT" ]
}

@test "from a cwd outside the checkout, claude starts in this repo's main checkout" {
    cd "$ELSEWHERE"
    run "$SCRIPT" "review the usage of the last unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_CWD")" = "$(main_tree_of "$ROOT")" ]
}

@test "run from a fixture repo's worktree (cwd outside), claude starts in the fixture's main working tree" {
    local fx="$BATS_TEST_TMPDIR/fixture"
    fixture_repo "$fx"
    cd "$ELSEWHERE"
    run "$fx/.claude/worktrees/w1/scripts/review-session" "oversight brief"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_CWD")" = "$(cd "$fx" && pwd -P)" ]
}

@test "run by a relative path from inside the fixture's worktree, claude still starts in the fixture's main working tree" {
    local fx="$BATS_TEST_TMPDIR/fixture"
    fixture_repo "$fx"
    cd "$fx/.claude/worktrees/w1"
    run ./scripts/review-session "oversight brief"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_CWD")" = "$(cd "$fx" && pwd -P)" ]
}

@test "run from a plain checkout (no worktree), claude starts in that checkout" {
    local fx="$BATS_TEST_TMPDIR/fixture"
    fixture_repo "$fx"
    cd "$ELSEWHERE"
    run "$fx/scripts/review-session" "oversight brief"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_CWD")" = "$(cd "$fx" && pwd -P)" ]
}

@test "the brief reaches claude intact, with the delegation paragraph (JSONL to a subagent) prepended" {
    local brief=$'Review the usage of unit 7.\nList the three costliest turns.'
    cd "$ELSEWHERE"
    run "$SCRIPT" "$brief"
    echo "$output"
    [ "$status" -eq 0 ]
    local arg
    arg=$(arg_with "Review the usage of unit 7.")
    # The brief is the tail, byte for byte; the delegation paragraph comes before it.
    [[ $arg == *"$brief" ]]
    local head=${arg%"$brief"}
    [[ -n ${head//[[:space:]]/} ]]
    [[ $head == *JSONL* ]]
    [[ $head == *subagent* ]]
}

@test "the delegation paragraph is fixed: two different briefs get the same prefix" {
    cd "$ELSEWHERE"
    run "$SCRIPT" "brief one"
    [ "$status" -eq 0 ]
    local a b
    a=$(arg_with "brief one")
    run "$SCRIPT" "brief two"
    [ "$status" -eq 0 ]
    b=$(arg_with "brief two")
    [ "${a%brief one}" = "${b%brief two}" ]
}
