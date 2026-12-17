#!/usr/bin/env bats
# scripts/e2e/run (residue C10-10, R-10; `.ai/reports/c10-contract.md`): the integration suite's
# entry point. With --cli it hands the CLI to the race test; without it, it builds its own CLI from
# the travel-app tree it sits in (the release form). The race test itself is race-test.bats'; here
# `run` sits in a copy of the tree beside a recording race-test stub (a real race waits its default
# 30 s pause, which `run` does not pass through), and `pnpm` is a recording stub on PATH.
#
# C21 (C21-06, the CLI contract assumed by the cases at the end of this file):
#   run [--suite all|race|broker] [--cli <trip cli>] [--broker-suite <file>] [--schema-dir <dir>]
#       [--result <file>] [<e2e checkout>]
#   - --suite defaults to all: the race test, then scripts/e2e/broker-suite (bash, beside `run`),
#     both always run. Any other --suite value is exit 2 (usage), nothing run.
#   - The checkout is required unless --suite broker; --suite broker never runs the race test.
#   - broker-suite gets --cli <cli>, --result <file>.broker.json, and --suite-bundle <file> (given
#     --broker-suite; the bundled form) or --tree <root> (no --cli; the release form), and
#     --schema-dir <dir> when there is one (given, or the tree's schema/ in the release form).
#   - <file> after a run of both: the race's object plus {suites: {race: pass|fail, broker:
#     pass|fail}, broker: <the broker result object>, result: pass iff both pass}. With --suite
#     broker, <file> is the broker result alone.
#   - Exit: 0 when every suite run passed, else 1; 2 on usage.
#   Here a recording broker-suite stub sits beside the race-test stub; both append their name to
#   $SUITE_ORDER so the order is observable.

load fixtures/c10/helpers

setup_file() { c10_bundle_cli; }

setup() {
    c10_git_env
    # A travel-app tree: the real scripts/e2e/run, the schema, a race-test stub that records its
    # arguments (one per line), whether its --cli file exists, and writes --result.
    TA="$T/ta"
    mkdir -p "$TA/scripts/e2e"
    cp "$ROOT/scripts/e2e/run" "$TA/scripts/e2e/run"
    cp -R "$ROOT/schema" "$TA/schema"
    cat >"$TA/scripts/e2e/race-test" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$RACE_STUB_ARGS"
while (($#)); do
    case $1 in
    --cli) [[ -s $2 ]] && echo present >"$RACE_STUB_CLI" ;;
    --result)
        r=pass
        [[ ${RACE_STUB_EXIT:-0} == 0 ]] || r=fail
        printf '{"run": "stub", "checks": {"race-converged": "%s"}, "result": "%s"}\n' "$r" "$r" \
            >"$2"
        ;;
    esac
    shift
done
echo race >>"$SUITE_ORDER"
exit "${RACE_STUB_EXIT:-0}"
STUB
    export RACE_STUB_ARGS="$T/race-args" RACE_STUB_CLI="$T/race-cli"
    # A broker-suite stub (C21-06) recording its arguments the same way; it writes --result as a
    # broker result object (pass, or fail with BROKER_STUB_EXIT non-zero).
    cat >"$TA/scripts/e2e/broker-suite" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$BROKER_STUB_ARGS"
while (($#)); do
    case $1 in
    --result)
        r=pass
        [[ ${BROKER_STUB_EXIT:-0} == 0 ]] || r=fail
        printf '{"seed": 7, "checks": {"sequence-count": "%s"}, "result": "%s"}\n' "$r" "$r" >"$2"
        ;;
    esac
    shift
done
echo broker >>"$SUITE_ORDER"
exit "${BROKER_STUB_EXIT:-0}"
STUB
    export BROKER_STUB_ARGS="$T/broker-args" SUITE_ORDER="$T/suite-order"
    BUNDLE="$T/broker-suite.mjs"
    printf '// a suite bundle stand-in\n' >"$BUNDLE"
    # A recording pnpm: each call's working directory and arguments; the bundle call writes its
    # --outfile from the real bundled CLI.
    mkdir -p "$T/stubs"
    cat >"$T/stubs/pnpm" <<'STUB'
#!/usr/bin/env bash
printf '%s %s\n' "$PWD" "$*" >>"$PNPM_CALLS"
flag=
for a in "$@"; do
    [[ $flag == --outfile ]] && cp "$REAL_CLI" "$a"
    flag=$a
done
exit 0
STUB
    chmod +x "$T/stubs/pnpm"
    export PATH="$T/stubs:$PATH" PNPM_CALLS="$T/pnpm-calls" REAL_CLI="$CLI"
    # The e2e checkout: a repo with a bare origin.
    CHECKOUT="$T/checkout"
    git init -q --bare -b main "$T/e2e.git"
    git init -q -b main "$CHECKOUT"
    c10_identity "$CHECKOUT"
    printf 'e2e sandbox\n' >"$CHECKOUT/README.md"
    git -C "$CHECKOUT" add -A
    git -C "$CHECKOUT" commit -q --no-verify -m init
    git -C "$CHECKOUT" remote add origin "$T/e2e.git"
}

# race_arg <flag>: the value the race test got for <flag>, or nothing.
race_arg() {
    local flag= a
    while IFS= read -r a; do
        [[ $flag == "$1" ]] && { printf '%s\n' "$a"; return 0; }
        flag=$a
    done <"$RACE_STUB_ARGS"
}

# broker_arg <flag>: the value the broker-suite stub got for <flag>, or nothing.
broker_arg() {
    local flag= a
    while IFS= read -r a; do
        [[ $flag == "$1" ]] && { printf '%s\n' "$a"; return 0; }
        flag=$a
    done <"$BROKER_STUB_ARGS"
}

@test "with --cli and --schema-dir: the race test gets them, --repo <checkout> and --result; nothing is built" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --schema-dir "$SCHEMA" --result "$T/result.json" \
        "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(race_arg --cli)" = "$CLI" ]
    [ "$(race_arg --schema-dir)" = "$SCHEMA" ]
    [ "$(race_arg --repo)" = "$CHECKOUT" ]
    [ "$(race_arg --result)" = "$T/result.json" ]
    [ "$(jq -r .result "$T/result.json")" = pass ]
    [ ! -e "$PNPM_CALLS" ]
}

@test "exits with the race test's status" {
    export RACE_STUB_EXIT=1
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --schema-dir "$SCHEMA" "$CHECKOUT"
    [ "$status" -eq 1 ]
    [ "$(race_arg --repo)" = "$CHECKOUT" ]
}

@test "without --cli (the release form): pnpm install --frozen-lockfile, then the bundle command, in the tree; the race test gets that CLI and the tree's schema" {
    run bash "$TA/scripts/e2e/run" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(wc -l <"$PNPM_CALLS")" -eq 2 ]
    [ "$(sed -n 1p "$PNPM_CALLS")" = "$TA install --frozen-lockfile" ]
    second=$(sed -n 2p "$PNPM_CALLS")
    [[ $second == "$TA --filter @trip/cli run bundle --outfile "* ]]
    outfile=${second#"$TA --filter @trip/cli run bundle --outfile "}
    [ -n "$outfile" ]
    [ "$(race_arg --cli)" = "$outfile" ]
    [ "$(cat "$RACE_STUB_CLI")" = present ]
    [ "$(race_arg --schema-dir)" = "$TA/schema" ]
    [ "$(race_arg --repo)" = "$CHECKOUT" ]
}

@test "usage: no checkout argument is exit 2, and the race test does not run" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --schema-dir "$SCHEMA"
    [ "$status" -eq 2 ]
    [ ! -e "$RACE_STUB_ARGS" ]
    [ ! -e "$PNPM_CALLS" ]
}

# --- C21-06: run composes the race test and the broker suite ---

@test "default --suite all: the race test runs, then the broker suite, and run exits 0 when both pass" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE" --schema-dir "$SCHEMA" \
        --result "$T/result.json" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$SUITE_ORDER")" = "$(printf 'race\nbroker')" ]
    [ "$(race_arg --result)" = "$T/result.json" ]
    [ "$(broker_arg --cli)" = "$CLI" ]
    [ "$(broker_arg --result)" = "$T/result.json.broker.json" ]
}

@test "a red race test still runs the broker suite, and run exits 1" {
    export RACE_STUB_EXIT=1
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE" --schema-dir "$SCHEMA" \
        --result "$T/result.json" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(cat "$SUITE_ORDER")" = "$(printf 'race\nbroker')" ]
    [ "$(jq -r .suites.race "$T/result.json")" = fail ]
    [ "$(jq -r .suites.broker "$T/result.json")" = pass ]
    [ "$(jq -r .result "$T/result.json")" = fail ]
}

@test "a red broker suite after a green race: run exits 1 and the merged result is fail" {
    export BROKER_STUB_EXIT=1
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE" --schema-dir "$SCHEMA" \
        --result "$T/result.json" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(cat "$SUITE_ORDER")" = "$(printf 'race\nbroker')" ]
    [ "$(jq -r .suites.race "$T/result.json")" = pass ]
    [ "$(jq -r .suites.broker "$T/result.json")" = fail ]
    [ "$(jq -r .result "$T/result.json")" = fail ]
}

@test "the merged result keeps the race's own keys and checks, and adds suites and the broker result" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE" --schema-dir "$SCHEMA" \
        --result "$T/result.json" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(jq -r .run "$T/result.json")" = stub ]
    [ "$(jq -r '.checks["race-converged"]' "$T/result.json")" = pass ]
    [ "$(jq -c .suites "$T/result.json")" = '{"race":"pass","broker":"pass"}' ]
    [ "$(jq -c .broker "$T/result.json")" = \
        '{"seed":7,"checks":{"sequence-count":"pass"},"result":"pass"}' ]
    [ "$(jq -r .result "$T/result.json")" = pass ]
}

@test "--suite race: only the race test runs; the broker suite does not" {
    run bash "$TA/scripts/e2e/run" --suite race --cli "$CLI" --schema-dir "$SCHEMA" \
        --result "$T/result.json" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(race_arg --repo)" = "$CHECKOUT" ]
    [ ! -e "$BROKER_STUB_ARGS" ]
    [ "$(cat "$SUITE_ORDER")" = race ]
}

@test "--suite broker: needs no checkout, does not run the race test, and the result is the broker's alone" {
    run bash "$TA/scripts/e2e/run" --suite broker --cli "$CLI" --broker-suite "$BUNDLE" \
        --result "$T/result.json"
    echo "$output"
    [ "$status" -eq 0 ]
    [ ! -e "$RACE_STUB_ARGS" ]
    [ "$(cat "$SUITE_ORDER")" = broker ]
    [ "$(broker_arg --suite-bundle)" = "$BUNDLE" ]
    [ "$(jq -r .seed "$T/result.json")" = 7 ]
    [ "$(jq -r .result "$T/result.json")" = pass ]
    [ "$(jq -r 'has("suites")' "$T/result.json")" = false ]
}

@test "--suite broker exits with the broker suite's failure as 1" {
    export BROKER_STUB_EXIT=3
    run bash "$TA/scripts/e2e/run" --suite broker --cli "$CLI" --broker-suite "$BUNDLE"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(cat "$SUITE_ORDER")" = broker ]
}

@test "the bundled form (--cli, --broker-suite) hands the broker suite --suite-bundle, not --tree" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE" --schema-dir "$SCHEMA" \
        "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(broker_arg --suite-bundle)" = "$BUNDLE" ]
    [ "$(broker_arg --cli)" = "$CLI" ]
    ! grep -qx -- --tree "$BROKER_STUB_ARGS"
}

@test "the bundled form hands the broker suite the --schema-dir it was given (C21 F5)" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE" --schema-dir "$SCHEMA" \
        "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(broker_arg --schema-dir)" = "$SCHEMA" ]
}

@test "the release form hands the broker suite the tree's schema/ (C21 F5)" {
    run bash "$TA/scripts/e2e/run" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(broker_arg --schema-dir)" = "$TA/schema" ]
}

@test "the release form (no --cli) hands the broker suite --tree <root> and the built CLI, still with two pnpm calls" {
    run bash "$TA/scripts/e2e/run" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(broker_arg --tree)" = "$TA" ]
    [ "$(broker_arg --cli)" = "$(race_arg --cli)" ]
    ! grep -qx -- --suite-bundle "$BROKER_STUB_ARGS"
    [ "$(wc -l <"$PNPM_CALLS")" -eq 2 ]
}

@test "usage: a bad --suite value is exit 2 and runs neither suite" {
    run bash "$TA/scripts/e2e/run" --suite nightly --cli "$CLI" --broker-suite "$BUNDLE" \
        --schema-dir "$SCHEMA" "$CHECKOUT"
    echo "$output"
    [ "$status" -eq 2 ]
    [ ! -e "$RACE_STUB_ARGS" ]
    [ ! -e "$BROKER_STUB_ARGS" ]
}

@test "usage: the default suite without a checkout runs neither suite" {
    run bash "$TA/scripts/e2e/run" --cli "$CLI" --broker-suite "$BUNDLE"
    [ "$status" -eq 2 ]
    [ ! -e "$RACE_STUB_ARGS" ]
    [ ! -e "$BROKER_STUB_ARGS" ]
}
