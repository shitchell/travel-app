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
    # adb also answers `forward --list` with INSTALL_PAIR_FORWARD_LIST and fails `shell am start`
    # with INSTALL_PAIR_AM_EXIT (an in-process installAndPair then stops at its open step).
    cat >"$BIN/adb" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "adb $*" >>"$INSTALL_PAIR_CALLS"
if [[ "$1 $2" == 'forward --list' ]]; then printf '%s' "${INSTALL_PAIR_FORWARD_LIST:-}"; exit 0; fi
if [[ "$1 $2 $3" == 'shell am start' ]]; then exit "${INSTALL_PAIR_AM_EXIT:-0}"; fi
exit "${INSTALL_PAIR_STUB_EXIT:-0}"
EOF
    chmod +x "$BIN/adb"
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

# ---------------------------------------------------------------- the device's shell (C22c-SEC-01)

# device_sh <line>: parses <line> as the device's sh would (`adb shell` joins its argv into one
# line), in $TMP/dev, with `cmd` and `am` writing their argv one per line to $TMP/dev/argv.
device_sh() {
    mkdir -p "$TMP/dev"
    (cd "$TMP/dev" && sh -c "cmd() { printf '%s\n' \"\$@\" >argv; }; am() { printf '%s\n' \"\$@\" >argv; }; $1")
}

@test "webapksFor and openInChrome: a URL with ; & and \$( reaches the device's shell as one word, running nothing" {
    export ANDROID_SERIAL=emulator-5554
    local url
    url='http://localhost:8731/?a=$(touch${IFS}pwned1);touch${IFS}pwned2&touch${IFS}pwned3'"'"'x'
    URL_IN="$url" run js <<'EOF'
await m.webapksFor(process.env.URL_IN);
await m.openInChrome(process.env.URL_IN);
out('ok');
EOF
    [ "$status" -eq 0 ]
    local verb line
    for verb in 'cmd package query-activities' 'am start'; do
        line=$(grep "^adb shell $verb " "$CALLS" | sed 's/^adb shell //')
        [ -n "$line" ]
        device_sh "$line"
        [ ! -e "$TMP/dev/pwned1" ]
        [ ! -e "$TMP/dev/pwned2" ]
        [ ! -e "$TMP/dev/pwned3" ]
        # The URL is one argument, exactly as given.
        grep -qxF -- "$url" "$TMP/dev/argv"
        rm -f "$TMP/dev/argv"
    done
}

@test "device_sh bites: the same URL unquoted runs its commands (the check above can fail)" {
    local url='http://localhost:8731/?a=$(touch${IFS}pwned1);touch${IFS}pwned2&touch${IFS}pwned3'
    device_sh "am start -d $url"
    [ -e "$TMP/dev/pwned1" ]
    [ -e "$TMP/dev/pwned2" ]
}

@test "shQuote: plain words go as they are; anything else single-quoted, an inner ' kept" {
    run js <<'EOF'
console.log(m.shQuote('http://localhost:8731/'));
console.log(m.shQuote('a b'));
console.log(m.shQuote("it's"));
EOF
    [ "$status" -eq 0 ]
    [ "${lines[-3]}" = 'http://localhost:8731/' ]
    [ "${lines[-2]}" = "'a b'" ]
    [ "${lines[-1]}" = "'it'\\''s'" ]
}

@test "install-pair: the URL goes on as the URL parser writes it (href), not the raw text" {
    serve '{"v":1}'
    run --separate-stderr "$SCRIPT" --url "${URL}?x=a b" --config-dir "$CFG"
    [ "$status" -eq 0 ]
    # URL ends in '/'; the '/' goes on the path, never after the query (C22c-R2-02).
    grep -qF -- "--url ${URL%/}/?x=a%20b " "$CALLS"
}

# ---------------------------------------------------------------- the needRepo alert (C22c-R2-01)

# A fake CDP session on the pairing screen: the join code saves; the token shows `alert` (repo
# empty unless `repo`); never leaves the screen.
fake_pair() {
    cat <<EOF
let connects = 0;
const session = { async evaluate(expr) {
  if (expr.includes('el.focus()')) return true;
  if (expr.includes('"Connect"')) { connects += 1; return true; }
  return { hash: '#/pair', alert: connects >= 2 ? $1 : null,
    status: connects >= 1 ? ['Join code saved.'] : [], buttons: ['Connect'], token: true,
    users: false, repo: $2 };
} };
const t0 = Date.now();
const r = await m.pairOnScreen(session, { joinCode: 'j', pat: 'p' }, { screenMs: 1000, prefillMs: 1000, joinMs: 3000, pairedMs: 3000 }).catch((e) => e.message);
out({ r, ms: Date.now() - t0 });
EOF
}

@test "pairOnScreen(): with no prefill seen, the needRepo alert stops the pairing at once, quoting it" {
    run js < <(fake_pair "'Fill in the data repo and branch under Advanced, then tap Connect.'" null)
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == *'"r":"the token was refused: Fill in the data repo and branch under Advanced, then tap Connect."'* ]]
    ms=$(node -e 'console.log(JSON.parse(process.argv[1]).ms)' "${lines[-1]}")
    ((ms < 3000))
}

@test "pairOnScreen(): with a prefill, the needRepo alert is waited through, and the timeout quotes it" {
    run js < <(fake_pair "'Fill in the data repo and branch under Advanced, then tap Connect.'" "'o/r'")
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == *'not within 3000 ms'*'the last alert: Fill in the data repo and branch under Advanced, then tap Connect."'* ]]
}

# ---------------------------------------------------------------- forwards are per device (C22c-SEC-02)

@test "hasForward: only a forward under the given serial counts, not another device's" {
    run js <<'EOF'
const list = 'R5CT1234567 tcp:9731 localabstract:chrome_devtools_remote\nemulator-5554 tcp:9999 localabstract:x\n';
out([m.hasForward(list, 'emulator-5554', 9731), m.hasForward(list, 'R5CT1234567', 9731), m.hasForward(list, 'emulator-5554', 9999), m.hasForward('', 'emulator-5554', 9731)]);
EOF
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '[false,true,true,false]' ]
}

@test "installAndPair(): a phone's tcp:9731 forward in the host-wide list doesn't stop the emulator's own forward" {
    export ANDROID_SERIAL=emulator-5554
    export INSTALL_PAIR_FORWARD_LIST=$'R5CT1234567 tcp:9731 localabstract:chrome_devtools_remote\n'
    export INSTALL_PAIR_AM_EXIT=1
    run js <<EOF
try {
  await m.installAndPair({ url: 'http://localhost:8731/', configDir: '$CFG', patFile: '$CFG/test-pat' });
  out('resolved');
} catch (e) { out('rejected: ' + e.message); }
EOF
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"rejected: open failed'* ]]
    grep -qx 'adb forward tcp:9731 localabstract:chrome_devtools_remote' "$CALLS"
    grep -qx 'adb forward --remove tcp:9731' "$CALLS"
    no_leak
}

@test "installAndPair(): the emulator's own tcp:9731 forward is reused, neither added nor removed" {
    export ANDROID_SERIAL=emulator-5554
    export INSTALL_PAIR_FORWARD_LIST=$'emulator-5554 tcp:9731 localabstract:chrome_devtools_remote\n'
    export INSTALL_PAIR_AM_EXIT=1
    run js <<EOF
try {
  await m.installAndPair({ url: 'http://localhost:8731/', configDir: '$CFG', patFile: '$CFG/test-pat' });
  out('resolved');
} catch (e) { out('rejected: ' + e.message); }
EOF
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"rejected: open failed'* ]]
    run grep -c '^adb forward tcp:9731' "$CALLS"
    [ "$output" = 0 ]
    run grep -c '^adb forward --remove' "$CALLS"
    [ "$output" = 0 ]
}

# ---------------------------------------------------------------- the suite's own guard (C22c-SEC-03)

@test "run.mjs (the device suite): with a non-emulator ANDROID_SERIAL it refuses before any adb call, cleanup's included" {
    ANDROID_SERIAL='192.0.2.1:5555' run --separate-stderr timeout 20 node "$ROOT/tests/device-suite/run.mjs"
    [ "$status" -eq 1 ]
    [[ $stderr == *ANDROID_SERIAL* ]]
    [[ $stderr != *ERR_MODULE_NOT_FOUND* ]]
    no_calls
}

@test "run.mjs (the device suite): with ANDROID_SERIAL unset it refuses before any adb call" {
    run --separate-stderr timeout 20 node "$ROOT/tests/device-suite/run.mjs"
    [ "$status" -eq 1 ]
    [[ $stderr == *ANDROID_SERIAL* ]]
    no_calls
}

# ---------------------------------------------------------------- the Doorbell's states (C22c-COR-01)

@test "notifyStateOf: on only for a lone Turn off with the on text; the error state (Try again + Turn off) is an error, never on" {
    run js <<'EOF'
const g = (status, ...labels) => ({ status, buttons: labels.map((label) => ({ label, disabled: false })) });
out([
  m.notifyStateOf(g('On: this device gets a notification when the trip data changes', 'Turn off')),
  m.notifyStateOf(g("Couldn't reach the push server", 'Try again', 'Turn off')),
  m.notifyStateOf(g('Something else', 'Turn off')),
  m.notifyStateOf(g('Off: turn on to get a notification', 'Turn on')),
  m.notifyStateOf({ status: null, buttons: [] }),
]);
EOF
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '["on","error",null,"off",null]' ]
}

# ---------------------------------------------------------------- the first-run page (C25b, spec S6)

# A fake CDP session on the pairing screen that pairs: the join code saves, the token connects;
# then the app goes to the first-run page (`#/p/first-run`) unless $1 is `done` (firstRun already
# done: straight to `#/`). A click whose expression names "Skip setup" leaves the page for `#/`;
# one naming "Done" is recorded (install-pair must not take it: Done writes settings). Prints
# {r, skipped, done, hashes} where hashes are the hashes the screen reads returned.
fake_first_run() {
    cat <<EOF
let connects = 0, skipped = false, done = false;
const hashes = [];
const hash = () => (connects < 2 ? '#/pair' : '$1' === 'done' || skipped ? '#/' : '#/p/first-run');
const session = { async evaluate(expr) {
  if (expr.includes('el.focus()')) return true;
  if (expr.includes('"Connect"')) { connects += 1; return true; }
  if (expr.includes('Skip setup')) { if (hash() === '#/p/first-run') skipped = true; return true; }
  if (expr.includes('"Done"')) { done = true; return true; }
  const h = hash();
  hashes.push(h);
  return { hash: h, alert: null, status: connects >= 1 ? ['Join code saved.'] : [],
    buttons: h === '#/pair' ? ['Connect'] : h === '#/p/first-run' ? ['Turn on', 'Not now', 'Done', 'Skip setup'] : [],
    token: h === '#/pair', users: false, repo: 'o/r' };
} };
const r = await m.pairOnScreen(session, { joinCode: 'j', pat: 'p' }, { screenMs: 2000, prefillMs: 1000, joinMs: 4000, pairedMs: 4000 }).catch((e) => 'rejected: ' + e.message);
out({ r, skipped, done, last: hashes.at(-1), sawFirstRun: hashes.includes('#/p/first-run') });
EOF
}

@test "pairOnScreen(): after Connect the first-run page shows; Skip setup is tapped (never Done) and pairing ends at #/" {
    run js < <(fake_first_run fresh)
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"r":true,"skipped":true,"done":false,"last":"#/","sawFirstRun":true}' ]
}

@test "pairOnScreen(): with first-run already done, Connect lands on #/ directly and nothing on a first-run page is tapped" {
    run js < <(fake_first_run done)
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"r":true,"skipped":false,"done":false,"last":"#/","sawFirstRun":false}' ]
}

# ---------------------------------------------------------------- the location step (C25b, spec S6)

@test "install-pair.mjs: the header's step list ends with step 7, location, after notifications" {
    local header
    header=$(sed -n '1,/^ \*\//p' "$MODULE")
    grep -qE '^ \* 6\. notifications:' <<<"$header"
    grep -qE '^ \* 7\. location:' <<<"$header"
    # Its result names location too.
    grep -qE 'Resolves `\{url, webapk, paired, notifications, location\}`' <<<"$header"
}

# The location step's seam (proposed; spec S6): `locationOn(page, pkg, {grant, timeoutMs})` opens
# Settings' "Location & check-ins" page, calls `grant(page, {pkg, expression})` (grantLocation in
# the suite) with the "Use location" row's tap as the expression, then reads the page through
# `LOCATION_STATE` (DOM and navigator.permissions only: `{enabled, permission, ...}`) until the
# row reads on and the permission granted. Resolves `{enabled, permission}`.
# fake_location <row turns on: true|false>: prints {r, grants} where grants are grant's calls.
fake_location() {
    cat <<EOF
const state = { hash: '#/', enabled: false, permission: 'prompt' };
const grants = [];
const page = {
  async evaluate(expr) { return expr === m.LOCATION_STATE ? { ...state } : true; },
  async send() { return {}; },
};
const grant = async (p, opts) => {
  grants.push({ samePage: p === page, pkg: opts.pkg, useLocation: String(opts.expression).includes('Use location') });
  state.permission = 'granted';
  if ($1) state.enabled = true;
  return { permission: 'granted', packageGranted: true };
};
const r = await m.locationOn(page, 'org.chromium.webapk.x_v2', { grant, timeoutMs: 2000 }).catch((e) => 'rejected: ' + e.message);
out({ r, grants });
EOF
}

@test "locationOn(): Use location turned on through grantLocation with the row's tap; resolves {enabled: true, permission: granted}" {
    run js < <(fake_location true)
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"r":{"enabled":true,"permission":"granted"},"grants":[{"samePage":true,"pkg":"org.chromium.webapk.x_v2","useLocation":true}]}' ]
}

@test "locationOn() bites: the permission granted but the row never reading on rejects instead of resolving" {
    run js < <(fake_location false)
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '{"r":"rejected: '* ]]
}

@test "LOCATION_STATE reads the DOM and navigator.permissions only: no bridge (window.__trip) on the deployed build" {
    run js <<<'out(typeof m.LOCATION_STATE === "string" && /navigator\.permissions/.test(m.LOCATION_STATE) && !/__trip/.test(m.LOCATION_STATE));'
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = 'true' ]
}
