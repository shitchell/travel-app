#!/usr/bin/env bats
# scripts/avd-signin, the owner's device sitting (BUILD 5.4, 5.4.1 D5), with scripted stdin and
# the stub adb, emulator and scrcpy (no window opens): it holds trip-main through avd-run until
# Enter, runs the account check, reports a failure and offers to go on, and releases the hold
# and stops the viewer on every way out.

load helpers

setup() {
    common_setup
    TASK="sign in; install Google Calendar"
}
teardown() { common_teardown; }

# signin_bg [stdin-file]: avd-signin "$TASK" in the background. With no file, stdin is a FIFO
# the test writes to through fd 5 (`enter`, `answer q`). S is its pid.
signin_bg() {
    local in=${1:-$TMP/stdin}
    [[ -n ${1:-} ]] || mkfifo "$in"
    (cd "$REPO" && exec setsid env --default-signal=INT "$REPO/scripts/avd-signin" "$TASK") \
        <"$in" >"$TMP/signin.out" 2>&1 3>&- 5>&- &
    S=$!
    PIDS+=("$S")
    [[ -n ${1:-} ]] || exec 5>"$in"
}
enter() { echo >&5; }
answer() { echo "$1" >&5; }
hold_pid() { holder_field pid; }
held_now() { held "$(hold_pid)"; }
scrcpy_pid() { cat "$AVD_STUB_DIR/scrcpy.pid" 2>/dev/null; }
# up: the sitting's hold is up and it is waiting for Enter.
up() {
    wait_up 20 "$S" out_has signin "Press Enter when done."
    wait_up 10 "$S" held_now
}

@test "avd-signin holds trip-main (held mode, task signin: <task>) until Enter, then passes" {
    accounts_ok
    signin_bg
    up
    A=$(hold_pid)
    out_has signin "$TASK"
    [ "$(holder_field task)" = "signin: $TASK" ]
    [ "$(holder_field avd)" = trip-main ]
    sleep 1.5
    alive "$S"
    held "$A"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    out_has signin "check: account listed: yes; sign-in screen: none"
    out_has signin "check passed"
    # The hold's banner names the release that works for a sitting.
    out_has signin "held: serial emulator-5554; release with: press Enter in avd-signin"
    dead "$A"
    assert_clean_stop
}

@test "a viewer that exits at once is reported (its log, the retry command), and the device stays held" {
    accounts_ok
    : >"$AVD_STUB_DIR/scrcpy-fail"
    signin_bg
    up
    out_has signin "The viewer didn't start"
    out_has signin "$REPO/.ai/.avd.viewer.log"
    out_has signin "scrcpy -s emulator-5554 --window-title trip-main"
    grep -q '^scrcpy-fail ' "$AVD_STUB_LOG"
    sleep 1
    held_now
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    out_has signin "check passed"
    assert_clean_stop
}

@test "a hold that ends while the sitting waits at the go-on prompt: it says so and exits non-zero" {
    accounts_none
    signin_bg
    up
    A=$(hold_pid)
    enter
    wait_for 15 out_has signin "Press Enter to go on"
    kill -KILL "$(emulator_pid)"
    wait_for 15 dead "$A"
    enter
    reap "$S" 20
    [ "$RC" != still-running ]
    [ "$RC" -ne 0 ]
    out_has signin "the hold has ended: avd-run exited 3"
    # No second check claimed the device was still held.
    [ "$(grep -c '^check: ' "$TMP/signin.out")" -eq 1 ]
    lock_free
    dead "$(scrcpy_pid)"
}

@test "avd-signin opens the viewer on the held serial, and stops it when done" {
    accounts_ok
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    line=$(grep '^scrcpy ' "$AVD_STUB_LOG")
    [[ " $line " == *" -s emulator-5554 "* ]]
    [[ " $line " == *" --window-title trip-main "* ]]
    V=$(scrcpy_pid)
    alive "$V"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    dead "$V"
}

@test "the viewer gets ADB and the owner's display session when they are unset" {
    accounts_ok
    unset ADB WAYLAND_DISPLAY DISPLAY XDG_RUNTIME_DIR
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy-env ' "$AVD_STUB_LOG"
    grep -qxF "scrcpy-env ADB=$ANDROID_HOME/platform-tools/adb WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/$(id -u)" "$AVD_STUB_LOG"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "the viewer keeps ADB and display variables that are already set" {
    accounts_ok
    export ADB=/opt/sdk/adb WAYLAND_DISPLAY=wayland-9 DISPLAY=:7 XDG_RUNTIME_DIR=/run/user/4242
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy-env ' "$AVD_STUB_LOG"
    grep -qxF "scrcpy-env ADB=/opt/sdk/adb WAYLAND_DISPLAY=wayland-9 DISPLAY=:7 XDG_RUNTIME_DIR=/run/user/4242" "$AVD_STUB_LOG"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "the hold uses AVD_SIGNIN_IDLE (default 14400) as its idle timeout" {
    accounts_ok
    signin_bg
    up
    args=" $(tr '\0' ' ' <"/proc/$(hold_pid)/cmdline") "
    [[ $args == *" --hold "* ]]
    [[ $args == *" --idle 14400 "* ]]
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    rm -f "$TMP/stdin"
    export AVD_SIGNIN_IDLE=99
    signin_bg
    up
    [[ " $(tr '\0' ' ' <"/proc/$(hold_pid)/cmdline") " == *" --idle 99 "* ]]
}

# ---------------------------------------------------------------- the check

@test "a failed check (no account listed) is reported, offers to go on, and q ends it with exit 1" {
    accounts_none
    signin_bg
    up
    A=$(hold_pid)
    enter
    wait_for 15 out_has signin "Press Enter to go on"
    out_has signin "check: account listed: no"
    out_has signin "check failed"
    # The device stays held while the owner decides.
    held "$A"
    alive "$(scrcpy_pid)"
    answer q
    reap "$S" 20
    [ "$RC" = 1 ]
    dead "$A"
    dead "$(scrcpy_pid)"
    assert_clean_stop
}

@test "a failed check (a sign-in screen shows in uiautomator dump) is reported" {
    accounts_ok
    ui_with_text "Couldn't sign in"
    signin_bg
    up
    enter
    wait_for 15 out_has signin "Press Enter to go on"
    out_has signin "sign-in screen: shown"
    out_has signin "check failed"
    answer q
    reap "$S" 20
    [ "$RC" = 1 ]
    assert_clean_stop
}

@test "after a failed check, Enter runs the check again on the same held device, and it can pass" {
    accounts_none
    signin_bg
    up
    enter
    wait_for 15 out_has signin "Press Enter to go on"
    accounts_ok
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    out_has signin "check passed"
    [ "$(grep -c '^check: ' "$TMP/signin.out")" -eq 2 ]
    [ "$(emulator_starts)" -eq 1 ]
    assert_clean_stop
}

@test "EOF at the first prompt counts as Enter" {
    accounts_ok
    signin_bg /dev/null
    reap "$S" 30
    [ "$RC" = 0 ]
    out_has signin "check passed"
    assert_clean_stop
}

@test "EOF at the go-on prompt counts as q: exit 1 after release" {
    accounts_none
    signin_bg /dev/null
    reap "$S" 30
    [ "$RC" = 1 ]
    out_has signin "check failed"
    assert_clean_stop
    dead "$(scrcpy_pid)"
}

# ---------------------------------------------------------------- the owner and its lock

@test "a sitting waits while a device run holds trip-main, then takes it" {
    avd_run_bg runner trip-main --task "suite run" -- device-cmd --wait-go
    R=$BG
    wait_up 15 "$R" holding "$R"
    accounts_ok
    export AVD_RUN_WAIT=30
    signin_bg
    sleep 1.5
    alive "$S"
    not grep -q '^scrcpy ' "$AVD_STUB_LOG"
    [ "$(holder_field pid)" = "$R" ]
    go
    up
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    [ "$(grep -c '^adb .*emu kill' "$AVD_STUB_LOG")" -eq 2 ]
    no_overlap
}

@test "a sitting that can't get the device exits with avd-run's 75 and why, and opens no viewer" {
    avd_run_bg runner trip-main --task "suite run" -- device-cmd --wait-go
    R=$BG
    wait_up 15 "$R" holding "$R"
    export AVD_RUN_WAIT=1
    signin_bg /dev/null
    reap "$S" 20
    [ "$RC" = 75 ]
    out_has signin device-busy
    not grep -q '^scrcpy ' "$AVD_STUB_LOG"
    holding "$R"
}

@test "SIGTERM to avd-signin releases the hold and stops the viewer" {
    signin_bg
    up
    A=$(hold_pid)
    V=$(scrcpy_pid)
    [ -n "$V" ]
    kill -TERM "$S"
    reap "$S" 20
    [ "$RC" = 143 ]
    wait_for 20 dead "$A"
    dead "$V"
    assert_clean_stop
}

@test "neither avd-signin nor its viewer holds the lock's descriptor" {
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    holds_lock_fd "$(hold_pid)"
    not holds_lock_fd "$S"
    not holds_lock_fd "$(scrcpy_pid)"
    not holds_lock_fd "$(emulator_pid)"
}

@test "a bare --release refuses to end the owner's sitting (exit 2, naming it); its pid releases it" {
    accounts_ok
    signin_bg
    up
    A=$(hold_pid)
    run avd_run --release
    [ "$status" -eq 2 ]
    [[ $output == *"$A"* ]]
    [[ $output == *"signin: $TASK"* ]]
    [ ! -e "$REPO/.ai/.avd.release" ]
    run avd_run --release 1
    [ "$status" -eq 2 ]
    sleep 1
    held "$A"
    run avd_run --release "$A"
    [ "$status" -eq 0 ]
    wait_for 15 dead "$A"
    kill -TERM "$S"
    reap "$S" 20
    [ "$RC" = 143 ]
    assert_clean_stop
}

@test "the caller's GIT_DIR doesn't move avd-signin's lock or holder file" {
    accounts_ok
    other=$TMP/other
    mkdir -p "$other"
    git -C "$other" init -q
    export GIT_DIR=$other/.git GIT_WORK_TREE=$other
    signin_bg
    up
    [ ! -e "$other/.ai" ]
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    out_has signin "check passed"
    [ ! -e "$other/.ai" ]
}
