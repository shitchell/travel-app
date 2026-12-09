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

@test "usage: no --repo is exit 2, and nothing is pushed" {
    run bash "$RACE_TEST" --cli "$CLI" --schema-dir "$SCHEMA" --result "$RESULT"
    [ "$status" -eq 2 ]
    [ "$(git -C "$ORIGIN" for-each-ref --format='%(refname)' refs/heads)" = refs/heads/main ]
}
