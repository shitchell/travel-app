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
