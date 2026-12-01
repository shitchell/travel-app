#!/usr/bin/env bats
# scripts/avd-signin, the owner's device sitting (BUILD 5.4, 5.4.1 D5), with scripted stdin and
# the stub adb, emulator and scrcpy (no window opens): it holds trip-main through avd-run until
# Enter, runs the account check, reports a failure and offers to go on, and releases the hold
# and stops the viewer on every way out.

load helpers

setup() {
    common_setup
    export AVD_STUB_RELEASE_FILE="$REPO/.ai/.avd.release"
    # The S2 cases exercise a set display (the default is off; its own test unsets this).
    export AVD_SIGNIN_DISPLAY=540x1200@210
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

# ---------------------------------------------------------------- S1: a lighter viewer (5.4.1)

scrcpy_line() { grep '^scrcpy ' "$AVD_STUB_LOG" | head -n 1; }
has_flag() { [[ " $1 " == *" $2 "* ]]; }
# viewer_flags_absent <line>: none of S1's viewer flags is on the line.
viewer_flags_absent() {
    [[ " $1 " != *" --max-size "* && " $1 " != *" --max-fps "* && " $1 " != *" --video-bit-rate "* ]]
}
# refused_before_start <VAR> <value>: avd-signin with VAR=value exits 2 and starts nothing (no
# adb, emulator or viewer call is logged, no holder file).
refused_before_start() {
    : >"$AVD_STUB_LOG"
    run env "$1=$2" "$REPO/scripts/avd-signin" "$TASK" </dev/null
    [ "$status" -eq 2 ] || { echo "$1='$2': exit $status, not 2: $output" >&2; return 1; }
    [ ! -s "$AVD_STUB_LOG" ] || { echo "$1='$2' started something:" >&2; calls >&2; return 1; }
    [ ! -e "$HOLDER" ]
}

@test "S1: scrcpy is launched with --max-size 800 --max-fps 30 --video-bit-rate 2M by default" {
    accounts_ok
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    line=$(scrcpy_line)
    has_flag "$line" "-s emulator-5554"
    has_flag "$line" "--window-title trip-main"
    has_flag "$line" "--max-size 800"
    has_flag "$line" "--max-fps 30"
    has_flag "$line" "--video-bit-rate 2M"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S1: AVD_SIGNIN_MAX_SIZE, AVD_SIGNIN_MAX_FPS and AVD_SIGNIN_BIT_RATE override the viewer flags" {
    accounts_ok
    export AVD_SIGNIN_MAX_SIZE=640 AVD_SIGNIN_MAX_FPS=24 AVD_SIGNIN_BIT_RATE=2500K
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    line=$(scrcpy_line)
    has_flag "$line" "--max-size 640"
    has_flag "$line" "--max-fps 24"
    has_flag "$line" "--video-bit-rate 2500K"
    not has_flag "$line" "--max-size 800"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S1: a bit rate that is a plain number (no suffix) is accepted" {
    accounts_ok
    export AVD_SIGNIN_BIT_RATE=3000000
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    has_flag "$(scrcpy_line)" "--video-bit-rate 3000000"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S1: a viewer setting that isn't a plain number is a usage error (exit 2) before anything starts" {
    refused_before_start AVD_SIGNIN_MAX_SIZE large
    refused_before_start AVD_SIGNIN_MAX_SIZE -1
    refused_before_start AVD_SIGNIN_MAX_SIZE "1024 --no-video"
    refused_before_start AVD_SIGNIN_MAX_FPS 30fps
    refused_before_start AVD_SIGNIN_MAX_FPS "30;x"
    refused_before_start AVD_SIGNIN_BIT_RATE 4G
    refused_before_start AVD_SIGNIN_BIT_RATE M
    refused_before_start AVD_SIGNIN_BIT_RATE "4M --no-video"
    refused_before_start AVD_SIGNIN_BIT_RATE 4MM
}

@test "S1: a viewer that isn't scrcpy (another basename) gets none of the viewer flags" {
    accounts_ok
    mkdir -p "$TMP/bin"
    ln -s "$STUBS/scrcpy" "$TMP/bin/owner-viewer"
    export AVD_SIGNIN_VIEWER=$TMP/bin/owner-viewer
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    line=$(scrcpy_line)
    has_flag "$line" "-s emulator-5554"
    viewer_flags_absent "$line"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S1: AVD_SIGNIN_VIEWER naming a path whose basename is scrcpy gets the viewer flags" {
    accounts_ok
    mkdir -p "$TMP/alt"
    ln -s "$STUBS/scrcpy" "$TMP/alt/scrcpy"
    export AVD_SIGNIN_VIEWER=$TMP/alt/scrcpy
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    line=$(scrcpy_line)
    has_flag "$line" "--max-size 800"
    has_flag "$line" "--max-fps 30"
    has_flag "$line" "--video-bit-rate 2M"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S1: the 'viewer didn't start' retry command carries the same viewer flags" {
    accounts_ok
    : >"$AVD_STUB_DIR/scrcpy-fail"
    export AVD_SIGNIN_MAX_SIZE=900
    signin_bg
    up
    out_has signin "The viewer didn't start"
    retry=$(grep -F -- '--window-title trip-main' "$TMP/signin.out" | grep -F 'XDG_RUNTIME_DIR=' | head -n 1)
    [ -n "$retry" ]
    has_flag "$retry" "--max-size 900"
    has_flag "$retry" "--max-fps 30"
    has_flag "$retry" "--video-bit-rate 2M"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S1/S2: the header comment documents the viewer and display settings" {
    header=$(sed -n '2,/^[^#]/p' "$ROOT/scripts/avd-signin")
    for v in AVD_SIGNIN_MAX_SIZE AVD_SIGNIN_MAX_FPS AVD_SIGNIN_BIT_RATE AVD_SIGNIN_DISPLAY 540x1200@210; do
        [[ $header == *"$v"* ]] || { echo "header lacks $v" >&2; return 1; }
    done
}

# ---------------------------------------------------------------- S2: a smaller guest display

size_set_re='^adb .*-s emulator-5554 shell wm size 540x1200$'
density_set_re='^adb .*-s emulator-5554 shell wm density 210$'
size_reset_re='^adb .*-s emulator-5554 shell wm size reset$'
density_reset_re='^adb .*-s emulator-5554 shell wm density reset$'

# line_after <pattern> <n>: the number of the first call-log line after line <n> matching.
line_after() { grep -nE -- "$1" "$AVD_STUB_LOG" | awk -F: -v n="$2" '$1 > n { print $1; exit }'; }
last_line_of() { grep -nE -- "$1" "$AVD_STUB_LOG" | tail -n 1 | cut -d: -f1; }

# assert_display_set_then_viewer: size, then density, both after boot completed and before the
# viewer's launch.
assert_display_set_then_viewer() {
    local boot sz dn view
    sz=$(line_of "${1:-$size_set_re}")
    dn=$(line_of "${2:-$density_set_re}")
    view=$(line_of '^scrcpy ')
    [[ -n $sz && -n $dn && -n $view ]] || {
        echo "missing wm size ($sz), wm density ($dn) or scrcpy ($view):" >&2
        calls >&2
        return 1
    }
    boot=$(grep -nE 'getprop sys.boot_completed' "$AVD_STUB_LOG" | awk -F: -v n="$sz" '$1 < n' | tail -n 1 | cut -d: -f1)
    [[ -n $boot ]] && ((boot < sz && sz < dn && dn < view)) || {
        echo "order wrong: boot_completed $boot, size $sz, density $dn, scrcpy $view" >&2
        calls >&2
        return 1
    }
}

# assert_display_reset_before_release: after the set, `wm size reset` and `wm density reset`
# both precede the hold's shutdown (its sync, which follows the release, then emu kill, then the
# emulator's exit): the device was still up for them.
assert_display_reset_before_release() {
    local dn rs rd sync kill gone
    dn=$(line_of "$density_set_re")
    [[ -n $dn ]] || { echo "the display was never set:" >&2; calls >&2; return 1; }
    rs=$(line_after "$size_reset_re" "$dn")
    rd=$(line_after "$density_reset_re" "$dn")
    sync=$(line_after '^adb .*-s emulator-5554 shell sync$' "$dn")
    kill=$(line_after '^adb .*-s emulator-5554 emu kill$' "$dn")
    gone=$(line_after '^emulator-exit ' "$dn")
    [[ -n $rs && -n $rd && -n $sync && -n $kill && -n $gone ]] || {
        echo "missing size reset ($rs), density reset ($rd), sync ($sync), emu kill ($kill) or exit ($gone):" >&2
        calls >&2
        return 1
    }
    ((rs < sync && rd < sync && sync < kill && kill < gone)) || {
        echo "order wrong: size reset $rs, density reset $rd, sync $sync, emu kill $kill, exit $gone" >&2
        calls >&2
        return 1
    }
    # Before the release itself, not just before the cleanup it triggers (the stub logs a wm
    # call made while the release file exists).
    ! grep -q '^adb-wm-after-release ' "$AVD_STUB_LOG" || {
        echo "a display reset ran after the release:" >&2
        calls >&2
        return 1
    }
}

@test "S2: AVD_SIGNIN_DISPLAY=540x1200@210: once the hold is up, the display is set (size, then density) before the viewer opens" {
    accounts_ok
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    assert_display_set_then_viewer
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S2: AVD_SIGNIN_DISPLAY=<W>x<H>@<dpi> sets that display" {
    accounts_ok
    export AVD_SIGNIN_DISPLAY=720x1600@280
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    assert_display_set_then_viewer '^adb .*-s emulator-5554 shell wm size 720x1600$' \
        '^adb .*-s emulator-5554 shell wm density 280$'
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
}

@test "S2: by default (AVD_SIGNIN_DISPLAY unset) the display is left alone: nothing set, nothing reset" {
    accounts_ok
    unset AVD_SIGNIN_DISPLAY
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    not grep -qE '^adb .*shell wm (size|density) [0-9]' "$AVD_STUB_LOG"
    view=$(line_of '^scrcpy ')
    [ -z "$(line_after '^adb .*shell wm (size|density) reset$' "$view")" ]
    assert_clean_stop
}

@test "S2: AVD_SIGNIN_DISPLAY=off sets nothing and resets nothing" {
    accounts_ok
    export AVD_SIGNIN_DISPLAY=off
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    not grep -qE '^adb .*shell wm (size|density) [0-9]' "$AVD_STUB_LOG"
    view=$(line_of '^scrcpy ')
    [ -z "$(line_after '^adb .*shell wm (size|density) reset$' "$view")" ]
    assert_clean_stop
}

@test "S2: a malformed AVD_SIGNIN_DISPLAY is a usage error (exit 2) before anything starts" {
    refused_before_start AVD_SIGNIN_DISPLAY 540x1200
    refused_before_start AVD_SIGNIN_DISPLAY 540x1200@
    refused_before_start AVD_SIGNIN_DISPLAY x1200@210
    refused_before_start AVD_SIGNIN_DISPLAY 540*1200@210
    refused_before_start AVD_SIGNIN_DISPLAY "540x1200@210;x"
    refused_before_start AVD_SIGNIN_DISPLAY small
}

@test "S2: Enter and a passing check: the display is reset before the release, while the device is up" {
    accounts_ok
    signin_bg
    up
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    assert_display_reset_before_release
    assert_clean_stop
}

@test "S2: a failed check then q: the display is reset before the release (exit 1)" {
    accounts_none
    signin_bg
    up
    enter
    wait_for 15 out_has signin "Press Enter to go on"
    answer q
    reap "$S" 20
    [ "$RC" = 1 ]
    assert_display_reset_before_release
    assert_clean_stop
}

@test "S2: EOF on stdin: the display is reset before the release" {
    accounts_ok
    signin_bg /dev/null
    reap "$S" 30
    [ "$RC" = 0 ]
    assert_display_reset_before_release
    assert_clean_stop
}

@test "S2: EOF at the go-on prompt: the display is reset before the release (exit 1)" {
    accounts_none
    signin_bg /dev/null
    reap "$S" 30
    [ "$RC" = 1 ]
    assert_display_reset_before_release
    assert_clean_stop
}

# signal_case <signal> <code>: the signal to avd-signin alone, once the sitting is up.
signal_case() {
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    kill "-$1" "$S"
    reap "$S" 20
    [ "$RC" = "$2" ]
    assert_display_reset_before_release
    assert_clean_stop
}

@test "S2: SIGTERM: the display is reset before the release (exit 143)" {
    signal_case TERM 143
}

@test "S2: SIGINT: the display is reset before the release (exit 130)" {
    signal_case INT 130
}

@test "S2: SIGHUP: the display is reset before the release (exit 129)" {
    signal_case HUP 129
}

@test "S2: a hold that ended on its own (emulator gone): no reset is tried, no hang, exit non-zero" {
    accounts_ok
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    [ -n "$(line_of "$density_set_re")" ]
    A=$(hold_pid)
    kill -KILL "$(emulator_pid)"
    wait_for 15 dead "$A"
    enter
    reap "$S" 20
    [ "$RC" != still-running ]
    [ "$RC" -ne 0 ]
    out_has signin "the hold has ended"
    # A SIGKILLed stub emulator logs no exit line, and avd-run's own post-boot reset (S3) comes
    # before the sitting's set: so no reset may follow the sitting's set of the display.
    [ -z "$(line_after '^adb .*shell wm (size|density) reset$' "$(line_of "$density_set_re")")" ]
    lock_free
}

@test "S2: a failing reset is reported on stderr and the exit code is unchanged" {
    accounts_ok
    echo "wm size reset" >"$AVD_STUB_DIR/shell-fail"
    signin_bg
    up
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    out_has signin "check passed"
    grep -qE '^avd-signin: .*(reset|display)' "$TMP/signin.out"
    # The density reset is still tried, and the hold still ends cleanly.
    assert_display_reset_before_release
    assert_clean_stop
}

@test "S2: a failing set is reported on stderr and the sitting goes on (viewer opens, check runs)" {
    accounts_ok
    echo "wm size 540x1200" >"$AVD_STUB_DIR/shell-fail"
    signin_bg
    up
    wait_for 10 grep -q '^scrcpy ' "$AVD_STUB_LOG"
    grep -qE '^avd-signin: .*(540x1200|wm size|display)' "$TMP/signin.out"
    held_now
    enter
    reap "$S" 20
    [ "$RC" = 0 ]
    out_has signin "check passed"
}
