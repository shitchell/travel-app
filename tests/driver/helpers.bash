# Shared setup for the driver bite tests (BUILD 3.1; stage 0 steps 5-6). Each test gets a
# scratch "main checkout" ($REPO, a git repo with the real .gitignore), the stubs in
# tests/driver/stubs on PATH, and short intervals. The real scripts run unmodified.

APP=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef
DATA=cafebabecafebabecafebabecafebabecafebabe

common_setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/travel-app"
    export STUB_DIR="$BATS_TEST_TMPDIR/stub"
    FAKE="$BATS_TEST_TMPDIR/fake"
    mkdir -p "$REPO/.ai" "$REPO/.claude/skills/next-unit" "$STUB_DIR" "$FAKE"
    cp "$ROOT/.gitignore" "$REPO/"
    cp "$ROOT/.ai/claude-version" "$REPO/.ai/"
    printf -- '---\nname: next-unit\n---\n' >"$REPO/.claude/skills/next-unit/SKILL.md"
    export PATH="$ROOT/tests/driver/stubs:$PATH"
    export NEXT_UNIT_INTERVAL=0.1 NEXT_UNIT_STOP_POLL=0.05
    export NEXT_UNIT_WAIT_CI="$ROOT/tests/driver/stubs/wait-ci"
    export NEXT_UNIT_NOTIFY="$ROOT/tests/driver/stubs/notify"
    export NEXT_UNIT_APPROVAL_CHECK="$ROOT/tests/driver/stubs/approval-check"
    export NEXT_UNIT_LOG_DIR="$BATS_TEST_TMPDIR/logs"
    # The transcript fallback reads ${CLAUDE_CONFIG_DIR:-~/.claude}: never the developer's own.
    export CLAUDE_CONFIG_DIR="$BATS_TEST_TMPDIR/claude-config"
    unset TRIP_DRIVER
    unset -f claude # a user's exported wrapper must never run from the scratch dirs
    PIDS=()
    cd "$REPO"
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify
}

common_teardown() {
    local p
    for p in "${PIDS[@]}"; do kill_tree "$p"; done
}

kill_tree() {
    local c
    for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done
    kill "$1" 2>/dev/null || true
}

# state [next] [waiting]: writes .ai/STATE.md from the committed template's shape.
state() {
    local next=${1:-driver chunk/1-example} waiting=${2:-}
    sed -e "s|^lastPushed: <owner>/travel-app <sha>|lastPushed: owner/travel-app $APP|" \
        -e "s|^lastPushed: <owner>/travel-data <sha>|lastPushed: owner/travel-data $DATA|" \
        -e "s|^next: .*|next: $next|" \
        -e "s|^waiting:.*|waiting: $waiting|" \
        "$ROOT/.ai/STATE.template.md" >"$REPO/.ai/STATE.md"
}

field() { grep -m1 "^$1:" "$REPO/.ai/STATE.md" | sed "s/^$1:[[:space:]]*//"; }
claude_runs() { cat "$STUB_DIR/claude.count" 2>/dev/null || echo 0; }
pushes() { cat "$STUB_DIR/pushes" 2>/dev/null || true; }
push_count() { pushes | grep -c . || true; }
# no_wait_ci_left: every stub wait-ci this test started has exited (killed by the driver).
no_wait_ci_left() {
    local p
    for p in $(cat "$STUB_DIR/wait-ci.pids" 2>/dev/null); do
        ! kill -0 "$p" 2>/dev/null || return 1
    done
}
calls() { cat "$STUB_DIR/$1.calls" 2>/dev/null | grep -c . || true; }

# wait_for <seconds> <command...>: polls until the command succeeds; fails on timeout.
wait_for() {
    local deadline=$(($(date +%s%N) + ${1%.*} * 1000000000))
    shift
    until "$@"; do
        (($(date +%s%N) < deadline)) || { echo "timed out waiting for: $*" >&2; return 1; }
        sleep 0.05
    done
}

# driver_bg [args]: starts scripts/next-unit in $REPO in the background; DRIVER is its pid.
driver_bg() {
    (cd "$REPO" && exec "$ROOT/scripts/next-unit" "$@") >"$BATS_TEST_TMPDIR/driver.out" 2>&1 3>&- &
    DRIVER=$!
    PIDS+=("$DRIVER")
}

# driver_exit_code: waits for the background driver, then prints its exit code.
driver_done() { ! kill -0 "$DRIVER" 2>/dev/null; }

# fake_claude <cwd> [comm|exe|argv0]: an "interactive Claude session" with its cwd at <cwd>: a
# script named claude (or claude.exe; #!/bin/bash, so one exec and its comm matches), or a sleep exec'd with argv0 claude.
fake_claude() {
    local cwd=$1 how=${2:-comm} name=claude
    case $how in
        comm | exe)
            [[ $how == exe ]] && name=claude.exe
            printf '#!/bin/bash\nsleep 600\n' >"$FAKE/$name"
            chmod +x "$FAKE/$name"
            (cd "$cwd" && exec "$FAKE/$name") >/dev/null 2>&1 3>&- &
            ;;
        argv0)
            (cd "$cwd" && exec -a claude sleep 600) >/dev/null 2>&1 3>&- &
            ;;
    esac
    FAKE_PID=$!
    PIDS+=("$FAKE_PID")
    # Until the exec has happened the process still looks like this shell.
    wait_for 5 bash -c "grep -qE '^claude(\.exe)?\$' /proc/$FAKE_PID/comm 2>/dev/null ||
        [[ \$(tr '\0' '\n' </proc/$FAKE_PID/cmdline 2>/dev/null | head -n 1) == claude ]]"
}

# The plain-refusal log (.ai/driver-denials.md in the main checkout) and run <n>'s stream log.
DENIALS_LOG_NAME=.ai/driver-denials.md
denials_log() { cat "$REPO/$DENIALS_LOG_NAME"; }
run_log() { ls "$NEXT_UNIT_LOG_DIR"/*-"$1".jsonl; }
# line_of <fixed string>: the first line number of the denials log holding it (empty if none).
line_of() { grep -nF -m1 -- "$1" "$REPO/$DENIALS_LOG_NAME" | cut -d: -f1; }
