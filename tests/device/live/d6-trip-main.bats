#!/usr/bin/env bats
# The live D6 case (BUILD 5.4.1): trip-main keeps its state. A marker written under /data before
# a stop survives the next boot, when the stop is the trap path (SIGTERM to avd-run alone while
# it holds the device), in both boot modes (saved state, and a -no-snapshot cold boot from the
# userdata disk). The mode .ai/avd.json records must be one that keeps the marker. Each boot must
# also run in the graphics mode trip-main's record names (gpu, features; none when it has none):
# avd-run's `booting trip-main (...)` line is checked for it.
#
# Both boots pass --record with this checkout's .ai/avd.json (avd-run announces it), so a chunk
# worktree proves the record it carries before that record reaches the main checkout.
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
    # This checkout's record, named with --record: by default avd-run reads the main checkout's,
    # and a chunk proving a new mode must boot in the mode its own record names.
    RECORD="$ROOT/.ai/avd.json"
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
# the one avd-run reads), no -feature the record doesn't name (the line's -feature count equals
# the record's), and no -gpu or -feature when the record has none.
assert_recorded_graphics() {
    local line gpu f count n=0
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
    count=$(grep -o -- ' -feature ' <<<"$line" | wc -l)
    ((count == n)) ||
        { echo "boot has $count -feature flags, record names $n: $line" >&2; return 1; }
    echo "graphics as recorded: $line" >&2
}

# show_boot <file>: prints <file>'s `booting trip-main (...)` line and any `saved state not known
# fresh` line to stderr, so a verbose run shows whether a saved-mode boot loaded a snapshot.
show_boot() {
    grep -E 'booting trip-main \(|saved state not known fresh' "$1" | sed "s|^|${1##*/}: |" >&2 || true
}

# assert_renderer: reads the renderer the guest uses (the first `GLES:` line of SurfaceFlinger's
# dumpsys) while the hold is up and prints it. When the record's gpu is host, it fails if there's
# no GLES line or the line names SwiftShader (software rendering); with no gpu it only prints.
assert_renderer() {
    local gpu renderer
    gpu=$(jq -r '."trip-main".gpu // empty' "$ROOT/.ai/avd.json" 2>/dev/null)
    renderer=$("$RUN" --exec --timeout 60 -- adb shell dumpsys SurfaceFlinger | tr -d '\r' |
        grep -m 1 'GLES:') || renderer=
    echo "renderer: ${renderer:-none found}" >&2
    [[ $gpu == host ]] || return 0
    [[ -n $renderer ]] || { echo "record says gpu host, but no GLES line was found" >&2; return 1; }
    [[ ${renderer,,} != *swiftshader* ]] ||
        { echo "record says gpu host, but the guest renders with SwiftShader" >&2; return 1; }
}

# marker_survives <saved|cold>: hold trip-main in that mode, write a fresh marker, end the hold
# with SIGTERM (the trap path), boot again in the same mode and read the marker back. Both boots
# must run in the recorded graphics mode.
marker_survives() {
    local mode=$1 value rc got
    value="d6-$mode-$(date +%s)-$$"
    (cd "$MAIN" && exec env --default-signal=INT "$RUN" trip-main --record "$RECORD" --hold --boot "$mode" \
        --idle 900 --task "d6 live: $mode") >"$BATS_TEST_TMPDIR/hold.out" 2>&1 3>&- &
    HOLD_PID=$!
    for _ in $(seq 600); do
        grep -q '^held: ' "$BATS_TEST_TMPDIR/hold.out" && break
        kill -0 "$HOLD_PID" 2>/dev/null || break
        sleep 1
    done
    grep -q '^held: ' "$BATS_TEST_TMPDIR/hold.out" || { cat "$BATS_TEST_TMPDIR/hold.out" >&2; return 1; }
    show_boot "$BATS_TEST_TMPDIR/hold.out"
    assert_recorded_graphics "$BATS_TEST_TMPDIR/hold.out" || return 1
    assert_renderer || return 1
    "$RUN" --exec --timeout 60 -- adb shell "echo $value > $MARKER"
    kill -TERM "$HOLD_PID"
    rc=0
    wait "$HOLD_PID" || rc=$?
    HOLD_PID=
    echo "trap-path stop: exit $rc" >&2
    [[ $rc == 143 ]] || return 1
    got=$(cd "$MAIN" && "$RUN" trip-main --record "$RECORD" --boot "$mode" --timeout 120 --task "d6 live: $mode read" \
        -- adb shell cat "$MARKER" 2>"$BATS_TEST_TMPDIR/read.out" | tr -d '\r')
    cat "$BATS_TEST_TMPDIR/read.out" >&2
    show_boot "$BATS_TEST_TMPDIR/read.out"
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
    evidence=$(jq -r '."trip-main".evidence // empty' "$ROOT/.ai/avd.json")
    [ -n "$evidence" ]
    # A record that carries graphics needs evidence from a run with them: it names the gpu (e.g.
    # `gpu host`), or, with features and no gpu, each feature.
    gpu=$(jq -r '."trip-main".gpu // empty' "$ROOT/.ai/avd.json")
    if [[ -n $gpu ]]; then
        [[ $evidence == *"gpu $gpu"* ]] || { echo "evidence doesn't mention gpu $gpu: $evidence" >&2; false; }
    fi
    while IFS= read -r f; do
        [[ -n $f && -z $gpu ]] || continue
        [[ $evidence == *"$f"* ]] || { echo "evidence doesn't mention feature $f: $evidence" >&2; false; }
    done < <(jq -r '."trip-main".features // [] | .[]' "$ROOT/.ai/avd.json")
    marker_survives "$mode"
}
