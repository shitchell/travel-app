#!/usr/bin/env bats
# The LIVE protected-path list for v0 (the owner's direction, travel-data
# docs/design/DECISIONS-v16.md §Owner review of the stage-1 GVP library): it lists no path, so
# machinery merges to main freely, while guiding .gvp/ elements still need an approval.
# The other approval suites use tests/approval/fixtures/protected-paths instead.

load approval-helpers

LIVE="$GATE_SRC/scripts/gates/protected-paths"

# seed_live_main: seed_main, but with the live protected-path list installed instead of the fixture.
seed_live_main() {
    install_gate
    cp "$LIVE" scripts/gates/protected-paths
    base_files
    commit 'chore: seed'
    git push -q --no-verify -u origin main
}

setup() {
    gate_setup
}

@test "live list (a): the live protected-path list holds no path pattern, only comments and blanks" {
    [ -f "$LIVE" ] && [ ! -L "$LIVE" ]
    run grep -v -E '^[[:space:]]*(#|$)' "$LIVE"
    echo "pattern lines: $output"
    [ "$status" -eq 1 ]
    [ -z "$output" ]
}

@test "live list (b): a machinery-only branch merged and pushed to main through lefthook passes with no approval" {
    seed_live_main
    lefthook install >/dev/null
    chunk chunk/1-machinery
    put .claude/hooks/x 'hook'
    put scripts/gates/x 'gate'
    printf '\n# a machinery edit\n' >>lefthook.yml
    commit 'chore: machinery'
    merge_chunk chunk/1-machinery
    [ ! -e "$(git rev-parse --git-path approval-branches)" ]
    [ -z "$(git for-each-ref refs/approvals)" ]
    run git push origin main
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"approval-check: pass"* ]]
    [ "$(git --git-dir="$ORIGIN" rev-parse main)" = "$(git rev-parse main)" ]
    grep -q "ci-checks" "$CI_RUNS"
}

@test "live list (c): a non-Decision .gvp element changed with no record is still refused (no-record)" {
    seed_live_main
    chunk chunk/2-gvp
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    commit 'feat: guiding principle'
    # The driver's poll (--matches) still waits for a record, too.
    run --separate-stderr scripts/gates/approval-check --matches chunk/2-gvp
    [ "$status" -eq 1 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: no-record" ]
    merge_chunk chunk/2-gvp
    branches_file chunk/2-gvp
    check_range
    reason_is no-record
}
