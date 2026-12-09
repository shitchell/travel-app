#!/usr/bin/env bats
# travel-data carries the same approval gate (BUILD 6.1, "the same gate and the same parity"): a
# byte-identical copy of the generic gate files, its own lefthook.yml, ci-checks and commit-msg.
# These cases need a travel-data checkout: TRAVEL_DATA_SRC=<its root>, else they skip (CI has
# none). The full A1-A39 matrix runs against that copy with APPROVAL_GATE_SRC=<its root>.

load approval-helpers

setup() {
    [[ -n ${TRAVEL_DATA_SRC:-} ]] || skip "TRAVEL_DATA_SRC is unset (no travel-data checkout)"
    TD=$(cd "$TRAVEL_DATA_SRC" && pwd)
    [[ -e $TD/scripts/gates/approval-check ]] || skip "$TD has no approval gate yet"
}

# mode_of <file>: 755 or 644, as git records it.
mode_of() {
    if [[ -x $1 ]]; then echo 755; else echo 644; fi
}

@test "parity: travel-data's generic gate files are byte-identical, with the same modes" {
    local f bad=0
    for f in "${GATE_FILES[@]}"; do
        if ! cmp -s "$ROOT/$f" "$TD/$f"; then
            echo "differs: $f"
            bad=1
        elif [[ $(mode_of "$ROOT/$f") != "$(mode_of "$TD/$f")" ]]; then
            echo "mode differs: $f"
            bad=1
        fi
    done
    [ "$bad" -eq 0 ]
}

@test "parity: travel-data's lefthook.yml runs the same pre-push dispatcher with stdin" {
    grep -qx '      use_stdin: true' "$TD/lefthook.yml"
    grep -qx '      run: scripts/gates/pre-push' "$TD/lefthook.yml"
}

@test "parity: travel-data's lefthook.yml has pre-commit gitleaks and a commit-msg check" {
    grep -q 'gitleaks git --staged --pre-commit' "$TD/lefthook.yml"
    grep -q 'run: scripts/gates/commit-msg {1}' "$TD/lefthook.yml"
}

@test "parity: travel-data's ci.yml guidance job fetches records unforced and runs --ci" {
    grep -qF "git fetch --no-tags origin 'refs/approvals/*:refs/approvals/*'" "$TD/.github/workflows/ci.yml"
    grep -qF 'scripts/gates/approval-check --ci "$BEFORE" "$AFTER"' "$TD/.github/workflows/ci.yml"
    grep -qF 'fetch-depth: 0' "$TD/.github/workflows/ci.yml"
    ! grep -qE "fetch .*\+refs/approvals" "$TD/.github/workflows/ci.yml"
}

# ---------------------------------------------------------------- travel-data's commit-msg

msg_check() {
    printf '%s\n' "$1" >"$BATS_TEST_TMPDIR/msg"
    run --separate-stderr "$TD/scripts/gates/commit-msg" "$BATS_TEST_TMPDIR/msg"
}

@test "commit-msg (travel-data): conventional headers pass" {
    msg_check 'docs(handoff): stage 0 resume prompt v1'
    [ "$status" -eq 0 ]
    msg_check 'feat!: a breaking change'
    [ "$status" -eq 0 ]
    msg_check "$(printf 'fix(catalog): a fix\n\nA body line.\n\nRefs: X')"
    [ "$status" -eq 0 ]
}

@test "commit-msg (travel-data, A37): git's Revert, Reapply and Merge subjects pass" {
    msg_check "$(printf 'Revert "Merge branch '\''chunk/3-x'\'' into main"\n\nThis reverts commit 1234567.')"
    [ "$status" -eq 0 ]
    msg_check 'Reapply "Revert "Merge branch x""'
    [ "$status" -eq 0 ]
    msg_check "Merge branch 'chunk/3-x' into main"
    [ "$status" -eq 0 ]
}

@test "commit-msg (travel-data): bad headers are refused" {
    for m in 'Update stuff' 'docs:no space' 'feature: unknown type' '' \
        "$(printf 'feat: x\nno blank line')" "$(printf 'fix: %0100d' 0)"; do
        msg_check "$m"
        [ "$status" -eq 1 ] || {
            echo "accepted: $m"
            return 1
        }
    done
}

# ---------------------------------------------------------------- travel-data through lefthook

# td_setup: a throwaway travel-data-shaped repo: travel-data's real gate files, lefthook.yml and
# ci-checks (no stub; the fixture protected-path list), on an empty seeded root; the baseline is on chunk/1-td, checked out (the
# seeded main has no scripts/approve yet, so the owner approves from the branch, as in stage 0).
td_setup() {
    GATE_SRC=$TD
    gate_setup
    git commit -q --allow-empty --no-verify -m 'chore: seed main (empty root)'
    git push -q --no-verify -u origin main
    git switch -q -c chunk/1-td
    mkdir -p scripts/gates .github/workflows
    for f in "${GATE_FILES[@]}" scripts/gates/ci-checks scripts/gates/commit-msg lefthook.yml \
        .github/workflows/ci.yml; do
        cp -p "$TD/$f" "$f"
    done
    # travel-data's live list is empty for v0; the fixture list gives the baseline protected paths,
    # so A1/A2 still prove travel-data's own gate refuses and passes through its lefthook.
    cp "$FIXTURE_PATHS" scripts/gates/protected-paths
    td_pinned_stub
    printf '{"a": 1}\n' >catalog.json
    commit 'chore: travel-data baseline'
}

# td_pinned_stub: when travel-data pins a travel-app CLI (residue C9-13), copy its pin and the
# scripts that build and run it, and plant a stub build in the fixture's cache so ci-checks' trip
# validate runs without a sibling checkout. A travel-data without the pin gets nothing.
td_pinned_stub() {
    [[ -e $TD/trip-app.sha && -e $TD/scripts/gates/pinned-cli.sh ]] || return 0
    local sha cli
    cp "$TD/trip-app.sha" trip-app.sha
    cp "$TD/scripts/gates/pinned-cli.sh" "$TD/scripts/gates/trip-validate" scripts/gates/
    read -r sha <trip-app.sha
    cli=$(git rev-parse --path-format=absolute --git-common-dir)/trip-cli/$sha
    mkdir -p "$cli/packages/cli/bin"
    printf '%s\n' 'process.stdout.write(JSON.stringify({ ok: true, errors: [], warnings: [] }) + "\n");' \
        >"$cli/packages/cli/bin/trip.js"
    : >"$cli/.complete"
}

# td_merge: L0's local --no-ff merge of the baseline into main, the approval-branches file
# written, and the hooks installed from the merged lefthook.yml.
td_merge() {
    git switch -q main
    git merge -q --no-ff --no-verify -m "Merge branch 'chunk/1-td'" -m 'Chunk: chunk/1-td' chunk/1-td
    scripts/gates/approval-check --write-branches chunk/1-td
    lefthook install >/dev/null
}

@test "travel-data (A1, A17): an unapproved baseline pushed through lefthook is refused" {
    command -v lefthook >/dev/null || skip "no lefthook"
    td_setup
    td_merge
    run git push origin main
    [ "$status" -ne 0 ]
    [[ $output == *"approval-check: no-record"* ]]
    [ "$(git --git-dir="$ORIGIN" log --format=%s -1 main)" = 'chore: seed main (empty root)' ]
}

@test "travel-data (A2): an approved baseline, merged --no-ff and pushed through lefthook, passes ci-checks too" {
    command -v lefthook >/dev/null || skip "no lefthook"
    td_setup
    approve_yes chunk/1-td
    [ "$status" -eq 0 ]
    td_merge
    run git push origin main
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"approval-check: pass"* ]]
    [[ $output == *"ci-checks: PASS"* ]]
    # The same tree again hits the tree-id cache.
    run scripts/gates/ci-checks --if-uncached HEAD
    [ "$status" -eq 0 ]
    [[ $output == *"already passed; skipping"* ]]
}

@test "travel-data (A31): a push of only a refs/approvals/* ref or a tag runs no gate" {
    command -v lefthook >/dev/null || skip "no lefthook"
    td_setup
    lefthook install >/dev/null
    git tag v0 chunk/1-td
    run git push origin v0
    [ "$status" -eq 0 ]
    [[ $output != *"approval-check: "* && $output != *"ci-checks:"* ]]
    blob=$(git hash-object -w --stdin <<<'{"branch": "chunk/9-x", "items": [], "shownHead": "x"}')
    record_commit=$(git commit-tree -m 'approval: chunk/9-x' "$(printf '100644 blob %s\trecord.json\n' "$blob" | git mktree)")
    run git push origin "$record_commit:refs/approvals/chunk/9-x"
    [ "$status" -eq 0 ]
    [[ $output != *"approval-check: "* && $output != *"ci-checks:"* ]]
    # scripts/approve's own record push goes through the same hook.
    approve_yes chunk/1-td
    [ "$status" -eq 0 ]
    [ "$(git --git-dir="$ORIGIN" rev-parse refs/approvals/chunk/1-td)" = "$(git rev-parse refs/approvals/chunk/1-td)" ]
    [ ! -e "$(git rev-parse --path-format=absolute --git-common-dir)/ci-checks-passed" ]
}
