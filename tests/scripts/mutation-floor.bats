#!/usr/bin/env bats
# scripts/gates/mutation-floor, also `pnpm test:mutate`: the `core` mutation score against the
# floor in .ai/mutation-floor.json (BUILD 5.6 "mutation" row; BUILD 8 stage 6 step 1.3; residue
# R-05). v0.1 is record-only (BUILD v52): "no floor yet" is exit 0, not a red result.
#
# Behavior pinned here:
#   - reads .ai/mutation-floor.json ({floor: number|null, blocking: bool}); missing -> exit 1
#   - floor null                -> prints the score and "no floor yet", exit 0
#   - floor set, blocking false -> exit 0 above or below; below adds a line with "below the floor"
#   - floor set, blocking true  -> exit 0 at or above the floor, exit 1 below it
#   - every non-error case prints, on stdout, exactly one line
#       mutation-floor: score <s> floor <f|none>
# Seams (so these tests run no mutation tool):
#   TRIP_MUTATION_SCORE=<number>     skip the run and use this score
#   TRIP_MUTATION_FLOOR_FILE=<path>  read this floor file instead of the repo's
# Stubbed pnpm/npx/npm/stryker on PATH record any call, proving the score seam skips the run.

bats_require_minimum_version 1.5.0

setup() {
    # Strip every inherited GIT_* (lefthook's GIT_DIR once sent a test's git into the real repo).
    local v
    for v in $(compgen -e | grep '^GIT_' || true); do unset "$v"; done
    unset LEFTHOOK LEFTHOOK_EXCLUDE TRIP_MUTATION_SCORE TRIP_MUTATION_FLOOR_FILE
    export GIT_CONFIG_NOSYSTEM=1 GIT_PASSTHROUGH=true

    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    FIX="$BATS_TEST_TMPDIR/fixtures"
    mkdir -p "$REPO/scripts/gates" "$REPO/.ai" "$REPO/packages/core" "$STUBS" "$FIX"
    [ -f "$ROOT/scripts/gates/mutation-floor" ]
    [ -x "$ROOT/scripts/gates/mutation-floor" ]
    cp "$ROOT/scripts/gates/mutation-floor" "$REPO/scripts/gates/"
    for t in pnpm npx npm stryker; do
        printf '#!/usr/bin/env bash\necho "%s $*" >>"$STUB_RUNS"\nexit 97\n' "$t" >"$STUBS/$t"
        chmod +x "$STUBS/$t"
    done
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs"
    git -C "$REPO" init -q
    cd "$REPO"
}

# floor_file <path> <floor-json> <blocking-json>
floor_file() { jq -n --argjson f "$2" --argjson b "$3" '{floor: $f, blocking: $b}' >"$1"; }

# gate <score> [floor-json blocking-json]: runs the gate on a fixture floor file through both seams.
gate() {
    if (($# > 1)); then floor_file "$FIX/floor.json" "$2" "$3"; fi
    TRIP_MUTATION_SCORE=$1 TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" scripts/gates/mutation-floor
}

# The machine-greppable line must appear exactly once on stdout.
assert_score_line() {
    [ "$(grep -cxF "$1" <<<"$output")" -eq 1 ]
    [ "$(grep -c '^mutation-floor: score ' <<<"$output")" -eq 1 ]
}

# --- the floor file ---------------------------------------------------------------------------

@test "missing .ai/mutation-floor.json (no file seam) is a setup error: exit 1, no score line" {
    run --separate-stderr env TRIP_MUTATION_SCORE=70 scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "a TRIP_MUTATION_FLOOR_FILE naming a missing file is a setup error: exit 1, no score line" {
    run --separate-stderr env TRIP_MUTATION_SCORE=70 TRIP_MUTATION_FLOOR_FILE="$FIX/nope.json" \
        scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "with no file seam it reads the repo's .ai/mutation-floor.json" {
    floor_file .ai/mutation-floor.json 50 true
    run --separate-stderr env TRIP_MUTATION_SCORE=40 scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    assert_score_line "mutation-floor: score 40 floor 50"
}

@test "TRIP_MUTATION_FLOOR_FILE overrides the repo's floor file" {
    floor_file .ai/mutation-floor.json null false
    run --separate-stderr gate 40 50 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    assert_score_line "mutation-floor: score 40 floor 50"
}

@test "the repo's own .ai/mutation-floor.json (null floor) passes: record-only v0.1 is not red" {
    cp "$ROOT/.ai/mutation-floor.json" .ai/
    run --separate-stderr env TRIP_MUTATION_SCORE=61.2 scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 61.2 floor none"
}

# --- the score seam ---------------------------------------------------------------------------

@test "TRIP_MUTATION_SCORE skips the mutation run: no pnpm/npx/npm/stryker call" {
    run --separate-stderr gate 70 null false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    [ ! -e "$STUB_RUNS" ]
    assert_score_line "mutation-floor: score 70 floor none"
}

@test "is no longer the fail-closed placeholder" {
    run grep -qF 'not built yet' scripts/gates/mutation-floor
    [ "$status" -eq 1 ]
}

# --- floor: null ------------------------------------------------------------------------------

@test "floor null: exit 0, prints the score and 'no floor yet'" {
    run --separate-stderr gate 73.5 null false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    [[ "$output$stderr" == *"no floor yet"* ]]
    assert_score_line "mutation-floor: score 73.5 floor none"
}

@test "floor null with blocking true still exits 0 (nothing to block on yet)" {
    run --separate-stderr gate 10 null true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    [[ "$output$stderr" == *"no floor yet"* ]]
    assert_score_line "mutation-floor: score 10 floor none"
}

# --- floor set, blocking: false ---------------------------------------------------------------

@test "non-blocking, above the floor: exit 0, score vs floor, no warning" {
    run --separate-stderr gate 80 60 false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 80 floor 60"
    [[ "$output$stderr" != *"below the floor"* ]]
}

@test "non-blocking, below the floor: exit 0 with a 'below the floor' warning line" {
    run --separate-stderr gate 40 60 false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 40 floor 60"
    [[ "$output$stderr" == *"below the floor"* ]]
}

# --- floor set, blocking: true ----------------------------------------------------------------

@test "blocking, above the floor: exit 0, no warning" {
    run --separate-stderr gate 80 60 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 80 floor 60"
    [[ "$output$stderr" != *"below the floor"* ]]
}

@test "blocking, exactly at the floor: exit 0" {
    run --separate-stderr gate 60 60 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 60 floor 60"
}

@test "blocking, below the floor: exit 1, still prints the score line and 'below the floor'" {
    run --separate-stderr gate 40 60 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    assert_score_line "mutation-floor: score 40 floor 60"
    [[ "$output$stderr" == *"below the floor"* ]]
}

@test "blocking compares fractional scores exactly: 59.9 under a floor of 60 blocks" {
    run --separate-stderr gate 59.9 60 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    assert_score_line "mutation-floor: score 59.9 floor 60"
}

@test "blocking compares fractional floors exactly: 60.5 over a floor of 60.25 passes" {
    run --separate-stderr gate 60.5 60.25 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 60.5 floor 60.25"
}
