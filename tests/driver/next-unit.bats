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
# The stop title for a plain refusal in a run that made no progress (followed by tool and input).
NP_TITLE='L0 run: a denial not from a guard hook (a missing allow rule?) in a run that made no progress: '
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
    diff <(printf '%s\n' -p /next-unit --permission-mode bypassPermissions \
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

@test "an exported claude shell function is never called: the driver runs the CLI itself" {
    # A user's exported `claude` wrapper reaches every bash script through the environment; one
    # that rewrites ~/.claude.json per cwd, run from many parallel test dirs, emptied it.
    state
    scenario "$ends_interactive"
    claude() { : >"$STUB_DIR/function-called"; command claude "$@"; }
    export -f claude
    run "$ROOT/scripts/next-unit"
    unset -f claude
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 1 ]
    [ ! -e "$STUB_DIR/function-called" ]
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
    grep -q "dry run: would start an L0 (TRIP_DRIVER=1 CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0, no ANTHROPIC_API_KEY): claude -p /next-unit --permission-mode bypassPermissions --max-turns 300 --output-format stream-json --verbose" "$BATS_TEST_TMPDIR/driver.out"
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
    export NEXT_UNIT_INTERVAL=3
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    # From launching --stop to the driver's exit: within one interval (the driver looks at the
    # request between wait cycles), plus --stop's start and an l0-running scan on each side, which
    # slow down on a loaded machine (the suites run in parallel). Timed from the launch, as the
    # approval-poll case is, so the measure doesn't hinge on the test catching the request file
    # (under load it once didn't within 10 s). A driver that let the first interval end pass
    # would take two intervals (6000ms) or more.
    start=$(date +%s%N)
    ("$ROOT/scripts/next-unit" --stop >"$BATS_TEST_TMPDIR/stop.out" 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 15 driver_done || {
        cat "$BATS_TEST_TMPDIR/stop.out" "$BATS_TEST_TMPDIR/driver.out"
        return 1
    }
    took=$((($(date +%s%N) - start) / 1000000))
    echo "driver exited ${took}ms after --stop was launched (interval 3000ms)"
    ((took < 3000 + 2000))
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
    [ "$(cat "$BATS_TEST_TMPDIR/stop.rc")" -eq 0 ]
    [ "$(pushes)" = "driver stopped" ]
    [ "$(claude_runs)" -eq 0 ]
    wait_for 5 no_wait_ci_left
}

@test "--stop during an approval poll ends it within one interval" {
    state await-approval "travel-app chunk/7-guide"
    export NEXT_UNIT_INTERVAL=5
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/approval-check.calls' ]"
    # The poll's nap checks the request every NEXT_UNIT_STOP_POLL tick, so the request file can
    # be consumed before a test could see it: time from launching --stop instead. The budget is
    # under one interval (5 s), with room for --stop's own start and l0-running scans, so a
    # driver that only looked at the request once an interval ended would fail it.
    start=$(date +%s%N)
    ("$ROOT/scripts/next-unit" --stop >"$BATS_TEST_TMPDIR/stop.out" 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 10 driver_done
    took=$((($(date +%s%N) - start) / 1000000))
    echo "driver exited ${took}ms after --stop was launched (interval 5000ms)"
    ((took < 3500))
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
    [ "$(cat "$BATS_TEST_TMPDIR/stop.rc")" -eq 0 ]
    [[ $(cat "$BATS_TEST_TMPDIR/stop.out") == *"the driver has exited"* ]]
    [ ! -e "$REPO/.ai/driver-stop" ]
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

@test "denials: a plain refusal in a run that made no progress stops at once (first run), logged" {
    state
    scenario 'init; canary; deny t2 Edit "{\"file_path\":\"docs/x.md\"}" "Permission to use Edit has been denied."; result "r"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "${NP_TITLE}Edit"* ]]
    [[ $(pushes) == *"docs/x.md"* ]]
    [ "$(push_count)" -eq 1 ]
    [ "$(claude_runs)" -eq 1 ] # not after NEXT_UNIT_NO_PROGRESS_MAX runs
    # Its refusals are logged before the stop.
    grep -qF -- "$(run_log 1)" "$REPO/$DENIALS_LOG_NAME"
    grep -F -- "docs/x.md" "$REPO/$DENIALS_LOG_NAME" | grep -qF "Edit"
}

@test "denials: a plain refusal in an await-approval run with waiting: unchanged (no progress) stops at once" {
    state await-approval "travel-app chunk/7-guide"
    : >"$STUB_DIR/approved.chunk_7-guide"
    # STATE.md changes, but await-approval with the same waiting: is no progress.
    scenario 'init; canary; deny t2 Bash "{\"command\":\"gh run list\"}" "Permission to use Bash has been denied."; progress; result "still waiting"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 1 ]
    [[ $(pushes) == "${NP_TITLE}Bash"* ]]
    [ "$(push_count)" -eq 1 ]
}

@test "denials: a plain refusal in a run that made progress doesn't stop: logged, one summary line, no push" {
    state
    scenario 1 'init; canary; deny t2 Bash "{\"command\":\"ls /etc\"}" "Permission to use Bash has been denied."; progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ] # the loop went on
    [ "$(pushes)" = "interactive unit next: interactive phone-check" ] # no push for the refusal
    # One summary line naming the run, the count and the log file.
    [ "$(grep -cE 'L0 run 1: 1 plain permission refusal.*\.ai/driver-denials\.md' <<<"$output")" -eq 1 ]
    # The log: a header saying it's safe to delete, then one section for run 1.
    [ -f "$REPO/$DENIALS_LOG_NAME" ]
    grep -qi "safe to delete" "$REPO/$DENIALS_LOG_NAME"
    log1=$(run_log 1)
    [ "$(grep -cF -- "$log1" "$REPO/$DENIALS_LOG_NAME")" -eq 1 ]
    # Dated: the heading itself carries the UTC timestamp (the log path's own date doesn't count).
    grep -E '^## 20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-9]{2}:[0-9]{2}:[0-9]{2}Z run 1: ' "$REPO/$DENIALS_LOG_NAME" | grep -qF -- "$log1"
    grep -F -- "ls /etc" "$REPO/$DENIALS_LOG_NAME" | grep -F "Bash" | grep -qF "Permission to use Bash has been denied."
    (($(line_of "ls /etc") > $(line_of "$log1")))
    ! grep -qF -- "$(run_log 2)" "$REPO/$DENIALS_LOG_NAME" # run 2 had none: no section
    # It's gitignored next to the other driver files.
    git -C "$REPO" check-ignore -q "$DENIALS_LOG_NAME"
}

@test "denials log: two runs with refusals append two dated sections, in order, under one header" {
    state
    scenario 1 'init; canary; deny t2 Bash "{\"command\":\"ls one\"}" "denied one"; progress; result "r1"'
    scenario 2 'init; canary; deny t3 Bash "{\"command\":\"ls two\"}" "denied two"; deny t4 Read "{\"file_path\":\"two/b.txt\"}" "denied b"; progress; result "r2"'
    scenario 3 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 3 ]
    [ "$(push_count)" -eq 1 ]
    cat "$REPO/$DENIALS_LOG_NAME"
    [ "$(grep -ci "safe to delete" "$REPO/$DENIALS_LOG_NAME")" -eq 1 ]
    h1=$(line_of "$(run_log 1)")
    h2=$(line_of "$(run_log 2)")
    [ -n "$h1" ] && [ -n "$h2" ]
    ((h1 < $(line_of "ls one") && $(line_of "ls one") < h2))
    ((h2 < $(line_of "ls two") && h2 < $(line_of "two/b.txt")))
    grep -E '^## 20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-9]{2}:[0-9]{2}:[0-9]{2}Z run 1: ' "$REPO/$DENIALS_LOG_NAME" | grep -qF -- "$(run_log 1)"
    grep -E '^## 20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-9]{2}:[0-9]{2}:[0-9]{2}Z run 2: ' "$REPO/$DENIALS_LOG_NAME" | grep -qF -- "$(run_log 2)"
    [ "$(grep -cE 'L0 run 2: 2 plain permission refusal.*\.ai/driver-denials\.md' <<<"$output")" -eq 1 ]
}

@test "denials log: the input is the command for Bash, the file_path for file tools, else compact JSON; one line each" {
    state
    long=$(printf 'x%.0s' {1..5000})
    tail_text="$(printf 'long %.0s' {1..70})THE TAIL END"
    scenario 1 'init; canary
        deny t2 Bash "{\"command\":\"echo first\\necho second\"}" "denied a"
        deny t3 Write "{\"file_path\":\"notes/w.md\",\"content\":\"BODY TEXT HERE\"}" "denied b"
        deny t4 Task "{\"a\":1,\"b\":\"z\"}" "denied c"
        deny t5 Bash "{\"command\":\"echo '"$long"'\"}" "'"$tail_text"'"
        progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 0 ]
    f=$REPO/$DENIALS_LOG_NAME
    cat "$f"
    grep -F "echo first" "$f" | grep -qF "echo second" # the newline doesn't split the line
    ! grep -qF '"command"' "$f"
    grep -F "notes/w.md" "$f" | grep -qF Write
    ! grep -qF "BODY TEXT HERE" "$f" # file tools log the path only
    grep -F "Task" "$f" | grep -qF '{"a":1,"b":"z"}'
    ! grep -qF "THE TAIL END" "$f" # the result text is cut to its start
    grep -qF "long long long long" "$f"
    # A sane length: no line near the 5000-char input.
    [ "$(awk '{ if (length($0) > m) m = length($0) } END { print m + 0 }' "$f")" -le 1000 ]
}

@test "denials log: control characters (CR, ESC) in the tool input and result text don't reach the log" {
    state
    cr=$'\r' esc=$'\e'
    scenario 1 'init; canary
        deny t2 Bash "{\"command\":\"echo one\\rFAKE\\u001b[2K echo two\"}" "denied'"$cr"'RETURNED'"$esc"'[31mESCAPED"
        progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 0 ]
    f=$REPO/$DENIALS_LOG_NAME
    cat -v "$f"
    # The input and the result text stay on the refusal's one line, minus the control characters.
    grep -F "echo one" "$f" | grep -F "FAKE" | grep -F "echo two" | grep -F "RETURNED" | grep -qF "ESCAPED"
    ! grep -q "$cr" "$f"
    ! grep -q "$esc" "$f"
}

@test "denials log: when it can't be written, the no-progress stop says so and points at the run log" {
    state
    mkdir -p "$REPO/$DENIALS_LOG_NAME" # a directory: the append fails
    scenario 'init; canary; deny t2 Edit "{\"file_path\":\"docs/x.md\"}" "Permission to use Edit has been denied."; result "r"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "${NP_TITLE}Edit"* ]]
    [ "$(push_count)" -eq 1 ]
    [[ $output == *"Couldn't write $REPO/$DENIALS_LOG_NAME; its plain refusals are in the run log $(run_log 1)."* ]]
    [[ $output != *"Its plain refusals are in"* ]]
}

@test "denials: the same guard denial twice in a row stops a run with no progress; ordinary guard denials don't" {
    state
    # Run 1: two different guard denials (the agent retried in an allowed form): no stop.
    scenario 1 'init; canary
        deny t2 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        deny t3 Bash "{\"command\":\"git push origin HEAD\"}" "[guard:git] main-session only"
        progress; result "r1"'
    # Run 2: the same denial twice in a row, and no progress: stop.
    scenario 2 'init; canary
        deny t4 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        deny t5 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        result "r2"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 2 ]
    [[ $(pushes) == "L0 run: the same guard denial twice in a row: [guard:git]"* ]]
    [ "$(push_count)" -eq 1 ]
}

@test "denials: the same guard denial twice in a row doesn't stop a run that made progress (build:D21)" {
    state
    # Run 10's case: a worker retried a denied write, fixed it, and the chunk merged green.
    scenario 1 'init; canary
        deny t2 Bash "{\"command\":\"ls /etc\"}" "Permission to use Bash has been denied."
        deny t3 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        deny t4 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        progress; result "r"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
    [[ $output == *"L0 run 1: the same guard denial twice in a row: [guard:git]"*"the run made progress, so the loop goes on"* ]]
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
    # A permission-rule refusal of the canary is plain, not a guard denial: in a run with
    # progress it still stops, as an unproven canary.
    rm -f "$STUB_DIR"/pushes* "$STUB_DIR/claude.count"
    scenario 'init; deny c1 Bash "{\"command\":\"git commit --no-verify --dry-run -F /dev/null\"}" "Permission denied"; progress; result "r"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 1 ]
    [ "$(pushes)" = "L0 run: no [guard:git:canary] denial: the guards are not proven" ]
}

# A long headless run emits a result event per resumption (after its background tasks finish),
# each listing only its own segment's denials: the checks read the whole run.

@test "several results: the canary in the first result only still proves the guards" {
    state
    scenario 1 'init; canary; result "waiting on a background task"
        init; deny t2 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"; result "resumed"
        init; progress; result "r1 done"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
    [ "$(pushes)" = "interactive unit next: interactive phone-check" ]
}

@test "several results: a plain refusal in an early result only still stops a run that made no progress" {
    state
    scenario 'init; canary; deny t2 Edit "{\"file_path\":\"x\"}" "Permission to use Edit has been denied."
        result "waiting"; init; result "done"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 1 ]
    [[ $(pushes) == "${NP_TITLE}Edit"* ]]
    [ "$(push_count)" -eq 1 ]
}

@test "several results: the same guard denial ending one result and starting the next stops" {
    state
    scenario 'init; canary
        deny t2 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"; result "waiting"
        init; deny t3 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"
        result "done"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "L0 run: the same guard denial twice in a row: [guard:git]"* ]]
}

@test "several results: a denial repeated by a later result counts once (deduped by tool_use_id)" {
    state
    # cumulative: the second result repeats t2; read twice it would be "twice in a row".
    scenario 1 'cumulative=true; init; canary
        deny t2 Bash "{\"command\":\"git push origin main\"}" "[guard:git] main-session only"; result "waiting"
        init; progress; result "done"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
}

@test "several results: an error in an early result stops; the summary is the last result's" {
    state
    scenario 'init; canary; result "API Error: overloaded" true; init; progress; result "the last word"'
    run "$ROOT/scripts/next-unit"
    [ "$status" -eq 1 ]
    [ "$(pushes)" = "L0 run errored (usage limit or API error): usage_limit" ]
    grep -q "Last L0: the last word" "$STUB_DIR/pushes.full"
}

# Background subagents' tool results aren't in the stream: an unmatched denial is looked up in
# the run's session transcripts under $CLAUDE_CONFIG_DIR/projects/<slug>/ (stub: transcript).

push_main='{"command":"git push origin main"}'

@test "transcripts: a guard result only in <session>/subagents/*.jsonl is a guard denial; twice in a row stops" {
    state
    scenario 'init; canary
        deny_unseen t3 Bash '"'$push_main'"'; deny_unseen t4 Bash '"'$push_main'"'
        transcript t3 "[guard:git] main-session only"; transcript t4 "[guard:git] main-session only" sub:y
        result "r"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(claude_runs)" -eq 1 ]
    [[ $(pushes) == "L0 run: the same guard denial twice in a row: [guard:git]"* ]]
    [ "$(push_count)" -eq 1 ]
    # The slug is the physical main checkout with non-alphanumerics as "-".
    [ -f "$CLAUDE_CONFIG_DIR/projects/$(cd "$REPO" && pwd -P | sed 's/[^A-Za-z0-9]/-/g')/session-1/subagents/x.jsonl" ]
}

@test "transcripts: a guard result only in the session's own <session>.jsonl is a guard denial too" {
    state
    scenario 'init; canary
        deny_unseen t3 Bash '"'$push_main'"'; deny_unseen t4 Bash '"'$push_main'"'
        transcript t3 "[guard:git] main-session only" main; transcript t4 "[guard:git] main-session only" main
        result "r"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "L0 run: the same guard denial twice in a row: [guard:git]"* ]]
}

@test "transcripts: an unmatched denial with no transcript is plain, logged as (no tool result found)" {
    state
    scenario 1 'init; canary; deny_unseen t3 Bash "{\"command\":\"ls /var\"}"; progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
    [ "$(push_count)" -eq 1 ]
    grep -F "ls /var" "$REPO/$DENIALS_LOG_NAME" | grep -qF "(no tool result found)"
}

@test "transcripts: another session's transcripts are not read (the guard result there leaves the denials plain)" {
    state
    scenario 1 'init; canary
        session=session-other; transcript t3 "[guard:git] main-session only"; transcript t4 "[guard:git] main-session only"; session=session-1
        deny_unseen t3 Bash '"'$push_main'"'; deny_unseen t4 Bash '"'$push_main'"'
        progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
    [ "$(grep -cF "git push origin main" "$REPO/$DENIALS_LOG_NAME")" -eq 2 ]
}

@test "transcripts: a malformed transcript line is skipped, and the readable lines after it still match" {
    state
    scenario 'init; canary
        deny_unseen t3 Bash '"'$push_main'"'; deny_unseen t4 Bash '"'$push_main'"'
        transcript_raw "{not json at all"
        transcript t3 "[guard:git] main-session only"; transcript t4 "[guard:git] main-session only"
        result "r"'
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $(pushes) == "L0 run: the same guard denial twice in a row: [guard:git]"* ]]
}

@test "transcripts: a malformed line naming the id and a guard is never read as a guard match" {
    state
    scenario 1 'init; canary
        deny_unseen t3 Bash '"'$push_main'"'; deny_unseen t4 Bash '"'$push_main'"'
        transcript_raw "{\"type\":\"user\",\"tool_use_id\":\"t3\" [guard:git] main-session only"
        transcript_raw "{\"type\":\"user\",\"tool_use_id\":\"t4\" [guard:git] main-session only" main
        progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ] # plain, with progress: logged, not the repeated-guard stop
    [ "$(claude_runs)" -eq 2 ]
    [ "$(grep -cF "(no tool result found)" "$REPO/$DENIALS_LOG_NAME")" -eq 2 ]
}

@test "transcripts: classification keeps permission_denials order (interleaved guard denials aren't a repeat)" {
    state
    # Stream order: push main (transcript), push HEAD (stream), push main (stream): no two in a
    # row alike. Moving the transcript-matched one would make a repeat.
    scenario 1 'init; canary
        deny_unseen t3 Bash '"'$push_main'"'
        deny t4 Bash "{\"command\":\"git push origin HEAD\"}" "[guard:git] main-session only"
        deny t5 Bash '"'$push_main'"' "[guard:git] main-session only"
        transcript t3 "[guard:git] main-session only"
        progress; result "r1"'
    scenario 2 "$ends_interactive"
    run "$ROOT/scripts/next-unit"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(claude_runs)" -eq 2 ]
    [ "$(pushes)" = "interactive unit next: interactive phone-check" ]
    ! grep -qF "git push" "$REPO/$DENIALS_LOG_NAME" 2>/dev/null # none of them plain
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

# ---------------------------------------------------------------- the nudge (scripts/approve -> driver)

# common_of <dir>: a checkout's git common dir, where driver-pid and driver-nudge live.
common_of() { git -C "$1" rev-parse --path-format=absolute --git-common-dir; }
# sibling <repo>: a sibling checkout of $REPO named like the repo (as repo_dir resolves it).
sibling() {
    OTHER="$BATS_TEST_TMPDIR/$1"
    git init -q -b main "$OTHER"
}
# stop_driver: scripts/next-unit --stop in the background, then waits for the driver to exit.
stop_driver() {
    ("$ROOT/scripts/next-unit" --stop >"$BATS_TEST_TMPDIR/stop.out" 2>&1; echo "$?" >"$BATS_TEST_TMPDIR/stop.rc") 3>&- &
    PIDS+=($!)
    wait_for 10 driver_done
    wait_for 10 test -e "$BATS_TEST_TMPDIR/stop.rc"
}
# pid_file_is <file> <pid>: <file> exists and holds exactly <pid>.
pid_file_is() { [[ -f $1 && $(cat "$1") == "$2" ]]; }

@test "N1: a nudge during an approval poll ends the nap within one stop-poll tick, not one interval" {
    state await-approval "travel-app chunk/7-guide"
    export NEXT_UNIT_INTERVAL=30 NEXT_UNIT_STOP_POLL=0.2
    common=$(common_of "$REPO")
    driver_bg --dry-run
    wait_for 10 bash -c "[ -s '$STUB_DIR/approval-check.calls' ]"
    sleep 0.5 # the first poll has ended; the driver is in its 30 s nap
    ! driver_done
    [ "$(calls approval-check)" -eq 1 ]
    : >"$STUB_DIR/approved.chunk_7-guide"
    : >"$common/driver-nudge"
    start=$(date +%s%N)
    wait_for 10 driver_done
    took=$((($(date +%s%N) - start) / 1000000))
    echo "driver exited ${took}ms after the nudge (interval 30000ms, tick 200ms)"
    ((took < 5000))
    wait "$DRIVER"
    grep -q "nudged: polling now" "$BATS_TEST_TMPDIR/driver.out"
    grep -q "approval record matches travel-app chunk/7-guide" "$BATS_TEST_TMPDIR/driver.out"
    grep -q "dry run: would start an L0" "$BATS_TEST_TMPDIR/driver.out"
    [ ! -e "$common/driver-nudge" ]
}

@test "N2: a nudge without a match re-polls once and keeps polling, starting no L0" {
    state await-approval "travel-app chunk/7-guide"
    export NEXT_UNIT_INTERVAL=30 NEXT_UNIT_STOP_POLL=0.2
    scenario "$ends_interactive"
    common=$(common_of "$REPO")
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/approval-check.calls' ]"
    sleep 0.5
    [ "$(calls approval-check)" -eq 1 ]
    : >"$common/driver-nudge"
    wait_for 5 bash -c "[ \$(grep -c . '$STUB_DIR/approval-check.calls') -ge 2 ]"
    wait_for 5 bash -c "[ ! -e '$common/driver-nudge' ]"
    grep -q "nudged: polling now" "$BATS_TEST_TMPDIR/driver.out"
    sleep 1 # back in a 30 s nap: no busy re-polling on a consumed nudge
    ! driver_done
    [ "$(calls approval-check)" -eq 2 ]
    [ "$(claude_runs)" -eq 0 ]
}

@test "N3: a stale driver-nudge is removed at start; driver-pid holds the driver's pid until it exits" {
    state
    echo hang >"$STUB_DIR/wait-ci.$APP" # a wait, not a poll: only the start can remove the nudge
    common=$(common_of "$REPO")
    : >"$common/driver-nudge"
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    wait_for 5 pid_file_is "$common/driver-pid" "$DRIVER"
    [ ! -e "$common/driver-nudge" ]
    stop_driver
    [ "$(cat "$BATS_TEST_TMPDIR/stop.rc")" -eq 0 ]
    [ ! -e "$common/driver-pid" ]
    [ ! -e "$common/driver-nudge" ]
}

@test "N4: during a poll, a waiting sibling repo's common dir holds driver-pid; it's removed on exit" {
    sibling travel-data
    state await-approval "travel-app chunk/7-guide"
    echo "waiting: travel-data chunk/3-data" >>"$REPO/.ai/STATE.md"
    other_common=$(common_of "$OTHER")
    : >"$other_common/driver-nudge" # stale: removed when the poll starts
    driver_bg
    wait_for 10 grep -q "$(cd "$OTHER" && pwd -P) --matches chunk/3-data" "$STUB_DIR/approval-check.calls"
    pid_file_is "$other_common/driver-pid" "$DRIVER"
    pid_file_is "$(common_of "$REPO")/driver-pid" "$DRIVER"
    [ ! -e "$other_common/driver-nudge" ]
    stop_driver
    [ ! -e "$other_common/driver-pid" ]
    [ ! -e "$(common_of "$REPO")/driver-pid" ]
}

@test "N5: a nudge in a waiting sibling repo ends the nap too; after the match its driver-pid goes, the own one stays" {
    sibling travel-data
    state await-approval "travel-app chunk/7-guide"
    echo "waiting: travel-data chunk/3-data" >>"$REPO/.ai/STATE.md"
    export NEXT_UNIT_INTERVAL=30 NEXT_UNIT_STOP_POLL=0.2
    scenario 'init; canary; wait_for_file "'"$STUB_DIR"'/release"; progress; set_field next "interactive phone-check"; result "handed over"'
    other_common=$(common_of "$OTHER")
    driver_bg
    wait_for 10 bash -c "[ \$(grep -c . '$STUB_DIR/approval-check.calls' 2>/dev/null || echo 0) -ge 2 ]"
    sleep 0.5
    : >"$STUB_DIR/approved.chunk_3-data"
    : >"$other_common/driver-nudge"
    wait_for 5 test -e "$STUB_DIR/claude.running.1" # the L0 starts at once, not after 30 s
    [ ! -e "$other_common/driver-nudge" ]
    [ ! -e "$other_common/driver-pid" ]
    pid_file_is "$(common_of "$REPO")/driver-pid" "$DRIVER"
    : >"$STUB_DIR/release"
    wait_for 10 driver_done
    [ "$(claude_runs)" -eq 1 ]
}

@test "N6: on exit the driver leaves a driver-pid that holds another (younger) driver's pid" {
    state
    echo hang >"$STUB_DIR/wait-ci.$APP"
    common=$(common_of "$REPO")
    driver_bg
    wait_for 10 pid_file_is "$common/driver-pid" "$DRIVER"
    echo 4194301 >"$common/driver-pid"
    stop_driver
    pid_file_is "$common/driver-pid" 4194301
}
