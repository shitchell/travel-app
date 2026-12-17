#!/usr/bin/env bats
# ci-checks (the check set, its gate flags and tree-id cache), pre-push, refs-trailer and merge-trailers,
# run in a scratch repo with the real scripts and stubbed check commands.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    mkdir -p "$REPO/scripts/gates" "$REPO/.ai" "$STUBS"
    cp "$ROOT"/scripts/gates/{ci-checks,pre-push,refs-trailer,merge-trailers} "$REPO/scripts/gates/"
    # A fixture with every gate off, not the repo's live flags: those turn on as stages land
    # (cairn-coverage from stage 1), and these cases test ci-checks, not today's flag values.
    jq '.gates |= with_entries(.value = {active: false, until: "a later stage (fixture)"})' \
        "$ROOT/.ai/gates-active.json" >"$REPO/.ai/gates-active.json"
    # Stub checks: each records its run and the skip-file path ci-checks handed it (and whether
    # that path already existed), writes a two-line skip file when named in $STUB_SKIP, and
    # fails when named in $STUB_FAIL.
    stub_body='echo "${CI_CHECKS_SKIP_FILE:-} $([[ -e ${CI_CHECKS_SKIP_FILE:-/nonexistent} ]] && echo existed || echo fresh)" >>"$STUB_SKIP_PATHS"
[[ " $STUB_SKIP " != *" $n "* ]] || printf "skipped-x: y\\nsecond line\\n" >"$CI_CHECKS_SKIP_FILE"
[[ " $STUB_FAIL " != *" $n "* ]]'
    for g in genericness secrets roster-fields travel-data-parity; do
        printf '#!/usr/bin/env bash\nn=%s\necho "$n" >>"$STUB_RUNS"\n%s\n' "$g" "$stub_body" >"$REPO/scripts/gates/$g"
        chmod +x "$REPO/scripts/gates/$g"
    done
    printf '#!/usr/bin/env bash\nshift 2\nn=$1\necho "pnpm $n" >>"$STUB_RUNS"\necho "ran $n"\n%s\n' "$stub_body" \
        >"$STUBS/pnpm"
    chmod +x "$STUBS/pnpm"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs" STUB_FAIL='' STUB_SKIP='' \
        STUB_SKIP_PATHS="$BATS_TEST_TMPDIR/skip-paths"
    cd "$REPO"
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify
    CACHE="$(git rev-parse --path-format=absolute --git-common-dir)/ci-checks-passed"
}

@test "ci-checks --list: the thirteen always-on checks run, in order, with their commands" {
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 0 ]
    expected='RUN   typecheck: pnpm run -s typecheck
RUN   lint: pnpm run -s lint
RUN   stylelint: pnpm run -s stylelint
RUN   genericness: scripts/gates/genericness
RUN   secrets: scripts/gates/secrets
RUN   roster-fields: scripts/gates/roster-fields
RUN   travel-data-parity: scripts/gates/travel-data-parity
RUN   test:unit: pnpm run -s test:unit
RUN   test:bats: pnpm run -s test:bats
RUN   test:golden: pnpm run -s test:golden
RUN   test:cli: pnpm run -s test:cli
RUN   build: pnpm run -s build
RUN   test:e2e: pnpm run -s test:e2e'
    [ "$(grep '^RUN ' <<<"$output")" = "$expected" ]
    [[ $output != *"test (unit, scripts)"* ]]
}

@test "ci-checks --list: every gated name, deferred gates first, is marked not active while off" {
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 0 ]
    expected=''
    for g in trip-validate schema-dialect ajv-build a11y visual mutation-floor csp-goldens outside-sends cairn-coverage; do
        expected+="SKIP  $g: not active until a later stage (fixture)"$'\n'
    done
    [ "$(grep '^SKIP ' <<<"$output")" = "${expected%$'\n'}" ]
}

@test "ci-checks --list with the real gates-active.json: a deferred flag that is off is one 'not active until C<n>' line; one that is on runs" {
    cp "$ROOT/.ai/gates-active.json" .ai/gates-active.json
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 0 ]
    off=0
    for g in trip-validate schema-dialect ajv-build a11y visual mutation-floor csp-goldens outside-sends; do
        if [ "$(jq -r --arg g "$g" '.gates[$g].active' .ai/gates-active.json)" = true ]; then
            [ "$(grep -c "^RUN   $g: " <<<"$output")" -eq 1 ]
        else
            [ "$(grep -cE "^SKIP  $g: not active until .*\bC[0-9]+\b" <<<"$output")" -eq 1 ]
            off=$((off + 1))
        fi
    done
    [ "$(grep -c '^SKIP ' <<<"$output")" -eq "$off" ]
    [[ $output == *"RUN   cairn-coverage: scripts/gates/cairn-coverage"* ]]
}

@test "ci-checks: a gate flagged on in gates-active.json joins the run" {
    jq '.gates["cairn-coverage"].active = true' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [[ $output == *"RUN   cairn-coverage: scripts/gates/cairn-coverage"* ]]
}

@test "ci-checks: a flag naming a gate ci-checks doesn't define is an error" {
    jq '.gates["made-up"] = {"active": true}' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *"made-up"* ]]
}

@test "ci-checks: a gate entry that isn't an object with a boolean active is an error" {
    jq '.gates["a11y"] = false' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *'boolean "active": a11y'* ]]
    jq '.gates["a11y"] = {active: "no", until: "C12"}' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *'boolean "active": a11y'* ]]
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

@test "ci-checks: an exact revert of a gate-activating merge may turn the gate off again" {
    git switch -q -c turn-on
    jq '.gates["cairn-coverage"].active = true' .ai/gates-active.json >g && mv g .ai/gates-active.json
    git commit -q -am "on" --no-verify
    git switch -q -
    git merge -q --no-ff --no-verify -m "merge turn-on" turn-on
    run scripts/gates/ci-checks --list
    [ "$status" -eq 0 ]
    git -c core.hooksPath=/dev/null revert --no-edit -m 1 HEAD >/dev/null
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"restores the tree before"*"(a revert)"* ]]
    # Anything short of the exact revert still only tightens.
    git reset -q --hard HEAD^
    jq '.gates["cairn-coverage"].active = false' .ai/gates-active.json >g && mv g .ai/gates-active.json
    echo x >>README.md 2>/dev/null || echo x >extra.txt
    git add -A && git commit -q -m "off and more" --no-verify
    run scripts/gates/ci-checks --list
    [ "$status" -eq 2 ]
    [[ $output == *"only tightens"* ]]
}

@test "ci-checks: an inactive gate with no 'until' is an error" {
    jq '.gates["trip-validate"] = {"active": false}' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 2 ]
    [[ $output == *"gate 'trip-validate' is off with no \`until\` naming what turns it on"* ]]
}

@test "ci-checks: an inactive gate with an empty 'until' is an error" {
    jq '.gates["a11y"] = {"active": false, "until": ""}' .ai/gates-active.json >g && mv g .ai/gates-active.json
    run scripts/gates/ci-checks --list
    echo "$output"
    [ "$status" -eq 2 ]
    [[ $output == *"gate 'a11y' is off with no \`until\` naming what turns it on"* ]]
}

@test "ci-checks: all pass on a clean tree, so the tree id is cached" {
    run scripts/gates/ci-checks
    echo "$output"
    [ "$status" -eq 0 ]
    grep -qxF "$(git rev-parse HEAD^{tree})" "$CACHE"
    [ "$(wc -l <"$STUB_RUNS")" -eq 13 ]
    [[ $output == *"PASS  test:unit ("*"s): ran test:unit"* ]]
    [[ $output == *"PASS  test:bats ("*"s): ran test:bats"* ]]
    [[ $output == *"PASS  roster-fields ("* ]]
}

@test "ci-checks: each check gets its own fresh CI_CHECKS_SKIP_FILE path" {
    run scripts/gates/ci-checks
    echo "$output"
    cat "$STUB_SKIP_PATHS"
    [ "$status" -eq 0 ]
    [ "$(wc -l <"$STUB_SKIP_PATHS")" -eq 13 ]
    # Every path is non-empty, didn't exist when the check started, and no two checks share one.
    [ "$(grep -c '^/[^ ]* fresh$' "$STUB_SKIP_PATHS")" -eq 13 ]
    [ "$(cut -d' ' -f1 "$STUB_SKIP_PATHS" | sort -u | wc -l)" -eq 13 ]
}

@test "ci-checks: a check that exits 0 with a skip file is SKIP (first line), the run passes and caches" {
    export STUB_SKIP=test:golden
    run scripts/gates/ci-checks
    echo "$output"
    [ "$status" -eq 0 ]
    grep -qE '^  SKIP  test:golden \([0-9]+s\): skipped-x: y$' <<<"$output"
    [[ $output != *"PASS  test:golden"* ]]
    [[ $output != *"second line"* ]]
    [ "$(wc -l <"$STUB_RUNS")" -eq 13 ]
    grep -qxF "$(git rev-parse HEAD^{tree})" "$CACHE"
}

@test "ci-checks: a check that exits non-zero with a skip file is FAIL, not SKIP" {
    export STUB_SKIP=secrets STUB_FAIL=secrets
    run scripts/gates/ci-checks
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"FAIL  secrets"* ]]
    [[ $output != *"SKIP  secrets"* ]]
    [ ! -f "$CACHE" ]
}

@test "ci-checks: the summary ends with a passed/skipped/failed/not-active count before the final line" {
    run scripts/gates/ci-checks
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 2]}" = "ci-checks: 13 passed, 0 skipped, 0 failed, 9 gate(s) not active" ]
    [[ ${lines[${#lines[@]} - 1]} == "ci-checks: all passed; tree "*" cached" ]]

    rm -f "$CACHE"
    export STUB_SKIP=test:golden STUB_FAIL=secrets
    run scripts/gates/ci-checks
    echo "$output"
    [ "$status" -eq 1 ]
    [ "${lines[${#lines[@]} - 2]}" = "ci-checks: 11 passed, 1 skipped, 1 failed, 9 gate(s) not active" ]
    [ "${lines[${#lines[@]} - 1]}" = "ci-checks: 1 check(s) failed: secrets" ]
}

@test "ci-checks: one failure fails the run, every check still runs, nothing is cached" {
    export STUB_FAIL=secrets
    run scripts/gates/ci-checks
    [ "$status" -eq 1 ]
    [[ $output == *"FAIL  secrets"* ]]
    [ "$(wc -l <"$STUB_RUNS")" -eq 13 ]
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
    [ "$(wc -l <"$STUB_RUNS")" -eq 14 ]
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

@test "merge-trailers: a chunk merge needs Chunk: in the last paragraph, naming its branch" {
    # The C17 form (#33): Co-Authored-By in a paragraph of its own hides Chunk:.
    printf "Merge branch 'chunk/7-x' into main\n\nbody\n\nChunk: chunk/7-x\nCloses #7\n\nCo-Authored-By: A <a@example.org>\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    [[ $output == *"isn't in the last paragraph"* ]]
    printf "Merge branch 'chunk/7-x' into main\n\nbody\n\nChunk: chunk/7-x\nCloses #7\nCo-Authored-By: A <a@example.org>\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 0 ]
    printf "Merge branch 'chunk/7-x' into main\n\nbody\n\nChunk: chunk/8-y\nCloses #7\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    printf "Merge branch 'chunk/7-x' into main\n\nbody\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    # Git's cleanup for -F (no editor): a whitespace-only or \r line splits paragraphs, and
    # '#' lines are kept, so a trailing '#' paragraph hides Chunk: too.
    printf "Merge branch 'chunk/7-x' into main\n\nbody\n\nChunk: chunk/7-x\n \nCo-Authored-By: A <a@example.org>\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    printf "Merge branch 'chunk/7-x' into main\r\n\r\nChunk: chunk/7-x\r\n\r\nCo-Authored-By: A <a@example.org>\r\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    printf "Merge branch 'chunk/7-x' into main\r\n\r\nChunk: chunk/7-x  \r\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 0 ]
    printf "Merge branch 'chunk/7-x' into main\n\nChunk: chunk/7-x\n\n# more\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    printf "Merge remote-tracking branch 'origin/chunk/7-x' into main\n\nbody\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 1 ]
    printf "Merge remote-tracking branch 'origin/chunk/7-x'\n\nChunk: chunk/7-x\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 0 ]
    # Other subjects pass.
    printf "Merge branch 'stage/0-ground' into main\n\nbody\n" >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 0 ]
    printf 'feat: a\n' >msg
    run scripts/gates/merge-trailers msg
    [ "$status" -eq 0 ]
}
