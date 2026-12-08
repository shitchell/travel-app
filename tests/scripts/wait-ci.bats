#!/usr/bin/env bats
# scripts/wait-ci against a stubbed `gh` on PATH (BUILD 3.1 item 3; stage 0 step 4).

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    export GH_STUB_DIR="$BATS_TEST_TMPDIR/gh"
    mkdir -p "$GH_STUB_DIR"
    export PATH="$ROOT/tests/stubs:$PATH"
    export WAIT_CI_INTERVAL=0.05
    export WAIT_CI_DEADLINE=10
    export WAIT_CI_LOG_DIR="$BATS_TEST_TMPDIR/logs"
    NEW=1111111111111111111111111111111111111111
    OLD=0000000000000000000000000000000000000000
}

iso() { # iso <seconds from now>
    date -u -d "@$(($(date +%s) + $1))" +%Y-%m-%dT%H:%M:%SZ
}

scenario() { printf '%s\n' "$1" >"$GH_STUB_DIR/scenario.json"; }

done_ok='{"status": "completed", "conclusion": "success", "attempt": 1}'

@test "right after a push: waits for the new sha's run, ignoring the previous head's green run" {
    scenario '{"runs": [
      {"databaseId": 10, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "older", "createdAt": "'$(iso -600)'",
       "views": ['"$done_ok"']},
      {"databaseId": 11, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$NEW'", "displayTitle": "newer", "createdAt": "'$(iso 0)'", "listedFrom": 4,
       "views": [{"status": "queued", "conclusion": "", "attempt": 1},
                 {"status": "in_progress", "conclusion": "", "attempt": 1},
                 {"status": "completed", "conclusion": "failure", "attempt": 1}]}]}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    [ "$status" -eq 1 ]
    [[ $output == *"run 11"* ]]
    # The list filters exactly as BUILD 3.1 item 3 says.
    grep -q -- "run list -R owner/repo --workflow ci.yml --event push --branch main --commit $NEW --limit 1" "$GH_STUB_DIR/calls"
    # It never looked at the previous head's run, and the run did not exist for the first calls.
    ! grep -q "run view 10" "$GH_STUB_DIR/calls"
    [ "$(cat "$GH_STUB_DIR/count.list")" -ge 4 ]
}

@test "after gh run rerun --failed: waits for the new attempt" {
    scenario '{"runs": [
      {"databaseId": 20, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$NEW'", "displayTitle": "x", "createdAt": "'$(iso -300)'",
       "views": [{"status": "completed", "conclusion": "failure", "attempt": 1}],
       "rerunViews": [{"status": "queued", "conclusion": "", "attempt": 2},
                      {"status": "in_progress", "conclusion": "", "attempt": 2},
                      {"status": "completed", "conclusion": "success", "attempt": 2}]}]}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    [ "$status" -eq 1 ] # the red attempt 1
    rm -f "$GH_STUB_DIR"/count.*
    gh run rerun 20 --failed -R owner/repo
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    [ "$status" -eq 0 ]
    [[ $output == *"attempt 2 completed: conclusion success"* ]]
    [ "$(cat "$GH_STUB_DIR/count.view.20")" -ge 3 ]
}

@test "a gh error while polling is retried, not read as a red run" {
    scenario '{"runs": [
      {"databaseId": 22, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$NEW'", "displayTitle": "x", "createdAt": "'$(iso 0)'",
       "views": [{"status": "in_progress", "conclusion": "", "attempt": 1}, '"$done_ok"']}]}'
    export GH_STUB_FAIL_VIEWS=2
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"failed; retrying"* ]]
}

@test "after a rerun with a stale first read: --min-attempt skips the old attempt's red result" {
    scenario '{"runs": [
      {"databaseId": 21, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$NEW'", "displayTitle": "x", "createdAt": "'$(iso -300)'",
       "views": [{"status": "completed", "conclusion": "failure", "attempt": 1},
                 {"status": "completed", "conclusion": "failure", "attempt": 1},
                 {"status": "in_progress", "conclusion": "", "attempt": 2},
                 {"status": "completed", "conclusion": "success", "attempt": 2}]}]}'
    run "$ROOT/scripts/wait-ci" --min-attempt 2 -R owner/repo "$NEW"
    [ "$status" -eq 0 ]
    [[ $output == *"attempt 2"* ]]
    [ "$(cat "$GH_STUB_DIR/count.view.21")" -ge 4 ]
}

@test "no run at all: exit 3 at the deadline" {
    scenario '{"runs": [
      {"databaseId": 30, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "older", "createdAt": "'$(iso -600)'",
       "views": ['"$done_ok"']}]}'
    export WAIT_CI_DEADLINE=2
    start=$(date +%s)
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    [ "$status" -eq 3 ]
    [ $(($(date +%s) - start)) -ge 2 ]
    [[ $output == *"no run"* ]]
    [ "$(cat "$GH_STUB_DIR/count.list")" -ge 2 ]
}

@test "a red run: exit 1, with the failed log written to the log file" {
    scenario '{"runs": [
      {"databaseId": 40, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$NEW'", "displayTitle": "x", "createdAt": "'$(iso 0)'",
       "views": [{"status": "in_progress", "conclusion": "", "attempt": 1},
                 {"status": "completed", "conclusion": "cancelled", "attempt": 1}]}]}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    [ "$status" -eq 1 ]
    log=$(ls "$WAIT_CI_LOG_DIR"/*)
    grep -q "conclusion cancelled" "$log"
    grep -q "stub log for run 40" "$log"
    grep -q -- "run view 40 -R owner/repo --log-failed" "$GH_STUB_DIR/calls"
}

@test "a green run: exit 0, logged to the file named by --log" {
    scenario '{"runs": [
      {"databaseId": 41, "workflow": "ci.yml", "event": "push", "headBranch": "main",
       "headSha": "'$NEW'", "displayTitle": "x", "createdAt": "'$(iso 0)'",
       "views": ['"$done_ok"']}]}'
    run "$ROOT/scripts/wait-ci" --log "$BATS_TEST_TMPDIR/my.log" -R owner/repo "$NEW"
    [ "$status" -eq 0 ]
    grep -q "conclusion success" "$BATS_TEST_TMPDIR/my.log"
}

@test "--dispatch: matches displayTitle, ignoring an older run of the same workflow" {
    scenario '{"runs": [
      {"databaseId": 50, "workflow": "e2e.yml", "event": "workflow_dispatch", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "'$NEW'", "createdAt": "'$(iso -900)'",
       "views": ['"$done_ok"']},
      {"databaseId": 51, "workflow": "e2e.yml", "event": "workflow_dispatch", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "'$OLD'", "createdAt": "'$(iso -5)'",
       "views": ['"$done_ok"']},
      {"databaseId": 52, "workflow": "e2e.yml", "event": "workflow_dispatch", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "'$NEW'", "createdAt": "'$(iso 0)'", "listedFrom": 3,
       "views": [{"status": "in_progress", "conclusion": "", "attempt": 1},
                 {"status": "completed", "conclusion": "failure", "attempt": 1}]}]}'
    run "$ROOT/scripts/wait-ci" --dispatch e2e.yml -R owner/repo "$NEW"
    [ "$status" -eq 1 ]
    [[ $output == *"run 52"* ]]
    ! grep -q "run view 50" "$GH_STUB_DIR/calls"
    ! grep -q "run view 51" "$GH_STUB_DIR/calls"
    grep -q -- "--workflow e2e.yml --event workflow_dispatch" "$GH_STUB_DIR/calls"
}

@test "spike form (--branch, no --workflow): waits through a period with no run listed" {
    scenario '{"runs": [
      {"databaseId": 60, "workflow": "spike.yml", "event": "push", "headBranch": "spike/one",
       "headSha": "'$NEW'", "displayTitle": "x", "createdAt": "'$(iso 0)'", "listedFrom": 5,
       "views": [{"status": "in_progress", "conclusion": "", "attempt": 1}, '"$done_ok"']}]}'
    run "$ROOT/scripts/wait-ci" -R owner/sandbox --branch spike/one "$NEW"
    [ "$status" -eq 0 ]
    [ "$(cat "$GH_STUB_DIR/count.list")" -ge 5 ]
    grep -q -- "run list -R owner/sandbox --event push --branch spike/one --commit $NEW --limit 1" "$GH_STUB_DIR/calls"
    ! grep -q -- "--workflow" "$GH_STUB_DIR/calls"
}

@test "usage errors exit 2" {
    scenario '{"runs": []}'
    run "$ROOT/scripts/wait-ci" "$NEW"
    [ "$status" -eq 2 ]
    run "$ROOT/scripts/wait-ci" -R owner/repo
    [ "$status" -eq 2 ]
}

# ---------------------------------------------------------------- superseded runs (M1)
# BUILD 3.1 item 3: a `cancelled` run with a newer ci.yml push run on the same branch whose
# commit contains the waited sha (GitHub's compare says ahead or identical) is followed; the
# compare base is always the waited sha. "Newer" is createdAt later, and of several the newest
# that contains the sha is followed (residue R4-16).

S1=2222222222222222222222222222222222222222
S2=3333333333333333333333333333333333333333
cancelled='{"status": "completed", "conclusion": "cancelled", "attempt": 1}'
failed='{"status": "completed", "conclusion": "failure", "attempt": 1}'

push_run() { # push_run <id> <sha> <createdAt> <views json> [extra json fields]
    printf '{"databaseId": %s, "workflow": "ci.yml", "event": "push", "headBranch": "main",
      "headSha": "%s", "displayTitle": "x", "createdAt": "%s", "views": [%s]%s}' \
        "$1" "$2" "$3" "$4" "${5:+, $5}"
}

# The newer-run lookup: a run list with the initial find's filters but no --commit.
assert_newer_lookup() {
    grep '^run list -R owner/repo ' "$GH_STUB_DIR/calls" | grep -v -- '--commit' |
        grep -- '--workflow ci.yml' | grep -- '--event push' | grep -q -- '--branch main'
}

@test "superseded: cancelled, then a green superseding run: exit 0, prints superseded by <id> (<sha>)" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "ahead"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    grep -q "superseded by 71 ($S1)" "$WAIT_CI_LOG_DIR"/*
    grep -q -- "api repos/owner/repo/compare/$NEW...$S1 --jq .status" "$GH_STUB_DIR/calls"
    grep -q "run view 71" "$GH_STUB_DIR/calls"
    assert_newer_lookup
}

@test "superseded: cancelled, then a red superseding run: exit 1" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$failed")"'],
      "compare": {"'$NEW...$S1'": "ahead"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    [[ $output == *"run 71 attempt 1 completed: conclusion failure"* ]]
    grep -q -- "api repos/owner/repo/compare/$NEW...$S1 --jq .status" "$GH_STUB_DIR/calls"
}

@test "superseded: compare identical counts as containing the sha" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "identical"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"superseded by 71 ($S1)"* ]]
}

@test "superseded chain: a superseding run itself superseded is followed; green ends 0 naming the run it ended on" {
    # 72 is created only when 71 is cancelled, so the first hop can only find 71.
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso -30)" "$cancelled")"',
      '"$(push_run 72 "$S2" "$(iso 0)" "$done_ok" '"listedAfterViews": {"run": 71, "views": 1}')"'],
      "compare": {"'$NEW...$S1'": "ahead", "'$NEW...$S2'": "ahead"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    [[ $output == *"superseded by 72 ($S2)"* ]]
    grep -q "superseded by 72 ($S2)" "$WAIT_CI_LOG_DIR"/*
    # The base of every compare is the originally waited sha.
    grep -q -- "compare/$NEW...$S2" "$GH_STUB_DIR/calls"
    ! grep -q -- "compare/$S1\.\.\." "$GH_STUB_DIR/calls"
}

@test "superseded chain: ends on a red run: exit 1" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso -30)" "$cancelled")"',
      '"$(push_run 72 "$S2" "$(iso 0)" "$failed" '"listedAfterViews": {"run": 71, "views": 1}')"'],
      "compare": {"'$NEW...$S1'": "ahead", "'$NEW...$S2'": "ahead"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"superseded by 72 ($S2)"* ]]
    grep -q "run view 72" "$GH_STUB_DIR/calls"
}

@test "manual cancel: no newer run (an older run with a higher id isn't newer): exit 1" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 75 "$OLD" "$(iso -600)" "$done_ok")"']}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output != *"superseded"* ]]
    assert_newer_lookup
    ! grep -q "run view 75" "$GH_STUB_DIR/calls"
    ! grep -q "compare/" "$GH_STUB_DIR/calls"
}

@test "superseded: a newer run whose compare says diverged is not followed: exit 1" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "diverged"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output != *"superseded"* ]]
    grep -q -- "api repos/owner/repo/compare/$NEW...$S1 --jq .status" "$GH_STUB_DIR/calls"
    ! grep -q "run view 71" "$GH_STUB_DIR/calls"
}

@test "superseded: a newer run whose compare says behind is not followed: exit 1" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "behind"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 1 ]
    grep -q -- "compare/$NEW...$S1" "$GH_STUB_DIR/calls"
    ! grep -q "run view 71" "$GH_STUB_DIR/calls"
}

@test "R4-16: of two newer runs containing the sha, the newest by createdAt is followed, the other never viewed" {
    # Id order is the reverse of createdAt order: 71 is the newest.
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 72 "$S1" "$(iso -30)" "$failed")"',
      '"$(push_run 71 "$S2" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "ahead", "'$NEW...$S2'": "ahead"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"superseded by 71 ($S2)"* ]]
    ! grep -q "run view 72" "$GH_STUB_DIR/calls"
}

@test "R4-16: the newest newer run diverged, an older newer run ahead: the older is followed" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso -30)" "$done_ok")"',
      '"$(push_run 72 "$S2" "$(iso 0)" "$failed")"'],
      "compare": {"'$NEW...$S1'": "ahead", "'$NEW...$S2'": "diverged"}}'
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    grep -q -- "compare/$NEW...$S2" "$GH_STUB_DIR/calls"
    ! grep -q "run view 72" "$GH_STUB_DIR/calls"
}

@test "superseded: a failing compare is retried, never read as red: exit 0, follows the green run" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "ahead"}}'
    export GH_STUB_FAIL_API=1
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"gh api compare $NEW...$S1 failed; retrying"* ]]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    # The compare really failed once and was asked again.
    [ "$(grep -c -- "compare/$NEW...$S1" "$GH_STUB_DIR/calls")" -ge 2 ]
}

@test "superseded: a failing newer-run list is retried, never read as red: exit 0, follows the green run" {
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" "$cancelled")"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "ahead"}}'
    export GH_STUB_FAIL_NEWER_LISTS=1
    run "$ROOT/scripts/wait-ci" -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"gh run list failed; retrying"* ]]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    [ "$(cat "$GH_STUB_DIR/count.newer.list")" -ge 2 ]
}

@test "superseded: --min-attempt resets for the followed run: attempt-1 green successor ends 0 before the deadline" {
    # The caller waits for attempt 2 of run 70; attempt 2 is cancelled and superseded by run 71,
    # whose only attempt is 1. Without the reset, wait-ci would wait for attempt 2 of 71 and
    # exit 3 at the deadline.
    export WAIT_CI_DEADLINE=10
    scenario '{"runs": ['"$(push_run 70 "$NEW" "$(iso -60)" \
        '{"status": "completed", "conclusion": "cancelled", "attempt": 2}')"',
      '"$(push_run 71 "$S1" "$(iso 0)" "$done_ok")"'],
      "compare": {"'$NEW...$S1'": "ahead"}}'
    start=$(date +%s)
    run "$ROOT/scripts/wait-ci" --min-attempt 2 -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"superseded by 71 ($S1)"* ]]
    [[ $output == *"run 71 attempt 1 completed: conclusion success"* ]]
    [ $(($(date +%s) - start)) -lt 5 ]
}

@test "--dispatch: a cancelled run is not followed to a newer one (form unchanged): exit 1" {
    scenario '{"runs": [
      {"databaseId": 80, "workflow": "e2e.yml", "event": "workflow_dispatch", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "'$NEW'", "createdAt": "'$(iso -5)'",
       "views": ['"$cancelled"']},
      {"databaseId": 81, "workflow": "e2e.yml", "event": "workflow_dispatch", "headBranch": "main",
       "headSha": "'$OLD'", "displayTitle": "'$NEW'", "createdAt": "'$(iso 0)'",
       "listedAfterViews": {"run": 80, "views": 1}, "views": ['"$done_ok"']}]}'
    run "$ROOT/scripts/wait-ci" --dispatch e2e.yml -R owner/repo "$NEW"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output != *"superseded"* ]]
    ! grep -q "compare/" "$GH_STUB_DIR/calls"
    ! grep -q "run view 81" "$GH_STUB_DIR/calls"
}

@test "gh stub: a compare pair the scenario doesn't name fails loudly" {
    scenario '{"runs": [], "compare": {"'$NEW...$S1'": "ahead"}}'
    run gh api "repos/owner/repo/compare/$NEW...$S1" --jq .status
    [ "$status" -eq 0 ]
    [ "$output" = ahead ]
    run gh api "repos/owner/repo/compare/$NEW...$S2" --jq .status
    [ "$status" -ne 0 ]
    [[ $output == *"no compare answer"* ]]
}
