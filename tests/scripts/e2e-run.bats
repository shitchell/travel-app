#!/usr/bin/env bats
# scripts/e2e/run (residue C10-10, R-10; `.ai/reports/c10-contract.md`): the integration suite's
# entry point. With --cli it hands the CLI to the race test; without it, it builds its own CLI from
# the travel-app tree it sits in (the release form). The race test itself is race-test.bats'; here
# `run` sits in a copy of the tree beside a recording race-test stub (a real race waits its default
# 30 s pause, which `run` does not pass through), and `pnpm` is a recording stub on PATH.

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
    --result) printf '{"result": "pass"}\n' >"$2" ;;
    esac
    shift
done
exit "${RACE_STUB_EXIT:-0}"
STUB
    export RACE_STUB_ARGS="$T/race-args" RACE_STUB_CLI="$T/race-cli"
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
