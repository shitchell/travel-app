#!/usr/bin/env bats
# scripts/gates/outside-sends, the outside-sends list vs the CSP allowlist (gate row
# `outside-sends`; DESIGN 10, 10.2; design:D87, design:D213; L0 ruling C16-R6; residue R-04).
#
#   outside-sends [--list <list.json>] [<config.json>...]
#       Validates the list against schema/outside-sends.json, then, for each config (validated by
#       schema/deploy-config.json, defaults applied), builds its allowlist with the built-in
#       plugins and checks every host traces to a key some list entry's `hosts` names. With no
#       config arguments: the empty config {} and tests/fixtures/deploy/example-config.json.
#       --list defaults to defaults/outside-sends.json.
# Exit: 0 every host covered; 1 an uncovered host (stderr names the host and its key), an invalid
#   or missing list or config (stderr names the file); 2 bad usage.
#
# R-04's four per-source cases are unit tests (packages/app/src/deploy/outside-sends.test.ts); here
# one bite per path through the script. The script runs in place; files are in $BATS_TEST_TMPDIR.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    GATE="$ROOT/scripts/gates/outside-sends"
    LIST="$ROOT/defaults/outside-sends.json"
    T="$BATS_TEST_TMPDIR"
}

gate() {
    run --separate-stderr "$GATE" "$@"
    echo "status: $status"
    echo "stdout: $output"
    echo "stderr: $stderr"
}

# list_without <key> <out>: a copy of the default list with <key> removed from every entry's hosts.
list_without() {
    jq --arg k "$1" 'map(.hosts |= map(select(. != $k)))' "$LIST" >"$2"
}

@test "header: keeps its Gate/Trigger/Defends/Met when/Out of scope/Cap/Threshold lines" {
    for k in 'Gate: outside-sends' 'Trigger:' 'Defends against:' 'Met when:' 'Out of scope:' 'Cap:' 'Threshold:'; do
        grep -qE "^# $k" "$GATE"
    done
}

@test "header: is no longer the not-built-yet placeholder" {
    run grep -qF 'not built yet' "$GATE"
    [ "$status" -eq 1 ]
}

@test "the default list covers the empty and the example config: exit 0" {
    gate
    [ "$status" -eq 0 ]
}

@test "an explicit config the default list covers (extraHosts and a plugin host) passes" {
    printf '{"extraHosts":["https://extra.example.net"],"plugins":[{"package":"@trip/core-plugins","hosts":["https://plugin.example.net"]}]}\n' >"$T/c.json"
    gate "$T/c.json"
    [ "$status" -eq 0 ]
}

@test "bite: a CSP host the list doesn't name (extraHosts, its key removed from a list copy) fails, naming host and key" {
    list_without extraHosts "$T/list.json"
    printf '{"extraHosts":["https://unlisted.example.net"]}\n' >"$T/c.json"
    gate --list "$T/list.json" "$T/c.json"
    [ "$status" -eq 1 ]
    [[ $stderr == *"https://unlisted.example.net"* ]]
    [[ $stderr == *"extraHosts"* ]]
}

@test "bite: with no config arguments, the default configs are checked (the source adapter's host, its key removed)" {
    list_without source "$T/list.json"
    gate --list "$T/list.json"
    [ "$status" -eq 1 ]
    [[ $stderr == *"https://api.github.com"* ]]
    [[ $stderr == *"source"* ]]
}

@test "an invalid config fails, naming the file" {
    printf '{"v":1,"bogusKey":true}\n' >"$T/bad-config.json"
    gate "$T/bad-config.json"
    [ "$status" -eq 1 ]
    [[ $stderr == *"bad-config.json"* ]]
}

@test "a list that fails schema/outside-sends.json (an entry with no party) fails, naming the file" {
    jq 'map(del(.party))' "$LIST" >"$T/bad-list.json"
    gate --list "$T/bad-list.json"
    [ "$status" -eq 1 ]
    [[ $stderr == *"bad-list.json"* ]]
}

@test "a missing list file fails, naming it" {
    gate --list "$T/missing-list.json"
    [ "$status" -eq 1 ]
    [[ $stderr == *"missing-list.json"* ]]
}

@test "usage: an unknown option exits 2" {
    gate --bogus
    [ "$status" -eq 2 ]
}

@test "usage: --list with no file exits 2" {
    gate --list
    [ "$status" -eq 2 ]
}

@test "the gate is flipped on in .ai/gates-active.json (C16 activates it)" {
    [ "$(jq -r '.gates["outside-sends"].active' "$ROOT/.ai/gates-active.json")" = true ]
}
