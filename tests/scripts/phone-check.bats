#!/usr/bin/env bats
# .ai/spikes/phone-check/kit, the stage 2 phone-check kit (BUILD 8 stage 2; 5.4 E1-E5), on the
# laptop side only: a stub adb on PATH (tests/stubs/phone-check/adb, one device emulator-5554),
# no relay (PHONE_CHECK_NO_RELAY=1) except the password-leak checks, which point the relay at a
# closed local port and skip the npm install. Every kit a test starts is stopped by its pid
# file's pid. One kit, started in setup_file, serves the read-only checks; the `stop` test
# ends it, so the tests run in order.

bats_require_minimum_version 1.5.0

setup_file() {
    export BATS_NO_PARALLELIZE_WITHIN_FILE=true
    load_env "$BATS_FILE_TMPDIR"
    export SHARED="$BATS_FILE_TMPDIR/shared"
    export SHARED_PORT
    SHARED_PORT=$(free_port)
    mkdir -p "$SHARED/adb"
    # The shared kit; test 4's first check asserts it started.
    PHONE_CHECK_DIR="$SHARED/work" PHONE_CHECK_PORT=$SHARED_PORT PHONE_CHECK_NO_RELAY=1 \
        PC_ADB_DIR="$SHARED/adb" PHONE_CHECK_RESULTS="$SHARED/results.md" \
        run_kit_to "$SHARED/start" start --background
}

teardown_file() {
    stop_by_pid_file "$SHARED/work"
}

setup() {
    load_env "$BATS_TEST_TMPDIR"
    T="$BATS_TEST_TMPDIR"
    export PHONE_CHECK_DIR="$T/work"
    export PC_ADB_DIR="$T/adb"
    export PHONE_CHECK_PORT
    PHONE_CHECK_PORT=$(free_port)
    export PHONE_CHECK_RESULTS="$T/results.md"
    export PHONE_CHECK_NO_RELAY=1
}

teardown() {
    stop_by_pid_file "$PHONE_CHECK_DIR"
}

# load_env <dir>: the isolated environment every kit run gets (no owner values can leak in).
load_env() {
    local d=$1
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    export ROOT KIT="$ROOT/.ai/spikes/phone-check/kit"
    export PATH="$ROOT/tests/stubs/phone-check:$PATH"
    export HOME="$d/home" XDG_STATE_HOME="$d/state" ANDROID_HOME="$d/no-sdk"
    mkdir -p "$HOME" "$d/adb"
    export PC_ADB_DIR="$d/adb"
    export PHONE_SERIAL=emulator-5554
    export PHONE_CHECK_CONFIG="$d/no-config.env"
    export FAKE_PASS='fake-Pa55-word-7Qx'
    export TRIP_ENV_FILE="$d/trip.env"
    printf 'OTHER=1\nTRIP_MQTT_PASSWORD=%s\n' "$FAKE_PASS" >"$TRIP_ENV_FILE"
    export PHONE_CHECK_TICK_S=1 PHONE_CHECK_DOZE_POLL_S=1 PHONE_CHECK_DOZE_MAX_MIN=1
    unset ADB RELAY_URL TRIP_MQTT_PASSWORD TRIP_MQTT_USER PHONE_CHECK_FEED_URL \
        PHONE_CHECK_SANDBOX_REPO PHONE_CHECK_TOKEN PHONE_CHECK_NO_NPM ANDROID_SERIAL
}

free_port() {
    node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"
}

# run_kit_to <prefix> <args...>: runs the kit (stdin closed, bounded), output to <prefix>.out,
# exit code to <prefix>.rc. Never fails, so setup_file can't take the whole file down.
run_kit_to() {
    local p=$1 rc=0
    shift
    timeout 30 "$KIT" "$@" </dev/null >"$p.out" 2>&1 || rc=$?
    echo "$rc" >"$p.rc"
}

# stop_by_pid_file <work dir>: TERM, then KILL, the pid in <work>/server.pid (never by pattern).
stop_by_pid_file() {
    local f="$1/server.pid" p
    [[ -s $f ]] || return 0
    p=$(cat "$f")
    [[ $p =~ ^[0-9]+$ ]] || return 0
    kill -TERM "$p" 2>/dev/null || return 0
    for _ in $(seq 30); do
        kill -0 "$p" 2>/dev/null || return 0
        sleep 0.1
    done
    kill -KILL "$p" 2>/dev/null || true
}

http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$@"; }
url() { echo "http://127.0.0.1:${PORT:-$PHONE_CHECK_PORT}$1"; }
calls() { cat "$PC_ADB_DIR/calls.log" 2>/dev/null; }
token_of() { grep -oE 'check-[0-9a-f]{6}' "$1/session.json" | head -n 1; }

# start_kit [args]: `kit start --background` in this test's work dir; asserts it started.
start_kit() {
    run timeout 30 "$KIT" start --background "$@" </dev/null
    echo "$output"
    [ "$status" -eq 0 ]
    [ -s "$PHONE_CHECK_DIR/server.pid" ]
}

# use_shared: points the helpers at the setup_file kit.
use_shared() {
    PORT=$SHARED_PORT
    W="$SHARED/work"
    PC_ADB_DIR="$SHARED/adb"
}

# section <file> <heading word>: the lines of the markdown section whose heading contains it.
section() {
    awk -v w="$2" '/^#/ { on = index($0, w) > 0; next } on' "$1"
}

# --- 1. usage ---------------------------------------------------------------------------------

@test "1: kit with no subcommand prints usage and exits 2" {
    run "$KIT" </dev/null
    [ "$status" -eq 2 ]
    [[ ${output,,} == *usage* ]]
}

@test "1: kit with an unknown subcommand prints usage and exits 2" {
    run "$KIT" no-such-thing </dev/null
    [ "$status" -eq 2 ]
    [[ ${output,,} == *usage* ]]
}

# --- 2. missing relay settings ----------------------------------------------------------------

@test "2: start with the relay on and no RELAY_URL exits 2 naming RELAY_URL, printing no password" {
    unset PHONE_CHECK_NO_RELAY
    export PHONE_CHECK_NO_NPM=1
    run "$KIT" start --background </dev/null
    [ "$status" -eq 2 ]
    [[ $output == *RELAY_URL* ]]
    [[ $output != *"$FAKE_PASS"* ]]
    [ ! -e "$PHONE_CHECK_DIR/server.pid" ]
}

@test "2: start with the relay on and no password exits 2 naming TRIP_MQTT_PASSWORD, printing no URL" {
    unset PHONE_CHECK_NO_RELAY
    export PHONE_CHECK_NO_NPM=1 RELAY_URL='wss://127.0.0.1:9/secret-path-x'
    printf 'OTHER=1\n' >"$TRIP_ENV_FILE"
    run "$KIT" start --background </dev/null
    [ "$status" -eq 2 ]
    [[ $output == *TRIP_MQTT_PASSWORD* ]]
    [[ $output != *secret-path-x* ]]
    [ ! -e "$PHONE_CHECK_DIR/server.pid" ]
}

# --- 3. the password: read from TRIP_ENV_FILE, never leaked -----------------------------------

@test "3: the password from TRIP_ENV_FILE (export prefix, double quotes) is used and leaks nowhere" {
    unset PHONE_CHECK_NO_RELAY
    export PHONE_CHECK_NO_NPM=1 RELAY_URL='wss://127.0.0.1:9/x'
    printf '# a comment\n\nOTHER=1\nexport TRIP_MQTT_PASSWORD="%s"\n' "$FAKE_PASS" >"$TRIP_ENV_FILE"
    start_kit
    [[ $output != *"$FAKE_PASS"* ]]
    [ "$(http_code "$(url /health)")" = 200 ]
    # Read with the export prefix and quotes stripped: the page's session carries exactly it.
    [ "$(curl -s --max-time 3 "$(url /session)" | jq -r .pass)" = "$FAKE_PASS" ]
    pid=$(cat "$PHONE_CHECK_DIR/server.pid")
    # Not on the server's command line (it travels in the environment only).
    run ! grep -aqF -- "$FAKE_PASS" "/proc/$pid/cmdline"
    # Let the server log its relay failure, then: in no file under the work dir.
    sleep 1
    run ! grep -rqF -- "$FAKE_PASS" "$PHONE_CHECK_DIR"
    # The unreachable relay doesn't stop it serving.
    [ "$(http_code "$(url /health)")" = 200 ]
}

@test "3: the password from TRIP_ENV_FILE in single quotes, no export prefix, is read unquoted" {
    unset PHONE_CHECK_NO_RELAY
    export PHONE_CHECK_NO_NPM=1 RELAY_URL='wss://127.0.0.1:9/x'
    printf "TRIP_MQTT_PASSWORD='%s'\n" "$FAKE_PASS" >"$TRIP_ENV_FILE"
    start_kit
    [ "$(curl -s --max-time 3 "$(url /session)" | jq -r .pass)" = "$FAKE_PASS" ]
    run ! grep -rqF -- "$FAKE_PASS" "$PHONE_CHECK_DIR"
}

# --- 4. the started kit (shared) --------------------------------------------------------------

@test "4: start --background exits 0 and leaves a live server pid" {
    cat "$SHARED/start.out"
    [ "$(cat "$SHARED/start.rc")" -eq 0 ]
    kill -0 "$(cat "$SHARED/work/server.pid")"
    [[ $(cat "$SHARED/start.out") == *"The test page is open on your phone."* ]]
}

@test "4: GET /health answers 200 ok" {
    use_shared
    [ "$(curl -s --max-time 3 -w ' %{http_code}' "$(url /health)")" = "ok 200" ]
}

@test "4: GET / serves the test page" {
    use_shared
    run curl -s --max-time 3 -D - "$(url /)"
    [[ $output == *"HTTP/1.1 200"* ]]
    [[ $output == *"Trip phone check"* ]]
}

@test "4: /phone-check.ics is text/calendar with the three UIDs and CRLF line ends" {
    use_shared
    curl -s --max-time 3 -D "$BATS_TEST_TMPDIR/h" -o "$BATS_TEST_TMPDIR/ics" "$(url /phone-check.ics)"
    grep -qi '^content-type: text/calendar' "$BATS_TEST_TMPDIR/h"
    for uid in pc-alarm pc-allday pc-daily; do
        grep -q "^UID:$uid"$'\r'"\$" "$BATS_TEST_TMPDIR/ics"
    done
    grep -q '^BEGIN:VCALENDAR' "$BATS_TEST_TMPDIR/ics"
    # Every line ends CRLF: no LF without a CR before it.
    [ "$(grep -cv $'\r$' "$BATS_TEST_TMPDIR/ics")" -eq 0 ]
}

@test "4: /qr.png is a PNG" {
    use_shared
    [ "$(curl -s --max-time 3 "$(url /qr.png)" | head -c 8 | od -An -tx1 | tr -d ' \n')" = 89504e470d0a1a0a ]
}

@test "4: the stub adb saw reverse tcp:<port> tcp:<port> on the phone" {
    use_shared
    calls | grep -qE -- "^adb (-s emulator-5554 )?reverse tcp:$PORT tcp:$PORT\$"
}

@test "4: the stub adb saw Chrome opening http://localhost:<port>/ on the phone" {
    use_shared
    calls | grep -qF -- "-s emulator-5554 shell am start -a android.intent.action.VIEW -d http://localhost:$PORT/ com.android.chrome"
}

@test "4: session.json is mode 600 with a phone room and a scan token" {
    use_shared
    [ "$(stat -c %a "$W/session.json")" = 600 ]
    grep -qE 'trip/spike/phone-[0-9a-f]{8}' "$W/session.json"
    [ -n "$(token_of "$W")" ]
}

@test "4: GET /session without the relay has null url and pass" {
    use_shared
    run curl -s --max-time 3 "$(url /session)"
    [ "$(jq -r '.url, .pass' <<<"$output")" = $'null\nnull' ]
    [[ $(jq -r .room <<<"$output") == trip/spike/phone-* ]]
}

# --- 5. a second start ------------------------------------------------------------------------

@test "5: a second start while the kit runs exits 2 and leaves the running server alone" {
    use_shared
    before=$(cat "$W/server.pid")
    PHONE_CHECK_DIR="$W" PHONE_CHECK_PORT=$PORT run "$KIT" start --background </dev/null
    [ "$status" -eq 2 ]
    [ "$(cat "$W/server.pid")" = "$before" ]
    kill -0 "$before"
}

# --- 6. events and scans ----------------------------------------------------------------------

@test "6: POST /event with the same id twice stores it once and reports it" {
    use_shared
    body='[{"id":"pc-dup-1","t":1,"kind":"storage","standalone":false},{"id":"pc-dup-1","t":1,"kind":"storage","standalone":false}]'
    run curl -s --max-time 3 -H 'Content-Type: application/json' -d "$body" "$(url /event)"
    [ "$(jq -r .ok <<<"$output")" = true ]
    [ "$(jq -r '.have | index("pc-dup-1") != null' <<<"$output")" = true ]
    # Sent again on a later retry: still once.
    curl -s --max-time 3 -H 'Content-Type: application/json' \
        -d '{"id":"pc-dup-1","t":1,"kind":"storage","standalone":false}' "$(url /event)" >/dev/null
    [ "$(jq -s '[.[] | select(.id == "pc-dup-1")] | length' "$W/events.jsonl")" -eq 1 ]
}

@test "6: POST /scan with the session's token matches" {
    use_shared
    token=$(token_of "$W")
    run curl -s --max-time 3 -H 'Content-Type: application/json' -d "{\"value\":\"$token\"}" "$(url /scan)"
    [ "$(jq -c '{match}' <<<"$output")" = '{"match":true}' ]
}

@test "6: POST /scan with another value doesn't match" {
    use_shared
    run curl -s --max-time 3 -H 'Content-Type: application/json' -d '{"value":"check-000000x"}' "$(url /scan)"
    [ "$(jq -c '{match}' <<<"$output")" = '{"match":false}' ]
}

# --- 7. stop (ends the shared kit) ------------------------------------------------------------

@test "7: stop ends the server, removes the pid file, drops the reverse rule, writes the results" {
    use_shared
    pid=$(cat "$W/server.pid")
    PHONE_CHECK_DIR="$W" PHONE_CHECK_PORT=$PORT PHONE_CHECK_RESULTS="$SHARED/results.md" \
        run timeout 30 "$KIT" stop </dev/null
    echo "$output"
    [ "$status" -eq 0 ]
    stop_output=$output
    run ! kill -0 "$pid"
    [ ! -e "$W/server.pid" ]
    calls | grep -qE -- "^adb (-s emulator-5554 )?reverse --remove tcp:$PORT\$"
    [[ $stop_output == *"Results written to $SHARED/results.md."* ]]
    [[ $stop_output == *"Everything is stopped."* ]]
    for h in E3 E5 E1 E2 E4; do
        grep -qE "^#+ .*$h" "$SHARED/results.md"
    done
    grep -qiE '^#+ .*token test' "$SHARED/results.md"
    grep -qiE '^#+ .*notes' "$SHARED/results.md"
    grep -qiE '^#+ .*cleanup' "$SHARED/results.md"
}

@test "7: stop again, with nothing running, exits 0" {
    use_shared
    PHONE_CHECK_DIR="$W" PHONE_CHECK_PORT=$PORT PHONE_CHECK_RESULTS="$SHARED/results.md" \
        run timeout 30 "$KIT" stop </dev/null
    [ "$status" -eq 0 ]
    [ ! -e "$W/server.pid" ]
}

# --- 8. collect -------------------------------------------------------------------------------

@test "8: collect renders storage, relay reopen and calendar answers in plain words" {
    mkdir -p "$PHONE_CHECK_DIR"
    # A made-up AES key, built here so it reads as no secret: 64 hex digits.
    key=$(printf '0123456789abcdef%.0s' 1 2 3 4)
    printf '{"room":"trip/spike/phone-0a1b2c3d","key":"%s","token":"check-a1b2c3","port":%s,"serial":"emulator-5554","startedAt":"2026-12-05T10:00:00.000Z","webapks":[]}\n' \
        "$key" "$PHONE_CHECK_PORT" >"$PHONE_CHECK_DIR/session.json"
    cat >"$PHONE_CHECK_DIR/events.jsonl" <<'EOF'
{"t":"2026-12-05T10:01:00.000Z","src":"phone","kind":"storage","id":"s1","standalone":false,"before":false,"res":false,"after":false,"quota":1000000}
{"t":"2026-12-05T10:05:00.000Z","src":"phone","kind":"storage","id":"s2","standalone":true,"before":false,"res":true,"after":true,"quota":1000000}
{"t":"2026-12-05T10:20:00.000Z","src":"phone","kind":"relay-reopen","id":"r1","net":"cellular","expected":6,"received":6,"missing":[],"doubled":0,"msToFirst":420}
{"t":"2026-12-05T10:30:00.000Z","src":"phone","kind":"answer","id":"a1","q":"alarm","a":"5 minutes before"}
EOF
    printf 'My notes: the banner said hello-notes-77.\n' >"$PHONE_CHECK_DIR/notes.md"
    run timeout 30 "$KIT" collect </dev/null
    echo "$output"
    [ "$status" -eq 0 ]
    r=$PHONE_CHECK_RESULTS
    cat "$r"
    # E3: the tab didn't keep storage, the installed app did.
    e3=$(section "$r" E3)
    [[ ${e3,,} == *tab* && ${e3,,} == *installed* ]]
    [[ ${e3,,} == *no* && ${e3,,} == *yes* ]]
    # E1: the reopen over mobile data, 6 sent and 6 received, none missing.
    e1=$(section "$r" E1)
    [[ ${e1,,} == *"mobile data"* || ${e1,,} == *cellular* ]]
    [[ $e1 == *6* ]]
    # E2: the answer, in the owner's words.
    [[ $(section "$r" E2) == *"5 minutes before"* ]]
    # Missing data says so; the notes are copied verbatim; no key.
    [[ $(section "$r" E5) == *"not done"* ]]
    grep -qF 'My notes: the banner said hello-notes-77.' "$r"
    run ! grep -qF "$key" "$r"
}

# --- 9. token-test ----------------------------------------------------------------------------

@test "9: token-test without PHONE_CHECK_SANDBOX_REPO exits 2 naming it" {
    export PHONE_CHECK_TOKEN=fake-token-value-9
    run timeout 30 "$KIT" token-test </dev/null
    [ "$status" -eq 2 ]
    [[ $output == *PHONE_CHECK_SANDBOX_REPO* ]]
    [[ $output != *fake-token-value-9* ]]
}

# --- 10. lib/push.mjs -------------------------------------------------------------------------

@test "10: lib/push.mjs ciphertext decrypts per RFC 8291 to the same plaintext" {
    run node "$ROOT/tests/scripts/phone-check-push.mjs" "$ROOT/.ai/spikes/phone-check/lib/push.mjs" roundtrip
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(jq -c . <<<"$output")" = '{"same":true,"rs":4096,"idLength":65}' ]
}

@test "10: lib/push.mjs pads short plaintexts to one fixed ciphertext length" {
    run node "$ROOT/tests/scripts/phone-check-push.mjs" "$ROOT/.ai/spikes/phone-check/lib/push.mjs" padding
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(jq '.lens | unique | length' <<<"$output")" -eq 1 ]
}

@test "10: lib/push.mjs VAPID header carries an ES256 JWT for the endpoint's origin" {
    run node "$ROOT/tests/scripts/phone-check-push.mjs" "$ROOT/.ai/spikes/phone-check/lib/push.mjs" vapid
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(jq -c . <<<"$output")" = '{"ok":true,"aud":"https://push.example.org","kMatches":true}' ]
}

# --- 11. the config file ----------------------------------------------------------------------

write_config() {
    export PHONE_CHECK_CONFIG="$T/phone-check.env"
    cat >"$PHONE_CHECK_CONFIG" <<EOF
# phone check settings

export PHONE_CHECK_PORT="$1"
PHONE_CHECK_FEED_URL='https://feeds.example.org/from-config.ics'
STRAY=\$(touch "$T/sourced")
EOF
}

@test "11: values come from PHONE_CHECK_CONFIG when the environment lacks them" {
    config_port=$(free_port)
    write_config "$config_port"
    unset PHONE_CHECK_PORT
    start_kit
    [[ $output == *"The calendar feed address for step 4: https://feeds.example.org/from-config.ics"* ]]
    PORT=$config_port
    [ "$(http_code "$(url /health)")" = 200 ]
    # Parsed, never sourced.
    [ ! -e "$T/sourced" ]
}

@test "11: the environment wins over PHONE_CHECK_CONFIG" {
    config_port=$(free_port)
    write_config "$config_port"
    export PHONE_CHECK_FEED_URL='https://feeds.example.org/from-env.ics'
    start_kit
    [[ $output == *"from-env.ics"* ]]
    [[ $output != *"from-config.ics"* ]]
    [ "$(http_code "$(url /health)")" = 200 ]
    [ "$(http_code "http://127.0.0.1:$config_port/health")" = 000 ]
}
