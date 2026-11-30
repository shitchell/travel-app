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
