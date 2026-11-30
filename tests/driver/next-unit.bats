#!/usr/bin/env bats
# scripts/next-unit, the driver (BUILD 3.1), with a stubbed claude, wait-ci, approval-check and
# notify. The bite cases of stage 0 step 6, plus 3.1's run checks (denials, canary, no progress).

load helpers

setup() { common_setup; }
teardown() { common_teardown; }

# A scenario for the stub claude's run <n> (or every run, with n omitted).
scenario() {
    if (($# == 2)); then printf '%s\n' "$2" >"$STUB_DIR/claude.run.$1"; else printf '%s\n' "$1" >"$STUB_DIR/claude.run"; fi
}
# The usual run ending with an interactive next unit, so the loop stops after it.
ends_interactive='init; canary; progress; set_field next "interactive phone-check"; result "handed over"'

# ---------------------------------------------------------------- STATE.md and pushes

@test "a STATE.md change on main stays out of every push (and the driver's write too)" {
    git init -q --bare "$BATS_TEST_TMPDIR/remote.git"
    git remote add origin "$BATS_TEST_TMPDIR/remote.git"
    state
    mkdir -p .ai/state-archive
    echo old >.ai/state-archive/2026-11.md
    : >.ai/driver-stop
    echo "- [driver] edited on main" >>.ai/STATE.md
    echo tracked >file.txt
    git add -A
    git commit -q -m "chore: a change" --no-verify
    git push -q origin main
    [ -z "$(git status --porcelain)" ]
    tree=$(git ls-tree -r --name-only origin/main)
    [[ $tree == *file.txt* ]]
    [[ $tree != *STATE.md* && $tree != *state-archive* && $tree != *driver-stop* ]]
    # The driver's own stop: write leaves the tree clean too.
    echo 3 >"$STUB_DIR/wait-ci.$APP"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ -z "$(git status --porcelain)" ]
    # .gitignore holds the -e .ai/ guidance for any future git clean.
    grep -q -- '-e .ai/' "$REPO/.gitignore"
}

@test "missing STATE.md: stops with one push before any L0" {
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [[ $output == *"STATE.md missing"* ]]
    [ "$(pushes)" = "STATE.md missing" ]
    [ "$(claude_runs)" -eq 0 ]
    [ "$(calls wait-ci)" -eq 0 ]
}

@test "STATE.md lost during an L0 run: stops with one push" {
    state
    scenario 'init; canary; rm -f "$state"; result "oops"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "STATE.md missing" ]
    [ "$(claude_runs)" -eq 1 ]
}

# ---------------------------------------------------------------- the headless command

@test "the L0 command line is exactly 3.1 item 4's, with TRIP_DRIVER=1, the ceiling at 0, no API key" {
    state
    scenario "$ends_interactive"
    # An API key in the environment would override the account login in `claude -p`.
    ANTHROPIC_API_KEY=from-the-profile run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 1 ]
    diff <(printf '%s\n' -p /next-unit --permission-mode acceptEdits --permission-prompts none \
        --max-turns 300 --output-format stream-json --verbose) "$STUB_DIR/claude.argv.1"
    [ "$(cat "$STUB_DIR/claude.env.1")" = "TRIP_DRIVER=1 CEILING=0 API_KEY=unset cwd=$REPO" ]
    # Both lastPushed shas were waited for, with wait-ci's push form.
    grep -qx -- "-R owner/travel-app $APP" "$STUB_DIR/wait-ci.calls"
    grep -qx -- "-R owner/travel-data $DATA" "$STUB_DIR/wait-ci.calls"
    [ "$(pushes)" = "interactive unit next: interactive phone-check" ]
}

@test "the pinned Claude version: a different claude refuses to start" {
    state
    CLAUDE_STUB_VERSION=2.1.400 run "$ROOT/scripts/next-unit"
    [ "$status" -eq 2 ]
    [[ $output == *"pinned version is $(cat "$ROOT/.ai/claude-version")"* ]]
    [ "$(claude_runs)" -eq 0 ]
}

@test "an interactive unit next: stops before it with one push" {
    state "interactive pre-tag device run"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 0 ]
    [ "$(pushes)" = "interactive unit next: interactive pre-tag device run" ]
    [ "$(claude_runs)" -eq 0 ]
}

# ---------------------------------------------------------------- waits, polls, approval

@test "dry run, only an approval wait left: polls waiting:, starts no L0, then starts one when the record appears" {
    state await-approval "travel-app chunk/7-guide chunk/9-rules"
    driver_bg --dry-run
    wait_for 10 bash -c "[ \$(grep -c . '$STUB_DIR/approval-check.calls' 2>/dev/null || echo 0) -ge 6 ]"
    ! driver_done
    [ "$(claude_runs)" -eq 0 ]
    grep -q "$REPO --matches chunk/7-guide" "$STUB_DIR/approval-check.calls"
    grep -q "$REPO --matches chunk/9-rules" "$STUB_DIR/approval-check.calls"
    : >"$STUB_DIR/approved.chunk_9-rules"
    wait_for 10 driver_done
    wait "$DRIVER"
    grep -q "approval record matches travel-app chunk/9-rules" "$BATS_TEST_TMPDIR/driver.out"
    grep -q "dry run: would start an L0 (TRIP_DRIVER=1 CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0, no ANTHROPIC_API_KEY): claude -p /next-unit --permission-mode acceptEdits --permission-prompts none --max-turns 300 --output-format stream-json --verbose" "$BATS_TEST_TMPDIR/driver.out"
    [ "$(claude_runs)" -eq 0 ]
    [ "$(push_count)" -eq 0 ]
}

@test "await-approval: the L0 starts once the record appears (not a dry run)" {
    state await-approval "travel-app chunk/7-guide"
    scenario "$ends_interactive"
    driver_bg
    wait_for 10 bash -c "[ \$(grep -c . '$STUB_DIR/approval-check.calls' 2>/dev/null || echo 0) -ge 3 ]"
    [ "$(claude_runs)" -eq 0 ]
    : >"$STUB_DIR/approved.chunk_7-guide"
    wait_for 10 driver_done
    [ "$(claude_runs)" -eq 1 ]
}

@test "await-approval with a red lastPushed run: starts an L0 at once, polling nothing" {
    state await-approval "travel-app chunk/7-guide"
    echo 1 >"$STUB_DIR/wait-ci.$DATA"
    scenario "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 1 ]
    [ "$(calls approval-check)" -eq 0 ]
    [[ $output == *"red: owner/travel-data $DATA"* ]]
}

@test "wait-ci exit 3: the driver writes stop: no-run, and a restart stops before any L0" {
    state
    echo 3 >"$STUB_DIR/wait-ci.$APP"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(field stop)" = "no-run owner/travel-app $APP" ]
    [ "$(pushes)" = "stop: no-run owner/travel-app $APP" ]
    [ "$(claude_runs)" -eq 0 ]
    waits=$(calls wait-ci)
    rm -f "$STUB_DIR/wait-ci.$APP"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [[ $output == *"stop: no-run owner/travel-app $APP"* ]]
    [ "$(claude_runs)" -eq 0 ]
    [ "$(calls wait-ci)" -eq "$waits" ]
}

# ---------------------------------------------------------------- refusals and accident catchers

@test "refuses to start while a Claude process has its cwd in the main checkout (comm match)" {
    state
    mkdir -p "$REPO/packages"
    fake_claude "$REPO/packages" comm
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 2 ]
    [[ $output == *"refusing to start"* && $output == *"$FAKE_PID claude"* ]]
    [ "$(claude_runs)" -eq 0 ]
    [ "$(calls wait-ci)" -eq 0 ]
}

@test "refuses to start beside a Claude process matched on argv0 only, or as claude.exe" {
    state
    fake_claude "$REPO" argv0
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 2 ]
    kill "$FAKE_PID"
    fake_claude "$REPO" exe
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 2 ]
    [ "$(claude_runs)" -eq 0 ]
}

@test "a Claude process outside the checkout doesn't block it" {
    state
    scenario "$ends_interactive"
    fake_claude "$BATS_TEST_TMPDIR" comm
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 1 ]
}

@test "refuses to start while another driver runs" {
    state
    echo hang >"$STUB_DIR/wait-ci.$APP"
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 2 ]
    [[ $output == *"$DRIVER driver"* ]]
    ! driver_done # the first driver didn't see the second one's check as a driver
    [ "$(claude_runs)" -eq 0 ]
}

@test "a Claude process appearing during a wait: exit with a push and no stop:; the driver doesn't find itself" {
    state
    echo hang >"$STUB_DIR/wait-ci.$APP"
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    sleep 0.5 # several cycles, each running l0-running: it must not find itself or wait-ci
    ! driver_done
    fake_claude "$REPO" comm
    wait_for 10 driver_done
    wait "$DRIVER"
    [ "$(pushes)" = "interactive session found: driver stopped" ]
    [ -z "$(field stop)" ]
    [ "$(claude_runs)" -eq 0 ]
    wait_for 5 no_wait_ci_left
}

@test "a Claude process appearing during an approval poll: exit with a push and no stop:" {
    state await-approval "travel-app chunk/7-guide"
    driver_bg
    wait_for 10 bash -c "[ \$(grep -c . '$STUB_DIR/approval-check.calls' 2>/dev/null || echo 0) -ge 3 ]"
    ! driver_done
    fake_claude "$REPO" argv0
    wait_for 10 driver_done
    [ "$(pushes)" = "interactive session found: driver stopped" ]
    [ -z "$(field stop)" ]
    [ "$(claude_runs)" -eq 0 ]
}

# ---------------------------------------------------------------- --stop

@test "--stop during an L0 run returns only after the run and the driver have exited; no further L0" {
    state
    scenario 'init; canary; wait_for_file "'"$STUB_DIR"'/release"; progress; result "long unit done"'
    driver_bg
    wait_for 10 test -e "$STUB_DIR/claude.running.1"
    ("$ROOT/scripts/next-unit" --stop >"$BATS_TEST_TMPDIR/stop.out" 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 5 test -e "$REPO/.ai/driver-stop"
    sleep 0.6 # many --stop polls and driver intervals
    [ ! -e "$BATS_TEST_TMPDIR/stop.rc" ] # still waiting: the L0 run isn't killed
    ! driver_done
    : >"$STUB_DIR/release"
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
    [ "$(cat "$BATS_TEST_TMPDIR/stop.rc")" -eq 0 ]
    driver_done
    [ ! -e "$STUB_DIR/claude.running.1" ] # the run finished its unit
    grep -q "unit 1 done" "$REPO/.ai/STATE.md"
    [ "$(claude_runs)" -eq 1 ]
    [ "$(pushes)" = "driver stopped" ]
    [ ! -e "$REPO/.ai/driver-stop" ]
}

@test "--stop during a wait ends it within one interval" {
    state
    echo hang >"$STUB_DIR/wait-ci.$APP"
    export NEXT_UNIT_INTERVAL=1
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    # From the request being written to the driver's exit: within one interval (plus one
    # l0-running scan, which may run when the interval ends).
    ("$ROOT/scripts/next-unit" --stop >"$BATS_TEST_TMPDIR/stop.out" 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 10 test -e "$REPO/.ai/driver-stop"
    start=$(date +%s%N)
    wait_for 10 driver_done
    took=$((($(date +%s%N) - start) / 1000000))
    echo "driver exited ${took}ms after the request (interval 1000ms)"
    ((took < 1000 + 1000))
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
    [ "$(cat "$BATS_TEST_TMPDIR/stop.rc")" -eq 0 ]
    [ "$(pushes)" = "driver stopped" ]
    [ "$(claude_runs)" -eq 0 ]
    wait_for 5 no_wait_ci_left
}

@test "--stop during an approval poll ends it within one interval" {
    state await-approval "travel-app chunk/7-guide"
    export NEXT_UNIT_INTERVAL=1
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/approval-check.calls' ]"
    # From the request being written to the driver's exit: within one interval (plus one
    # l0-running scan, which may run when the interval ends).
    ("$ROOT/scripts/next-unit" --stop >"$BATS_TEST_TMPDIR/stop.out" 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 10 test -e "$REPO/.ai/driver-stop"
    start=$(date +%s%N)
    wait_for 10 driver_done
    took=$((($(date +%s%N) - start) / 1000000))
    echo "driver exited ${took}ms after the request (interval 1000ms)"
    ((took < 1000 + 1000))
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
    [ "$(cat "$BATS_TEST_TMPDIR/stop.rc")" -eq 0 ]
    [ "$(pushes)" = "driver stopped" ]
    [ "$(claude_runs)" -eq 0 ]
}

@test "--stop with no driver running returns at once and leaves no request" {
    run "$ROOT/scripts/next-unit" --stop
    [ "$status" -eq 0 ]
    [[ $output == *"no driver is running"* ]]
    [ ! -e "$REPO/.ai/driver-stop" ]
}

@test "a stale .ai/driver-stop is removed at start" {
    state
    : >"$REPO/.ai/driver-stop"
    run "$ROOT/scripts/next-unit" --dry-run
    [ "$status" -eq 0 ]
    [[ $output == *"removing a stale"* && $output == *"dry run: would start an L0"* ]]
    [ ! -e "$REPO/.ai/driver-stop" ]
    [ "$(push_count)" -eq 0 ]
}

# ---------------------------------------------------------------- /next-unit without TRIP_DRIVER

@test "/next-unit without TRIP_DRIVER only reports while a driver runs (next-unit --check)" {
    state
    run "$ROOT/scripts/next-unit" --check
    [ "$status" -eq 0 ] # no driver: proceed
    echo hang >"$STUB_DIR/wait-ci.$APP"
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    run "$ROOT/scripts/next-unit" --check
    [ "$status" -eq 1 ]
    [[ $output == *"only reports"* && $output == *"scripts/next-unit --stop"* && $output == *"$DRIVER driver"* ]]
    TRIP_DRIVER=1 run "$ROOT/scripts/next-unit" --check
    [ "$status" -eq 0 ] # the driver's own L0
    ! driver_done # --check is never taken for a driver
    # The skill runs the check first, and is a plain skill (not context: fork).
    skill="$ROOT/.claude/skills/next-unit/SKILL.md"
    grep -q 'scripts/next-unit --check' "$skill"
    ! grep -q '^context: *fork' "$skill"
    grep -q 'git commit --no-verify --dry-run -F /dev/null' "$skill"
}

# ---------------------------------------------------------------- the run checks

@test "a stop: written by the L0 stops the loop with one push carrying the reason and summary" {
    state
    scenario 'init; canary; progress; set_field stop "red-main-interactive travel-app 0a1b2c3"; result "red main: not the plain case"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "stop: red-main-interactive travel-app 0a1b2c3" ]
    grep -q "Last L0: red main: not the plain case" "$STUB_DIR/pushes.full"
    [ "$(claude_runs)" -eq 1 ]
}

@test "the L0 exiting non-zero stops; a usage limit (is_error) stops" {
    state
    scenario 'init; canary; progress; result "boom"; rc=1'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "L0 exited 1" ]
    rm -f "$STUB_DIR"/pushes* "$STUB_DIR/claude.count"
    scenario 'init; canary; progress; result "You have hit your usage limit" true'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "L0 run errored (usage limit or API error): usage_limit" ]
}

@test "denials: a non-guard denial stops" {
    state
    scenario 'init; canary; deny t2 Edit "{\"file_path\":\"x\"}" "Permission to use Edit has been denied."; progress; result "r"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "L0 run: a denial not from a guard hook"* ]]
    [ "$(push_count)" -eq 1 ]
    [ "$(claude_runs)" -eq 1 ]
}

@test "denials: the same guard denial twice in a row stops; ordinary guard denials don't" {
    state
    # Run 1: two different guard denials (the agent retried in an allowed form): no stop.
    scenario 1 'init; canary
        deny t2 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        deny t3 Bash "{\"command\":\"git push origin HEAD\"}" "[guard:git] main-session only"
        progress; result "r1"'
    # Run 2: the same denial twice in a row: stop.
    scenario 2 'init; canary
        deny t4 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        deny t5 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        progress; result "r2"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 2 ]
    [[ $(pushes) == "L0 run: the same guard denial twice in a row: [guard:git]"* ]]
    [ "$(push_count)" -eq 1 ]
}

@test "denials: the canary is excluded from the repeated-denial stop" {
    state
    scenario 1 'init; canary tu_c1; canary tu_c2; progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
}

@test "denials: a run without the [guard:git:canary] denial stops (hook missing)" {
    state
    # With the hook removed the canary command just runs: no denial at all.
    scenario 'init; progress; result "r"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "L0 run: no [guard:git:canary] denial: the guards are not proven" ]
    # A permission-rule refusal of the canary isn't a guard denial either.
    rm -f "$STUB_DIR"/pushes*
    scenario 'init; deny c1 Bash "{\"command\":\"git commit --no-verify --dry-run -F /dev/null\"}" "Permission denied"; progress; result "r"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "L0 run: a denial not from a guard hook"* ]]
}

@test "system/init without the project's skills stops" {
    state
    scenario 'init "[\"other\"]"; canary; progress; result "r"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "system/init is missing: skill next-unit" ]
}

@test "no progress: the same next action with STATE.md unchanged, twice running, stops" {
    state
    scenario 'init; canary; result "nothing done"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 2 ]
    [[ $(pushes) == "no progress:"* ]]
    [ "$(push_count)" -eq 1 ]
}

@test "no progress: an L0 started by a poll that writes await-approval again, waiting: unchanged, counts" {
    state await-approval "travel-app chunk/7-guide"
    : >"$STUB_DIR/approved.chunk_7-guide"
    scenario 'init; canary; progress; result "still waiting"' # STATE.md changes, waiting: doesn't
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 2 ]
    [[ $(pushes) == "no progress:"* ]]
}

# ---------------------------------------------------------------- review-lens cases

@test "a second driver refusing to start leaves the running driver's live stop request alone" {
    state
    scenario 'init; canary; wait_for_file "'"$STUB_DIR"'/release"; progress; result "done"'
    driver_bg
    wait_for 10 test -e "$STUB_DIR/claude.running.1"
    ("$ROOT/scripts/next-unit" --stop >/dev/null 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 5 test -e "$REPO/.ai/driver-stop"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 2 ]
    [ -e "$REPO/.ai/driver-stop" ] # not taken for a crashed driver's request
    : >"$STUB_DIR/release"
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
    driver_done
    [ "$(claude_runs)" -eq 1 ]
    [ "$(pushes)" = "driver stopped" ]
}

@test "an unreadable run (jq fails on the stream) stops, never passes" {
    state
    # A tool_result with no tool_use_id is skipped; a malformed permission_denials makes jq fail.
    scenario 'init; canary; emit "{\"type\":\"user\",\"message\":{\"content\":[{\"type\":\"tool_result\"}]}}"; progress
        emit "{\"type\":\"result\",\"is_error\":false,\"result\":\"r\",\"permission_denials\":\"oops\"}"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "couldn't read the run's denials (jq failed)" ]
    [ "$(claude_runs)" -eq 1 ]
}

@test "a STATE.md without both repos' lastPushed lines stops before any wait" {
    state
    sed -i '/^lastPushed: owner\/travel-data/d' "$REPO/.ai/STATE.md"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "STATE.md has no lastPushed line for travel-data" ]
    [ "$(claude_runs)" -eq 0 ]
}
