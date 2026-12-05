#!/usr/bin/env bats
# scripts/avd-run's held mode (BUILD 5.4.1 D5) and the driver-unit wait rule (D4), against the
# stub adb and emulator: a hold survives several `--exec` calls and ends by the release file or
# the idle timeout; `--exec` refuses without a hold; a driver-unit caller waits out a default hold.

load helpers

setup() { common_setup; }
teardown() { common_teardown; }

# start_hold [avd-run args after --hold]: a hold on trip-main in the background; returns once it
# is up. H is its pid.
start_hold() {
    avd_run_bg hold trip-main --hold "$@"
    H=$BG
    wait_up 15 "$H" held "$H"
}

@test "held mode prints the serial and how to release it (--release with its own pid)" {
    start_hold --idle 30
    wait_for 5 out_has hold "held: serial emulator-5554; release with: scripts/avd-run --release $H"
}

@test "a hold whose emulator exits ends: 'the emulator exited during the hold', exit 3, lock free" {
    start_hold --idle 30
    kill -KILL "$(emulator_pid)"
    reap "$H" 15
    [ "$RC" = 3 ]
    out_has hold "the emulator exited during the hold"
    lock_free
    [ ! -e "$HOLDER" ]
    no_emulator_alive
}

@test "held mode survives several --exec calls, each with the held serial, on one boot" {
    start_hold --idle 30
    for i in 1 2 3; do
        run avd_run --exec -- device-cmd --exit 0
        [ "$status" -eq 0 ]
        alive "$H"
    done
    [ "$(grep -c '^cmd-start [0-9]* serial=emulator-5554$' "$AVD_STUB_LOG")" -eq 3 ]
    [ "$(emulator_starts)" -eq 1 ]
    held "$H"
}

@test "--exec returns its cmd's exit code and never boots or stops anything" {
    start_hold --idle 30
    run avd_run --exec -- device-cmd --exit 5
    [ "$status" -eq 5 ]
    [ "$(emulator_starts)" -eq 1 ]
    not grep -qE '^adb .*(shell sync|emu kill)' "$AVD_STUB_LOG"
    held "$H"
}

@test "--exec with a cmd past its --timeout returns 124, and the hold stays up" {
    start_hold --idle 30
    run avd_run --exec --timeout 1 -- device-cmd --sleep 60
    [ "$status" -eq 124 ]
    wait_for 5 dead "$(cmd_pid)"
    held "$H"
}

@test "the release file releases a hold: --release, then exit 0 after a clean stop" {
    start_hold --idle 30
    run avd_run --release
    [ "$status" -eq 0 ]
    reap "$H" 10
    [ "$RC" = 0 ]
    assert_clean_stop
}

@test "the idle timeout releases a hold: exit 0, 'released: idle timeout', clean stop" {
    start_hold --idle 2
    t0=$(now_ms)
    reap "$H" 15
    [ "$RC" = 0 ]
    elapsed=$(($(now_ms) - t0))
    ((elapsed >= 1000 && elapsed < 10000))
    out_has hold "released: idle timeout"
    assert_clean_stop
}

@test "AVD_RUN_IDLE sets the default idle timeout" {
    export AVD_RUN_IDLE=2
    start_hold
    reap "$H" 15
    [ "$RC" = 0 ]
    out_has hold "released: idle timeout"
}

@test "each --exec call restarts the idle clock" {
    start_hold --idle 3
    for i in 1 2 3 4 5; do
        sleep 1
        run avd_run --exec -- device-cmd
        [ "$status" -eq 0 ]
    done
    # Over 5s since the hold began, but under 3s since the last call.
    alive "$H"
    reap "$H" 15
    [ "$RC" = 0 ]
    out_has hold "released: idle timeout"
}

@test "a stale release file from an earlier hold doesn't end a new one" {
    : >"$REPO/.ai/.avd.release"
    start_hold --idle 30
    sleep 1.5
    held "$H"
}

@test "--hold with a cmd runs the cmd first, then keeps the device held" {
    start_hold --idle 30 -- device-cmd --exit 0
    wait_up 10 "$H" grep -q '^cmd-end ' "$AVD_STUB_LOG"
    sleep 1
    held "$H"
    [ "$(emulator_starts)" -eq 1 ]
}

@test "SIGTERM to a holding avd-run: exit 143 after a clean stop" {
    start_hold --idle 30
    kill -TERM "$H"
    reap "$H" 15
    [ "$RC" = 143 ]
    assert_clean_stop
}

@test "a second caller waits while a hold is up and boots once it is released" {
    start_hold --idle 30
    avd_run_bg waiter trip-main --wait 20 -- device-cmd
    W=$BG
    sleep 1
    alive "$W"
    [ "$(emulator_starts)" -eq 1 ]
    avd_run --release
    reap "$W" 20
    [ "$RC" = 0 ]
    [ "$(emulator_starts)" -eq 2 ]
    [ "$(grep -c '^adb .*emu kill' "$AVD_STUB_LOG")" -eq 2 ]
    no_overlap
}

# ---------------------------------------------------------------- --exec refusals

@test "--exec with no hold exits 75 'device-busy: no held device' and runs nothing" {
    run avd_run --exec -- device-cmd
    [ "$status" -eq 75 ]
    [[ $output == *"device-busy: no held device"* ]]
    not cmd_started
    [ "$(emulator_starts)" -eq 0 ]
}

@test "--exec while a non-hold run holds the device exits 75 with that holder's details" {
    avd_run_bg runner trip-main --task "suite run" -- device-cmd --wait-go
    R=$BG
    wait_up 15 "$R" holding "$R"
    # The runner's <cmd> is running (it starts after avd-run's post-boot step), so the count
    # below is its start alone: --exec's never ran.
    wait_up 10 "$R" cmd_started
    run avd_run --exec -- device-cmd --exit 0
    [ "$status" -eq 75 ]
    [[ $output == *device-busy* ]]
    [[ $output == *"$R"* ]]
    [[ $output == *"suite run"* ]]
    [ "$(grep -c '^cmd-start ' "$AVD_STUB_LOG")" -eq 1 ]
}

@test "--exec with a holder file left by a dead hold exits 75" {
    start_hold --idle 30
    kill -KILL "$H"
    wait_for 5 dead "$H"
    run avd_run --exec -- device-cmd
    [ "$status" -eq 75 ]
    not cmd_started
}

# ---------------------------------------------------------------- the driver-unit rule (D4)

@test "a driver-unit caller (TRIP_DRIVER) waits out a default-idle hold left open, never device-busy" {
    export AVD_RUN_IDLE=2
    start_hold
    t0=$(now_ms)
    TRIP_DRIVER=1 run avd_run trip-main --wait 1 -- device-cmd
    elapsed=$(($(now_ms) - t0))
    [ "$status" -eq 0 ]
    [[ $output != *device-busy* ]]
    ((elapsed >= 1000))
    reap "$H" 5
    [ "$RC" = 0 ]
    [ "$(emulator_starts)" -eq 2 ]
    no_overlap
}

@test "without TRIP_DRIVER the same caller gets device-busy at its own deadline" {
    export AVD_RUN_IDLE=4
    start_hold
    run avd_run trip-main --wait 1 -- device-cmd
    [ "$status" -eq 75 ]
    [[ $output == *device-busy* ]]
    [ "$(emulator_starts)" -eq 1 ]
}

@test "the driver rule's wait floor is AVD_RUN_IDLE + AVD_RUN_BOOT_TIMEOUT + avd-run's own cleanup bound + 60" {
    export AVD_RUN_IDLE=2 AVD_RUN_STOP_TIMEOUT=5 AVD_RUN_BOOT_TIMEOUT=100
    TRIP_DRIVER=1 run avd_run trip-main --wait 1 -- device-cmd
    [ "$status" -eq 0 ]
    w=$(sed -nE 's/.*driver unit: waiting up to ([0-9]+)(\.[0-9]+)?s .*/\1/p' <<<"$output")
    [ -n "$w" ]
    # Over idle + boot timeout + 60 by at least cleanup's sync and emulator waits (each the
    # stop timeout).
    ((w >= 2 + 100 + 60 + 2 * 5))
    [[ $output == *"boot timeout 100s"* ]]
    [[ $output == *"cleanup bound"* ]]
}

# ---------------------------------------------------------------- --exec and the hold's lifetime

exec_files() { compgen -G "$REPO/.ai/.avd.exec.*" || true; }

@test "--exec refuses (75) while a hold is still running its cmd: ready=1 only at the poll loop" {
    avd_run_bg hold trip-main --hold --idle 30 -- device-cmd --wait-go
    H=$BG
    wait_up 15 "$H" holding "$H"
    wait_up 10 "$H" cmd_started
    [ "$(holder_field mode)" = hold ]
    [ "$(holder_field ready)" = 0 ]
    run avd_run --exec -- device-cmd --exit 0
    [ "$status" -eq 75 ]
    [[ $output == *device-busy* ]]
    [[ $output == *"$H"* ]]
    [ "$(grep -c '^cmd-start ' "$AVD_STUB_LOG")" -eq 1 ]
    go
    wait_up 10 "$H" held "$H"
    run avd_run --exec -- device-cmd --exit 0
    [ "$status" -eq 0 ]
}

@test "a stopping hold says mode=stopping, ready=0, and --exec refuses it (75)" {
    export AVD_STUB_SHUTDOWN_DELAY=3
    start_hold --idle 30
    avd_run --release
    wait_up 10 "$H" grep -qE '^adb .*emu kill' "$AVD_STUB_LOG"
    [ "$(holder_field mode)" = stopping ]
    [ "$(holder_field ready)" = 0 ]
    run avd_run --exec -- device-cmd
    [ "$status" -eq 75 ]
    not cmd_started
    reap "$H" 15
    [ "$RC" = 0 ]
    assert_clean_stop
}

@test "--exec runs its cmd in its own process group, registered as .ai/.avd.exec.<pgid> (with its start time) while it runs" {
    start_hold --idle 30
    bg exec "$REPO/scripts/avd-run" --exec -- device-cmd --wait-go
    E=$BG
    wait_up 10 "$E" cmd_started
    exec_file=$(exec_files)
    [ -n "$exec_file" ]
    g=${exec_file##*.avd.exec.}
    # Lines: the pgid, then its leader's start time (/proc/<pgid>/stat field 22).
    [ "$(sed -n 1p "$exec_file")" = "$g" ]
    [ "$(sed -n 2p "$exec_file")" = "$(sed -E 's/^.*\) //' "/proc/$g/stat" | awk '{ print $20 }')" ]
    [ "$(ps -o pgid= -p "$(cmd_pid)" | tr -d ' ')" = "$g" ]
    [ "$(ps -o pgid= -p "$E" | tr -d ' ')" != "$g" ]
    go
    reap "$E" 10
    [ "$RC" = 0 ]
    [ -z "$(exec_files)" ]
    held "$H"
}

@test "SIGTERM to --exec stops its cmd's group and exits 143; the hold stays up" {
    start_hold --idle 30
    bg exec "$REPO/scripts/avd-run" --exec -- device-cmd --sleep 60
    E=$BG
    wait_up 10 "$E" cmd_started
    c=$(cmd_pid)
    kill -TERM "$E"
    reap "$E" 10
    [ "$RC" = 143 ]
    wait_for 3 dead "$c"
    [ -z "$(exec_files)" ]
    held "$H"
}

@test "the hold's cleanup stops a running --exec's group before shell sync" {
    start_hold --idle 30
    bg exec "$REPO/scripts/avd-run" --exec -- device-cmd --wait-go
    E=$BG
    wait_up 10 "$E" cmd_started
    c=$(cmd_pid)
    avd_run --release
    reap "$H" 20
    [ "$RC" = 0 ]
    term=$(line_of "^cmd-term $c\$")
    sync=$(line_of '^adb .*-s emulator-5554 shell sync')
    [ -n "$term" ]
    [ -n "$sync" ]
    ((term < sync))
    wait_for 3 dead "$c"
    reap "$E" 10
    [ "$RC" != still-running ]
    [ "$RC" -ne 0 ]
    [ -z "$(exec_files)" ]
    assert_clean_stop
}

@test "--release <pid> releases only that holder's hold" {
    start_hold --idle 30
    run avd_run --release 1
    [ "$status" -eq 2 ]
    [[ $output == *"$H"* ]]
    sleep 1
    held "$H"
    run avd_run --release "$H"
    [ "$status" -eq 0 ]
    reap "$H" 15
    [ "$RC" = 0 ]
}
