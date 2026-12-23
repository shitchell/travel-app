#!/usr/bin/env bats
# scripts/avd-run, the one device owner (BUILD 5.4.1, D1-D4, D7), against the stub adb and
# emulator: the exit paths and signals, the stale emulator after a SIGKILL, waits and
# `device-busy`, the cmd timeout, the lock's descriptor, the refusals, and the boot flags.
# Held mode and the driver-unit rule are in avd-run-hold.bats.

load helpers

setup() { common_setup; }
teardown() { common_teardown; }

# start_holder [avd-run args after the AVD]: avd-run trip-main in the background; returns once
# it holds the device, the emulator has booted and the cmd has started. H is its pid.
start_holder() {
    avd_run_bg holder trip-main "$@"
    H=$BG
    wait_up 15 "$H" holding "$H"
    wait_up 10 "$H" cmd_started
}

has_flag() { [[ " $1 " == *" $2 "* ]]; }

# ---------------------------------------------------------------- exit paths (D2)

@test "normal exit: avd-run returns the cmd's 0; lock free, no emulator, sync then emu kill" {
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    assert_clean_stop
}

@test "an error in the cmd: avd-run returns the cmd's exit code (7) after the same clean stop" {
    run avd_run trip-main -- device-cmd --exit 7
    [ "$status" -eq 7 ]
    assert_clean_stop
}

@test "an error at boot (no sys.boot_completed in the boot timeout): exit 3, lock free, no emulator" {
    echo hang >"$AVD_STUB_DIR/emulator.mode"
    export AVD_RUN_BOOT_TIMEOUT=2
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 3 ]
    not cmd_started
    lock_free
    no_emulator_alive
    [ ! -e "$HOLDER" ]
}

@test "an error at boot (the emulator exits at once): exit 3, lock free, cmd never runs" {
    echo die >"$AVD_STUB_DIR/emulator.mode"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 3 ]
    not cmd_started
    lock_free
    no_emulator_alive
    [ ! -e "$HOLDER" ]
}

@test "SIGINT to the process group (a terminal interrupt) while the cmd runs: exit 130 after a clean stop" {
    start_holder -- device-cmd --sleep 60
    kill -INT -- "-$H"
    reap "$H" 15
    [ "$RC" = 130 ]
    assert_clean_stop
}

@test "SIGTERM to avd-run alone while the cmd runs: exit 143 after a clean stop" {
    start_holder -- device-cmd --sleep 60
    kill -TERM "$H"
    reap "$H" 15
    [ "$RC" = 143 ]
    assert_clean_stop
    dead "$(cmd_pid)"
}

@test "SIGHUP to avd-run alone (a closed tmux window): exit 129 after a clean stop" {
    start_holder -- device-cmd --sleep 60
    kill -HUP "$H"
    reap "$H" 15
    [ "$RC" = 129 ]
    assert_clean_stop
    dead "$(cmd_pid)"
}

@test "a signal while the cmd runs: cleanup starts within a few seconds, not when the cmd ends" {
    start_holder -- device-cmd --sleep 60
    t0=$(now_ms)
    kill -TERM "$H"
    wait_for 5 grep -qE '^adb .*-s emulator-5554 shell sync' "$AVD_STUB_LOG"
    (($(now_ms) - t0 < 5000))
    reap "$H" 10
    [ "$RC" = 143 ]
    (($(now_ms) - t0 < 10000))
    dead "$(cmd_pid)"
    assert_clean_stop
}

@test "a signal while a cmd that ignores TERM runs: the cmd is killed and avd-run ends promptly" {
    start_holder -- bash -c 'trap "" TERM INT HUP; printf "cmd-start %s\n" $$ >>"$AVD_STUB_LOG"
        echo $$ >"$AVD_STUB_DIR/cmd.pid"; while :; do sleep 0.1; done'
    stubborn=$(cmd_pid)
    t0=$(now_ms)
    kill -TERM "$H"
    reap "$H" 20
    [ "$RC" = 143 ]
    (($(now_ms) - t0 < 15000))
    dead "$stubborn"
    assert_clean_stop
}

# ------------------------------------------- a waiter never boots while the first shuts down

# waiter_case <how>: a holder (stub shutdown takes 2s) and a blocked waiter; the holder ends by
# <how>; the waiter's emulator starts only after the first emulator's exit.
waiter_case() {
    export AVD_STUB_SHUTDOWN_DELAY=2
    local cmd=(device-cmd --wait-go)
    [[ $1 == error ]] && cmd+=(--exit 7)
    start_holder -- "${cmd[@]}"
    first=$(emulator_pid)
    avd_run_bg waiter trip-main --wait 30 -- device-cmd
    W=$BG
    sleep 0.5
    alive "$W"
    [ "$(emulator_starts)" -eq 1 ]
    case $1 in
        normal | error) go ;;
        INT) kill -INT -- "-$H" ;;
        TERM | HUP) kill "-$1" "$H" ;;
    esac
    reap "$W" 30
    [ "$RC" = 0 ]
    gone=$(line_of "^emulator-exit $first ")
    second=$(line_of '^emulator-start ' 2)
    [ -n "$gone" ]
    [ -n "$second" ]
    ((gone < second))
    no_overlap
    # Exactly the two stops' emu kills: a waiter whose own stale stop (D3) had to kill the
    # first emulator would add a third.
    [ "$(grep -c '^adb .*emu kill' "$AVD_STUB_LOG")" -eq 2 ]
    assert_clean_stop 2
}

@test "a waiter never boots while the first emulator is shutting down: normal exit" {
    waiter_case normal
}

@test "a waiter never boots while the first emulator is shutting down: cmd error" {
    waiter_case error
}

@test "a waiter never boots while the first emulator is shutting down: SIGINT" {
    waiter_case INT
}

@test "a waiter never boots while the first emulator is shutting down: SIGTERM to avd-run alone" {
    waiter_case TERM
}

@test "a waiter never boots while the first emulator is shutting down: SIGHUP to avd-run alone" {
    waiter_case HUP
}

# ---------------------------------------------------------------- SIGKILL and stale emulators (D3)

@test "SIGKILL to a holder: the next holder stops the stale emulator before it boots its own" {
    start_holder -- device-cmd --sleep 60
    stale=$(emulator_pid)
    kill -KILL "$H"
    reap "$H" 5
    [ "$RC" = 137 ]
    alive "$stale"
    lock_free
    run avd_run trip-main --wait 5 -- device-cmd
    [ "$status" -eq 0 ]
    dead "$stale"
    sync1=$(line_of '^adb .*-s emulator-5554 shell sync')
    kill1=$(line_of '^adb .*-s emulator-5554 emu kill')
    gone=$(line_of "^emulator-exit $stale ")
    second=$(line_of '^emulator-start ' 2)
    [ -n "$sync1" ]
    [ -n "$kill1" ]
    [ -n "$gone" ]
    [ -n "$second" ]
    # The stale stop syncs first (bounded), then kills.
    ((sync1 < kill1 && kill1 < gone && gone < second))
    no_overlap
    lock_free
    no_emulator_alive
}

@test "SIGKILL to a holder whose emulator's console is dead: the next holder kills its emulator_pid" {
    export AVD_RUN_STOP_TIMEOUT=2
    start_holder -- device-cmd --sleep 60
    stale=$(emulator_pid)
    [ "$(holder_field emulator_pid)" = "$stale" ]
    kill -KILL "$H"
    reap "$H" 5
    [ "$RC" = 137 ]
    : >"$AVD_STUB_DIR/console-dead"
    avd_run_bg next trip-main --wait 5 -- device-cmd --wait-go
    N=$BG
    wait_up 30 "$N" holding "$N"
    dead "$stale"
    no_overlap
    rm -f "$AVD_STUB_DIR/console-dead"
    go
    reap "$N" 20
    [ "$RC" = 0 ]
    lock_free
    no_emulator_alive
}

@test "the stale-emulator stop touches only emulator-* serials, never a phone over Wi-Fi" {
    printf '192.0.2.1:5555\tdevice\n' >"$AVD_STUB_DIR/devices"
    start_holder -- device-cmd --sleep 60
    kill -KILL "$H"
    reap "$H" 5
    [ "$RC" = 137 ]
    run avd_run trip-main --wait 5 -- device-cmd
    [ "$status" -eq 0 ]
    [ ! -e "$AVD_STUB_DIR/phone-touched" ]
    not grep -qE '^adb .*192\.0\.2\.1' "$AVD_STUB_LOG"
    # Every emu kill names an emulator serial.
    [ -z "$(grep -E '^adb .*emu kill' "$AVD_STUB_LOG" | grep -vE -- '-s emulator-[0-9]+ ')" ]
    no_overlap
    no_emulator_alive
}

# ---------------------------------------------------------------- waits and device-busy (D4)

@test "a second caller waits while one holds the device, and boots nothing until it is free" {
    start_holder --task "first" -- device-cmd --wait-go
    avd_run_bg waiter trip-main --wait 20 -- device-cmd
    W=$BG
    sleep 1.5
    alive "$W"
    [ "$(emulator_starts)" -eq 1 ]
    [ "$(holder_field pid)" = "$H" ]
    [ "$(grep -c '^cmd-start ' "$AVD_STUB_LOG")" -eq 1 ]
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    reap "$W" 20
    [ "$RC" = 0 ]
    [ "$(emulator_starts)" -eq 2 ]
    [ "$(grep -c '^adb .*emu kill' "$AVD_STUB_LOG")" -eq 2 ]
    no_overlap
}

@test "at its deadline a waiter exits 75 (device-busy) naming the holder's pid, AVD and task" {
    start_holder --task "spike 3: explore" -- device-cmd --wait-go
    t0=$(now_ms)
    run avd_run trip-main --wait 2 -- device-cmd
    elapsed=$(($(now_ms) - t0))
    [ "$status" -eq 75 ]
    ((elapsed >= 1800 && elapsed < 8000))
    [[ $output == *device-busy* ]]
    [[ $output == *"$H"* ]]
    [[ $output == *trip-main* ]]
    [[ $output == *"spike 3: explore"* ]]
    # It left the holder alone and ran nothing.
    [ "$(emulator_starts)" -eq 1 ]
    [ "$(grep -c '^cmd-start ' "$AVD_STUB_LOG")" -eq 1 ]
    holding "$H"
}

@test "AVD_RUN_WAIT sets the default wait deadline" {
    start_holder -- device-cmd --wait-go
    export AVD_RUN_WAIT=1
    t0=$(now_ms)
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 75 ]
    (($(now_ms) - t0 < 6000))
    [[ $output == *device-busy* ]]
}

@test "a waiter signalled (INT, TERM, HUP) while blocked on the lock leaves the holder's emulator alone" {
    start_holder --task holder -- device-cmd --wait-go
    emu=$(emulator_pid)
    for signal in INT TERM HUP; do
        avd_run_bg "waiter-$signal" trip-main --wait 30 -- device-cmd
        W=$BG
        sleep 0.5
        alive "$W"
        if [[ $signal == INT ]]; then kill -INT -- "-$W"; else kill "-$signal" "$W"; fi
        reap "$W" 5
        rc=$RC
        [ "$rc" != still-running ]
        [ "$rc" -ne 0 ]
    done
    alive "$emu"
    holding "$H"
    [ "$(holder_field task)" = holder ]
    [ "$(emulator_starts)" -eq 1 ]
    not grep -qE '^adb .*(shell sync|emu kill)' "$AVD_STUB_LOG"
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    assert_clean_stop
}

@test "a cmd that hangs past its timeout is stopped (exit 124) and the device is released" {
    t0=$(now_ms)
    run avd_run trip-main --timeout 2 -- device-cmd --sleep 60
    [ "$status" -eq 124 ]
    (($(now_ms) - t0 < 15000))
    dead "$(cmd_pid)"
    assert_clean_stop
}

@test "AVD_RUN_TIMEOUT sets the default cmd timeout" {
    export AVD_RUN_TIMEOUT=2
    run avd_run trip-main -- device-cmd --sleep 60
    [ "$status" -eq 124 ]
    assert_clean_stop
}

# ---------------------------------------------------------------- the lock's descriptor (D2)

@test "no emulator, adb server or cmd holds the lock's descriptor (/proc/<pid>/fd)" {
    start_holder -- device-cmd --wait-go
    # The check can see the lock: avd-run itself holds it.
    holds_lock_fd "$H"
    emu=$(emulator_pid)
    daemon=$(cat "$AVD_STUB_DIR/adb-daemon.pid")
    alive "$emu"
    alive "$daemon"
    for p in "$emu" $(descendants "$emu") "$daemon" $(descendants "$daemon"); do
        if holds_lock_fd "$p"; then
            echo "pid $p ($(tr '\0' ' ' <"/proc/$p/cmdline")) holds the lock" >&2
            false
        fi
    done
    not grep -qF -- "$LOCK" "$AVD_STUB_DIR/cmd.fd"
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    # The adb server outlives the run and still doesn't hold the lock.
    alive "$daemon"
    not holds_lock_fd "$daemon"
    lock_free
}

@test "an adb server restarted by a later adb call (in cleanup) doesn't hold the lock" {
    start_holder -- device-cmd --wait-go
    old=$(cat "$AVD_STUB_DIR/adb-daemon.pid")
    kill -KILL "$old"
    wait_for 5 dead "$old"
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    new=$(cat "$AVD_STUB_DIR/adb-daemon.pid")
    [ "$new" != "$old" ]
    alive "$new"
    not holds_lock_fd "$new"
    lock_free
}

# ---------------------------------------------------------------- the holder file and --status

@test "the holder file names pid, AVD, task, serial, mode=run, emulator_pid and start time" {
    start_holder --task "device tester: C12" -- device-cmd --wait-go
    [ "$(holder_field pid)" = "$H" ]
    [ "$(holder_field avd)" = trip-main ]
    [ "$(holder_field task)" = "device tester: C12" ]
    [ "$(holder_field serial)" = emulator-5554 ]
    [ "$(holder_field mode)" = run ]
    [ "$(holder_field emulator_pid)" = "$(emulator_pid)" ]
    started=$(holder_field started)
    now=$(date +%s)
    ((started <= now && started > now - 60))
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    [ ! -e "$HOLDER" ]
}

@test "the default task is the cmd line" {
    start_holder -- device-cmd --wait-go
    [[ $(holder_field task) == *device-cmd* ]]
}

@test "--status prints the holder while the device is held, and free when it isn't" {
    run avd_run --status
    [ "$status" -eq 0 ]
    [[ $output == *free* ]]
    start_holder --task probe -- device-cmd --wait-go
    run avd_run --status
    [ "$status" -eq 0 ]
    [[ $output == *"pid=$H"* ]]
    [[ $output == *"task=probe"* ]]
}

@test "the cmd runs with ANDROID_SERIAL=emulator-5554, after the adb server was started" {
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    grep -q '^cmd-start [0-9]* serial=emulator-5554$' "$AVD_STUB_LOG"
    server=$(line_of '^adb .*start-server')
    boot=$(line_of '^emulator-start ')
    [ -n "$server" ]
    [ -n "$boot" ]
    ((server < boot))
}

# ---------------------------------------------------------------- refusals (D7)

@test "trip-main with --wipe-data is refused (exit 2): nothing started, no lock wait" {
    start_holder -- device-cmd --wait-go
    : >"$AVD_STUB_LOG"
    t0=$(now_ms)
    run avd_run trip-main --wipe-data --wait 10 -- device-cmd
    [ "$status" -eq 2 ]
    (($(now_ms) - t0 < 3000))
    [ ! -s "$AVD_STUB_LOG" ]
    holding "$H"
}

@test "trip-main with --wipe-data is refused (exit 2) when the device is free too" {
    run avd_run trip-main --wipe-data -- device-cmd
    [ "$status" -eq 2 ]
    [ ! -s "$AVD_STUB_LOG" ]
    [ ! -e "$HOLDER" ]
}

@test "--wipe-data on a throwaway name reaches the emulator as -wipe-data" {
    run avd_run trip-throwaway-1 --wipe-data -- device-cmd
    [ "$status" -eq 0 ]
    line=$(emulator_args)
    has_flag "$line" "-avd trip-throwaway-1"
    has_flag "$line" -wipe-data
}

# ---------------------------------------------------------------- boot flags and D6's record

@test "an AVD not in .ai/avd.json cold-boots headless on port 5554 (-no-snapshot)" {
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    line=$(emulator_args)
    for f in "-avd trip-main" -no-window -no-audio -no-boot-anim "-port 5554" -no-snapshot; do
        has_flag "$line" "$f"
    done
}

@test "D6's record boot=saved in .ai/avd.json boots trip-main from fresh saved state (no snapshot flags)" {
    printf '{"trip-main": {"boot": "saved", "evidence": "test"}}\n' >"$REPO/.ai/avd.json"
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    line=$(emulator_args)
    has_flag "$line" "-avd trip-main"
    not has_flag "$line" -no-snapshot
    not has_flag "$line" -no-snapshot-load
    not has_flag "$line" -snapshot
    not has_flag "$line" -wipe-data
    grep -q '^emulator-snapshot-load [0-9]* default_boot$' "$AVD_STUB_LOG"
}

@test "D6's record boot=cold in .ai/avd.json boots trip-main with -no-snapshot" {
    printf '{"trip-main": {"boot": "cold", "evidence": "test"}}\n' >"$REPO/.ai/avd.json"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args)" -no-snapshot
}

@test "--boot overrides D6's record for one run (saved over cold, cold over saved)" {
    printf '{"trip-main": {"boot": "cold", "evidence": "test"}}\n' >"$REPO/.ai/avd.json"
    run avd_run trip-main --boot saved -- device-cmd
    [ "$status" -eq 0 ]
    not has_flag "$(emulator_args 1)" -no-snapshot
    printf '{"trip-main": {"boot": "saved", "evidence": "test"}}\n' >"$REPO/.ai/avd.json"
    run avd_run trip-main --boot cold -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args 2)" -no-snapshot
}

@test "--snapshot <name> boots from that snapshot (-snapshot <name>)" {
    run avd_run trip-throwaway-1 --snapshot clean -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args)" "-snapshot clean"
}

@test "--snapshot naming trip-main is refused (exit 2): nothing started, no lock wait" {
    start_holder -- device-cmd --wait-go
    : >"$AVD_STUB_LOG"
    t0=$(now_ms)
    run avd_run trip-main --snapshot clean --wait 10 -- device-cmd
    [ "$status" -eq 2 ]
    (($(now_ms) - t0 < 3000))
    [ ! -s "$AVD_STUB_LOG" ]
    holding "$H"
}

# ---------------------------------------------------------------- D6: only fresh saved state loads

saved_record() { printf '{"trip-main": {"boot": "saved", "evidence": "test"}}\n' >"$REPO/.ai/avd.json"; }
snapshot_load() { grep '^emulator-snapshot-load ' "$AVD_STUB_LOG" | sed -n "${1}p" | awk '{ print $3 }'; }

@test "D6: saved mode with no boot record cold-boots (-no-snapshot-load), then a clean stop makes it fresh" {
    saved_record
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args 1)" -no-snapshot-load
    [ "$(snapshot_load 1)" = none ]
    [[ $output == *"saved state not known fresh (no boot record); cold-booting and saving"* ]]
    [ "$(boot_record)" = "last=saved clean=yes" ]
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    not has_flag "$(emulator_args 2)" -no-snapshot-load
    not has_flag "$(emulator_args 2)" -no-snapshot
    [ "$(snapshot_load 2)" = default_boot ]
    [[ $output != *"not known fresh"* ]]
}

@test "D6: the boot record says clean=no while trip-main runs, clean=yes after a clean stop" {
    saved_record
    start_holder -- device-cmd --wait-go
    [ "$(boot_record)" = "last=saved clean=no" ]
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    [ "$(boot_record)" = "last=saved clean=yes" ]
}

@test "D6: a saved boot after a cold run doesn't load the older snapshot" {
    saved_record
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    run avd_run trip-main --boot cold -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args 1)" -no-snapshot
    [ "$(boot_record)" = "last=cold clean=yes" ]
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args 2)" -no-snapshot-load
    [ "$(snapshot_load 2)" = none ]
    [[ $output == *"saved state not known fresh (the last boot was cold)"* ]]
}

@test "D6: a SIGKILLed saved-mode holder leaves clean=no; the next saved boot doesn't load" {
    saved_record
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    start_holder -- device-cmd --sleep 60
    kill -KILL "$H"
    reap "$H" 5
    [ "$RC" = 137 ]
    [ "$(boot_record)" = "last=saved clean=no" ]
    run avd_run trip-main --wait 5 -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args 2)" -no-snapshot-load
    [[ $output == *"(the last stop wasn't clean)"* ]]
}

@test "D6: a stop that needed a KILL (dead console, failed emu kill) isn't recorded clean" {
    saved_record
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    export AVD_RUN_STOP_TIMEOUT=1
    start_holder -- device-cmd --wait-go
    : >"$AVD_STUB_DIR/console-dead"
    go
    reap "$H" 20
    [ "$RC" = 0 ]
    no_emulator_alive
    [ "$(boot_record)" = "last=saved clean=no" ]
}

# ---------------------------------------------------------------- cmd's process group

@test "the holder file records the cmd's process group (cmd_pgid, timeout's pid)" {
    start_holder -- device-cmd --wait-go
    g=$(holder_field cmd_pgid)
    [ -n "$g" ]
    [ "$(ps -o pgid= -p "$(cmd_pid)" | tr -d ' ')" = "$g" ]
    go
    reap "$H" 15
    [ "$RC" = 0 ]
}

@test "a background child the cmd leaves behind doesn't outlive the run" {
    run avd_run trip-main -- bash -c 'sleep 300 & echo $! >"$AVD_STUB_DIR/leftover.pid"; exit 0'
    [ "$status" -eq 0 ]
    left=$(cat "$AVD_STUB_DIR/leftover.pid")
    [ -n "$left" ]
    wait_for 2 dead "$left"
    assert_clean_stop
}

@test "a cmd group left by a SIGKILLed holder is stopped by the next holder before it boots (D3)" {
    start_holder -- device-cmd --sleep 60
    old=$(cmd_pid)
    kill -KILL "$H"
    reap "$H" 5
    [ "$RC" = 137 ]
    alive "$old"
    run avd_run trip-main --wait 5 -- device-cmd
    [ "$status" -eq 0 ]
    wait_for 2 dead "$old"
    term=$(line_of "^cmd-term $old\$")
    second=$(line_of '^emulator-start ' 2)
    [ -n "$term" ]
    [ -n "$second" ]
    ((term < second))
}

# ---------------------------------------------------------------- cleanup reentrancy

@test "signals during cleanup don't cut it short: the lock goes only once the emulator has exited" {
    export AVD_STUB_SHUTDOWN_DELAY=3
    start_holder -- device-cmd --wait-go
    emu=$(emulator_pid)
    go
    wait_up 10 "$H" grep -qE '^adb .*-s emulator-5554 emu kill' "$AVD_STUB_LOG"
    for _ in $(seq 25); do
        kill -INT -- "-$H" 2>/dev/null || true
        kill -TERM "$H" 2>/dev/null || true
        kill -HUP "$H" 2>/dev/null || true
        sleep 0.1
    done
    reap "$H" 20
    [ "$RC" != still-running ]
    # When avd-run ended, its emulator had already exited on its own (not KILLed).
    dead "$emu"
    grep -q "^emulator-exit $emu kill\$" "$AVD_STUB_LOG"
    [ "$(grep -c '^adb .*emu kill' "$AVD_STUB_LOG")" -eq 1 ]
    assert_clean_stop
}

# ---------------------------------------------------------------- the caller's git environment

@test "the caller's GIT_DIR doesn't move the lock: it stays the script's own main checkout's" {
    other=$TMP/other
    mkdir -p "$other"
    git -C "$other" init -q
    bg holder env GIT_DIR="$other/.git" GIT_WORK_TREE="$other" GIT_COMMON_DIR="$other/.git" \
        "$REPO/scripts/avd-run" trip-main -- device-cmd --wait-go
    H=$BG
    wait_up 15 "$H" holding "$H"
    holds_lock_fd "$H"
    [ ! -e "$other/.ai" ]
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    [ ! -e "$other/.ai" ]
}

# ---------------------------------------------------------------- bounded calls under the lock

@test "adb start-server is bounded (it runs under timeout)" {
    : >"$AVD_STUB_DIR/start-server-hang"
    avd_run_bg holder trip-main -- device-cmd
    H=$BG
    wait_up 10 "$H" test -s "$AVD_STUB_DIR/start-server.pid"
    [ "$(parent_comm "$(cat "$AVD_STUB_DIR/start-server.pid")")" = timeout ]
    rm -f "$AVD_STUB_DIR/start-server-hang"
    reap "$H" 20
    [ "$RC" = 0 ]
}

# ---------------------------------------------------------------- SIGPIPE (a dead output reader)

# avd_run_dead_stderr <name> <avd-run args...>: avd-run in the background (as bg does) with its
# stderr into a pipe whose reader has already gone, so every write to it fails. BG is its pid.
avd_run_dead_stderr() {
    local name=$1
    shift
    mkfifo "$TMP/$name.pipe"
    (cd "$REPO" && exec setsid env --default-signal=INT "$REPO/scripts/avd-run" "$@") \
        >"$TMP/$name.out" 2>"$TMP/$name.pipe" 3>&- 5>&- &
    BG=$!
    PIDS+=("$BG")
    # Opening the read end waits for avd-run's open of the write end; then the reader goes.
    exec 6<"$TMP/$name.pipe"
    exec 6<&-
}

@test "SIGPIPE: avd-run whose stderr reader has exited runs and ends normally, after a clean stop" {
    avd_run_dead_stderr holder trip-main -- device-cmd --wait-go
    H=$BG
    wait_up 15 "$H" holding "$H"
    wait_up 10 "$H" cmd_started
    go
    reap "$H" 15
    [ "$RC" = 0 ]
    assert_clean_stop
}

@test "SIGPIPE: avd-run whose stderr reader has exited, SIGTERMed while the cmd runs: exit 143 after a clean stop" {
    avd_run_dead_stderr holder trip-main -- device-cmd --sleep 60
    H=$BG
    wait_up 15 "$H" holding "$H"
    wait_up 10 "$H" cmd_started
    kill -TERM "$H"
    reap "$H" 15
    [ "$RC" = 143 ]
    assert_clean_stop
    dead "$(cmd_pid)"
}

# ---------------------------------------------------------------- the fork window (D2)

# fork_signal_at <glob>: SIGTERM reaches avd-run right before the command matching <glob>
# (tests/device/fork-window.bash, through BASH_ENV): after a background fork, before its pid is
# assigned.
fork_signal_at() {
    export BASH_ENV="$ROOT/tests/device/fork-window.bash" AVD_TEST_FORK_AT=$1
}

@test "a signal between the emulator's fork and its pid's assignment leaves no emulator; the lock goes after it" {
    export AVD_RUN_STOP_TIMEOUT=2
    fork_signal_at 'emu_pid=$!*'
    for i in 1 2 3 4 5; do
        run avd_run trip-main -- device-cmd
        [ "$status" -eq 143 ]
        # Nothing ran past avd-run's exit (the lock's release) ...
        no_emulator_alive
        # ... and no emulator it missed starts up afterwards.
        sleep 1
        no_emulator_alive
        lock_free
        [ ! -e "$HOLDER" ]
    done
    not cmd_started
    no_overlap
}

@test "a signal between the cmd's fork and its pid's assignment: the cmd doesn't outlive the run" {
    fork_signal_at 'cmd_pid=$!*'
    for i in 1 2 3; do
        rm -f "$AVD_STUB_DIR/cmd.pid"
        # Not `run`: a leaked cmd would hold its output pipe, and `run` would wait it out.
        avd_run_bg "holder-$i" trip-main -- device-cmd --sleep 60
        reap "$BG" 20
        [ "$RC" = 143 ]
        sleep 1
        c=$(cmd_pid || true)
        [ -z "$c" ] || dead "$c"
        assert_clean_stop "$i"
    done
}

# ---------------------------------------------------------------- D3: a stale emulator that stays

@test "D3: an emulator-* serial still listed after the stale stop (another port): exit 3, nothing boots" {
    # A second stub emulator on emulator-5556 whose console ignores emu kill.
    printf 'emulator-5556\tdevice\n' >"$AVD_STUB_DIR/devices"
    export AVD_RUN_STOP_TIMEOUT=1
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 3 ]
    [[ $output == *"a stale emulator still runs: emulator-5556"* ]]
    grep -qE '^adb .*-s emulator-5556 emu kill' "$AVD_STUB_LOG"
    [ "$(emulator_starts)" -eq 0 ]
    not cmd_started
    lock_free
    [ ! -e "$HOLDER" ]
}

# ---------------------------------------------------------------- D6: checked record writes

@test "D6: the clean=no record can't be written before the boot (the record path is a directory): exit 3, nothing boots" {
    saved_record
    mkdir "$REPO/.ai/.avd.trip-main.boot"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 3 ]
    [[ $output == *"can't write the boot record"* ]]
    [ "$(emulator_starts)" -eq 0 ]
    not cmd_started
    lock_free
    [ ! -e "$HOLDER" ]
}

@test "D6: the clean=no record can't be written (its tmp path is unwritable), a stale clean=yes in place: exit 3, nothing boots" {
    saved_record
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    # The record is replaced through <record>.tmp (one writer: the lock is held).
    mkdir "$REPO/.ai/.avd.trip-main.boot.tmp"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 3 ]
    [[ $output == *"can't write the boot record"* ]]
    [ "$(emulator_starts)" -eq 0 ]
    not cmd_started
    lock_free
}

# ---------------------------------------------------------------- D6: evidence of a Quick Boot save

@test "D6: a saved-mode stop that saved no Quick Boot state (no fresh snapshot.pb) is recorded clean=no" {
    saved_record
    : >"$AVD_STUB_DIR/no-quick-boot-save"
    # An older snapshot.pb doesn't count.
    mkdir -p "$ANDROID_AVD_HOME/trip-main.avd/snapshots/default_boot"
    touch -d '1 hour ago' "$ANDROID_AVD_HOME/trip-main.avd/snapshots/default_boot/snapshot.pb"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    [ "$(boot_record)" = "last=saved clean=no" ]
    [[ $output == *"saved no Quick Boot state"* ]]
    # With the save, the same stop is clean.
    rm -f "$AVD_STUB_DIR/no-quick-boot-save"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(emulator_args 2)" -no-snapshot-load
    grep -q '^emulator-quick-boot-save ' "$AVD_STUB_LOG"
    [ "$(boot_record)" = "last=saved clean=yes" ]
}

# ---------------------------------------------------------------- D3: pid reuse

@test "D3 leaves a reused pid alone: stale cmd_pgid and --exec records naming another live group survive" {
    setsid sleep 300 &
    A=$!
    PIDS+=("$A")
    setsid sleep 300 &
    B=$!
    PIDS+=("$B")
    wait_for 3 test "$(ps -o pgid= -p "$A" | tr -d ' ')" = "$A"
    wait_for 3 test "$(ps -o pgid= -p "$B" | tr -d ' ')" = "$B"
    # A dead holder's records name those groups, with start times that aren't theirs.
    printf 'pid=999999\navd=trip-main\ntask=old\nserial=emulator-5554\nmode=run\nready=0\ncmd_pgid=%s\ncmd_pgid_start=1\nstarted=1\n' \
        "$A" >"$HOLDER"
    printf '%s\n1\n' "$B" >"$REPO/.ai/.avd.exec.$B"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    alive "$A"
    alive "$B"
    [[ $output == *"not stopping process group $A"* ]]
    [[ $output == *"not stopping process group $B"* ]]
    [ ! -e "$REPO/.ai/.avd.exec.$B" ]
    assert_clean_stop
}

@test "the holder file records the cmd group leader's start time (cmd_pgid_start)" {
    start_holder -- device-cmd --wait-go
    g=$(holder_field cmd_pgid)
    t=$(holder_field cmd_pgid_start)
    [ -n "$t" ]
    [ "$t" = "$(sed -E 's/^.*\) //' "/proc/$g/stat" | awk '{ print $20 }')" ]
    go
    reap "$H" 15
    [ "$RC" = 0 ]
}

# ---------------------------------------------------------------- graphics flags (residue R1)

@test "--gpu and --feature reach the emulator as -gpu and -feature (repeatable)" {
    run avd_run trip-throwaway-1 --gpu swiftshader_indirect --feature -Vulkan --feature -GLESDynamicVersion \
        -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-gpu swiftshader_indirect"
    has_flag "$args" "-feature -Vulkan"
    has_flag "$args" "-feature -GLESDynamicVersion"
}

@test "a bad --gpu or --feature value is refused (exit 2) before anything starts" {
    run avd_run trip-throwaway-1 --gpu 'host;x' -- device-cmd
    [ "$status" -eq 2 ]
    run avd_run trip-throwaway-1 --feature '-Vulkan -wipe-data' -- device-cmd
    [ "$status" -eq 2 ]
    run avd_run trip-throwaway-1 --feature -- -- device-cmd
    [ "$status" -eq 2 ]
    [ ! -s "$AVD_STUB_LOG" ]
}

@test "--gpu or --feature naming trip-main is refused (exit 2): nothing started" {
    run avd_run trip-main --feature -Vulkan -- device-cmd
    [ "$status" -eq 2 ]
    run avd_run trip-main --gpu swiftshader_indirect -- device-cmd
    [ "$status" -eq 2 ]
    [ ! -s "$AVD_STUB_LOG" ]
}

# ---------------------------------------------------------------- graphics record in .ai/avd.json

# avd_json <json>: writes $REPO/.ai/avd.json (the checkout the script lives in is $REPO).
avd_json() { printf '%s\n' "$1" >"$REPO/.ai/avd.json"; }

# no_graphics <emulator line>: neither -gpu nor -feature (nor a smuggled -wipe-data) on it.
no_graphics() {
    not has_flag "$1" -gpu || { echo "unexpected -gpu in: $1" >&2; return 1; }
    not has_flag "$1" -feature || { echo "unexpected -feature in: $1" >&2; return 1; }
    not has_flag "$1" -wipe-data || { echo "unexpected -wipe-data in: $1" >&2; return 1; }
}

# assert_graphics_ignored <trip-main record json>: the run still boots (exit 0), cold as the record
# says, with no graphics at all, and stderr says it is ignoring the graphics record.
assert_graphics_ignored() {
    avd_json "{\"trip-main\": $1}"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ] || { echo "exit $status: $output" >&2; return 1; }
    cmd_started
    args=$(emulator_args 1)
    has_flag "$args" "-avd trip-main"
    has_flag "$args" -no-snapshot
    no_graphics "$args"
    grep -qi 'ignoring the graphics record' <<<"$output" || {
        echo "stderr doesn't say it is ignoring the graphics record: $output" >&2
        return 1
    }
}

@test "graphics record: trip-main's gpu and features boot it with -gpu host and -feature -Vulkan" {
    avd_json '{"trip-main": {"boot": "cold", "gpu": "host", "features": ["-Vulkan"], "evidence": "test"}}'
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-avd trip-main"
    has_flag "$args" -no-snapshot
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
    assert_clean_stop
}

@test "graphics record: several features each become -feature <f>" {
    avd_json '{"trip-main": {"boot": "cold", "gpu": "host", "features": ["-Vulkan", "-GLESDynamicVersion", "HostComposition"], "evidence": "test"}}'
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-feature -Vulkan"
    has_flag "$args" "-feature -GLESDynamicVersion"
    has_flag "$args" "-feature HostComposition"
    [ "$(grep -o -- ' -feature ' <<<" $args " | wc -l)" -eq 3 ]
}

@test "graphics record: gpu alone gives -gpu and no -feature" {
    avd_json '{"trip-main": {"boot": "cold", "gpu": "swiftshader_indirect", "evidence": "test"}}'
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-gpu swiftshader_indirect"
    not has_flag "$args" -feature
}

@test "graphics record: features alone give -feature and no -gpu" {
    avd_json '{"trip-main": {"boot": "cold", "features": ["-Vulkan"], "evidence": "test"}}'
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-feature -Vulkan"
    not has_flag "$args" -gpu
}

@test "graphics record: --gpu/--feature naming trip-main stay refused (exit 2, nothing started) with a record" {
    avd_json '{"trip-main": {"boot": "cold", "gpu": "host", "features": ["-Vulkan"], "evidence": "test"}}'
    run avd_run trip-main --gpu host -- device-cmd
    [ "$status" -eq 2 ]
    run avd_run trip-main --feature -Vulkan -- device-cmd
    [ "$status" -eq 2 ]
    [ ! -s "$AVD_STUB_LOG" ]
    [ ! -e "$HOLDER" ]
}

@test "no graphics record (no avd.json, AVD not listed, no gpu/features keys): trip-main boots with no -gpu or -feature" {
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    no_graphics "$(emulator_args 1)"
    avd_json '{"trip-throwaway-1": {"gpu": "host", "features": ["-Vulkan"]}}'
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    no_graphics "$(emulator_args 2)"
    avd_json '{"trip-main": {"boot": "cold", "evidence": "test"}}'
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    no_graphics "$(emulator_args 3)"
    [[ $output != *graphics* ]]
}

@test "invalid graphics record: gpu with a ';' (host;x) is ignored whole, the run boots without it" {
    assert_graphics_ignored '{"boot": "cold", "gpu": "host;x", "features": ["-Vulkan"]}'
}

@test "invalid graphics record: gpu with a space and another flag (host -wipe-data) is ignored whole" {
    assert_graphics_ignored '{"boot": "cold", "gpu": "host -wipe-data"}'
}

@test "invalid graphics record: gpu as a number (5) is ignored whole" {
    assert_graphics_ignored '{"boot": "cold", "gpu": 5, "features": ["-Vulkan"]}'
}

@test "invalid graphics record: gpu as an array ([\"host\"]) is ignored whole" {
    assert_graphics_ignored '{"boot": "cold", "gpu": ["host"], "features": ["-Vulkan"]}'
}

@test "invalid graphics record: features as a string, not an array, is ignored whole (no -gpu either)" {
    assert_graphics_ignored '{"boot": "cold", "gpu": "host", "features": "-Vulkan"}'
}

@test "invalid graphics record: a feature with a space and another flag (-Vulkan -wipe-data) is ignored whole" {
    assert_graphics_ignored '{"boot": "cold", "features": ["-Vulkan -wipe-data"]}'
}

@test "invalid graphics record: a valid gpu with one bad feature drops the gpu too (not partly applied)" {
    assert_graphics_ignored '{"boot": "cold", "gpu": "host", "features": ["-Vulkan", "bad;feature"]}'
}

@test "invalid graphics record: a gpu with a trailing newline (host\\n) is ignored whole" {
    assert_graphics_ignored '{"boot": "cold", "gpu": "host\n"}'
}

@test "invalid graphics record: a feature with a trailing newline (-Vulkan\\n) is ignored whole" {
    assert_graphics_ignored '{"boot": "cold", "gpu": "host", "features": ["-Vulkan\n"]}'
}

@test "graphics record: trip-main's graphics apply with --boot saved or --boot cold on the command line" {
    avd_json '{"trip-main": {"boot": "cold", "gpu": "host", "features": ["-Vulkan"], "evidence": "test"}}'
    run avd_run trip-main --boot saved -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    not has_flag "$args" -no-snapshot
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
    avd_json '{"trip-main": {"boot": "saved", "gpu": "host", "features": ["-Vulkan"], "evidence": "test"}}'
    run avd_run trip-main --boot cold -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 2)
    has_flag "$args" -no-snapshot
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
}

@test "graphics record: trip-main's graphics apply under --hold" {
    avd_json '{"trip-main": {"boot": "cold", "gpu": "host", "features": ["-Vulkan"], "evidence": "test"}}'
    avd_run_bg hold trip-main --hold --idle 30
    H=$BG
    wait_up 15 "$H" held "$H"
    args=$(emulator_args 1)
    has_flag "$args" "-avd trip-main"
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
    run avd_run --release
    [ "$status" -eq 0 ]
    reap "$H" 10
    [ "$RC" = 0 ]
    assert_clean_stop
}

@test "invalid graphics record with boot saved: the saved boot stays, only the graphics are dropped" {
    avd_json '{"trip-main": {"boot": "saved", "gpu": "host;x", "features": ["-Vulkan"], "evidence": "test"}}'
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-avd trip-main"
    not has_flag "$args" -no-snapshot
    not has_flag "$args" -no-snapshot-load
    grep -q '^emulator-snapshot-load [0-9]* default_boot$' "$AVD_STUB_LOG"
    no_graphics "$args"
    grep -qi 'ignoring the graphics record' <<<"$output"
}

@test "an unparseable .ai/avd.json keeps today's refusal: exit 2, nothing started" {
    printf '{"trip-main": {"gpu": "host",\n' >"$REPO/.ai/avd.json"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 2 ]
    [ ! -s "$AVD_STUB_LOG" ]
}

@test "graphics record on a throwaway AVD applies when no --gpu/--feature is given" {
    avd_json '{"trip-throwaway-1": {"gpu": "host", "features": ["-Vulkan"]}}'
    run avd_run trip-throwaway-1 -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-avd trip-throwaway-1"
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
}

@test "on a throwaway AVD, --gpu or --feature replaces the record's graphics wholesale for that run" {
    avd_json '{"trip-throwaway-1": {"gpu": "host", "features": ["-Vulkan"]}}'
    run avd_run trip-throwaway-1 --gpu swiftshader_indirect -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-gpu swiftshader_indirect"
    not has_flag "$args" "-gpu host"
    not has_flag "$args" -feature
    run avd_run trip-throwaway-1 --feature -GLESDynamicVersion -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 2)
    has_flag "$args" "-feature -GLESDynamicVersion"
    not has_flag "$args" "-feature -Vulkan"
    not has_flag "$args" -gpu
}

# add_worktree: a second worktree of $REPO at $WT (its scripts/avd-run is the committed copy).
add_worktree() {
    WT="$TMP/wt"
    git -C "$REPO" worktree add -q -b wt "$WT" >/dev/null 2>&1
    [ -x "$WT/scripts/avd-run" ]
    mkdir -p "$WT/.ai"
}

host_record='{"trip-main": {"boot": "cold", "gpu": "host", "features": ["-Vulkan"], "evidence": "test"}}'

@test "worktree: by default the worktree's script reads the main checkout's record; lock and state stay there too" {
    add_worktree
    avd_json "$host_record"
    cd "$WT"
    run "$WT/scripts/avd-run" trip-main -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
    [[ $output != *"using record"* ]]
    [ -e "$REPO/.ai/.avd.lock" ]
    [ ! -e "$WT/.ai/.avd.lock" ]
    [ "$(boot_record)" = "last=cold clean=yes" ]
    [ -z "$(find "$WT/.ai" -name '.avd.*')" ]
    assert_clean_stop
}

@test "worktree: by default a record only in the worktree's avd.json is not used" {
    add_worktree
    printf '%s\n' "$host_record" >"$WT/.ai/avd.json"
    cd "$WT"
    run "$WT/scripts/avd-run" trip-main -- device-cmd
    [ "$status" -eq 0 ]
    no_graphics "$(emulator_args 1)"
    [ -e "$REPO/.ai/.avd.lock" ]
}

@test "--record <path> is used and announced (a worktree's record, for testing a new mode)" {
    add_worktree
    printf '%s\n' "$host_record" >"$WT/.ai/avd.json"
    cd "$WT"
    run "$WT/scripts/avd-run" trip-main --record "$WT/.ai/avd.json" -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-gpu host"
    has_flag "$args" "-feature -Vulkan"
    [[ $output == *"using record $WT/.ai/avd.json, not the main checkout's"* ]]
    [ -e "$REPO/.ai/.avd.lock" ]
    [ ! -e "$WT/.ai/.avd.lock" ]
}

@test "--record overrides the main checkout's record, its boot mode included" {
    avd_json '{"trip-main": {"boot": "cold", "evidence": "test"}}'
    printf '%s\n' '{"trip-main": {"boot": "saved", "gpu": "host", "evidence": "test"}}' >"$TMP/other.json"
    run avd_run trip-main --record "$TMP/other.json" -- device-cmd
    [ "$status" -eq 0 ]
    args=$(emulator_args 1)
    has_flag "$args" "-gpu host"
    not has_flag "$args" "-no-snapshot"
}

@test "--record naming a missing, empty, unparseable or non-object file refuses (exit 2) for trip-main: nothing started" {
    run avd_run trip-main --record "$TMP/no-such.json" -- device-cmd
    [ "$status" -eq 2 ]
    [[ $output == *"--record $TMP/no-such.json: no such file"* ]]
    printf '{"trip-main": {"gpu": "host",\n' >"$TMP/broken.json"
    run avd_run trip-main --record "$TMP/broken.json" -- device-cmd
    [ "$status" -eq 2 ]
    [[ $output == *"--record $TMP/broken.json: not a JSON object"* ]]
    run avd_run trip-main --record "$TMP/broken.json" --boot cold -- device-cmd
    [ "$status" -eq 2 ]
    run avd_run trip-main --record "" -- device-cmd
    [ "$status" -eq 2 ]
    : >"$TMP/empty.json"
    run avd_run trip-main --record "$TMP/empty.json" -- device-cmd
    [ "$status" -eq 2 ]
    [[ $output == *"not a JSON object"* ]]
    printf '  \n' >"$TMP/blank.json"
    run avd_run trip-main --record "$TMP/blank.json" -- device-cmd
    [ "$status" -eq 2 ]
    printf '[]\n' >"$TMP/list.json"
    run avd_run trip-main --record "$TMP/list.json" -- device-cmd
    [ "$status" -eq 2 ]
    [ ! -s "$AVD_STUB_LOG" ]
    [ ! -e "$HOLDER" ]
}

# ---------------------------------------------------------------- S3: every boot is normalized

# The five post-boot calls S3 names (each checked to fall between boot_completed and a later line).
post_boot_calls=(
    '^adb .*shell settings put global window_animation_scale 0$'
    '^adb .*shell settings put global transition_animation_scale 0$'
    '^adb .*shell settings put global animator_duration_scale 0$'
    '^adb .*shell wm size reset$'
    '^adb .*shell wm density reset$'
)

# assert_normalized_before <line>: each of the five calls is logged after the last successful
# boot_completed poll before <line> and before <line> itself.
assert_normalized_before() {
    local before=$1 boot re l
    [[ -n $before ]] || { echo "no line to come before:" >&2; calls >&2; return 1; }
    boot=$(grep -nE 'getprop sys.boot_completed' "$AVD_STUB_LOG" | awk -F: -v n="$before" '$1 < n' |
        tail -n 1 | cut -d: -f1)
    [[ -n $boot ]] || { echo "no boot_completed poll before line $before" >&2; calls >&2; return 1; }
    for re in "${post_boot_calls[@]}"; do
        l=$(grep -nE -- "$re" "$AVD_STUB_LOG" | awk -F: -v a="$boot" -v b="$before" '$1 > a && $1 < b' |
            head -n 1 | cut -d: -f1)
        [[ -n $l ]] || {
            echo "no '$re' between boot_completed (line $boot) and line $before:" >&2
            calls >&2
            return 1
        }
    done
}

@test "S3: trip-main: animations off and the display reset after boot_completed, before <cmd>" {
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    assert_normalized_before "$(line_of '^cmd-start ')"
    assert_clean_stop
}

@test "S3: a throwaway AVD gets the same post-boot calls before <cmd>" {
    run avd_run trip-throwaway-1 -- device-cmd
    [ "$status" -eq 0 ]
    assert_normalized_before "$(line_of '^cmd-start ')"
}

@test "S3: a hold (trip-main): the calls are made before the hold is up (ready=1, held: printed)" {
    avd_run_bg hold trip-main --hold --idle 30
    H=$BG
    wait_up 15 "$H" held "$H"
    # Snapshot the log once the hold is up: every call must already be in it.
    n=$(wc -l <"$AVD_STUB_LOG")
    assert_normalized_before "$((n + 1))"
    run avd_run --release "$H"
    reap "$H" 15
    [ "$RC" = 0 ]
}

@test "S3: a hold with a <cmd> (throwaway name): the calls precede the <cmd>" {
    avd_run_bg hold trip-throwaway-1 --hold --idle 30 -- device-cmd
    H=$BG
    wait_up 15 "$H" held "$H"
    assert_normalized_before "$(line_of '^cmd-start ')"
    run avd_run --release "$H"
    reap "$H" 15
    [ "$RC" = 0 ]
}

@test "S3: a failing post-boot call prints avd-run: ... and the run's exit code is <cmd>'s (5)" {
    echo window_animation_scale >"$AVD_STUB_DIR/shell-fail"
    run avd_run trip-main -- device-cmd --exit 5
    [ "$status" -eq 5 ]
    cmd_started
    grep -qE '^avd-run: .*window_animation_scale' <<<"$output"
    assert_clean_stop
}

@test "S3: every post-boot call failing doesn't fail the boot: <cmd> runs and its 0 is the exit code" {
    printf '%s\n' "settings put global" "wm size reset" "wm density reset" >"$AVD_STUB_DIR/shell-fail"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    cmd_started
    [ "$(grep -c '^avd-run: ' <<<"$output")" -ge 1 ]
    assert_normalized_before "$(line_of '^cmd-start ')"
    assert_clean_stop
}

@test "S3: trip-main's emulator line carries no new flags (cold and saved boots)" {
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    [ "$(emulator_args 1 | cut -d' ' -f3-)" = "-avd trip-main -no-window -no-audio -no-boot-anim -port 5554 -no-snapshot" ]
    printf '{"trip-main": {"boot": "saved", "evidence": "test"}}\n' >"$REPO/.ai/avd.json"
    printf 'last=saved clean=yes\n' >"$REPO/.ai/.avd.trip-main.boot"
    run avd_run trip-main -- device-cmd
    [ "$status" -eq 0 ]
    [ "$(emulator_args 2 | cut -d' ' -f3-)" = "-avd trip-main -no-window -no-audio -no-boot-anim -port 5554" ]
}

@test "S3: the header comment documents the post-boot step" {
    header=$(sed -n '2,/^[^#]/p' "$ROOT/scripts/avd-run")
    for v in window_animation_scale transition_animation_scale animator_duration_scale "wm size reset" \
        "wm density reset"; do
        [[ $header == *"$v"* ]] || { echo "header lacks '$v'" >&2; return 1; }
    done
}
