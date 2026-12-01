#!/usr/bin/env bats
# ci-checks (the check set, its gate flags and tree-id cache), pre-push and refs-trailer,
# run in a scratch repo with the real scripts and stubbed check commands.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    mkdir -p "$REPO/scripts/gates" "$REPO/.ai" "$STUBS"
    cp "$ROOT"/scripts/gates/{ci-checks,pre-push,refs-trailer} "$REPO/scripts/gates/"
    # A fixture with every gate off, not the repo's live flags: those turn on as stages land
    # (cairn-coverage from stage 1), and these cases test ci-checks, not today's flag values.
    jq '.gates |= with_entries(.value = {active: false, until: "a later stage (fixture)"})' \
        "$ROOT/.ai/gates-active.json" >"$REPO/.ai/gates-active.json"
    # Stub checks: each records its run, and fails when named in $STUB_FAIL.
    for g in genericness secrets; do
        printf '#!/usr/bin/env bash\necho %s >>"$STUB_RUNS"\n[[ " $STUB_FAIL " != *" %s "* ]]\n' "$g" "$g" \
            >"$REPO/scripts/gates/$g"
        chmod +x "$REPO/scripts/gates/$g"
    done
    printf '#!/usr/bin/env bash\nshift 2\necho "pnpm $1" >>"$STUB_RUNS"\necho "ran $1"\n[[ " $STUB_FAIL " != *" $1 "* ]]\n' \
        >"$STUBS/pnpm"
    chmod +x "$STUBS/pnpm"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs" STUB_FAIL=''
    cd "$REPO"
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify
    CACHE="$(git rev-parse --path-format=absolute --git-common-dir)/ci-checks-passed"
}

@test "ci-checks --list: always-on checks run; flagged-off gates are marked not active" {
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 0 ]
    for c in typecheck lint stylelint genericness secrets "test (unit, scripts)" test:golden test:cli build test:e2e; do
        [[ $output == *"RUN   $c:"* ]]
    done
    [[ $output == *"SKIP  trip-validate: not active until"* ]]
    [[ $output == *"SKIP  cairn-coverage: not active until a later stage (fixture)"* ]]
}

@test "ci-checks: a gate flagged on in gates-active.json joins the run" {
    jq '.gates["cairn-coverage"].active = true' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [[ $output == *"RUN   cairn-coverage: cairn validate --coverage"* ]]
}

@test "ci-checks: a flag naming a gate ci-checks doesn't define is an error" {
    jq '.gates["made-up"] = {"active": true}' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *"made-up"* ]]
}

@test "ci-checks: removing a gate's entry from gates-active.json is an error" {
    jq 'del(.gates["cairn-coverage"])' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *"no entry for gate 'cairn-coverage'"* ]]
}

@test "ci-checks: gates-active.json only tightens (on, never off)" {
    jq '.gates["cairn-coverage"].active = true' .ai/gates-active.json >g && mv g .ai/gates-active.json
    git commit -q -am "on" --no-verify
    run scripts/gates/ci-checks --list
    [ "$status" -eq 0 ]
    jq '.gates["cairn-coverage"].active = false' .ai/gates-active.json >g && mv g .ai/gates-active.json
    git commit -q -am "off" --no-verify
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *"only tightens"* ]]
}

@test "ci-checks: all pass on a clean tree, so the tree id is cached" {
    run scripts/gates/ci-checks
    echo "$output"
    [ "$status" -eq 0 ]
    grep -qxF "$(git rev-parse HEAD^{tree})" "$CACHE"
    [ "$(wc -l <"$STUB_RUNS")" -eq 10 ]
}

@test "ci-checks: one failure fails the run, every check still runs, nothing is cached" {
    export STUB_FAIL=secrets
    run scripts/gates/ci-checks
    [ "$status" -eq 1 ]
    [[ $output == *"FAIL  secrets"* ]]
    [ "$(wc -l <"$STUB_RUNS")" -eq 10 ]
    [ ! -f "$CACHE" ]
}

@test "ci-checks: a dirty tree passes but isn't cached" {
    echo x >untracked.txt
    run scripts/gates/ci-checks
    [ "$status" -eq 0 ]
    [ ! -f "$CACHE" ]
}

@test "ci-checks --if-uncached: a cached tree is skipped without running anything" {
    git rev-parse HEAD^{tree} >"$CACHE"
    run scripts/gates/ci-checks --if-uncached HEAD
    [ "$status" -eq 0 ]
    [[ $output == *"already passed"* ]]
    [ ! -f "$STUB_RUNS" ]
}

@test "ci-checks --if-uncached: an uncached tree other than the clean HEAD is refused" {
    old=$(git rev-parse HEAD)
    echo y >more.txt && git add more.txt && git commit -q -m more --no-verify
    run scripts/gates/ci-checks --if-uncached "$old"
    [ "$status" -eq 1 ]
    [[ $output == *"check out the commit being pushed"* ]]
    [ ! -f "$STUB_RUNS" ]
}

@test "pre-push: a push not updating refs/heads/main runs nothing" {
    sha=$(git rev-parse HEAD)
    run scripts/gates/pre-push <<<"refs/approvals/chunk/x $sha refs/approvals/chunk/x 0000000000000000000000000000000000000000
refs/tags/v0.1.0 $sha refs/tags/v0.1.0 0000000000000000000000000000000000000000
refs/heads/topic $sha refs/heads/topic 0000000000000000000000000000000000000000"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    [ ! -f "$STUB_RUNS" ]
}

@test "pre-push: a push to main runs approval-check, then ci-checks" {
    printf '#!/usr/bin/env bash\ncat >/dev/null\necho approval-check >>"$STUB_RUNS"\n' >scripts/gates/approval-check
    chmod +x scripts/gates/approval-check
    git add scripts/gates/approval-check
    git commit -q -m 'stub approval-check' --no-verify
    sha=$(git rev-parse HEAD)
    run scripts/gates/pre-push <<<"refs/heads/main $sha refs/heads/main 0000000000000000000000000000000000000000"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(head -1 "$STUB_RUNS")" = approval-check ]
    [ "$(wc -l <"$STUB_RUNS")" -eq 11 ]
}

@test "pre-push: a push to main with no approval-check present is refused (no skip)" {
    rm -f scripts/gates/approval-check
    sha=$(git rev-parse HEAD)
    run scripts/gates/pre-push <<<"refs/heads/main $sha refs/heads/main 0000000000000000000000000000000000000000"
    [ "$status" -ne 0 ]
    [ ! -f "$STUB_RUNS" ]
}

@test "pre-push: empty stdin is refused (A23: an up-to-date or dropped non-fast-forward push)" {
    printf '#!/usr/bin/env bash\ncat >/dev/null\necho approval-check >>"$STUB_RUNS"\n' >scripts/gates/approval-check
    chmod +x scripts/gates/approval-check
    run scripts/gates/pre-push </dev/null
    [ "$status" -eq 1 ]
    [[ $output == *error* ]]
    [ ! -f "$STUB_RUNS" ]
}

@test "pre-push: a failing check blocks a push to main" {
    export STUB_FAIL=lint
    sha=$(git rev-parse HEAD)
    run scripts/gates/pre-push <<<"refs/heads/main $sha refs/heads/main 0000000000000000000000000000000000000000"
    [ "$status" -eq 1 ]
}

@test "pre-push: approval-check, once present, runs first and can block" {
    printf '#!/usr/bin/env bash\ncat >"$BATS_TEST_TMPDIR/approval-input"\nexit 1\n' >scripts/gates/approval-check
    chmod +x scripts/gates/approval-check
    sha=$(git rev-parse HEAD)
    run scripts/gates/pre-push <<<"refs/heads/main $sha refs/heads/main 0000000000000000000000000000000000000000"
    [ "$status" -ne 0 ]
    grep -q "refs/heads/main $sha" "$BATS_TEST_TMPDIR/approval-input"
    [ ! -f "$STUB_RUNS" ]
}

@test "pre-push: deleting main is refused" {
    run scripts/gates/pre-push <<<"(delete) 0000000000000000000000000000000000000000 refs/heads/main $(git rev-parse HEAD)"
    [ "$status" -eq 1 ]
}

@test "refs-trailer: feat/fix touching packages/core needs Refs:, others don't" {
    mkdir -p packages/core docs
    echo a >packages/core/a.ts && git add packages/core/a.ts
    printf 'feat(core): add a\n' >msg
    run scripts/gates/refs-trailer msg
    [ "$status" -eq 1 ]
    printf 'feat(core): add a\n\nRefs: D1, D3\n' >msg
    run scripts/gates/refs-trailer msg
    [ "$status" -eq 0 ]
    printf 'chore(core): tidy\n' >msg
    run scripts/gates/refs-trailer msg
    [ "$status" -eq 0 ]
    git reset -q
    echo b >docs/b.md && git add docs/b.md
    printf 'fix: docs\n' >msg
    run scripts/gates/refs-trailer msg
    [ "$status" -eq 0 ]
}
