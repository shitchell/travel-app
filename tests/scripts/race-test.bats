#!/usr/bin/env bats
# scripts/e2e/race-test (residue C10-10; `.ai/reports/c10-contract.md`; BUILD §4.5; spike 1 §4):
# the push race driven in one job against a bare origin, asserted through its --result JSON and
# the origin's refs. Outside Actions the no-run check is skipped, never passed; in Actions it
# must be answered.

load fixtures/c10/helpers

RACE_TEST="$ROOT/scripts/e2e/race-test"
# The contract's fourteen check names, sorted.
CHECKS='bundle-files-equal-tip
bundle-has-every-id
bundle-parentless
c2-only-line-in-bundle
no-run-for-token-pushes
quarantine-empty
r1-fold-ran
r1-rejected-reset-refold-pushed
r3-converged
r3-fold-ran
repeated-id-once
seed-pushed
tail-empty
tip-fold-ran'

setup_file() { c10_bundle_cli; }

setup() {
    c10_git_env
    # No committer identity in HOME, and git may not guess one: race-test sets its own in every
    # clone it makes, as an Actions job has none.
    printf '[user]\n\tuseConfigOnly = true\n' >>"$HOME/.gitconfig"
    # The e2e checkout: one initial commit, its origin a bare repo.
    ORIGIN="$T/e2e.git"
    CHECKOUT="$T/checkout"
    git init -q --bare -b main "$ORIGIN"
    git init -q -b main "$CHECKOUT"
    c10_identity "$CHECKOUT"
    printf 'e2e sandbox\n' >"$CHECKOUT/README.md"
    git -C "$CHECKOUT" add -A
    git -C "$CHECKOUT" commit -q --no-verify -m init
    git -C "$CHECKOUT" remote add origin "$ORIGIN"
    git -C "$CHECKOUT" push -q origin main
    INIT=$(git -C "$CHECKOUT" rev-parse HEAD)
    RESULT="$T/result.json"
}

result() { jq -r "$@" "$RESULT"; }

@test "a full local race: exit 0; every check passes but no-run-for-token-pushes, skipped; scratch branches deleted" {
    run bash "$RACE_TEST" --cli "$CLI" --schema-dir "$SCHEMA" --repo "$CHECKOUT" \
        --pause 8 --gap 1 --settle 0 --result "$RESULT"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(result .result)" = pass ]
    # Exactly the contract's fourteen checks.
    [ "$(result '.checks | length')" -eq 14 ]
    [ "$(result '.checks | keys[]')" = "$CHECKS" ]
    [ "$(result '.checks | to_entries[] | select(.key != "no-run-for-token-pushes") | .value' |
        sort -u)" = pass ]
    [ "$(result '.checks["no-run-for-token-pushes"]')" = skipped ]
    # The seed carries c0's op line, so R1's first attempt folds and commits a real op before its
    # push is rejected (spike 1 §4's R1).
    [ "$(result '.details.r1.attempts[0].committed')" = true ]
    [ "$(result '.details.r1.attempts[0].foldRan.opLines')" -eq 1 ]
    [ "$(result '.details.r1.attempts[0].push.rejected')" = "fetch first" ]
    # R3 sat under R1's fold commit. Either it was rejected as non-fast-forward, reset, then
    # converged; or it folded in the same second as R1's last attempt, so its fold commit was
    # byte-identical to R1's pushed one and it finished nothing-to-fold on its one attempt (issue
    # #15; CI run 48402486844).
    [ "$(result '.details.r3.attempts[0].committed')" = true ]
    if [ "$(result '.details.r3.attempts | length')" -eq 1 ]; then
        [ "$(result '.details.r3.result')" = nothing-to-fold ]
        [ "$(result '.details.r3.main')" != null ]
        [ "$(result '.details.r3.main')" = "$(result '.details.r1.main')" ]
    else
        [ "$(result '.details.r3.attempts[0].push.rejected')" = non-fast-forward ]
        [ -n "$(result '[.details.r3.attempts[].resetTo // empty][0] // empty')" ]
    fi
    # Every fixture id is a clock entry, c0's included: 01JB…10 (c0), 11, 12 (c1), 13 (c2), 14 (c3).
    [ "$(result '.details.ids.clock | sort | join(" ")')" = \
        "01JB0000000000000000000010 01JB0000000000000000000011 01JB0000000000000000000012 01JB0000000000000000000013 01JB0000000000000000000014" ]
    # The fold that took all six lines (c1's id twice) applied five ops, not six.
    [ "$(result '.details.foldedAll | length')" -ge 1 ]
    [ "$(result '[.details.foldedAll[] | .applied] | unique | tostring')" = '[5]' ]
    # Outside Actions the branch is <prefix>-local-<epoch seconds>, its bundle branch beside it.
    branch=$(result .branch)
    [[ $branch =~ ^e2e-race-local-[0-9]+$ ]]
    [ "$(result .bundleBranch)" = "$branch-bundle" ]
    # On a pass the scratch branches are gone, and main was never touched.
    [ "$(git -C "$ORIGIN" for-each-ref --format='%(refname)' refs/heads)" = refs/heads/main ]
    [ "$(git -C "$ORIGIN" rev-parse refs/heads/main)" = "$INIT" ]
}

@test "not vacuous: an apply-ops that exits 0 and writes nothing fails a fold-ran check; exit 1; scratch branches kept" {
    export C10_REAL_CLI="$CLI"
    run bash "$RACE_TEST" --cli "$C10/fake-apply-ops.mjs" --schema-dir "$SCHEMA" --repo "$CHECKOUT" \
        --pause 5 --gap 1 --settle 0 --result "$RESULT"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(result .result)" = fail ]
    [ "$(result '[.checks["r1-fold-ran"], .checks["r3-fold-ran"], .checks["tip-fold-ran"]] |
        index("fail") != null')" = true ]
    # On a fail the scratch branch stays for inspection.
    branch=$(result .branch)
    [ -n "$branch" ]
    git -C "$ORIGIN" rev-parse --verify -q "refs/heads/$branch"
}

@test "in Actions with no way to list runs (gh fails): no-run-for-token-pushes is fail, not skipped; exit 1" {
    mkdir -p "$T/stubs"
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >>"%s"\necho "gh stub: no access" >&2\nexit 1\n' \
        "$T/gh-calls" >"$T/stubs/gh"
    chmod +x "$T/stubs/gh"
    export PATH="$T/stubs:$PATH" GITHUB_ACTIONS=true GITHUB_RUN_ID=555 GITHUB_RUN_ATTEMPT=1 \
        GITHUB_REPOSITORY=example/e2e
    run bash "$RACE_TEST" --cli "$CLI" --schema-dir "$SCHEMA" --repo "$CHECKOUT" \
        --pause 2 --gap 1 --settle 0 --result "$RESULT"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(result '.checks["no-run-for-token-pushes"]')" = fail ]
    [ "$(result .result)" = fail ]
    # In Actions the branch carries the run id and attempt; the runs were asked for through gh.
    [ "$(result .branch)" = e2e-race-555-1 ]
    grep -q '^api ' "$T/gh-calls"
}

# runs_stub <run id>: Actions mode with the gh-runs stub first on PATH.
runs_stub() {
    mkdir -p "$T/stubs"
    printf '#!/usr/bin/env bash\nexec bash "%s" "$@"\n' "$C10/gh-runs" >"$T/stubs/gh"
    chmod +x "$T/stubs/gh"
    export PATH="$T/stubs:$PATH" GITHUB_ACTIONS=true GITHUB_RUN_ID=$1 GITHUB_RUN_ATTEMPT=1 \
        GITHUB_REPOSITORY=example/e2e GH_RUNS_CALLS="$T/gh-calls"
}

@test "in Actions, no run listed for any query: no-run-for-token-pushes is pass" {
    runs_stub 556
    run bash "$RACE_TEST" --cli "$CLI" --schema-dir "$SCHEMA" --repo "$CHECKOUT" \
        --pause 2 --gap 1 --settle 0 --result "$RESULT"
    echo "$output"
    [ "$(result '.checks["no-run-for-token-pushes"]')" = pass ]
    # Both scratch branches and the pushed shas were asked about, each answered 0.
    grep -qxF 'api repos/example/e2e/actions/runs?branch=e2e-race-556-1' "$T/gh-calls"
    grep -qxF 'api repos/example/e2e/actions/runs?branch=e2e-race-556-1-bundle' "$T/gh-calls"
    [ "$(result '[.details.runs[]] | length')" -ge 3 ]
    [ "$(result '[.details.runs[]] | unique | tostring')" = '[0]' ]
}

@test "in Actions, a run listed for the race branch: no-run-for-token-pushes is fail; result fail; exit 1" {
    runs_stub 557
    export GH_RUNS_LISTED=branch=e2e-race-557-1
    run bash "$RACE_TEST" --cli "$CLI" --schema-dir "$SCHEMA" --repo "$CHECKOUT" \
        --pause 2 --gap 1 --settle 0 --result "$RESULT"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(result '.checks["no-run-for-token-pushes"]')" = fail ]
    [ "$(result .result)" = fail ]
    [ "$(result '.details.runs["branch=e2e-race-557-1"]')" -eq 1 ]
}

@test "usage: no --repo is exit 2, and nothing is pushed" {
    run bash "$RACE_TEST" --cli "$CLI" --schema-dir "$SCHEMA" --result "$RESULT"
    [ "$status" -eq 2 ]
    [ "$(git -C "$ORIGIN" for-each-ref --format='%(refname)' refs/heads)" = refs/heads/main ]
}
