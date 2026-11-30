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

@test "held mode prints the serial and how to release it" {
    start_hold --idle 30
    wait_for 5 out_has hold "held: serial emulator-5554; release with: scripts/avd-run --release"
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
