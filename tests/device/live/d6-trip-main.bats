#!/usr/bin/env bats
# The live D6 case (BUILD 5.4.1): trip-main keeps its state. A marker written under /data before
# a stop survives the next boot, when the stop is the trap path (SIGTERM to avd-run alone while
# it holds the device), in both boot modes (saved state, and a -no-snapshot cold boot from the
# userdata disk). The mode .ai/avd.json records must be one that keeps the marker. Each boot must
# also run in the graphics mode trip-main's record names (gpu, features; none when it has none):
# avd-run's `booting trip-main (...)` line is checked for it.
#
# It boots the real trip-main through the real scripts/avd-run (the main checkout's lock), so
# it's not part of `pnpm test`, and it skips unless asked for. Run it by hand, in the
# background (each boot takes minutes):
#
#   AVD_LIVE=1 bats tests/device/live

setup() {
    [[ ${AVD_LIVE:-} == 1 ]] || skip "live test: set AVD_LIVE=1"
    ROOT=$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)
    MAIN=$(cd "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)
    RUN="$ROOT/scripts/avd-run"
    [[ -x $RUN ]] || skip "no scripts/avd-run"
    command -v adb >/dev/null || skip "no adb on PATH"
    MARKER=/data/local/tmp/d6-marker
    HOLD_PID=
}

teardown() {
    if [[ -n ${HOLD_PID:-} ]] && kill -0 "$HOLD_PID" 2>/dev/null; then
        "$RUN" --release || true
        for _ in $(seq 300); do
            kill -0 "$HOLD_PID" 2>/dev/null || break
            sleep 1
        done
    fi
}

# assert_recorded_graphics <file>: the `booting trip-main (...)` line in <file> carries
# `-gpu <gpu>` and each `-feature <f>` of trip-main's record in .ai/avd.json (this checkout's,
# the one avd-run reads), and no -gpu or -feature when the record has none.
assert_recorded_graphics() {
    local line gpu f n=0
    line=$(grep -m 1 'booting trip-main (' "$1") || { echo "no booting line in $1" >&2; return 1; }
    line=" ${line#*(}"
    line="${line%)} "
    gpu=$(jq -r '."trip-main".gpu // empty' "$ROOT/.ai/avd.json" 2>/dev/null)
    if [[ -n $gpu ]]; then
        [[ $line == *" -gpu $gpu "* ]] || { echo "boot not in -gpu $gpu: $line" >&2; return 1; }
    else
        [[ $line != *" -gpu "* ]] || { echo "boot has -gpu, record has none: $line" >&2; return 1; }
    fi
    while IFS= read -r f; do
        [[ -n $f ]] || continue
        n=$((n + 1))
        [[ $line == *" -feature $f "* ]] || { echo "boot lacks -feature $f: $line" >&2; return 1; }
    done < <(jq -r '."trip-main".features // [] | .[]' "$ROOT/.ai/avd.json" 2>/dev/null)
    ((n > 0)) || [[ $line != *" -feature "* ]] ||
        { echo "boot has -feature, record has none: $line" >&2; return 1; }
    echo "graphics as recorded: $line" >&2
}

# marker_survives <saved|cold>: hold trip-main in that mode, write a fresh marker, end the hold
# with SIGTERM (the trap path), boot again in the same mode and read the marker back. Both boots
# must run in the recorded graphics mode.
marker_survives() {
    local mode=$1 value rc got
    value="d6-$mode-$(date +%s)-$$"
    (cd "$MAIN" && exec env --default-signal=INT "$RUN" trip-main --hold --boot "$mode" \
        --idle 900 --task "d6 live: $mode") >"$BATS_TEST_TMPDIR/hold.out" 2>&1 3>&- &
    HOLD_PID=$!
    for _ in $(seq 600); do
        grep -q '^held: ' "$BATS_TEST_TMPDIR/hold.out" && break
        kill -0 "$HOLD_PID" 2>/dev/null || break
        sleep 1
    done
    grep -q '^held: ' "$BATS_TEST_TMPDIR/hold.out" || { cat "$BATS_TEST_TMPDIR/hold.out" >&2; return 1; }
    assert_recorded_graphics "$BATS_TEST_TMPDIR/hold.out" || return 1
    "$RUN" --exec --timeout 60 -- adb shell "echo $value > $MARKER"
    kill -TERM "$HOLD_PID"
    rc=0
    wait "$HOLD_PID" || rc=$?
    HOLD_PID=
    echo "trap-path stop: exit $rc" >&2
    [[ $rc == 143 ]] || return 1
    got=$(cd "$MAIN" && "$RUN" trip-main --boot "$mode" --timeout 120 --task "d6 live: $mode read" \
        -- adb shell cat "$MARKER" 2>"$BATS_TEST_TMPDIR/read.out" | tr -d '\r')
    cat "$BATS_TEST_TMPDIR/read.out" >&2
    echo "mode $mode: wrote $value, read back '$got'" >&2
    assert_recorded_graphics "$BATS_TEST_TMPDIR/read.out" || return 1
    [[ $got == "$value" ]]
}

@test "live: trip-main keeps a /data marker through a SIGTERM stop, booting from saved state" {
    run marker_survives saved
    echo "$output"
    # Proves the mode either way; the record below must name a mode that passes.
    [[ $output == *"mode saved: wrote"* ]]
    echo "saved-state boot keeps the marker: $([[ $status -eq 0 ]] && echo yes || echo no)" >&3
}

@test "live: trip-main keeps a /data marker through a SIGTERM stop, cold-booting (-no-snapshot)" {
    run marker_survives cold
    echo "$output"
    [[ $output == *"mode cold: wrote"* ]]
    echo "cold boot keeps the marker: $([[ $status -eq 0 ]] && echo yes || echo no)" >&3
}

@test "live: the boot mode recorded in .ai/avd.json keeps the marker through a SIGTERM stop" {
    mode=$(jq -r '."trip-main".boot // empty' "$ROOT/.ai/avd.json")
    [[ $mode == saved || $mode == cold ]]
    [ -n "$(jq -r '."trip-main".evidence // empty' "$ROOT/.ai/avd.json")" ]
    marker_survives "$mode"
}
