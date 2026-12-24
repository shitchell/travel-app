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

@test "the repo's own .ai/mutation-floor.json (blocking from v0.2) blocks a score far below its floor" {
    cp "$ROOT/.ai/mutation-floor.json" .ai/
    local floor
    floor=$(jq -r .floor .ai/mutation-floor.json)
    run --separate-stderr env TRIP_MUTATION_SCORE=1.5 scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    assert_score_line "mutation-floor: score 1.5 floor $floor"
}

@test "the repo's own .ai/mutation-floor.json passes a score at its floor" {
    cp "$ROOT/.ai/mutation-floor.json" .ai/
    local floor
    floor=$(jq -r .floor .ai/mutation-floor.json)
    run --separate-stderr env TRIP_MUTATION_SCORE="$floor" scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score $floor floor $floor"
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

# --- malformed floor file or score: fail closed -----------------------------------------------

@test "a string floor (\"x\") is a setup error even with blocking: exit 1, no score line" {
    run --separate-stderr gate 10 '"x"' true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "a false floor is not read as null: exit 1, no score line" {
    run --separate-stderr gate 10 false false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "a non-boolean blocking (\"yes\") is a setup error: exit 1, no score line" {
    run --separate-stderr gate 80 60 '"yes"'
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "a score of Infinity is not a finite number: exit 1, no score line" {
    run --separate-stderr gate Infinity 60 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "a score of abc is not a number: exit 1, no score line" {
    run --separate-stderr gate abc null false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

# --- the real run path (no score seam): a pnpm stub stands in for Stryker ---------------------

REPORT=reports/mutation/mutation.json

# stub_pnpm <mode>: pnpm records its call, then per mode writes $FIX/report.json as the report
# ("report"), writes nothing and exits 0 ("noreport"), or exits 3 ("fail").
stub_pnpm() {
    cat >"$STUBS/pnpm" <<STUB
#!/usr/bin/env bash
echo "pnpm \$*" >>"\$STUB_RUNS"
case $1 in
report) mkdir -p reports/mutation && cp "$FIX/report.json" $REPORT ;;
noreport) ;;
fail) exit 3 ;;
esac
STUB
    chmod +x "$STUBS/pnpm"
}

# report_with <status>...: a Stryker JSON report with one mutant per status, split over two files.
report_with() {
    printf '%s\n' "$@" | jq -R . | jq -s '{
        schemaVersion: "2", thresholds: {high: 80, low: 60},
        files: {
          "packages/core/src/a.ts": {language: "typescript", source: "",
            mutants: [.[:2][] | {id: "a", mutatorName: "M", status: .}]},
          "packages/core/src/b.ts": {language: "typescript", source: "",
            mutants: [.[2:][] | {id: "b", mutatorName: "M", status: .}]}
        }}' >"$FIX/report.json"
}

# run_gate [floor-json blocking-json]: the gate with no score seam.
run_gate() {
    floor_file "$FIX/floor.json" "${1:-null}" "${2:-false}"
    TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" scripts/gates/mutation-floor
}

@test "run: computes Stryker's mutationScore over valid mutants from the report" {
    # detected 4 (3 Killed, 1 Timeout) of valid 6 (+ Survived, NoCoverage); RuntimeError,
    # CompileError and Ignored are left out: 4/6 = 66.67.
    report_with Killed Survived Killed Timeout NoCoverage RuntimeError CompileError Ignored Killed
    stub_pnpm report
    run --separate-stderr run_gate 70 false
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    grep -qxF "pnpm exec stryker run stryker.config.mjs" "$STUB_RUNS"
    assert_score_line "mutation-floor: score 66.67 floor 70"
    [[ "$output$stderr" == *"below the floor"* ]]
}

@test "run: a computed score under a blocking floor exits 1" {
    report_with Killed Survived Killed Timeout NoCoverage RuntimeError CompileError Ignored Killed
    stub_pnpm report
    run --separate-stderr run_gate 70 true
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    assert_score_line "mutation-floor: score 66.67 floor 70"
}

@test "run: a run that exits 0 with no report fails, and a stale report is removed first" {
    mkdir -p reports/mutation
    report_with Killed Killed
    cp "$FIX/report.json" "$REPORT"
    stub_pnpm noreport
    run --separate-stderr run_gate
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [ -s "$STUB_RUNS" ]
    [ ! -e "$REPORT" ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "run: a failed Stryker run fails the gate with no score line" {
    report_with Killed Killed
    stub_pnpm fail
    run --separate-stderr run_gate
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    [[ $output != *"mutation-floor: score "* ]]
}

@test "run: a report with no valid mutants has no score: exit 1, never a NaN pass" {
    report_with RuntimeError CompileError Ignored
    stub_pnpm report
    run --separate-stderr run_gate
    echo "$output"; echo "$stderr"
    [ "$status" -eq 1 ]
    [[ $output != *"mutation-floor: score "* ]]
}

# --- v0.2: tolerance, ratchet and lower (BUILD-v55 5.6 (b)-(d); plan v0.2 C17; residue R7-14) ---
# The floor file now carries "tolerance"; with blocking true the gate exits non-zero only below
# floor - tolerance. Two write modes, both on the file TRIP_MUTATION_FLOOR_FILE names:
#   --ratchet <score>                 floor = max(floor, score); never lowers it
#   --lower <score> --reason <text>   the only way the floor falls: refused without a reason or
#                                     for a score at or above floor - tolerance; otherwise sets
#                                     floor = score and records lowered: {from, to, reason}
# Neither write mode runs the mutation tool (the stubs record any call).

# tol_file <floor-json> <blocking-json> <tolerance-json>: a v0.2 floor file with the extra keys
# the real one carries, so a write mode is seen to keep them.
tol_file() {
    jq -n --argjson f "$1" --argjson b "$2" --argjson t "$3" \
        '{floor: $f, blocking: $b, setBy: "fixture", tolerance: $t, policy: "fixture policy"}' \
        >"$FIX/floor.json"
}

# floor_mode <args...>: the gate in a write mode on the fixture floor file, no score seam.
floor_mode() { TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" scripts/gates/mutation-floor "$@"; }

# unchanged_from <copy>: the fixture floor file is byte-identical to <copy>. A refusal also runs no
# mutation tool (no $STUB_RUNS), so a gate that ignores the flags and fails on the stub is not a pass.
unchanged_from() { cmp -s "$1" "$FIX/floor.json"; }

@test "tolerance: blocking, score = floor - 0.5 (inside the tolerance) exits 0" {
    tol_file 70 true 1.0
    run --separate-stderr env TRIP_MUTATION_SCORE=69.5 TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" \
        scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 69.5 floor 70"
}

@test "tolerance: blocking, score exactly floor - tolerance is not below it: exits 0" {
    tol_file 70 true 1.0
    run --separate-stderr env TRIP_MUTATION_SCORE=69 TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" \
        scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
}

@test "tolerance: blocking, score = floor - 1.5 (past the tolerance) exits non-zero" {
    tol_file 70 true 1.0
    run --separate-stderr env TRIP_MUTATION_SCORE=68.5 TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" \
        scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    assert_score_line "mutation-floor: score 68.5 floor 70"
}

@test "ratchet: a lower score leaves floor unchanged" {
    tol_file 70 true 1.0
    run --separate-stderr floor_mode --ratchet 65
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    jq -e '.floor == 70' "$FIX/floor.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "ratchet: a higher score raises floor to it and keeps the other keys" {
    tol_file 70 true 1.0
    run --separate-stderr floor_mode --ratchet 75.5
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    jq -e '.floor == 75.5 and .blocking == true and .tolerance == 1.0 and .setBy == "fixture"
           and .policy == "fixture policy"' "$FIX/floor.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "ratchet: writes only the file TRIP_MUTATION_FLOOR_FILE names, not .ai/mutation-floor.json" {
    floor_file .ai/mutation-floor.json 50 false
    cp .ai/mutation-floor.json "$FIX/repo-copy.json"
    tol_file 70 true 1.0
    run --separate-stderr floor_mode --ratchet 80
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    jq -e '.floor == 80' "$FIX/floor.json"
    cmp -s .ai/mutation-floor.json "$FIX/repo-copy.json"
}

@test "lower: without --reason is refused and the file is unchanged" {
    tol_file 70 true 1.0
    cp "$FIX/floor.json" "$FIX/before.json"
    run --separate-stderr floor_mode --lower 65
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    [[ $stderr == *reason* ]]
    unchanged_from "$FIX/before.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "lower: an empty --reason is refused and the file is unchanged" {
    tol_file 70 true 1.0
    cp "$FIX/floor.json" "$FIX/before.json"
    run --separate-stderr floor_mode --lower 65 --reason ""
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    [[ $stderr == *reason* ]]
    unchanged_from "$FIX/before.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "lower: a score exactly at floor - tolerance (not blocking) is refused, file unchanged" {
    tol_file 70 true 1.0
    cp "$FIX/floor.json" "$FIX/before.json"
    run --separate-stderr floor_mode --lower 69 --reason "remedy chunk spent"
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    unchanged_from "$FIX/before.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "lower: a score above floor - tolerance is refused, file unchanged" {
    tol_file 70 true 1.0
    cp "$FIX/floor.json" "$FIX/before.json"
    run --separate-stderr floor_mode --lower 69.5 --reason "remedy chunk spent"
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    unchanged_from "$FIX/before.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "lower: a reason and a blocking score set floor to the score and record lowered {from, to, reason}" {
    tol_file 70 true 1.0
    run --separate-stderr floor_mode --lower 65 --reason "remedy chunk spent; see the release notes"
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    jq -e '.floor == 65
           and .lowered.from == 70 and .lowered.to == 65
           and .lowered.reason == "remedy chunk spent; see the release notes"
           and .blocking == true and .tolerance == 1.0' "$FIX/floor.json"
    [ ! -e "$STUB_RUNS" ]
}

@test "lower: afterwards the same score passes the blocking gate (it sits tolerance above the new bar)" {
    tol_file 70 true 1.0
    run --separate-stderr floor_mode --lower 65 --reason "remedy chunk spent"
    [ "$status" -eq 0 ]
    run --separate-stderr env TRIP_MUTATION_SCORE=65 TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" \
        scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
    assert_score_line "mutation-floor: score 65 floor 65"
}

# --- fix round: compare in hundredths, not raw floats (review F3) ----------------------------
# 64.01 - 1.0 is 63.010000000000005 in floating point; a score of exactly floor - tolerance must
# not block, and so must not be lowered to either.

@test "tolerance: floor 64.01, tolerance 1.0, blocking, score 63.01 (exactly floor - tolerance) exits 0" {
    tol_file 64.01 true 1.0
    run --separate-stderr env TRIP_MUTATION_SCORE=63.01 TRIP_MUTATION_FLOOR_FILE="$FIX/floor.json" \
        scripts/gates/mutation-floor
    echo "$output"; echo "$stderr"
    [ "$status" -eq 0 ]
}

@test "lower: floor 64.01, tolerance 1.0, --lower 63.01 (exactly floor - tolerance) is refused" {
    tol_file 64.01 true 1.0
    cp "$FIX/floor.json" "$FIX/before.json"
    run --separate-stderr floor_mode --lower 63.01 --reason x
    echo "$output"; echo "$stderr"
    [ "$status" -ne 0 ]
    unchanged_from "$FIX/before.json"
}
