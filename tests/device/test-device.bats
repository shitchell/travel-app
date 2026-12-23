#!/usr/bin/env bats
# scripts/test-device's two legs (plan v0.2 C25b; spec S7): the trip-main run, then the throwaway
# leg `scripts/avd-throwaway -- node tests/device-suite/run.mjs --items first-run`, without an
# emulator. The script runs from a copy in a temp root whose scripts/avd-run and
# scripts/avd-throwaway are stubs (the script finds both relative to its own root), so no real
# device owner can start, even before the leg exists. `pnpm` is a stub on PATH and `node` a
# wrapper that answers the keygen and push-config steps and passes everything else to the real
# node. Each stub leg logs `<name> <argv>` and its TRIP_DEVICE_BUILD to $TD_LOG, prints its
# `device:` line and exits with $TD_MAIN_EXIT / $TD_THROWAWAY_EXIT (default 0).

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

    # The legs. avd-run is trip-main's; avd-throwaway the fresh AVD's.
    cat >"$FAKE/scripts/avd-run" <<'EOF'
#!/usr/bin/env bash
printf 'avd-run %s\n' "$*" >>"$TD_LOG"
printf 'avd-run build=%s\n' "${TRIP_DEVICE_BUILD-}" >>"$TD_LOG"
code=${TD_MAIN_EXIT:-0}
if ((code == 0)); then echo 'device: offline-render pass'; elif ((code != 75)); then echo 'device: offline-render fail'; fi
exit "$code"
EOF
    cat >"$FAKE/scripts/avd-throwaway" <<'EOF'
#!/usr/bin/env bash
printf 'avd-throwaway %s\n' "$*" >>"$TD_LOG"
printf 'avd-throwaway build=%s\n' "${TRIP_DEVICE_BUILD-}" >>"$TD_LOG"
code=${TD_THROWAWAY_EXIT:-0}
if ((code == 0)); then echo 'device: first-run pass'; elif ((code != 75)); then echo 'device: first-run fail'; fi
exit "$code"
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

@test "test-device: both legs pass -> exit 0, both legs' device: lines shown, the throwaway leg after trip-main" {
    run test_device
    [ "$status" -eq 0 ]
    [[ $output == *'device: offline-render pass'* ]]
    [[ $output == *'device: first-run pass'* ]]
    main=$(line_of '^avd-run trip-main ')
    leg=$(line_of '^avd-throwaway ')
    [ -n "$main" ]
    [ -n "$leg" ]
    ((main < leg))
}

@test "test-device: the throwaway leg runs avd-throwaway -- node tests/device-suite/run.mjs --items first-run" {
    run test_device
    [ "$status" -eq 0 ]
    grep -qE '^avd-throwaway (.* )?-- node (\S*/)?tests/device-suite/run\.mjs --items first-run$' "$TD_LOG"
}

@test "test-device: both legs get the same built test bundle (TRIP_DEVICE_BUILD)" {
    run test_device
    [ "$status" -eq 0 ]
    main=$(sed -n 's/^avd-run build=//p' "$TD_LOG")
    leg=$(sed -n 's/^avd-throwaway build=//p' "$TD_LOG")
    [ -n "$main" ]
    [ "$main" = "$leg" ]
}

@test "test-device: the throwaway leg failing -> non-zero, and its device: first-run fail line shown" {
    TD_THROWAWAY_EXIT=1 run test_device
    [ "$status" -ne 0 ]
    [[ $output == *'device: first-run fail'* ]]
    [[ $output == *'device: offline-render pass'* ]]
}

@test "test-device: trip-main failing -> non-zero, and the throwaway leg still runs and shows its line" {
    TD_MAIN_EXIT=1 run test_device
    [ "$status" -eq 1 ]
    grep -q '^avd-throwaway ' "$TD_LOG"
    [[ $output == *'device: first-run pass'* ]]
}

@test "test-device: both legs failing -> the first non-zero code (trip-main's) wins" {
    TD_MAIN_EXIT=3 TD_THROWAWAY_EXIT=1 run test_device
    [ "$status" -eq 3 ]
    [[ $output == *'device: first-run fail'* ]]
}

@test "test-device: the throwaway leg's exit 75 prints device: skipped (device-busy) and never exits 0" {
    TD_THROWAWAY_EXIT=75 run test_device
    [ "$status" -eq 75 ]
    [[ $output == *'device: skipped (device-busy)'* ]]
}

@test "test-device: trip-main's exit 75 prints device: skipped (device-busy) and never exits 0" {
    TD_MAIN_EXIT=75 run test_device
    [ "$status" -eq 75 ]
    [[ $output == *'device: skipped (device-busy)'* ]]
}

@test "test-device --no-throwaway: the leg is skipped (no avd-throwaway call), trip-main still runs" {
    run test_device --no-throwaway
    [ "$status" -eq 0 ]
    grep -q '^avd-run trip-main ' "$TD_LOG"
    run grep -c '^avd-throwaway ' "$TD_LOG"
    [ "$output" = 0 ]
}
