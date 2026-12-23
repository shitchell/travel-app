#!/usr/bin/env bats
# The device suite's test build reads the emulator's real geolocation (spec S7; L0's call on the
# chunk-46 blocker): test builds otherwise read the bridge's fake geolocation (packages/app
# main.ts), which `adb emu geo fix` never reaches. Two halves, without a build or an emulator:
# vite.config.ts defines __TRIP_REAL_GEO__ from env TRIP_REAL_GEO=1 (through src/defines.ts, loaded
# straight from source: loading vite.config.ts itself would need the workspace packages' built
# dist/, which CI builds after test:bats, issue #46), and scripts/test-device builds the test build
# with TRIP_REAL_GEO=1.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
}

# define_of <TRIP_REAL_GEO value> <mode>: prints the app's vite `define` as JSON.
define_of() {
    (cd "$ROOT/packages/app" && TRIP_REAL_GEO=$1 timeout 60 node --no-warnings --experimental-strip-types --input-type=module -e "
const { appDefines } = await import('./src/defines.ts');
console.log(JSON.stringify(appDefines(process.argv[1], process.env)));
" "$2")
}

@test "vite config: its define is appDefines(mode, process.env)" {
    grep -qF "define: appDefines(mode, process.env)," "$ROOT/packages/app/vite.config.ts"
}

@test "vite config: TRIP_REAL_GEO=1 defines __TRIP_REAL_GEO__ true in the test build" {
    run define_of 1 test
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == *'"__TRIP_REAL_GEO__":"true"'* ]]
    [[ ${lines[-1]} == *'"__TRIP_TEST__":"true"'* ]]
}

@test "vite config: without TRIP_REAL_GEO=1, __TRIP_REAL_GEO__ is false (the e2e test build keeps the fake)" {
    run define_of '' test
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == *'"__TRIP_REAL_GEO__":"false"'* ]]
    run define_of 0 test
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == *'"__TRIP_REAL_GEO__":"false"'* ]]
}

@test "main.ts installs the fake geolocation only when __TRIP_TEST__ && !__TRIP_REAL_GEO__" {
    grep -qE '__TRIP_TEST__ && !__TRIP_REAL_GEO__ \? fakeGeolocation\(\)' "$ROOT/packages/app/src/main.ts"
}

@test "test-device: the test build:test runs with TRIP_REAL_GEO=1" {
    FAKE="$TMP/root"
    mkdir -p "$FAKE/scripts" "$TMP/bin"
    cp "$ROOT/scripts/test-device" "$FAKE/scripts/test-device"
    printf '#!/usr/bin/env bash\nexit 0\n' >"$FAKE/scripts/avd-run"
    printf '#!/usr/bin/env bash\nexit 0\n' >"$FAKE/scripts/avd-throwaway"
    cat >"$TMP/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
printf 'pnpm %s geo=%s\n' "$*" "${TRIP_REAL_GEO-unset}" >>"$TD_LOG"
STUB
    REAL_NODE=$(command -v node)
    cat >"$TMP/bin/node" <<STUB
#!/usr/bin/env bash
case \${1:-} in
    */packages/cli/bin/trip.js) printf '{"privateKey":"p","publicKey":"q"}\n'; exit 0 ;;
    */tests/device-suite/sender.mjs) [[ \${2:-} == build-config ]] && printf '{}\n' >"\$3"; exit 0 ;;
esac
exec "$REAL_NODE" "\$@"
STUB
    chmod +x "$FAKE/scripts/"* "$TMP/bin/"*
    export TD_LOG="$TMP/log"
    : >"$TD_LOG"
    PATH="$TMP/bin:$PATH" run bash "$FAKE/scripts/test-device"
    [ "$status" -eq 0 ]
    grep -q 'build:test geo=1$' "$TD_LOG"
    # The packages' own build doesn't get it.
    grep -q '^pnpm run -s build geo=unset$' "$TD_LOG"
}
