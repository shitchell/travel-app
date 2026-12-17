#!/usr/bin/env bats
# The device part's push sender helpers (plan v0.2 C22c; spec C22c-09, 11, 13, 17), in
# tests/device-suite/sender.mjs, without an emulator: the test build's push config, the VAPID
# pair from the environment, the delivery-log and store readers, and the sender's lifecycle
# against a stand-in `trip` (tests/stubs/device-sender/trip.mjs): temp dirs private, the private
# key only in the sender's environment, and everything killed and removed on stop.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
    export SENDER_STUB_DIR="$TMP/stub"
    mkdir -p "$SENDER_STUB_DIR"
    : >"$SENDER_STUB_DIR/calls"
    SENDER="$ROOT/tests/device-suite/sender.mjs"
    STUB_TRIP="$ROOT/tests/stubs/device-sender/trip.mjs"
    export TRIP_VAPID_PRIVATE_KEY=synthetic-private-key
    export TRIP_VAPID_PUBLIC_KEY=synthetic-public-key
}

teardown() {
    if [[ -s $SENDER_STUB_DIR/serve.pid ]]; then
        kill "$(cat "$SENDER_STUB_DIR/serve.pid")" 2>/dev/null || true
    fi
}

# js: runs stdin as an async ES module body with `s` (the sender module), `STUB` (the stub trip),
# `out(value)` (one JSON line) and `freePort()` in scope, bounded to 30 s.
js() {
    local body
    body=$(cat)
    printf '%s\n' \
        "import * as s from '$SENDER';" \
        "import { createServer } from 'node:net';" \
        "const STUB = '$STUB_TRIP';" \
        "const out = (v) => console.log(JSON.stringify(v));" \
        "const freePort = () => new Promise((r) => { const x = createServer().listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });" \
        "$body" >"$TMP/run.mjs"
    timeout 30 node "$TMP/run.mjs"
}

alive() { kill -0 "$1" 2>/dev/null; }

@test "pushBuildConfig: the fixture repo as source and the local sender on 8732 as push" {
    run js <<<'out(s.pushBuildConfig("BKey_-1"));'
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"v":1,"source":{"kind":"github","repo":"demo-owner/demo-data","branch":"bundle"},"push":{"senderUrl":"http://localhost:8732","vapidPublicKey":"BKey_-1"}}' ]
}

@test "pushBuildConfig refuses a key that is not base64url" {
    run js <<<'try { s.pushBuildConfig("not a key!"); out("accepted"); } catch (e) { out(e.message); }'
    [ "${lines[-1]}" = '"the VAPID public key is not base64url"' ]
}

@test "build-config writes the config from TRIP_VAPID_PUBLIC_KEY, and fails without it" {
    run node "$SENDER" build-config "$TMP/config.json"
    [ "$status" -eq 0 ]
    run node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(c.push.vapidPublicKey, c.push.senderUrl)' "$TMP/config.json"
    [ "$output" = "$TRIP_VAPID_PUBLIC_KEY http://localhost:8732" ]
    TRIP_VAPID_PUBLIC_KEY='' run node "$SENDER" build-config "$TMP/other.json"
    [ "$status" -eq 1 ]
    [ ! -e "$TMP/other.json" ]
}

@test "vapidFromEnv names the variable, never the value" {
    TRIP_VAPID_PRIVATE_KEY='secret value!' run js <<<'try { s.vapidFromEnv(); out("accepted"); } catch (e) { out(e.message); }'
    [[ ${lines[-1]} == *TRIP_VAPID_PRIVATE_KEY* ]]
    [[ $output != *"secret value"* ]]
    unset TRIP_VAPID_PUBLIC_KEY
    run js <<<'try { s.vapidFromEnv(); out("accepted"); } catch (e) { out(e.message); }'
    [[ ${lines[-1]} == *TRIP_VAPID_PUBLIC_KEY* ]]
}

@test "dataUpdatedLines keeps only data-updated lines; endpointHosts keeps hosts only" {
    run js <<'EOF'
const log = [
  '{"at":"2026-01-01T00:00:00Z","kind":"sealed","sub":"a","occurrenceId":"o","status":201}',
  'not json',
  '',
  '{"at":"2026-01-01T00:00:01Z","kind":"data-updated","sub":"b","status":201}',
].join('\n');
out(s.dataUpdatedLines(log));
out(s.endpointHosts(JSON.stringify({ subs: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/secret-part' }] })));
out(s.endpointHosts(''));
EOF
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = '[{"at":"2026-01-01T00:00:01Z","kind":"data-updated","sub":"b","status":201}]' ]
    [ "${lines[1]}" = '["fcm.googleapis.com"]' ]
    [ "${lines[2]}" = '[]' ]
}

@test "startLocalSender: private dirs, a 0600 synthetic PAT, the key only in serve's env; stop kills and removes" {
    run js <<'EOF'
import { statSync, existsSync, readFileSync } from 'node:fs';
const port = await freePort();
const x = await s.startLocalSender({ vapid: s.vapidFromEnv(), origin: 'http://localhost:8731', port, trip: STUB });
const mode = (p) => (statSync(p).mode & 0o777).toString(8);
out({ url: x.url, localhost: x.localhost, config: mode(x.configDir), state: mode(x.stateDir), pat: mode(x.patFile),
  patIsSynthetic: readFileSync(x.patFile, 'utf8').startsWith('github_pat_'),
  config_json: JSON.parse(readFileSync(x.configDir + '/config.json', 'utf8')),
  pairing: existsSync(x.configDir + '/pairing.json') });
const pid = Number(readFileSync(process.env.SENDER_STUB_DIR + '/serve.pid', 'utf8'));
out(await x.stop());
await new Promise((r) => setTimeout(r, 300));
let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
out({ alive, config: existsSync(x.configDir), state: existsSync(x.stateDir) });
EOF
    [ "$status" -eq 0 ]
    [[ ${lines[0]} == *'"localhost":"answered 200"'* ]]
    [[ ${lines[0]} == *'"config":"700","state":"700","pat":"600","patIsSynthetic":true'* ]]
    [[ ${lines[0]} == *'"config_json":{"push":{"senderUrl":"http://localhost:'*'","vapidPublicKey":"'"$TRIP_VAPID_PUBLIC_KEY"'"}},"pairing":true'* ]]
    [ "${lines[1]}" = '{"stopped":true,"dirsRemoved":true}' ]
    [ "${lines[2]}" = '{"alive":false,"config":false,"state":false}' ]
    # Only serve saw the private key; no argv carried it.
    grep -qE '^reminders serve --state-dir .* --host 127\.0\.0\.1 --origin http://localhost:8731 \[vapid\]$' "$SENDER_STUB_DIR/calls"
    grep -qE '^reminders operator-init --json --config-dir .* \[no-vapid\]$' "$SENDER_STUB_DIR/calls"
    grep -qE '^pair --config-dir .* --json \[no-vapid\]$' "$SENDER_STUB_DIR/calls"
    run grep -c "$TRIP_VAPID_PRIVATE_KEY" "$SENDER_STUB_DIR/calls"
    [ "$output" = 0 ]
}

@test "stopSync (the exit path) kills the sender and removes the dirs" {
    run js <<'EOF'
import { existsSync, readFileSync } from 'node:fs';
const x = await s.startLocalSender({ vapid: s.vapidFromEnv(), origin: 'http://localhost:8731', port: await freePort(), trip: STUB });
const pid = Number(readFileSync(process.env.SENDER_STUB_DIR + '/serve.pid', 'utf8'));
x.stopSync();
await new Promise((r) => setTimeout(r, 300));
let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
out({ alive, config: existsSync(x.configDir), state: existsSync(x.stateDir) });
EOF
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"alive":false,"config":false,"state":false}' ]
}

@test "a sender that exits before listening: rejected with its stderr, temp dirs removed" {
    SENDER_STUB_SERVE=fail run js <<'EOF'
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
const before = readdirSync(tmpdir()).filter((n) => n.startsWith('trip-device-')).sort();
try {
  await s.startLocalSender({ vapid: s.vapidFromEnv(), origin: 'http://localhost:8731', port: await freePort(), trip: STUB });
  out('started');
} catch (e) { out(e.message); }
const after = readdirSync(tmpdir()).filter((n) => n.startsWith('trip-device-')).sort();
out(JSON.stringify(before) === JSON.stringify(after));
EOF
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = '"the sender exited 3 before listening: stub: cannot bind"' ]
    [ "${lines[1]}" = 'true' ]
}

@test "SIGTERM while startLocalSender is still starting: the exit kills the sender and removes the temp dirs (C22c-COR-07)" {
    mkdir -p "$TMP/tmpdir"
    TMPDIR="$TMP/tmpdir" SENDER_STUB_SERVE=hang run js <<'EOF2'
import { existsSync, readdirSync } from 'node:fs';
process.on('SIGTERM', () => process.exit(143));
const pidFile = process.env.SENDER_STUB_DIR + '/serve.pid';
s.startLocalSender({ vapid: s.vapidFromEnv(), origin: 'http://localhost:8731', port: await freePort(), trip: STUB }).catch(() => {});
while (!existsSync(pidFile)) await new Promise((r) => setTimeout(r, 50));
out(readdirSync(process.env.TMPDIR).filter((n) => n.startsWith('trip-device-')).length);
process.kill(process.pid, 'SIGTERM');
await new Promise((r) => setTimeout(r, 10_000));
out('not exited');
EOF2
    [ "$status" -eq 143 ]
    # Both dirs existed while it was starting, and none is left.
    [ "${lines[-1]}" = 2 ]
    run find "$TMP/tmpdir" -mindepth 1 -maxdepth 1 -name 'trip-device-*'
    [ -z "$output" ]
    local pid
    pid=$(cat "$SENDER_STUB_DIR/serve.pid")
    sleep 0.3
    ! alive "$pid"
}
