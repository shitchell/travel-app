#!/usr/bin/env bats
# C12's device adapters (plan v0.1 C12; BUILD §5.4 spike 3's notes after the first two, and the
# native layer), in tests/device-suite/adapters.mjs, against a stubbed adb and scrcpy on PATH
# (residue R4-27: the machinery seam; their first real run is the pre-tag emulator suite). Each
# test asserts the commands an adapter issues (the stub's call log) and what it makes of their
# output. Fixtures: tests/fixtures/device-adapters/. Stubs: tests/stubs/device-adapters/.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    FIX="$ROOT/tests/fixtures/device-adapters"
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
    export ADAPTER_STUB_DIR="$TMP/stub"
    mkdir -p "$ADAPTER_STUB_DIR/dumps"
    : >"$ADAPTER_STUB_DIR/calls"
    export PATH="$ROOT/tests/stubs/device-adapters:$PATH"
    export ANDROID_SERIAL=emulator-5554
    ADAPTERS="$ROOT/tests/device-suite/adapters.mjs"
}

teardown() {
    if [[ -s $ADAPTER_STUB_DIR/scrcpy.pid ]]; then
        kill "$(cat "$ADAPTER_STUB_DIR/scrcpy.pid")" 2>/dev/null || true
    fi
}

# js: runs stdin as an async ES module body with `a` (the adapters module) and `out(value)`
# (prints value as one JSON line) in scope, bounded to 20 s.
js() {
    local body
    body=$(cat)
    printf '%s\n' \
        "import * as a from '$ADAPTERS';" \
        "const out = (v) => console.log(JSON.stringify(v));" \
        "$body" >"$TMP/run.mjs"
    timeout 20 node "$TMP/run.mjs"
}

calls() { cat "$ADAPTER_STUB_DIR/calls"; }
dump_queue() { # dump_queue <fixture>...: the screens `uiautomator dump` shows, in order
    local i=0 f
    for f in "$@"; do
        i=$((i + 1))
        cp "$FIX/$f" "$ADAPTER_STUB_DIR/dumps/$(printf '%02d' "$i").xml"
    done
}

# ---------------------------------------------------------------- close the app

@test "closeApp: 'close the app' is am kill com.android.chrome, never force-stop" {
    run js <<<'await a.closeApp(); out("ok");'
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '"ok"' ]
    grep -qxE 'shell am kill com\.android\.chrome' "$ADAPTER_STUB_DIR/calls"
    run grep -c 'force-stop' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 0 ]
}

@test "closeApp({cold: true}): the cold-Chrome case, and only it, uses am force-stop com.android.chrome" {
    run js <<<'await a.closeApp({ cold: true }); out("ok");'
    [ "$status" -eq 0 ]
    grep -qxE 'shell am force-stop com\.android\.chrome' "$ADAPTER_STUB_DIR/calls"
}

# ---------------------------------------------------------------- Doze

@test "dozeStep: steps with dumpsys deviceidle step until IDLE_MAINTENANCE, returns each state, and stops there" {
    cp "$FIX/doze-maintenance" "$ADAPTER_STUB_DIR/doze-steps"
    run js <<<'out(await a.dozeStep({ maxSteps: 10 }));'
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '["IDLE_PENDING","SENSING","LOCATING","IDLE","IDLE_MAINTENANCE"]' ]
    run grep -cx 'shell dumpsys deviceidle step' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 5 ]
}

@test "dozeStep: never reaching a maintenance window fails after maxSteps steps, and never forces a job run instead" {
    cp "$FIX/doze-stuck" "$ADAPTER_STUB_DIR/doze-steps"
    run js <<<'try { await a.dozeStep({ maxSteps: 4 }); out("resolved"); } catch (e) { out("rejected: " + e.message); }'
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"rejected: '* ]]
    run grep -cx 'shell dumpsys deviceidle step' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 4 ]
    run grep -c 'jobscheduler' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 0 ]
}

# ---------------------------------------------------------------- uiautomator dump, as text

@test "uiScreen: the first screen is the dump as a text tree, each labelled node quoted, a child indented under its parent" {
    dump_queue ui-permission.xml
    run js <<<'const ui = a.createUiScreen(); out(await ui.screen());'
    [ "$status" -eq 0 ]
    local tree
    tree=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]))' "${lines[-1]}")
    grep -q '"Notification permission"' <<<"$tree"
    grep -q '"Allow Trip to send you notifications?"' <<<"$tree"
    grep -q '"Allow"' <<<"$tree"
    grep -q '"Don’t allow"' <<<"$tree"
    local parent child
    parent=$(grep '"Notification permission"' <<<"$tree" | sed -E 's/^( *).*/\1/' | awk '{print length}')
    child=$(grep '"Allow"' <<<"$tree" | sed -E 's/^( *).*/\1/' | awk '{print length}')
    ((child > parent))
    grep -qE '^shell uiautomator dump|^exec-out uiautomator dump' "$ADAPTER_STUB_DIR/calls"
}

@test "uiScreen: later screens are diffed like screen: (no change), then + and - lines for what came and went" {
    dump_queue ui-permission.xml ui-permission.xml ui-after.xml
    run js <<<'const ui = a.createUiScreen(); await ui.screen(); out([await ui.screen(), await ui.screen()]);'
    [ "$status" -eq 0 ]
    local same changed
    same=$(node -e 'process.stdout.write(JSON.parse(process.argv[1])[0])' "${lines[-1]}")
    changed=$(node -e 'process.stdout.write(JSON.parse(process.argv[1])[1])' "${lines[-1]}")
    [ "$same" = '(no change)' ]
    grep -qE '^\+ .*"Synthetic app"' <<<"$changed"
    grep -qE '^- .*"Allow"' <<<"$changed"
    grep -qE '^- .*"Notification permission"' <<<"$changed"
    # The message is on both screens (its depth changes, so it may show as moved, never as gone).
    [ "$(grep -cE '^- .*"Allow Trip' <<<"$changed")" = "$(grep -cE '^\+ .*"Allow Trip' <<<"$changed")" ]
}

# ---------------------------------------------------------------- input

@test "swipe: input swipe x1 y1 x2 y2 ms" {
    run js <<<'await a.swipe(100, 1500, 100, 500, 300); out("ok");'
    [ "$status" -eq 0 ]
    grep -qx 'shell input swipe 100 1500 100 500 300' "$ADAPTER_STUB_DIR/calls"
}

@test "typeText: input text, with spaces sent as %s (input text's own escape)" {
    run js <<<'await a.typeText("hello world"); out("ok");'
    [ "$status" -eq 0 ]
    grep -qx 'shell input text hello%sworld' "$ADAPTER_STUB_DIR/calls"
}

# ---------------------------------------------------------------- shown notifications

@test "notifications: dumpsys notification --noredact parsed into the shown notifications, in order, parentheses kept" {
    cp "$FIX/notification.txt" "$ADAPTER_STUB_DIR/notification.txt"
    run js <<<'out((await a.notifications()).map(({ pkg, title, text }) => ({ pkg, title, text })));'
    [ "$status" -eq 0 ]
    grep -qx 'shell dumpsys notification --noredact' "$ADAPTER_STUB_DIR/calls"
    local want
    want='[{"pkg":"org.chromium.webapk.a1b2c3d4e5_v2","title":"Gate change (synthetic)","text":"Now departs from gate B4, at 10:15"},{"pkg":"com.android.chrome","title":"localhost:8080","text":"This site has been updated in the background."},{"pkg":"android","title":"USB debugging connected","text":"Tap to turn off USB debugging"}]'
    [ "${lines[-1]}" = "$want" ]
}

@test "notifications: none shown reads as an empty list" {
    cp "$FIX/notification-empty.txt" "$ADAPTER_STUB_DIR/notification.txt"
    run js <<<'out(await a.notifications());'
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '[]' ]
}

# ---------------------------------------------------------------- screencap

@test "screenshot: the PNG bytes of exec-out screencap -p come back unchanged (binary-safe)" {
    # The PNG signature, then bytes text handling would mangle: CR LF, NUL, 0xff.
    printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\xff\xfe\r\n\n\x00end' >"$ADAPTER_STUB_DIR/screen.png"
    want=$(base64 -w0 "$ADAPTER_STUB_DIR/screen.png")
    run js <<<'const b = await a.screenshot(); out(Buffer.from(b).toString("base64"));'
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = "\"$want\"" ]
    grep -qx 'exec-out screencap -p' "$ADAPTER_STUB_DIR/calls"
}

@test "screenshot: a failing screencap rejects instead of returning empty bytes" {
    run js <<<'try { await a.screenshot(); out("resolved"); } catch (e) { out("rejected: " + e.message); }'
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"rejected: '* ]]
}

# ---------------------------------------------------------------- recording

@test "startRecording: scrcpy --no-window --record <file>; stop() ends it with SIGINT (so the file is finalized) and resolves" {
    local file="$TMP/rec.mp4"
    run js <<<"const rec = await a.startRecording('$file'); await new Promise((r) => setTimeout(r, 300)); out(await rec.stop());"
    [ "$status" -eq 0 ]
    local args
    args=$(cat "$ADAPTER_STUB_DIR/scrcpy.calls")
    [[ " $args " == *' --no-window '* ]]
    [[ " $args " == *" --record $file "* || " $args " == *" --record=$file "* ]]
    [ -s "$file" ]
    [ "$(cat "$ADAPTER_STUB_DIR/scrcpy.signal")" = INT ]
    ! kill -0 "$(cat "$ADAPTER_STUB_DIR/scrcpy.pid")" 2>/dev/null
}

# ---------------------------------------------------------------- notification permission

# A fake CDP session: records every send to $ADAPTER_STUB_DIR/cdp.json; Runtime.evaluate settles
# only once Android's dialog has been tapped (an `input tap` in the adb log), as the real
# `Notification.requestPermission()` does.
FAKE_CDP='
import { readFileSync, writeFileSync } from "node:fs";
const sent = [];
const log = `${process.env.ADAPTER_STUB_DIR}/calls`;
const cdp = {
  async send(method, params = {}) {
    sent.push({ method, params });
    writeFileSync(`${process.env.ADAPTER_STUB_DIR}/cdp.json`, JSON.stringify(sent));
    if (method !== "Runtime.evaluate") return {};
    for (;;) {
      if (/^shell input tap /m.test(readFileSync(log, "utf8"))) {
        return { result: { type: "string", value: "granted" } };
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  },
};
'

@test "grantNotifications: requestPermission() with a CDP user gesture, Allow tapped on Android's dialog (found by uiautomator dump), the WebAPK package's permission read back" {
    dump_queue ui-home.xml ui-permission.xml ui-after.xml
    cp "$FIX/package-granted.txt" "$ADAPTER_STUB_DIR/package.txt"
    run js <<<"$FAKE_CDP
out(await a.grantNotifications(cdp, { pkg: 'org.chromium.webapk.a1b2c3d4e5_v2', timeoutMs: 10000 }));"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"permission":"granted","packageGranted":true}' ]
    # The page's own requestPermission(), evaluated as a user gesture.
    node -e '
      const sent = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const ev = sent.find((s) => s.method === "Runtime.evaluate");
      if (!ev) throw new Error("no Runtime.evaluate");
      if (!/Notification\.requestPermission\(\)/.test(ev.params.expression)) throw new Error("not requestPermission: " + ev.params.expression);
      if (ev.params.userGesture !== true) throw new Error("no userGesture");
      if (sent.some((s) => s.method === "Browser.grantPermissions")) throw new Error("Browser.grantPermissions used");
    ' "$ADAPTER_STUB_DIR/cdp.json"
    # Polled the native tree until the dialog showed, then tapped Allow's centre, not "Don’t allow".
    [ "$(grep -cE 'uiautomator dump' "$ADAPTER_STUB_DIR/calls")" -ge 2 ]
    grep -qx 'shell input tap 540 1286' "$ADAPTER_STUB_DIR/calls"
    run grep -c 'shell input tap 540 1440' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 0 ]
    grep -qx 'shell dumpsys package org.chromium.webapk.a1b2c3d4e5_v2' "$ADAPTER_STUB_DIR/calls"
}

@test "grantNotifications: no dialog within timeoutMs rejects and taps nothing" {
    dump_queue ui-home.xml
    run js <<<"$FAKE_CDP
try { await a.grantNotifications(cdp, { pkg: 'org.chromium.webapk.a1b2c3d4e5_v2', timeoutMs: 1500 }); out('resolved'); }
catch (e) { out('rejected: ' + e.message); }
process.exit(0);"
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"rejected: '* ]]
    run grep -c 'input tap' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 0 ]
}

@test "grantNotifications({expression}): the given expression (the app's own Turn on) is what is evaluated with a user gesture, not requestPermission()" {
    dump_queue ui-home.xml ui-permission.xml ui-after.xml
    cp "$FIX/package-granted.txt" "$ADAPTER_STUB_DIR/package.txt"
    run js <<<"$FAKE_CDP
out(await a.grantNotifications(cdp, { pkg: 'org.chromium.webapk.a1b2c3d4e5_v2', timeoutMs: 10000, expression: 'window.__turnOn()' }));"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"permission":"granted","packageGranted":true}' ]
    node -e '
      const sent = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const evs = sent.filter((s) => s.method === "Runtime.evaluate");
      if (evs.length !== 1) throw new Error("want one Runtime.evaluate, got " + evs.length);
      if (evs[0].params.expression !== "window.__turnOn()") throw new Error("evaluated: " + evs[0].params.expression);
      if (evs[0].params.userGesture !== true) throw new Error("no userGesture");
    ' "$ADAPTER_STUB_DIR/cdp.json"
    grep -qx 'shell input tap 540 1286' "$ADAPTER_STUB_DIR/calls"
}

@test "grantNotifications: with no expression the default stays exactly Notification.requestPermission()" {
    dump_queue ui-home.xml ui-permission.xml ui-after.xml
    cp "$FIX/package-granted.txt" "$ADAPTER_STUB_DIR/package.txt"
    run js <<<"$FAKE_CDP
await a.grantNotifications(cdp, { pkg: 'org.chromium.webapk.a1b2c3d4e5_v2', timeoutMs: 10000 }); out('ok');"
    [ "$status" -eq 0 ]
    node -e '
      const sent = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const ev = sent.find((s) => s.method === "Runtime.evaluate");
      if (ev.params.expression !== "Notification.requestPermission()") throw new Error("default changed: " + ev.params.expression);
    ' "$ADAPTER_STUB_DIR/cdp.json"
}

# A fake CDP session whose Runtime.evaluate settles at once, with $CDP_EVAL_RESULT (JSON): the page
# answered without a dialog (already granted), or the expression threw.
FAKE_CDP_AT_ONCE='
const cdp = {
  async send(method) {
    if (method !== "Runtime.evaluate") return {};
    return JSON.parse(process.env.CDP_EVAL_RESULT);
  },
};
'

@test "grantNotifications: an evaluation that settles at once with \"granted\" returns that answer with no dialog and no tap (C22c-COR-04)" {
    dump_queue ui-home.xml
    cp "$FIX/package-granted.txt" "$ADAPTER_STUB_DIR/package.txt"
    CDP_EVAL_RESULT='{"result":{"type":"string","value":"granted"}}' run js <<<"$FAKE_CDP_AT_ONCE
try { out(await a.grantNotifications(cdp, { pkg: 'org.chromium.webapk.a1b2c3d4e5_v2', timeoutMs: 3000 })); }
catch (e) { out('rejected: ' + e.message); }"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '{"permission":"granted","packageGranted":true}' ]
    run grep -c 'input tap' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 0 ]
}

@test "grantNotifications: an evaluation that settles with exceptionDetails rejects with the exception, tapping nothing (C22c-COR-04)" {
    dump_queue ui-home.xml
    CDP_EVAL_RESULT='{"result":{"type":"object"},"exceptionDetails":{"text":"Uncaught","exception":{"description":"TypeError: window.__turnOn is not a function"}}}' run js <<<"$FAKE_CDP_AT_ONCE
try { await a.grantNotifications(cdp, { pkg: 'org.chromium.webapk.a1b2c3d4e5_v2', timeoutMs: 3000, expression: 'window.__turnOn()' }); out('resolved'); }
catch (e) { out('rejected: ' + e.message); }"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '"rejected: the expression threw: TypeError: window.__turnOn is not a function"' ]
    run grep -c 'input tap' "$ADAPTER_STUB_DIR/calls"
    [ "$output" = 0 ]
}
