#!/usr/bin/env bats
# scripts/avd-throwaway (BUILD 5.4 "Throwaway AVDs", 5.4.1 D1 and D7), against the stub
# avdmanager, adb and emulator: create, a cold first boot that clears Chrome's first-run screens
# and saves the `clean` snapshot, a run from that snapshot, and a delete on every exit path; and
# the refusal of trip-main's name (and any name outside trip-throwaway-*).

load helpers

setup() { common_setup; }
teardown() { common_teardown; }

throwaway() { "$REPO/scripts/avd-throwaway" "$@"; }
has_flag() { [[ " $1 " == *" $2 "* ]]; }
created_name() { sed -nE 's/^avdmanager create avd .*-n (trip-throwaway-[^ ]+).*/\1/p' "$AVD_STUB_LOG" | head -n 1; }
deleted() { grep -qE "^avdmanager delete avd .*-n $1( |\$)" "$AVD_STUB_LOG" && [[ ! -e $ANDROID_AVD_HOME/$1.avd ]]; }

# ---------------------------------------------------------------- refusals (D7)

@test "avd-throwaway refuses trip-main's name (exit 2) and creates, boots or deletes nothing" {
    run throwaway --name trip-main -- device-cmd
    [ "$status" -eq 2 ]
    not grep -qE '^(avdmanager|emulator-start) ' "$AVD_STUB_LOG"
    [ -d "$ANDROID_AVD_HOME/trip-main.avd" ]
}

@test "avd-throwaway refuses a name outside trip-throwaway-* (exit 2)" {
    run throwaway --name scratch -- device-cmd
    [ "$status" -eq 2 ]
    not grep -qE '^(avdmanager|emulator-start) ' "$AVD_STUB_LOG"
}

# ---------------------------------------------------------------- the run

@test "a normal run: create, cold first boot, snapshot clean, run from it, delete; exit 0" {
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    n=$(created_name)
    [[ $n =~ ^trip-throwaway-[0-9]+$ ]]
    create=$(grep '^avdmanager create avd ' "$AVD_STUB_LOG")
    has_flag "$create" "-k system-images;android-37.0;google_apis_playstore;x86_64"
    has_flag "$create" "-d pixel_6"
    has_flag "$create" --force
    first=$(emulator_args 1)
    second=$(emulator_args 2)
    has_flag "$first" "-avd $n"
    has_flag "$first" -no-snapshot
    has_flag "$second" "-avd $n"
    has_flag "$second" "-snapshot clean"
    save=$(line_of '^adb .*emu avd snapshot save clean')
    start2=$(line_of '^emulator-start ' 2)
    cmd=$(line_of '^cmd-start ')
    del=$(line_of '^avdmanager delete avd ')
    [ -n "$save" ]
    [ -n "$cmd" ]
    [ -n "$del" ]
    ((save < start2 && start2 < cmd && cmd < del))
    deleted "$n"
    lock_free
    no_emulator_alive
    no_overlap
}

@test "a given --name trip-throwaway-<x> is used and deleted" {
    run throwaway --name trip-throwaway-c7 -- device-cmd
    [ "$status" -eq 0 ]
    [ "$(created_name)" = trip-throwaway-c7 ]
    deleted trip-throwaway-c7
}

@test "the image is the one trip-main's config.ini names" {
    printf 'image.sysdir.1=system-images/android-36/google_apis_playstore/x86_64/\n' \
        >"$ANDROID_AVD_HOME/trip-main.avd/config.ini"
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    has_flag "$(grep '^avdmanager create avd ' "$AVD_STUB_LOG")" \
        "-k system-images;android-36;google_apis_playstore;x86_64"
}

@test "first run opens Chrome on about:blank and taps a first-run button inside its bounds" {
    ui_with_text "No thanks"
    # The tap clears it: Chrome's omnibox shows next.
    mkdir -p "$AVD_STUB_DIR/ui.queue"
    omnibox_screen "$AVD_STUB_DIR/ui.queue/01.xml"
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    grep -qE '^adb .*am start.*about:blank' "$AVD_STUB_LOG"
    tap=$(grep -E '^adb .*input tap [0-9]+ [0-9]+' "$AVD_STUB_LOG" | head -n 1)
    [ -n "$tap" ]
    read -r x y < <(sed -E 's/.*input tap ([0-9]+) ([0-9]+).*/\1 \2/' <<<"$tap")
    ((x >= 100 && x <= 300 && y >= 200 && y <= 400))
    # The taps came before the snapshot.
    (($(line_of '^adb .*input tap') < $(line_of '^adb .*emu avd snapshot save clean')))
}

@test "first run taps nothing on a screen with no first-run button" {
    ui_with_text "Search or type web address"
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    not grep -qE '^adb .*input tap' "$AVD_STUB_LOG"
}

@test "first run is bounded: a first-run screen that never clears still ends, and the AVD is deleted" {
    ui_with_text "Got it"
    t0=$(now_ms)
    run throwaway -- device-cmd
    (($(now_ms) - t0 < 90000))
    [ "$status" -eq 3 ]
    not grep -qE '^adb .*emu avd snapshot save' "$AVD_STUB_LOG"
    not cmd_started
    n=$(created_name)
    deleted "$n"
    no_emulator_alive
}

# ---------------------------------------------------------------- delete on every exit path

@test "a cmd failure: exit code is the cmd's (5) and the AVD is deleted" {
    run throwaway -- device-cmd --exit 5
    [ "$status" -eq 5 ]
    deleted "$(created_name)"
    lock_free
    no_emulator_alive
}

@test "SIGTERM to avd-throwaway alone during the cmd: device released, then the AVD deleted" {
    bg throwaway "$REPO/scripts/avd-throwaway" -- device-cmd --sleep 60
    T=$BG
    wait_up 30 "$T" cmd_started
    kill -TERM "$T"
    reap "$T" 20
    rc=$RC
    [ "$rc" != still-running ]
    [ "$rc" -ne 0 ]
    n=$(created_name)
    deleted "$n"
    lock_free
    no_emulator_alive
    # The delete came after the emulator had exited.
    gone=$(grep -n '^emulator-exit ' "$AVD_STUB_LOG" | tail -n 1 | cut -d: -f1)
    [ -n "$gone" ]
    ((gone < $(line_of '^avdmanager delete avd ')))
}

@test "avd-run's device-busy (75) passes through, and the AVD is still deleted" {
    avd_run_bg holder trip-main -- device-cmd --wait-go
    H=$BG
    wait_up 15 "$H" holding "$H"
    run throwaway --wait 1 -- device-cmd
    [ "$status" -eq 75 ]
    [[ $output == *device-busy* ]]
    n=$(created_name)
    [ -n "$n" ]
    deleted "$n"
    holding "$H"
    [ "$(emulator_starts)" -eq 1 ]
}

@test "every throwaway boot goes through avd-run (it holds the lock for each boot)" {
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    # avd-run's shutdown (sync, then emu kill) ran once per boot.
    assert_sync_kill_order 1
    assert_sync_kill_order 2
    [ "$(emulator_starts)" -eq 2 ]
}

# ---------------------------------------------------------------- the first run's end state

omnibox_screen() { ui_screen "$1" "about:blank|com.android.chrome:id/url_bar|[150,100][900,200]"; }
# chrome_signin_screen <file>: Chrome 145's first-run sign-in screen, as seen live.
chrome_signin_screen() {
    ui_screen "$1" "Make Chrome your own||[0,300][1080,400]" \
        "Sign in to get your bookmarks, passwords, and more on all your devices||[0,400][1080,500]" \
        "Add account to device||[100,1800][980,1900]" "Stay signed out||[100,2000][980,2100]" \
        "By continuing, you agree to the Terms of Service. To help improve the app, Chrome sends usage and crash data to Google. Manage||[0,2200][1080,2300]"
}
taps() { sed -nE 's/^adb .*input tap ([0-9]+) ([0-9]+).*/\1 \2/p' "$AVD_STUB_LOG"; }

@test "first run clears Chrome 145's sign-in screen with Stay signed out, then saves clean" {
    chrome_signin_screen "$AVD_STUB_DIR/ui.xml"
    mkdir -p "$AVD_STUB_DIR/ui.queue"
    omnibox_screen "$AVD_STUB_DIR/ui.queue/01.xml"
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    [ "$(taps)" = "540 2050" ]
    (($(line_of '^adb .*input tap') < $(line_of '^adb .*emu avd snapshot save clean')))
    cmd_started
}

@test "first run taps each listed button in turn, re-dumping after each (Don't allow, Not now, Done)" {
    ui_screen "$AVD_STUB_DIR/ui.xml" "Don't allow||[0,0][100,100]"
    mkdir -p "$AVD_STUB_DIR/ui.queue"
    ui_screen "$AVD_STUB_DIR/ui.queue/01.xml" "Not now||[200,200][300,300]"
    ui_screen "$AVD_STUB_DIR/ui.queue/02.xml" "Done||[400,400][500,500]"
    omnibox_screen "$AVD_STUB_DIR/ui.queue/03.xml"
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    [ "$(taps | tr '\n' ,)" = "50 50,250 250,450 450," ]
    grep -qE '^adb .*emu avd snapshot save clean' "$AVD_STUB_LOG"
}

@test "first run that can't clear Chrome's first-run screen saves nothing: exit 3, texts printed, AVD deleted" {
    ui_screen "$AVD_STUB_DIR/ui.xml" "Make Chrome your own||[0,300][1080,400]" \
        "Add account to device||[100,1800][980,1900]"
    run throwaway -- device-cmd
    [ "$status" -eq 3 ]
    not grep -qE '^adb .*emu avd snapshot save' "$AVD_STUB_LOG"
    [[ $output == *"Make Chrome your own"* ]]
    [[ $output == *"Add account to device"* ]]
    not cmd_started
    [ "$(emulator_starts)" -eq 1 ]
    deleted "$(created_name)"
    lock_free
    no_emulator_alive
}

@test "first run saves nothing on a screen without Chrome's omnibox (exit 3)" {
    ui_screen "$AVD_STUB_DIR/ui.xml" "||[0,0][1080,2400]"
    run throwaway -- device-cmd
    [ "$status" -eq 3 ]
    not grep -qE '^adb .*emu avd snapshot save' "$AVD_STUB_LOG"
    deleted "$(created_name)"
}

@test "avdmanager create and delete are bounded (they run under timeout)" {
    : >"$AVD_STUB_DIR/avdmanager-hang"
    bg throwaway "$REPO/scripts/avd-throwaway" -- device-cmd --wait-go
    T=$BG
    wait_up 10 "$T" test -s "$AVD_STUB_DIR/avdmanager.pid"
    [ "$(parent_comm "$(cat "$AVD_STUB_DIR/avdmanager.pid")")" = timeout ]
    rm -f "$AVD_STUB_DIR/avdmanager-hang" "$AVD_STUB_DIR/avdmanager.pid"
    wait_up 30 "$T" cmd_started
    : >"$AVD_STUB_DIR/avdmanager-hang"
    go
    wait_up 20 "$T" test -s "$AVD_STUB_DIR/avdmanager.pid"
    grep -q '^avdmanager delete avd ' "$AVD_STUB_LOG"
    [ "$(parent_comm "$(cat "$AVD_STUB_DIR/avdmanager.pid")")" = timeout ]
    rm -f "$AVD_STUB_DIR/avdmanager-hang"
    reap "$T" 20
    [ "$RC" = 0 ]
    deleted "$(created_name)"
}

# ---------------------------------------------------------------- waiting for Chrome to show

# launcher_screen <file>: what a fresh AVD shows before Chrome draws (as seen live): one
# package="android" FrameLayout, no text.
launcher_screen() {
    printf '%s' "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation=\"0\"><node index=\"0\" text=\"\" resource-id=\"\" class=\"android.widget.FrameLayout\" package=\"android\" content-desc=\"\" bounds=\"[0,0][1080,2400]\" /></hierarchy>" \
        >"$1"
}

@test "first run waits for Chrome (launcher-only dumps first) before counting misses, then taps and saves clean" {
    export AVD_THROWAWAY_ROUND=0.3
    mkdir -p "$AVD_STUB_DIR/ui.dumps" "$AVD_STUB_DIR/ui.queue"
    # More launcher-only dumps than the misses a first run allows (3).
    for i in 1 2 3 4; do launcher_screen "$AVD_STUB_DIR/ui.dumps/0$i.xml"; done
    chrome_signin_screen "$AVD_STUB_DIR/ui.dumps/05.xml"
    chrome_signin_screen "$AVD_STUB_DIR/ui.xml"
    omnibox_screen "$AVD_STUB_DIR/ui.queue/01.xml"
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    [ -z "$(compgen -G "$AVD_STUB_DIR/ui.dumps/*")" ]
    [ "$(taps)" = "540 2050" ]
    (($(line_of '^adb .*input tap') < $(line_of '^adb .*emu avd snapshot save clean')))
    cmd_started
    deleted "$(created_name)"
}

@test "first run where Chrome never shows: exit 3, nothing saved, texts and packages printed, AVD deleted" {
    export AVD_THROWAWAY_ROUND=0.3 AVD_THROWAWAY_CHROME_WAIT=2
    launcher_screen "$AVD_STUB_DIR/ui.xml"
    run throwaway -- device-cmd
    [ "$status" -eq 3 ]
    [[ $output == *"Chrome never showed in 2s"* ]]
    [[ $output == *"packages seen: android"* ]]
    not grep -qE '^adb .*emu avd snapshot save' "$AVD_STUB_LOG"
    not grep -qE '^adb .*input tap' "$AVD_STUB_LOG"
    not cmd_started
    [ "$(emulator_starts)" -eq 1 ]
    deleted "$(created_name)"
    lock_free
    no_emulator_alive
}

# ---------------------------------------------------------------- graphics (residue R1)

# Chrome rendering with Vulkan makes the emulator refuse `snapshot save` (UNSUPPORTED_VK_APP), so
# both throwaway boots run with the graphics flags chosen by AVD_THROWAWAY_GRAPHICS.
graphics_case() {
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    first=$(emulator_args 1)
    second=$(emulator_args 2)
    for flag in "$@"; do
        has_flag "$first" "$flag"
        has_flag "$second" "$flag"
    done
}

@test "by default both throwaway boots run with Vulkan off for the guest (-feature -Vulkan)" {
    graphics_case "-feature -Vulkan"
}

@test "AVD_THROWAWAY_GRAPHICS=swiftshader boots both with -gpu swiftshader_indirect" {
    export AVD_THROWAWAY_GRAPHICS=swiftshader
    graphics_case "-gpu swiftshader_indirect"
    not has_flag "$first" "-feature -Vulkan"
}

@test "AVD_THROWAWAY_GRAPHICS=host adds no graphics flag; an unknown value is refused (exit 2)" {
    export AVD_THROWAWAY_GRAPHICS=host
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    not has_flag "$(emulator_args 1)" -gpu
    not has_flag "$(emulator_args 1)" -feature
    not has_flag "$(emulator_args 2)" -gpu
    not has_flag "$(emulator_args 2)" -feature
    export AVD_THROWAWAY_GRAPHICS=bogus
    run throwaway -- device-cmd
    [ "$status" -eq 2 ]
}

@test "the first-run settle defaults to 5 s (live, Chrome with Vulkan off draws slowly)" {
    unset AVD_THROWAWAY_ROUND
    ui_with_text "No thanks"
    mkdir -p "$AVD_STUB_DIR/ui.queue"
    omnibox_screen "$AVD_STUB_DIR/ui.queue/01.xml"
    t0=$(now_ms)
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    # Two rounds (the tap, then the cleared screen), each after the settle.
    (($(now_ms) - t0 >= 9000))
}

# ---------------------------------------------------------------- S3: the clean snapshot is normalized

@test "S3: the first boot's post-boot calls (animations off, display reset) precede snapshot save clean" {
    run throwaway -- device-cmd
    [ "$status" -eq 0 ]
    save=$(line_of '^adb .*emu avd snapshot save clean')
    start2=$(line_of '^emulator-start ' 2)
    cmd=$(line_of '^cmd-start ')
    [[ -n $save && -n $start2 && -n $cmd ]] || { calls >&2; return 1; }
    for re in '^adb .*shell settings put global window_animation_scale 0$' \
        '^adb .*shell settings put global transition_animation_scale 0$' \
        '^adb .*shell settings put global animator_duration_scale 0$' \
        '^adb .*shell wm size reset$' '^adb .*shell wm density reset$'; do
        first=$(line_of "$re" 1)
        again=$(line_of "$re" 2)
        [[ -n $first ]] && ((first < save)) || { echo "'$re' ($first) not before save ($save)" >&2; calls >&2; return 1; }
        # The boot from `clean` is normalized too, before <cmd>.
        [[ -n $again ]] && ((start2 < again && again < cmd)) || {
            echo "'$re' ($again) not between the second boot ($start2) and <cmd> ($cmd)" >&2
            calls >&2
            return 1
        }
    done
}
