# Shared setup for the device-owner bite tests (BUILD 5.4.1; stage 0 step 5a). Each test gets
# a scratch "main checkout" ($REPO, a git repo with the real .gitignore and the real
# scripts/avd-run, avd-throwaway and avd-signin copied in unmodified, so the lock is
# $REPO/.ai/.avd.lock), the stubs in tests/device/stubs first on PATH (adb, emulator,
# avdmanager, scrcpy: no real device, adb server or window is ever touched), a fake
# $ANDROID_HOME pointing at the same stubs, and short timeouts. Teardown kills every process the
# test started, found by the per-test AVD_STUB_DIR in its environment.

common_setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    STUBS="$ROOT/tests/device/stubs"
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
    REPO="$TMP/travel-app"
    export AVD_STUB_DIR="$TMP/stub"
    export AVD_STUB_LOG="$AVD_STUB_DIR/calls.log"
    mkdir -p "$REPO/.ai" "$REPO/scripts" "$AVD_STUB_DIR"
    : >"$AVD_STUB_LOG"
    cp "$ROOT/.gitignore" "$REPO/"
    local s
    for s in avd-run avd-throwaway avd-signin; do
        # Missing until the chunk's implementation lands: the tests then fail at the call.
        if [[ -f $ROOT/scripts/$s ]]; then cp -p "$ROOT/scripts/$s" "$REPO/scripts/$s"; fi
    done

    # A fake SDK whose tools are the stubs, for scripts that use $ANDROID_HOME paths.
    export ANDROID_HOME="$TMP/sdk"
    export ANDROID_SDK_ROOT="$ANDROID_HOME"
    export ANDROID_AVD_HOME="$TMP/avd"
    export ANDROID_USER_HOME="$TMP/android-user"
    export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
    mkdir -p "$ANDROID_HOME/platform-tools" "$ANDROID_HOME/emulator" \
        "$ANDROID_HOME/cmdline-tools/latest/bin" "$ANDROID_AVD_HOME/trip-main.avd" "$ANDROID_USER_HOME"
    ln -s "$STUBS/adb" "$ANDROID_HOME/platform-tools/adb"
    ln -s "$STUBS/emulator" "$ANDROID_HOME/emulator/emulator"
    ln -s "$STUBS/avdmanager" "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
    printf 'image.sysdir.1=system-images/android-37.0/google_apis_playstore/x86_64/\n' \
        >"$ANDROID_AVD_HOME/trip-main.avd/config.ini"
    printf 'path=%s\n' "$ANDROID_AVD_HOME/trip-main.avd" >"$ANDROID_AVD_HOME/trip-main.ini"

    export PATH="$STUBS:$PATH"
    guard_stubs || return 1

    export AVD_RUN_WAIT=5 AVD_RUN_TIMEOUT=60 AVD_RUN_IDLE=30 AVD_RUN_BOOT_TIMEOUT=10
    export AVD_RUN_STOP_TIMEOUT=5 AVD_RUN_POLL=0.2 AVD_STUB_BOOT_DELAY=0.2 AVD_STUB_SHUTDOWN_DELAY=0
    # The first-run settle (live default 5 s, residue R1) kept short for the stubs.
    export AVD_THROWAWAY_ROUND=0.2
    unset TRIP_DRIVER ANDROID_SERIAL ADB AVD_SIGNIN_IDLE AVD_SIGNIN_VIEWER
    LOCK="$REPO/.ai/.avd.lock"
    HOLDER="$REPO/.ai/.avd.holder"
    PIDS=()
    cd "$REPO" || return 1
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify >/dev/null 2>&1
}

# guard_stubs: fails loudly unless every device tool resolves to its stub.
guard_stubs() {
    local t
    for t in adb emulator avdmanager scrcpy; do
        if [[ $(command -v "$t") != "$STUBS/$t" ]]; then
            echo "FATAL: $t resolves to '$(command -v "$t")', not the stub $STUBS/$t" >&2
            return 1
        fi
    done
}

common_teardown() {
    exec 5>&-
    local p round
    for p in "${PIDS[@]}"; do kill_tree "$p" KILL; done
    for round in 1 2 3 4 5; do
        for p in $(test_pids); do kill -KILL "$p" 2>/dev/null || true; done
        [[ -z $(test_pids) ]] && break
        sleep 0.1
    done
}

# test_pids: every live process carrying this test's AVD_STUB_DIR (the scripts, the stubs and
# their children). A process's environ is the one it was started with, so the bats shell, which
# exported the variable later, doesn't match; it's skipped anyway.
test_pids() {
    local f p
    for f in $(grep -l -z -x -F "AVD_STUB_DIR=$AVD_STUB_DIR" /proc/[0-9]*/environ 2>/dev/null); do
        p=${f#/proc/}
        p=${p%/environ}
        [[ $p == "$$" ]] || echo "$p"
    done
}

kill_tree() {
    local c
    for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c" "${2:-TERM}"; done
    kill "-${2:-TERM}" "$1" 2>/dev/null || true
}

descendants() {
    local c
    for c in $(pgrep -P "$1" 2>/dev/null); do
        echo "$c"
        descendants "$c"
    done
}

# wait_for <seconds> <command...>: polls until the command succeeds; fails on timeout.
wait_for() {
    local deadline=$(($(date +%s%N) + ${1%.*} * 1000000000))
    shift
    until "$@"; do
        (($(date +%s%N) < deadline)) || { echo "timed out waiting for: $*" >&2; return 1; }
        sleep 0.05
    done
}

# wait_up <seconds> <pid> <command...>: as wait_for, but fails at once (showing the process's
# output) when <pid>, a bg process that should still be running, has exited.
wait_up() {
    local deadline=$(($(date +%s%N) + ${1%.*} * 1000000000)) pid=$2
    shift 2
    until "$@"; do
        if dead "$pid"; then
            echo "pid $pid exited while waiting for: $*" >&2
            cat "$TMP"/*.out >&2 2>/dev/null
            return 1
        fi
        (($(date +%s%N) < deadline)) || { echo "timed out waiting for: $*" >&2; return 1; }
        sleep 0.05
    done
}

now_ms() { echo $(($(date +%s%N) / 1000000)); }

# bg <name> <cmd...>: starts a command in the background in $REPO, in its own session (so a
# terminal-style SIGINT can go to its process group) with SIGINT at its default (a
# non-interactive shell's background jobs would otherwise ignore it). Both output streams go to
# $TMP/<name>.out. Sets BG to its pid (setsid and env exec, so it stays the command's pid).
bg() {
    local name=$1
    shift
    (cd "$REPO" && exec setsid env --default-signal=INT "$@") >"$TMP/$name.out" 2>&1 3>&- 5>&- &
    BG=$!
    PIDS+=("$BG")
}

# reap <pid> [seconds]: waits (bounded) for a bg process to end and sets RC to its exit code (or
# `still-running`). Not in a $(...) subshell: only this shell can `wait` for its children.
reap() {
    RC=still-running
    wait_for "${2:-20}" dead "$1" || return 0
    RC=0
    wait "$1" 2>/dev/null || RC=$?
}

alive() { kill -0 "$1" 2>/dev/null; }
dead() { ! kill -0 "$1" 2>/dev/null; }
out() { cat "$TMP/$1.out"; }
out_has() { grep -qF -- "$2" "$TMP/$1.out"; }

avd_run() { "$REPO/scripts/avd-run" "$@"; }
avd_run_bg() {
    local name=$1
    shift
    bg "$name" "$REPO/scripts/avd-run" "$@"
}

# The stub device's state.
calls() { cat "$AVD_STUB_LOG"; }
emulator_pid() { cat "$AVD_STUB_DIR/emulator.pid" 2>/dev/null; }
emulator_booted() { [[ -s $AVD_STUB_DIR/booted ]] && alive "$(cat "$AVD_STUB_DIR/booted")"; }
emulator_starts() { grep -c '^emulator-start ' "$AVD_STUB_LOG" || true; }
emulator_args() { grep '^emulator-start ' "$AVD_STUB_LOG" | sed -n "${1:-1}p"; }
# no_emulator_alive: no stub emulator this test started is still running.
no_emulator_alive() {
    local p
    for p in $(cat "$AVD_STUB_DIR/emulator.pids" 2>/dev/null); do
        ! alive "$p" || return 1
    done
}
no_overlap() {
    [[ ! -e $AVD_STUB_DIR/overlap ]] || { cat "$AVD_STUB_DIR/overlap" >&2; return 1; }
}
lock_free() { flock -n "$LOCK" true; }
holder_field() { sed -n "s/^$1=//p" "$HOLDER" 2>/dev/null | head -n 1; }
# own_emulator_booted: the booted stub emulator is the one the holder file names (not a stale one).
own_emulator_booted() {
    emulator_booted && [[ $(cat "$AVD_STUB_DIR/booted") == "$(holder_field emulator_pid)" ]]
}
# holding <pid>: <pid> holds the device and its own emulator has booted.
holding() { [[ $(holder_field pid) == "$1" ]] && own_emulator_booted; }
# held <pid>: <pid> holds the device in held mode, its own emulator booted, and the hold has
# reached its poll loop (ready=1, so --exec may run).
held() {
    [[ $(holder_field pid) == "$1" && $(holder_field mode) == hold && $(holder_field ready) == 1 ]] &&
        own_emulator_booted
}
cmd_started() { grep -q '^cmd-start ' "$AVD_STUB_LOG"; }
cmd_pid() { cat "$AVD_STUB_DIR/cmd.pid" 2>/dev/null; }
go() { : >"$AVD_STUB_DIR/go"; }

# line_of <pattern> [nth]: the line number of the nth (default first) call-log line matching.
line_of() {
    grep -nE -- "$1" "$AVD_STUB_LOG" | sed -n "${2:-1}p" | cut -d: -f1
}

# assert_clean_stop: the state right after an avd-run holder ended, on any exit path: the lock
# is free, no stub emulator runs, the holder and activity files are gone, no two emulators ever
# ran at once, and the shutdown ran `adb -s emulator-5554 shell sync`, then `emu kill`, then the
# emulator exited.
assert_clean_stop() {
    lock_free || { echo "lock still held" >&2; return 1; }
    no_emulator_alive || { echo "a stub emulator still runs" >&2; return 1; }
    [[ ! -e $HOLDER ]] || { echo "holder file left: $(cat "$HOLDER")" >&2; return 1; }
    [[ ! -e $REPO/.ai/.avd.active ]] || { echo ".avd.active left" >&2; return 1; }
    no_overlap || return 1
    assert_sync_kill_order "${1:-1}"
}

# assert_sync_kill_order [nth]: the nth shutdown's sync precedes its emu kill, which precedes
# the nth emulator's exit.
assert_sync_kill_order() {
    local n=${1:-1} sync kill gone
    sync=$(line_of '^adb .*-s emulator-5554 shell sync' "$n")
    kill=$(line_of '^adb .*-s emulator-5554 emu kill' "$n")
    gone=$(line_of '^emulator-exit ' "$n")
    [[ -n $sync && -n $kill && -n $gone ]] || {
        echo "missing sync ($sync), emu kill ($kill) or emulator exit ($gone):" >&2
        calls >&2
        return 1
    }
    ((sync < kill && kill < gone)) || {
        echo "order wrong: sync $sync, emu kill $kill, exit $gone" >&2
        calls >&2
        return 1
    }
}

# holds_lock_fd <pid>: the process has a descriptor open on the lock file.
holds_lock_fd() {
    local f
    for f in /proc/"$1"/fd/*; do
        [[ $(readlink "$f" 2>/dev/null) == "$LOCK" ]] && return 0
    done
    return 1
}

accounts_ok() {
    printf 'Accounts: 1\n    Account {name=trip.test@example.org, type=com.google}\n' \
        >"$AVD_STUB_DIR/dumpsys-account"
}
accounts_none() { printf 'Accounts: 0\n' >"$AVD_STUB_DIR/dumpsys-account"; }
# ui_with_text <text>: the next `uiautomator dump` shows one button with that text.
ui_with_text() {
    printf '%s' "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation=\"0\"><node index=\"0\" text=\"$1\" resource-id=\"\" class=\"android.widget.Button\" package=\"com.android.chrome\" clickable=\"true\" bounds=\"[100,200][300,400]\" /></hierarchy>" \
        >"$AVD_STUB_DIR/ui.xml"
}

# ui_screen <file> <node>...: writes a dump with one node per "<text>|<resource-id>|<bounds>"
# (text and id XML-escaped as uiautomator does; bounds like [0,0][10,10]).
ui_screen() {
    local file=$1 n t r b
    shift
    {
        printf '%s' "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation=\"0\">"
        for n in "$@"; do
            IFS='|' read -r t r b <<<"$n"
            t=${t//&/\&amp;}
            t=${t//\'/\&apos;}
            printf '<node index="0" text="%s" resource-id="%s" class="android.widget.Button" package="com.android.chrome" clickable="true" bounds="%s" />' \
                "$t" "$r" "$b"
        done
        printf '</hierarchy>'
    } >"$file"
}
# boot_record: trip-main's boot record (D6).
boot_record() { cat "$REPO/.ai/.avd.trip-main.boot" 2>/dev/null; }
# parent_comm <pid>: the command name of the process's parent.
parent_comm() { ps -o comm= -p "$(ps -o ppid= -p "$1" | tr -d ' ')"; }

# not <command...>: succeeds when the command fails (a bare `!` doesn't fail a bats test).
not() { ! "$@"; }
