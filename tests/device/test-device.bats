#!/usr/bin/env bats
# scripts/test-device's one leg (plan v0.2 C25b; spec S7, L0 ruling: first-run runs on trip-main as
# the last item, no throwaway AVD), without an emulator. The script runs from a copy in a temp root
# whose scripts/avd-run and scripts/avd-throwaway are stubs (the script finds both relative to its
# own root), so no real device owner can start. `pnpm` is a stub on PATH and `node` a wrapper that
# answers the keygen and push-config steps and passes everything else to the real node. The
# avd-run stub logs `avd-run <argv>` and its TRIP_DEVICE_BUILD to $TD_LOG, prints its `device:`
# lines and exits with $TD_MAIN_EXIT (default 0); an avd-throwaway call is logged, so a test can
# assert there is none.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
    export TD_LOG="$TMP/log"
    : >"$TD_LOG"
    export REAL_NODE
    REAL_NODE=$(command -v node)

    FAKE="$TMP/root"
    mkdir -p "$FAKE/scripts" "$TMP/bin"
    cp "$ROOT/scripts/test-device" "$FAKE/scripts/test-device"

    # trip-main's leg; avd-throwaway only to show it is never called.
    cat >"$FAKE/scripts/avd-run" <<'EOF'
#!/usr/bin/env bash
printf 'avd-run %s\n' "$*" >>"$TD_LOG"
printf 'avd-run build=%s\n' "${TRIP_DEVICE_BUILD-}" >>"$TD_LOG"
code=${TD_MAIN_EXIT:-0}
if ((code == 0)); then
    echo 'device: offline-render pass'
    echo 'device: first-run pass'
elif ((code != 75)); then
    echo 'device: offline-render pass'
    echo 'device: first-run fail'
fi
exit "$code"
EOF
    cat >"$FAKE/scripts/avd-throwaway" <<'EOF'
#!/usr/bin/env bash
printf 'avd-throwaway %s\n' "$*" >>"$TD_LOG"
exit 0
EOF
    cat >"$TMP/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
printf 'pnpm %s\n' "$*" >>"$TD_LOG"
exit 0
EOF
    cat >"$TMP/bin/node" <<'EOF'
#!/usr/bin/env bash
case ${1:-} in
    */packages/cli/bin/trip.js)
        printf '{"privateKey":"synthetic-private","publicKey":"synthetic-public"}\n'
        exit 0
        ;;
    */tests/device-suite/sender.mjs)
        [[ ${2:-} == build-config ]] && printf '{}\n' >"$3"
        exit 0
        ;;
esac
exec "$REAL_NODE" "$@"
EOF
    chmod +x "$FAKE/scripts/"* "$TMP/bin/"*
    export PATH="$TMP/bin:$PATH"
}

test_device() { bash "$FAKE/scripts/test-device" "$@"; }
line_of() { grep -n "$1" "$TD_LOG" | head -n 1 | cut -d: -f1; }

@test "test-device: every item passes -> exit 0, the device: lines shown, one avd-run trip-main call" {
    run test_device
    [ "$status" -eq 0 ]
    [[ $output == *'device: offline-render pass'* ]]
    [[ $output == *'device: first-run pass'* ]]
    run grep -c '^avd-run trip-main ' "$TD_LOG"
    [ "$output" = 1 ]
}

@test "test-device: runs avd-run trip-main -- node tests/device-suite/run.mjs with no --items (first-run is a default item)" {
    run test_device
    [ "$status" -eq 0 ]
    grep -qE '^avd-run trip-main (.* )?-- node (\S*/)?tests/device-suite/run\.mjs$' "$TD_LOG"
}

@test "test-device: no throwaway leg (no avd-throwaway call)" {
    run test_device
    [ "$status" -eq 0 ]
    run grep -c '^avd-throwaway ' "$TD_LOG"
    [ "$output" = 0 ]
}

@test "test-device: the leg gets the built test bundle (TRIP_DEVICE_BUILD)" {
    run test_device
    [ "$status" -eq 0 ]
    main=$(sed -n 's/^avd-run build=//p' "$TD_LOG")
    [ -n "$main" ]
}

@test "test-device: a failed item -> the leg's code, its device: first-run fail line and a fail line shown" {
    TD_MAIN_EXIT=3 run test_device
    [ "$status" -eq 3 ]
    [[ $output == *'device: first-run fail'* ]]
    [[ $output == *'device: fail (exit 3)'* ]]
    [[ $output != *'skipped'* ]]
}

@test "test-device: exit 75 prints device: skipped (device-busy) and never exits 0" {
    TD_MAIN_EXIT=75 run test_device
    [ "$status" -eq 75 ]
    [[ $output == *'device: skipped (device-busy)'* ]]
    [[ $output != *'device: fail'* ]]
}

@test "test-device: an argument (the old --no-throwaway) is a usage error, exit 2, nothing run" {
    run test_device --no-throwaway
    [ "$status" -eq 2 ]
    [[ $output == *'usage: test-device'* ]]
    run grep -c '^avd-run ' "$TD_LOG"
    [ "$output" = 0 ]
}

@test "test-device: --items sealed-doze is passed on to run.mjs (one chunk's device part)" {
    run test_device --items sealed-doze
    [ "$status" -eq 0 ]
    grep -qE '^avd-run trip-main (.* )?-- node (\S*/)?tests/device-suite/run\.mjs --items sealed-doze$' "$TD_LOG"
}

@test "test-device: --items with nothing after it is a usage error, exit 2, nothing run" {
    run test_device --items
    [ "$status" -eq 2 ]
    [[ $output == *'usage: test-device'* ]]
    run grep -c '^avd-run ' "$TD_LOG"
    [ "$output" = 0 ]
}
