#!/usr/bin/env bats
# scripts/e2e/r3-converged.jq (issue #15): race-test's `r3-converged` predicate, run as
#   jq -e --slurpfile r1 <r1.json> -f scripts/e2e/r3-converged.jq <r3.json>
# exit 0 = converged, 1 = not (any other exit is a filter error, not a verdict). R3 converges
# EITHER (a) rejected as non-fast-forward on attempt 0, reset, then pushed or nothing-to-fold; OR
# (b) one attempt, committed, finished nothing-to-fold because its fold commit was byte-identical
# to R1's pushed one: R3's main is non-null and equals R1's main, and R1 pushed. R1's report may be
# missing (here /dev/null, so $r1 is []): then only (a) can pass.
#
# Fixtures (fixtures/race-r3/) follow fold-push's report shape (its `finish`, `add`, `record`).
# r1-pushed.json and r3-identical-commit-nothing-to-fold.json carry CI run 48402486844 attempt 1's
# recorded values (result, main, bundleCommit, R1's "fetch first" then resetTo 0fed7cd…, R3's one
# attempt at head 0fed7cd… with foldRan 6/6, applyOps 5/0, committed, push "nothing-to-fold");
# the seed sha, bundle versions and bytes, file counts and push messages are filled in. The other
# fixtures are the non-converged variants the spec names.

bats_require_minimum_version 1.5.0

ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
FILTER="$ROOT/scripts/e2e/r3-converged.jq"
FIX="$ROOT/tests/scripts/fixtures/race-r3"
R1="$FIX/r1-pushed.json"
R1_FAILED="$FIX/r1-pushed-fetch-back-failed.json"
IDENTICAL="$FIX/r3-identical-commit-nothing-to-fold.json"
REJECTED="$FIX/r3-rejected-then-converged.json"

# converged <r1 report> <r3 report>: runs the filter as race-test does. The filter must exist, so
# a "not converged" test can't pass on jq's missing-file error.
converged() {
    [ -f "$FILTER" ] || {
        echo "missing filter: $FILTER"
        return 1
    }
    run jq -e --slurpfile r1 "$1" -f "$FILTER" "$2"
    echo "jq exit $status: $output"
}

# The race-test predicate before issue #15, verbatim from scripts/e2e/race-test (lines 264-267).
OLD_PREDICATE='(.attempts | length) >= 2
    and (.attempts[0].push | type == "object" and .rejected == "non-fast-forward")
    and ([.attempts[].resetTo // empty] | length) > 0
    and (.result == "pushed" or .result == "nothing-to-fold")'

# --- (a) rejected-then-converged, unchanged ---

@test "shape a: rejected as non-fast-forward, reset, then nothing-to-fold converges" {
    converged "$R1" "$REJECTED"
    [ "$status" -eq 0 ]
}

@test "shape a: rejected, reset, then pushed converges" {
    jq '.result = "pushed" | .attempts[-1].push = "pushed"' "$REJECTED" >"$BATS_TEST_TMPDIR/r3.json"
    converged "$R1" "$BATS_TEST_TMPDIR/r3.json"
    [ "$status" -eq 0 ]
}

@test "shape a: converges with R1's report missing" {
    converged /dev/null "$REJECTED"
    [ "$status" -eq 0 ]
}

@test "shape a: converges even when R1 did not push (R1 is only read for shape b)" {
    converged "$R1_FAILED" "$REJECTED"
    [ "$status" -eq 0 ]
}

@test "shape a denied: rejected and reset, but the result is failed" {
    converged "$R1" "$FIX/r3-rejected-then-failed.json"
    [ "$status" -eq 1 ]
}

@test "shape a denied: two attempts but attempt 0 was rejected as fetch first, not non-fast-forward" {
    jq '.attempts[0].push.rejected = "fetch first"' "$REJECTED" >"$BATS_TEST_TMPDIR/r3.json"
    converged /dev/null "$BATS_TEST_TMPDIR/r3.json"
    [ "$status" -eq 1 ]
}

@test "shape a denied: rejected but no attempt carries resetTo" {
    jq 'del(.attempts[].resetTo)' "$REJECTED" >"$BATS_TEST_TMPDIR/r3.json"
    converged /dev/null "$BATS_TEST_TMPDIR/r3.json"
    [ "$status" -eq 1 ]
}

# --- (b) identical-commit single-attempt nothing-to-fold, new ---

@test "shape b: CI run 48402486844's identical-commit nothing-to-fold under R1's pushed main converges" {
    converged "$R1" "$IDENTICAL"
    [ "$status" -eq 0 ]
}

@test "shape b denied: R3's main differs from R1's main" {
    converged "$R1" "$FIX/r3-nothing-to-fold-main-differs.json"
    [ "$status" -eq 1 ]
}

@test "shape b denied: R1 did not push (result failed), though its main equals R3's" {
    [ "$(jq -r .main "$R1_FAILED")" = "$(jq -r .main "$IDENTICAL")" ]
    converged "$R1_FAILED" "$IDENTICAL"
    [ "$status" -eq 1 ]
}

@test "shape b denied: R1's report is missing" {
    converged /dev/null "$IDENTICAL"
    [ "$status" -eq 1 ]
}

@test "shape b denied: both mains null do not count as equal" {
    jq '.main = null' "$R1" >"$BATS_TEST_TMPDIR/r1.json"
    jq '.main = null' "$IDENTICAL" >"$BATS_TEST_TMPDIR/r3.json"
    converged "$BATS_TEST_TMPDIR/r1.json" "$BATS_TEST_TMPDIR/r3.json"
    [ "$status" -eq 1 ]
}

@test "shape b denied: a single-attempt failed result whose main equals R1's" {
    converged "$R1" "$FIX/r3-single-attempt-failed.json"
    [ "$status" -eq 1 ]
}

@test "shape b denied: single-attempt nothing-to-fold that committed nothing" {
    converged "$R1" "$FIX/r3-nothing-to-fold-uncommitted.json"
    [ "$status" -eq 1 ]
}

@test "shape b denied: attempt 0's push is not nothing-to-fold" {
    jq '.attempts[0].push = "pushed"' "$IDENTICAL" >"$BATS_TEST_TMPDIR/r3.json"
    converged "$R1" "$BATS_TEST_TMPDIR/r3.json"
    [ "$status" -eq 1 ]
}

@test "shape b denied: two unrejected attempts ending nothing-to-fold (not exactly one attempt)" {
    jq '.attempts = [.attempts[0], .attempts[0]]' "$IDENTICAL" >"$BATS_TEST_TMPDIR/r3.json"
    converged "$R1" "$BATS_TEST_TMPDIR/r3.json"
    [ "$status" -eq 1 ]
}

# --- the bite, and the wiring ---

@test "bite: the old predicate fails the identical-commit fixture; the new filter passes it" {
    run jq -e "$OLD_PREDICATE" "$IDENTICAL"
    echo "old predicate: exit $status: $output"
    [ "$status" -eq 1 ]
    # The copy is live, not vacuous: the old predicate still passes shape a.
    run jq -e "$OLD_PREDICATE" "$REJECTED"
    [ "$status" -eq 0 ]
    converged "$R1" "$IDENTICAL"
    [ "$status" -eq 0 ]
}

@test "race-test runs the r3-converged check through scripts/e2e/r3-converged.jq with R1's report" {
    grep -q 'r3-converged\.jq' "$ROOT/scripts/e2e/race-test"
    grep -q -- '--slurpfile r1' "$ROOT/scripts/e2e/race-test"
}
