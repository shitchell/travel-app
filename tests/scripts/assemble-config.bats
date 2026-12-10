#!/usr/bin/env bats
# scripts/deploy/assemble-config <out>: builds the deployment's config.json from the repository
# variables (C16; DESIGN §10.1 "Built from pipeline variables"; L0 ruling C16-R1).
# TRAVEL_APP_CONFIG overrides all; else SOURCE_REPO, APP_NAME, APP_SHORT_NAME, APP_THEME_COLOR,
# EXTRA_HOSTS, RELAY_URL, RELAY_TOPIC_ROOT, PUSH_SENDER_URL, VAPID_PUBLIC_KEY. An unset (or empty,
# as an unset `vars.X` arrives in a workflow) variable leaves its key out. The result is validated
# against schema/deploy-config.json; an invalid one exits 1, naming the problem, and writes nothing.
# A missing output path is a usage error, exit 2.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    SCRIPT="$ROOT/scripts/deploy/assemble-config"
    OUT="$BATS_TEST_TMPDIR/config.json"
}

# Runs the assembler with only PATH and HOME, plus the given NAME=value pairs.
assemble() {
    run env -i PATH="$PATH" HOME="$HOME" "$@" "$SCRIPT" "$OUT"
    echo "$output"
}

# json_eq <file> <json>: the file's JSON deep-equals the given JSON.
json_eq() {
    node -e '
        const assert = require("node:assert");
        const fs = require("node:fs");
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(process.argv[1], "utf8")), JSON.parse(process.argv[2]));
    ' "$1" "$2"
}

@test "no variables set gives the empty config {}" {
    assemble
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{}'
}

@test "variables set to the empty string count as unset" {
    assemble SOURCE_REPO= APP_NAME= EXTRA_HOSTS= RELAY_URL= TRAVEL_APP_CONFIG=
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{}'
}

@test "SOURCE_REPO becomes a github source on the bundle branch" {
    assemble SOURCE_REPO=someone/travel-data
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{"source":{"kind":"github","repo":"someone/travel-data","branch":"bundle"}}'
}

@test "the app variables fill the app block, and only the keys set" {
    assemble APP_NAME='Example Trips' APP_THEME_COLOR='#0aa5b8'
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{"app":{"name":"Example Trips","themeColor":"#0aa5b8"}}'
}

@test "EXTRA_HOSTS splits on commas and whitespace, in order, dropping empties" {
    assemble EXTRA_HOSTS=$'wss://live.example.net maps.example.net,, b.example.net\n  c.example.net '
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{"extraHosts":["wss://live.example.net","maps.example.net","b.example.net","c.example.net"]}'
}

@test "every per-block variable lands on its config key" {
    assemble SOURCE_REPO=someone/travel-data APP_NAME=Trip APP_SHORT_NAME=Trip \
        APP_THEME_COLOR='#0aa5b8' EXTRA_HOSTS=maps.example.net \
        RELAY_URL=wss://relay.example.org/mqtt RELAY_TOPIC_ROOT=trip \
        PUSH_SENDER_URL=https://push.example.org/ VAPID_PUBLIC_KEY=BExample
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{
        "source": {"kind": "github", "repo": "someone/travel-data", "branch": "bundle"},
        "app": {"name": "Trip", "shortName": "Trip", "themeColor": "#0aa5b8"},
        "extraHosts": ["maps.example.net"],
        "relay": {"url": "wss://relay.example.org/mqtt", "topicRoot": "trip"},
        "push": {"senderUrl": "https://push.example.org/", "vapidPublicKey": "BExample"}
    }'
}

@test "TRAVEL_APP_CONFIG overrides every per-block variable" {
    assemble TRAVEL_APP_CONFIG='{"app":{"name":"Example Trips"}}' \
        SOURCE_REPO=someone/travel-data EXTRA_HOSTS=maps.example.net
    [ "$status" -eq 0 ]
    json_eq "$OUT" '{"app":{"name":"Example Trips"}}'
}

@test "the example-values fixture passes through TRAVEL_APP_CONFIG unchanged" {
    assemble TRAVEL_APP_CONFIG="$(cat "$ROOT/tests/fixtures/deploy/example-config.json")"
    [ "$status" -eq 0 ]
    json_eq "$OUT" "$(cat "$ROOT/tests/fixtures/deploy/example-config.json")"
}

@test "an invalid config exits 1, names the bad key and writes nothing" {
    assemble TRAVEL_APP_CONFIG='{"relay":{"url":42}}'
    [ "$status" -eq 1 ]
    [[ "$output" == *relay* ]]
    [ ! -e "$OUT" ]
}

@test "TRAVEL_APP_CONFIG that is not JSON exits 1, naming it, and writes nothing" {
    assemble TRAVEL_APP_CONFIG='{not json'
    [ "$status" -eq 1 ]
    [[ "$output" == *TRAVEL_APP_CONFIG* ]]
    [ ! -e "$OUT" ]
}

@test "an invalid per-block value exits 1, naming the key, and leaves an existing file alone" {
    printf 'previous\n' >"$OUT"
    assemble RELAY_URL='not a url'
    [ "$status" -eq 1 ]
    [[ "$output" == *relay* ]]
    [ "$(cat "$OUT")" = previous ]
}

@test "no output path is a usage error" {
    run env -i PATH="$PATH" HOME="$HOME" "$SCRIPT"
    [ "$status" -eq 2 ]
    [[ "$output" == *sage* ]]
}
