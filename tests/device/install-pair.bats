#!/usr/bin/env bats
# The install-and-pair command (plan v0.2 C22c; spec C22c-01..04, 12, 14..16, L0's ANDROID_SERIAL
# call), without an emulator: the bash front `scripts/install-pair` and the pure parts of its
# device half `tests/device-suite/install-pair.mjs`.
#
# Seams: `adb` and `emulator` stubs first on PATH, and INSTALL_PAIR_AVD_RUN naming a stub
# avd-run; all three append `<name> <argv>` to $TMP/calls, so an empty log means no device call
# was made. Every input lives in a temp config dir (--config-dir) holding synthetic canary
# secrets; HOME and XDG_CONFIG_HOME point into the test's temp dir, never a real config. HTTP
# servers are throwaway Node servers on 127.0.0.1.

bats_require_minimum_version 1.5.0

# Synthetic canaries: no output, log or argv may ever carry them (spec C22c-14, §5).
PAT_TEXT='patcanary-synthetic-not-a-real-token'
ROOM='roomcanaryroomcanaryrA'
KEY='keycanarykeycanarykeycanarykeycanarykeycanA'
TOKEN='tokencanary-synthetic-push-token'
VAPID='BSyntheticVapidPublicKeyCanary'

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
    SCRIPT="$ROOT/scripts/install-pair"
    MODULE="$ROOT/tests/device-suite/install-pair.mjs"
    export HOME="$TMP/home"
    export XDG_CONFIG_HOME="$TMP/xdg"
    mkdir -p "$HOME" "$XDG_CONFIG_HOME"
    CALLS="$TMP/calls"
    : >"$CALLS"
    export INSTALL_PAIR_CALLS="$CALLS"

    BIN="$TMP/bin"
    mkdir -p "$BIN"
    local name
    for name in adb emulator avd-run; do
        cat >"$BIN/$name" <<EOF
#!/usr/bin/env bash
printf '%s\n' "$name \$*" >>"\$INSTALL_PAIR_CALLS"
exit \${INSTALL_PAIR_STUB_EXIT:-0}
EOF
        chmod +x "$BIN/$name"
    done
    export PATH="$BIN:$PATH"
    export INSTALL_PAIR_AVD_RUN="$BIN/avd-run"
    unset ANDROID_SERIAL

    # The config dir as `trip pair` leaves it: config.json, pairing.json (0600), test-pat (0600).
    CFG="$TMP/cfg"
    mkdir -m 700 "$CFG"
    printf '{"v":1}\n' >"$CFG/config.json"
    (umask 077 && printf '%s\n' "$PAT_TEXT" >"$CFG/test-pat")
    # Keys deliberately out of DESIGN §12.4's order: the encoding must put them back.
    (umask 077 && cat >"$CFG/pairing.json" <<EOF
{"push":{"token":"$TOKEN","senderUrl":"http://localhost:8732","vapidPublicKey":"$VAPID"},"key":"$KEY","room":"$ROOM","v":1}
EOF
    )
    WANT_CODE="trip1:{\"v\":1,\"room\":\"$ROOM\",\"key\":\"$KEY\",\"push\":{\"senderUrl\":\"http://localhost:8732\",\"vapidPublicKey\":\"$VAPID\",\"token\":\"$TOKEN\"}}"
}

teardown() {
    if [[ -s $TMP/server.pid ]]; then kill "$(cat "$TMP/server.pid")" 2>/dev/null || true; fi
}

# closed_port: a loopback port nothing listens on (bound, then released).
closed_port() {
    node -e 'const s = require("net").createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => console.log(p)); });'
}

# serve <config.json body>: a throwaway HTTP server on 127.0.0.1 answering 200 with an HTML page
# at / and the given body at /config.json; sets URL to its base URL.
serve() {
    printf '%s' "$1" >"$TMP/config-body"
    cat >"$TMP/serve.mjs" <<'EOF'
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
const [body, portFile] = process.argv.slice(2);
const server = createServer((req, res) => {
  if (req.url.startsWith('/config.json')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(readFileSync(body));
  } else {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>synthetic</title>');
  }
});
server.listen(0, '127.0.0.1', () => writeFileSync(portFile, String(server.address().port)));
EOF
    node "$TMP/serve.mjs" "$TMP/config-body" "$TMP/port" 3>&- &
    echo $! >"$TMP/server.pid"
    local _
    for _ in $(seq 100); do
        [[ -s $TMP/port ]] && break
        sleep 0.05
    done
    [[ -s $TMP/port ]] || { echo "test server didn't start" >&2; return 1; }
    URL="http://127.0.0.1:$(cat "$TMP/port")/"
}

# no_leak: neither stdout, stderr nor any stub's argv carries the PAT's or the join code's text.
no_leak() {
    local s
    for s in "$PAT_TEXT" "$ROOM" "$KEY" "$TOKEN" 'trip1:'; do
        if grep -qF -- "$s" <<<"$output${stderr:-}" || grep -qF -- "$s" "$CALLS"; then
            echo "leaked: $s" >&2
            return 1
        fi
    done
}

no_calls() {
    if [[ -s $CALLS ]]; then
        echo "device calls were made:" >&2
        cat "$CALLS" >&2
        return 1
    fi
}

# js: runs stdin as an async ES module body with `m` (the install-pair module) and `out(value)`
# (one JSON line) in scope, bounded to 20 s.
js() {
    local body
    body=$(cat)
    printf '%s\n' \
        "import * as m from '$MODULE';" \
        "const out = (v) => console.log(JSON.stringify(v));" \
        "$body" >"$TMP/run.mjs"
    timeout 20 node "$TMP/run.mjs"
}

# ---------------------------------------------------------------- the bite: unreachable

@test "install-pair: an unreachable --url exits 1 naming that URL, before any adb, emulator or avd-run call" {
    local url
    url="http://127.0.0.1:$(closed_port)/"
    run --separate-stderr "$SCRIPT" --url "$url" --config-dir "$CFG"
    [ "$status" -eq 1 ]
    [[ $stderr == *"$url"* ]]
    [[ $stderr == *'not reachable'* ]]
    no_calls
    no_leak
}

@test "install-pair: a reachable --url whose config.json isn't JSON exits 1 naming the URL, with no device call" {
    serve 'this is not json {'
    run --separate-stderr "$SCRIPT" --url "$URL" --config-dir "$CFG"
    [ "$status" -eq 1 ]
    [[ $stderr == *"$URL"* ]]
    no_calls
    no_leak
}

# ---------------------------------------------------------------- the seam, positive control

@test "install-pair: a reachable app goes to avd-run trip-main --task, running the module with the URL and config dir, no secret in argv" {
    serve '{"v":1}'
    run --separate-stderr "$SCRIPT" --url "$URL" --config-dir "$CFG"
    [ "$status" -eq 0 ]
    local call
    call=$(grep '^avd-run ' "$CALLS")
    [[ " $call " == *' trip-main '* ]]
    [[ " $call " == *' --task '* ]]
    [[ " $call " == *' -- '* ]]
    [[ $call == *'tests/device-suite/install-pair.mjs'* ]]
    [[ $call == *"$URL"* ]]
    [[ $call == *"$CFG"* ]]
    no_leak
}

@test "install-pair --exec: runs on a held device through avd-run --exec" {
    serve '{"v":1}'
    run --separate-stderr "$SCRIPT" --exec --url "$URL" --config-dir "$CFG"
    [ "$status" -eq 0 ]
    local call
    call=$(grep '^avd-run ' "$CALLS")
    [[ $call == 'avd-run --exec '* ]]
    [[ $call == *'tests/device-suite/install-pair.mjs'* ]]
    no_leak
}

@test "install-pair: avd-run's device-busy exit 75 comes back as 75" {
    serve '{"v":1}'
    INSTALL_PAIR_STUB_EXIT=75 run --separate-stderr "$SCRIPT" --url "$URL" --config-dir "$CFG"
    [ "$status" -eq 75 ]
    no_leak
}

# ---------------------------------------------------------------- usage

@test "install-pair: no --url and no app.baseUrl in the config dir's config.json is a usage error (exit 2), no device call" {
    run --separate-stderr "$SCRIPT" --config-dir "$CFG"
    [ "$status" -eq 2 ]
    [[ $stderr == *'no app URL: pass --url'* ]]
    no_calls
    no_leak
}

@test "install-pair: an app.baseUrl that isn't an absolute https: URL is no default either (exit 2)" {
    printf '{"v":1,"app":{"baseUrl":"http://example.org/"}}\n' >"$CFG/config.json"
    run --separate-stderr "$SCRIPT" --config-dir "$CFG"
    [ "$status" -eq 2 ]
    [[ $stderr == *'no app URL: pass --url'* ]]
    no_calls
}

# ---------------------------------------------------------------- secret files' modes

@test "install-pair: a PAT file readable by group is refused, naming the file and never its contents, no device call" {
    serve '{"v":1}'
    chmod 640 "$CFG/test-pat"
    run --separate-stderr "$SCRIPT" --url "$URL" --config-dir "$CFG"
    [ "$status" -eq 1 ]
    [[ $stderr == *"$CFG/test-pat"* ]]
    no_calls
    no_leak
}

@test "install-pair: a --pat-file readable by other is refused, naming that file, no device call" {
    serve '{"v":1}'
    local pat="$TMP/other-pat"
    printf '%s\n' "$PAT_TEXT" >"$pat"
    chmod 604 "$pat"
    run --separate-stderr "$SCRIPT" --url "$URL" --config-dir "$CFG" --pat-file "$pat"
    [ "$status" -eq 1 ]
    [[ $stderr == *"$pat"* ]]
    no_calls
    no_leak
}

@test "install-pair: a pairing.json readable by group or other is refused, naming the file and never its contents, no device call" {
    serve '{"v":1}'
    chmod 644 "$CFG/pairing.json"
    run --separate-stderr "$SCRIPT" --url "$URL" --config-dir "$CFG"
    [ "$status" -eq 1 ]
    [[ $stderr == *"$CFG/pairing.json"* ]]
    no_calls
    no_leak
}

# ---------------------------------------------------------------- the device half refuses a non-emulator

@test "install-pair.mjs: run with ANDROID_SERIAL unset, it refuses naming ANDROID_SERIAL, with no adb call" {
    run --separate-stderr node "$MODULE" --url 'http://localhost:8731/' --config-dir "$CFG"
    [ "$status" -ne 0 ]
    [[ $stderr == *ANDROID_SERIAL* ]]
    [[ $stderr != *ERR_MODULE_NOT_FOUND* ]]
    no_calls
    no_leak
}

@test "install-pair.mjs: run with a non-emulator ANDROID_SERIAL (a phone over adb), it refuses, with no adb call" {
    ANDROID_SERIAL='192.0.2.1:5555' run --separate-stderr node "$MODULE" --url 'http://localhost:8731/' --config-dir "$CFG"
    [ "$status" -ne 0 ]
    [[ $stderr == *ANDROID_SERIAL* ]]
    [[ $stderr != *ERR_MODULE_NOT_FOUND* ]]
    no_calls
    no_leak
}

@test "installAndPair(): called in-process with a non-emulator ANDROID_SERIAL, it rejects naming ANDROID_SERIAL, with no adb call" {
    export ANDROID_SERIAL='192.0.2.1:5555'
    run js <<EOF
try {
  await m.installAndPair({ url: 'http://localhost:8731/', configDir: '$CFG', patFile: '$CFG/test-pat' });
  out('resolved');
} catch (e) { out('rejected: ' + e.message); }
EOF
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"rejected: '*ANDROID_SERIAL* ]]
    no_calls
    no_leak
}

# ---------------------------------------------------------------- pure parts

@test "joinCodeFromPairing: pairing.json's object encodes to trip1: + its raw JSON in DESIGN §12.4's key order, and decodes back to it" {
    run js <<EOF
import { readFileSync } from 'node:fs';
const pairing = JSON.parse(readFileSync('$CFG/pairing.json', 'utf8'));
const code = await m.joinCodeFromPairing(pairing);
out({ code, back: JSON.parse(code.slice('trip1:'.length)), pairing });
EOF
    [ "$status" -eq 0 ]
    node -e '
      const { isDeepStrictEqual } = require("node:util");
      const { code, back, pairing } = JSON.parse(process.argv[1]);
      if (code !== process.argv[2]) throw new Error("not canonical: " + code);
      if (!isDeepStrictEqual(back, pairing)) throw new Error("round trip differs");
    ' "${lines[-1]}" "$WANT_CODE"
}

@test "reversePorts: a localhost URL needs adb reverse for its port; a URL without a port, its scheme's default" {
    run js <<<"out([m.reversePorts('http://localhost:8731/'), m.reversePorts('http://localhost:8732'), m.reversePorts('http://localhost/')]);"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '[[8731],[8732],[80]]' ]
}

@test "reversePorts: an https URL or a non-localhost host needs no adb reverse" {
    run js <<<"out([m.reversePorts('https://example.org/'), m.reversePorts('https://example.org:8443/app/'), m.reversePorts('http://example.org:8080/')]);"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '[[],[],[]]' ]
}
