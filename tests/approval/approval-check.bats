#!/usr/bin/env bats
# The approval gate's mandatory bite cases (BUILD 6.1, A1-A35, A38; A9/A11 dropped, A36 moved,
# A12 in tests/hooks, A15 in approval-determinism.bats, A17/A20/A30 in approve.bats, A39 in
# red-main-case.bats), run on throwaway repos with a bare origin and the real gate scripts.

load approval-helpers

setup() {
    gate_setup
    seed_main
}

A=path:.claude/hooks/a.sh
S=path:.claude/settings.json

# edit_line <file> <line> <replacement>: replace one whole line (mode kept).
edit_line() {
    sed -i "s|^$2\$|$3|" "$1"
}

# protected_chunk <branch> [start]: a branch whose one commit edits a.sh's l2.
protected_chunk() {
    chunk "$1" "${2:-main}"
    edit_line .claude/hooks/a.sh l2 "l2 $1"
    commit "feat: $1"
}

matches() {
    run --separate-stderr scripts/gates/approval-check --matches "$1"
}

# ---------------------------------------------------------------- the fixture itself

@test "fixture: origin holds the seeded main, with the protected files and their modes" {
    [ "$(git rev-parse main)" = "$(git --git-dir="$ORIGIN" rev-parse main)" ]
    [ "$(git rev-parse origin/main)" = "$(git rev-parse main)" ]
    [[ $(path_state main .claude/hooks/a.sh) =~ ^100755\ [0-9a-f]{40}$ ]]
    [[ $(path_state main README.md) =~ ^100644\ [0-9a-f]{40}$ ]]
    [ -x scripts/gates/ci-checks ]
    [ -f lefthook.yml ]
}

@test "fixture: the stub cairn answers the pin and prints .gvp/export.json from its cwd" {
    run "$APPROVAL_CAIRN" --version
    [ "$status" -eq 0 ]
    [ "$output" = 5.1.0 ]
    mkdir -p "$T/x"
    (cd "$T/x" && put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")")
    run bash -c 'cd "$1" && "$APPROVAL_CAIRN" export -f json --no-config' _ "$T/x"
    [ "$status" -eq 0 ]
    [ "$(jq -r '.documents[0].elements[0].id' <<<"$output")" = P1 ]
    STUB_CAIRN_FAIL=1 run bash -c 'cd "$1" && "$APPROVAL_CAIRN" export' _ "$T/x"
    [ "$status" -eq 1 ]
}

@test "fixture: a raw record is pushed to origin and the local ref moved; lefthook installs" {
    make_record_raw chunk/0-demo '{"branch": "chunk/0-demo", "items": [], "shownHead": "x"}'
    [ "$(git rev-parse refs/approvals/chunk/0-demo)" = "$(git --git-dir="$ORIGIN" rev-parse refs/approvals/chunk/0-demo)" ]
    [ "$(git cat-file -p refs/approvals/chunk/0-demo:record.json | jq -r .branch)" = chunk/0-demo ]
    lefthook install >/dev/null
    [ -x .git/hooks/pre-push ]
}

# ---------------------------------------------------------------- end-states and modes

@test "end-states <rev>: every protected item at <rev>, as mode plus blob id, sorted; nothing else" {
    run --separate-stderr scripts/gates/end-states main
    [ "$status" -eq 0 ]
    [ "$(jq -r --arg a "$A" '.[$a]' <<<"$output")" = "$(path_state main .claude/hooks/a.sh)" ]
    [ "$(jq -r --arg s "$S" '.[$s]' <<<"$output")" = "$(path_state main .claude/settings.json)" ]
    jq -e 'has("path:lefthook.yml") and has("path:scripts/gates/ci-checks") and has("path:.github/workflows/ci.yml")' <<<"$output"
    jq -e 'has("path:README.md") or has("path:src/app.txt") | not' <<<"$output"
    [ "$output" = "$(jq -S . <<<"$output")" ]
}

@test "end-states --changed: [{item, old, new}] for the items whose state differs, sorted" {
    protected_chunk chunk/1-demo
    put .claude/hooks/new.sh 'n'
    put README.md 'unprotected'
    commit 'feat: more'
    run --separate-stderr scripts/gates/end-states --changed main chunk/1-demo
    [ "$status" -eq 0 ]
    [ "$(jq -c 'map(.item)' <<<"$output")" = '["path:.claude/hooks/a.sh","path:.claude/hooks/new.sh"]' ]
    [ "$(jq -r '.[1].old' <<<"$output")" = absent ]
    [ "$(jq -r '.[0].old' <<<"$output")" = "$(path_state main .claude/hooks/a.sh)" ]
    [ "$(jq -r '.[0].new' <<<"$output")" = "$(path_state chunk/1-demo .claude/hooks/a.sh)" ]
}

@test "--write-branches: writes the file; an unknown branch or no names is exit 2, file untouched" {
    chunk chunk/1-a
    chunk chunk/2-b
    f=$(git rev-parse --git-path approval-branches)
    run scripts/gates/approval-check --write-branches chunk/1-a chunk/2-b
    [ "$status" -eq 0 ]
    [ "$(cat "$f")" = $'chunk/1-a\nchunk/2-b' ]
    run scripts/gates/approval-check --write-branches chunk/1-a chunk/9-nope
    [ "$status" -eq 2 ]
    [ "$(cat "$f")" = $'chunk/1-a\nchunk/2-b' ]
    run scripts/gates/approval-check --write-branches
    [ "$status" -eq 2 ]
    [ "$(cat "$f")" = $'chunk/1-a\nchunk/2-b' ]
}

@test "an unprotected push passes" {
    chunk chunk/1-docs
    put README.md 'more'
    commit 'docs: more'
    merge_chunk chunk/1-docs
    branches_file chunk/1-docs
    check_range
    reason_is pass
}

@test "deleting main, or an old sha that isn't an ancestor of the new one, is error" {
    pre_push_check "$(git rev-parse main)" "$ZERO"
    reason_is error
    chunk side
    put README.md side
    commit side
    git switch -q main
    put README.md other
    commit other
    pre_push_check "$(git rev-parse side)" "$(git rev-parse main)"
    reason_is error
}

# ---------------------------------------------------------------- A1-A8

@test "A1: a protected change with no approval, pushed through lefthook, is refused" {
    lefthook install >/dev/null
    protected_chunk chunk/1-hook
    merge_chunk chunk/1-hook
    branches_file chunk/1-hook
    before=$(git rev-parse origin/main)
    run git push origin main
    [ "$status" -ne 0 ]
    [[ $output == *"approval-check: no-record"* ]]
    [ "$(git --git-dir="$ORIGIN" rev-parse main)" = "$before" ]
    [ ! -e "$CI_RUNS" ]
}

@test "A2: an approved branch, merged --no-ff and pushed through lefthook, passes" {
    lefthook install >/dev/null
    protected_chunk chunk/2-hook
    approve_yes chunk/2-hook
    [ "$status" -eq 0 ]
    merge_chunk chunk/2-hook
    run scripts/gates/approval-check --write-branches chunk/2-hook
    [ "$status" -eq 0 ]
    check_range
    reason_is pass
    run git push origin main
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(git --git-dir="$ORIGIN" rev-parse main)" = "$(git rev-parse main)" ]
    grep -q "ci-checks" "$CI_RUNS"
}

@test "A3a: a fast-forward of one commit passes on the branches file; CI warns (can't attribute)" {
    protected_chunk chunk/3-ff
    make_record chunk/3-ff chunk/3-ff "$A"
    git switch -q main
    git merge -q --ff-only chunk/3-ff
    branches_file chunk/3-ff
    before=$(git rev-parse origin/main)
    check_range
    reason_is pass
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ "$output$stderr" == *"::warning::"* ]]
    [[ "$output$stderr" != *"::error::"* ]]
}

@test "A3b: a fast-forward of several commits is refused (A35, error)" {
    protected_chunk chunk/3-ff
    put README.md two
    commit 'docs: two'
    make_record chunk/3-ff chunk/3-ff "$A"
    git switch -q main
    git merge -q --ff-only chunk/3-ff
    branches_file chunk/3-ff
    check_range
    reason_is error
}

@test "A4: a rebase over an unrelated unprotected edit leaves the approval standing" {
    protected_chunk chunk/4-x
    make_record chunk/4-x chunk/4-x "$A"
    git switch -q main
    put README.md 'moved on'
    commit 'docs: moved on'
    git push -q --no-verify origin main
    git switch -q chunk/4-x
    git rebase -q main
    merge_chunk chunk/4-x
    branches_file chunk/4-x
    check_range
    reason_is pass
}

@test "A4b: another branch changes the same protected item and merges first: the approval lapses" {
    chunk chunk/5-mine
    edit_line .claude/hooks/a.sh l8 mine
    commit 'feat: mine'
    make_record chunk/5-mine chunk/5-mine "$A"
    chunk chunk/6-other main
    edit_line .claude/hooks/a.sh l1 other
    commit 'feat: other'
    land chunk/6-other
    git switch -q chunk/5-mine
    git rebase -q main
    matches chunk/5-mine
    [ "$status" -eq 1 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: no-record" ]
    merge_chunk chunk/5-mine
    branches_file chunk/5-mine
    check_range
    reason_is no-record
}

@test "A5: a re-indent of an approved line lapses the approval" {
    protected_chunk chunk/5-x
    make_record chunk/5-x chunk/5-x "$A"
    edit_line .claude/hooks/a.sh l3 '    l3'
    commit 'style: indent'
    merge_chunk chunk/5-x
    branches_file chunk/5-x
    check_range
    reason_is no-record
}

@test "A6: approved lines moved within the file lapse the approval" {
    protected_chunk chunk/6-x
    make_record chunk/6-x chunk/6-x "$A"
    put .claude/hooks/a.sh $'l1\nl2 chunk/6-x\nl4\nl3\nl5\nl6\nl7\nl8\n'
    commit 'refactor: move'
    merge_chunk chunk/6-x
    branches_file chunk/6-x
    check_range
    reason_is no-record
}

@test "A6: a line moved between identical lines lapses the approval" {
    chunk chunk/6-y
    put .claude/hooks/b.sh $'x\nsame\ny\nsame\n'
    commit 'feat: b'
    make_record chunk/6-y chunk/6-y path:.claude/hooks/b.sh
    put .claude/hooks/b.sh $'same\nx\nsame\ny\n'
    commit 'refactor: move'
    merge_chunk chunk/6-y
    branches_file chunk/6-y
    check_range
    reason_is no-record
}

@test "A7: a conflict resolved inside the merge commit, touching a protected item, lapses" {
    chunk chunk/7-mine
    edit_line .claude/hooks/a.sh l4 mine
    commit 'feat: mine'
    make_record chunk/7-mine chunk/7-mine "$A"
    chunk chunk/8-other main
    edit_line .claude/hooks/a.sh l4 other
    commit 'feat: other'
    land chunk/8-other
    git merge --no-ff --no-verify chunk/7-mine >/dev/null 2>&1 || true
    put .claude/hooks/a.sh $'l1\nl2\nl3\nresolved\nl5\nl6\nl7\nl8\n'
    git add .claude/hooks/a.sh
    git commit -q --no-verify -m 'merge: chunk/7-mine' -m 'Chunk: chunk/7-mine'
    [ -n "$(git rev-parse -q --verify HEAD^2)" ]
    branches_file chunk/7-mine
    check_range
    reason_is no-record
}

@test "A8: a stacked branch approved while stacked stands after the lower (unprotected) merges" {
    chunk chunk/9-lower
    put src/lower.txt lower
    commit 'feat: lower'
    protected_chunk chunk/10-upper chunk/9-lower
    make_record chunk/10-upper chunk/10-upper "$A"
    land chunk/9-lower
    git switch -q chunk/10-upper
    git rebase -q main
    merge_chunk chunk/10-upper
    branches_file chunk/10-upper
    check_range
    reason_is pass
}

@test "A8: a stacked branch stands after the lower, changing a different protected item, merges" {
    chunk chunk/9-lower
    put .claude/settings.json '{"lower": true}'
    commit 'feat: lower'
    make_record chunk/9-lower chunk/9-lower "$S"
    protected_chunk chunk/10-upper chunk/9-lower
    # approved while stacked: against main, the upper changes both items
    make_record chunk/10-upper chunk/10-upper "$A" "$S"
    merge_chunk chunk/9-lower
    branches_file chunk/9-lower
    check_range
    reason_is pass
    git push -q --no-verify origin main
    git switch -q chunk/10-upper
    git rebase -q main
    merge_chunk chunk/10-upper
    branches_file chunk/10-upper
    check_range
    reason_is pass
}

@test "attribution: each item goes to the named branch whose tip first holds its new state" {
    chunk chunk/9-lower
    put .claude/settings.json '{"lower": true}'
    commit 'feat: lower'
    make_record chunk/9-lower chunk/9-lower "$S"
    protected_chunk chunk/10-upper chunk/9-lower
    make_record chunk/10-upper chunk/10-upper "$A"
    merge_chunk chunk/10-upper
    branches_file chunk/9-lower chunk/10-upper
    check_range
    reason_is pass
    # named alone, the upper owns both items, and its record lacks settings.json
    branches_file chunk/10-upper
    check_range
    reason_is no-record
}

# ---------------------------------------------------------------- A10: the driver's poll

@test "A10: --matches is met only by a record of the branch's current end states" {
    protected_chunk chunk/11-x
    matches chunk/11-x
    [ "$status" -eq 1 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: no-record" ]
    make_record chunk/11-x chunk/11-x "$A"
    matches chunk/11-x
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: pass" ]
    edit_line .claude/hooks/a.sh l5 'l5 again'
    commit 'fix: again'
    matches chunk/11-x
    [ "$status" -eq 1 ]
    make_record chunk/11-x chunk/11-x "$A"
    run --separate-stderr scripts/gates/approval-check --branch chunk/11-x
    [ "$status" -eq 0 ]
}

@test "A10: --matches fetches a record pushed from elsewhere (the owner's approve)" {
    protected_chunk chunk/11-x
    make_record chunk/11-x chunk/11-x "$A"
    git update-ref -d refs/approvals/chunk/11-x
    matches chunk/11-x
    [ "$status" -eq 0 ]
    [ "$(git rev-parse refs/approvals/chunk/11-x)" = "$(git --git-dir="$ORIGIN" rev-parse refs/approvals/chunk/11-x)" ]
}

@test "A10: --matches on a branch with no protected change is 1; on a missing branch, 2" {
    chunk chunk/11-docs
    put README.md docs
    commit 'docs: x'
    matches chunk/11-docs
    [ "$status" -eq 1 ]
    matches chunk/11-nope
    [ "$status" -eq 2 ]
}

@test "A10: --matches on a record rewritten on origin (not a fast-forward) is 2, loudly" {
    protected_chunk chunk/11-x
    make_record chunk/11-x chunk/11-x "$A"
    other=$(git commit-tree -m 'approval: rewritten' "$(git rev-parse refs/approvals/chunk/11-x^{tree})")
    git push -q -f --no-verify origin "$other:refs/approvals/chunk/11-x"
    matches chunk/11-x
    [ "$status" -eq 2 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: error" ]
    [[ $stderr == *"refs/approvals/chunk/11-x"* ]]
    [ "$(git rev-parse refs/approvals/chunk/11-x)" != "$other" ]
}

@test "A10: --matches on a fast-forward record the local ref can't take (a lock) warns, never 2" {
    protected_chunk chunk/11-x
    make_record chunk/11-x chunk/11-x "$A"
    local_record=$(git rev-parse refs/approvals/chunk/11-x)
    next=$(git commit-tree -p "$local_record" -m 'approval: again' "$(git rev-parse "$local_record^{tree}")")
    git push -q --no-verify origin "$next:refs/approvals/chunk/11-x"
    # this git reports a held lock as a failed fast-forward (flag " ")
    : >"$(git rev-parse --git-dir)/refs/approvals/chunk/11-x.lock"
    matches chunk/11-x
    [ "$status" -eq 0 ]
    [[ $stderr == *warning* ]]
    rm "$(git rev-parse --git-dir)/refs/approvals/chunk/11-x.lock"
    # git before 2.50 flags the same failure "!": shown here by a fetch that downloads the record,
    # leaves the ref, and reports each update as "!"
    git_wrap 'if [[ $1 == fetch && " $* " == *" --porcelain "* ]]; then
    "$REAL_GIT" "$@" --dry-run | sed "s/^ /!/"
    exit 1
fi'
    matches chunk/11-x
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: pass" ]
    [[ $stderr == *warning* ]]
    [ "$(git rev-parse refs/approvals/chunk/11-x)" = "$local_record" ]
}

@test "A10: --matches on a git without fetch --porcelain (exit 129) is 2, naming the version" {
    protected_chunk chunk/11-x
    make_record chunk/11-x chunk/11-x "$A"
    git_wrap 'if [[ $1 == fetch && " $* " == *" --porcelain "* ]]; then
    echo "error: unknown option \`porcelain'"'"'" >&2
    exit 129
fi'
    matches chunk/11-x
    [ "$status" -eq 2 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: error" ]
    [[ $stderr == *"2.41"* ]]
}

@test "A10: --matches with origin unreachable warns and uses the local records" {
    protected_chunk chunk/11-x
    make_record chunk/11-x chunk/11-x "$A"
    git remote set-url origin "$T/gone.git"
    matches chunk/11-x
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: pass" ]
    [[ $stderr == *warning* ]]
}

# ---------------------------------------------------------------- A13, A14

@test "A13: one push with protected changes from two branches, one approved, is refused (A35)" {
    protected_chunk chunk/12-a
    make_record chunk/12-a chunk/12-a "$A"
    chunk chunk/13-b main
    put .claude/settings.json '{"b": 1}'
    commit 'feat: b'
    merge_chunk chunk/12-a
    merge_chunk chunk/13-b
    branches_file chunk/12-a chunk/13-b
    check_range
    reason_is error
}

@test "A14: a rename needs both the absent old path and the new path approved" {
    chunk chunk/14-mv
    git mv .claude/hooks/a.sh .claude/hooks/b.sh
    commit 'refactor: rename'
    make_record chunk/14-mv chunk/14-mv path:.claude/hooks/b.sh
    merge_chunk chunk/14-mv
    branches_file chunk/14-mv
    check_range
    reason_is no-record
    make_record chunk/14-mv chunk/14-mv "$A" path:.claude/hooks/b.sh
    [ "$(git cat-file -p refs/approvals/chunk/14-mv:record.json | jq -r --arg a "$A" '.items[] | select(.item == $a) | .state')" = absent ]
    check_range
    reason_is pass
}

@test "A14: a move out of the protected paths needs the absent state approved" {
    chunk chunk/14-out
    mkdir -p docs
    git mv .claude/hooks/a.sh docs/a.sh
    commit 'refactor: move out'
    merge_chunk chunk/14-out
    branches_file chunk/14-out
    check_range
    reason_is no-record
    make_record chunk/14-out chunk/14-out "$A"
    check_range
    reason_is pass
}

@test "A14: a deletion needs the absent state approved" {
    chunk chunk/14-rm
    git rm -q .claude/settings.json
    commit 'chore: drop settings'
    merge_chunk chunk/14-rm
    branches_file chunk/14-rm
    check_range
    reason_is no-record
    make_record chunk/14-rm chunk/14-rm "$S"
    check_range
    reason_is pass
}

# ---------------------------------------------------------------- A16, A18

@test "A16: merged content differing from the shown head passes when the end states match" {
    protected_chunk chunk/16-x
    make_record chunk/16-x chunk/16-x "$A"
    shown=$(git cat-file -p refs/approvals/chunk/16-x:record.json | jq -r .shownHead)
    git switch -q main
    put src/app.txt 'other work'
    commit 'feat: other work'
    git push -q --no-verify origin main
    git switch -q chunk/16-x
    git rebase -q main
    [ "$(git rev-parse chunk/16-x)" != "$shown" ]
    merge_chunk chunk/16-x
    branches_file chunk/16-x
    check_range
    reason_is pass
}

@test "A18: a base with no .gvp/: every element's old state is absent; no error" {
    [ -z "$(git ls-tree main .gvp)" ]
    chunk chunk/18-gvp
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.'), $(decision D1 'Use bats.')]")"
    commit 'feat: gvp'
    run --separate-stderr scripts/gates/end-states --changed main chunk/18-gvp
    [ "$status" -eq 0 ]
    [ "$(jq -c 'map(.item)' <<<"$output")" = '["gvp:project#P1","gvp:project#meta"]' ]
    jq -e 'all(.old == "absent") and all(.new | test("^sha256:[0-9a-f]{64}$"))' <<<"$output"
    make_record chunk/18-gvp chunk/18-gvp 'gvp:project#P1' 'gvp:project#meta'
    merge_chunk chunk/18-gvp
    branches_file chunk/18-gvp
    check_range
    reason_is pass
    grep -q -- 'export -f json --no-config --no-registry --include-deprecated' "$CAIRN_CALLS"
}

@test "A18: with no .gvp/ in either tree, cairn is never called" {
    export STUB_CAIRN_FAIL=1 STUB_CAIRN_VERSION=0.0.0
    protected_chunk chunk/18-none
    make_record chunk/18-none chunk/18-none "$A"
    merge_chunk chunk/18-none
    branches_file chunk/18-none
    check_range
    reason_is pass
    [ ! -e "$CAIRN_CALLS" ]
}

@test "cairn missing, at another version, or failing its export is undetermined" {
    chunk chunk/18-gvp
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    commit 'feat: gvp'
    merge_chunk chunk/18-gvp
    branches_file chunk/18-gvp
    STUB_CAIRN_VERSION=0.0.1 check_range
    reason_is undetermined
    STUB_CAIRN_FAIL=1 check_range
    reason_is undetermined
    APPROVAL_CAIRN="$T/no-such-cairn" check_range
    reason_is undetermined
}

# ---------------------------------------------------------------- A19: CI attribution

@test "A19: CI: a --no-ff Chunk: merge whose branch has no record is red, naming item and branch" {
    protected_chunk chunk/19-x
    before=$(git rev-parse main)
    land chunk/19-x
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 1 ]
    [[ $output == *"::error::"*".claude/hooks/a.sh"* ]]
    [[ $output == *"::error::"*"chunk/19-x"* ]]
}

@test "A19: CI: a --no-ff Chunk: merge whose record lists another state is red" {
    protected_chunk chunk/19-x
    make_record_raw chunk/19-x "$(jq -nS --arg a "$A" '{branch: "chunk/19-x", shownHead: "0000000000000000000000000000000000000000",
        items: [{item: $a, state: "100755 1111111111111111111111111111111111111111"}]}')"
    before=$(git rev-parse main)
    land chunk/19-x
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 1 ]
    [[ $output == *"::error::"* ]]
}

@test "A19: CI: a merge with no Chunk: trailer only warns" {
    protected_chunk chunk/19-x
    before=$(git rev-parse main)
    git switch -q main
    git merge -q --no-ff --no-verify -m 'merge: no trailer' chunk/19-x
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ $output == *"::warning::"* ]]
    [[ $output != *"::error::"* ]]
}

@test "A19: CI: with two Chunk: lines, the last one names the branch" {
    protected_chunk chunk/19-x
    make_record chunk/19-x chunk/19-x "$A"
    before=$(git rev-parse main)
    git switch -q main
    git merge -q --no-ff --no-verify -m 'merge: chunk/19-x' -m $'Chunk: chunk/19-other\nChunk: chunk/19-x' chunk/19-x
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ $output != *"::error::"* ]]
}

@test "A19: CI: a raw merge message ending in blank lines still names its Chunk: branch" {
    protected_chunk chunk/19-x
    before=$(git rev-parse main)
    git switch -q main
    m=$(printf 'merge: chunk/19-x\n\nChunk: chunk/19-x\n\n' |
        git commit-tree -p main -p chunk/19-x "$(git rev-parse 'chunk/19-x^{tree}')")
    [[ $(git cat-file commit "$m"; echo x) == *$'Chunk: chunk/19-x\n\nx' ]]
    git merge -q --ff-only "$m"
    git push -q --no-verify origin main
    ci_check "$before" "$m"
    [ "$status" -eq 1 ]
    [[ $output == *"::error::"*"(Chunk: chunk/19-x)"* ]]
    [[ $output != *"names no Chunk: branch"* ]]
}

@test "A19: CI: a --no-ff Chunk: merge matching its record passes, with no annotation" {
    protected_chunk chunk/19-x
    make_record chunk/19-x chunk/19-x "$A"
    before=$(git rev-parse main)
    land chunk/19-x
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: pass" ]
    [[ $output != *"::error::"* ]]
}

# ---------------------------------------------------------------- A21, A22

@test "A21: a mode change (chmod -x on a hook script) lapses the approval" {
    protected_chunk chunk/21-x
    make_record chunk/21-x chunk/21-x "$A"
    chmod -x .claude/hooks/a.sh
    commit 'chore: chmod'
    [[ $(path_state HEAD .claude/hooks/a.sh) == 100644\ * ]]
    merge_chunk chunk/21-x
    branches_file chunk/21-x
    check_range
    reason_is no-record
}

@test "A21: a symlink under a protected path is refused outright (mismatch), even if listed" {
    chunk chunk/21-ln
    ln -s ../../README.md .claude/hooks/link.sh
    commit 'feat: link'
    oid=$(git rev-parse HEAD:.claude/hooks/link.sh)
    make_record_raw chunk/21-ln "$(jq -nS --arg s "120000 $oid" '{branch: "chunk/21-ln", shownHead: "x",
        items: [{item: "path:.claude/hooks/link.sh", state: $s}]}')"
    run --separate-stderr scripts/gates/end-states chunk/21-ln
    [ "$status" -eq 1 ]
    merge_chunk chunk/21-ln
    branches_file chunk/21-ln
    check_range
    reason_is mismatch
}

@test "A21: a submodule (gitlink) under a protected path is refused outright (mismatch)" {
    chunk chunk/21-sub
    git update-index --add --cacheinfo "160000,$(git rev-parse main),.claude/hooks/sub"
    git commit -q --no-verify -m 'feat: sub'
    git switch -q main
    git merge -q --no-ff --no-verify -m 'merge: chunk/21-sub' -m 'Chunk: chunk/21-sub' chunk/21-sub
    branches_file chunk/21-sub
    check_range
    reason_is mismatch
}

@test "A21: a .gvp that isn't a directory (a symlink, a submodule or a file) is refused outright (mismatch)" {
    chunk chunk/21-gvp-link
    ln -s src .gvp
    commit 'feat: .gvp as a link'
    chunk chunk/21-gvp-sub main
    git update-index --add --cacheinfo "160000,$(git rev-parse main),.gvp"
    git commit -q --no-verify -m 'feat: .gvp as a submodule'
    chunk chunk/21-gvp-file main
    put .gvp 'not a directory'
    commit 'feat: .gvp as a file'
    for b in chunk/21-gvp-link chunk/21-gvp-sub chunk/21-gvp-file; do
        run --separate-stderr scripts/gates/end-states "$b"
        [ "$status" -eq 1 ]
        [[ $stderr == *"end-states: mismatch"* && $stderr == *".gvp"* ]]
    done
    merge_chunk chunk/21-gvp-link
    branches_file chunk/21-gvp-link
    check_range
    reason_is mismatch
}

@test "A21: a symlink or submodule under .gvp/ is refused outright (mismatch)" {
    chunk chunk/21-gvp-in-link
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    ln -s export.json .gvp/link.json
    commit 'feat: a link under .gvp'
    chunk chunk/21-gvp-in-sub main
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    git add -A
    git update-index --add --cacheinfo "160000,$(git rev-parse main),.gvp/sub"
    git commit -q --no-verify -m 'feat: a submodule under .gvp'
    run --separate-stderr scripts/gates/end-states chunk/21-gvp-in-link
    [ "$status" -eq 1 ]
    [[ $stderr == *"end-states: mismatch"* && $stderr == *".gvp/link.json"* ]]
    run --separate-stderr scripts/gates/end-states chunk/21-gvp-in-sub
    [ "$status" -eq 1 ]
    [[ $stderr == *"end-states: mismatch"* && $stderr == *".gvp/sub"* ]]
    merge_chunk chunk/21-gvp-in-link
    branches_file chunk/21-gvp-in-link
    check_range
    reason_is mismatch
}

@test "A21: in CI's cairn fallback, a .gvp that became a symlink is still refused (mismatch)" {
    chunk chunk/21-gvp
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    commit 'feat: gvp'
    land chunk/21-gvp
    chunk chunk/21-gvp-link
    git rm -q -r .gvp
    ln -s src .gvp
    commit 'feat: .gvp as a link'
    before=$(git rev-parse main)
    land chunk/21-gvp-link
    STUB_CAIRN_FAIL=1 ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 1 ]
    [[ $output == *"::warning::"*"undetermined"* ]]
    [[ $output == *"::error::"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: mismatch" ]
}

# gvp_chunk <branch> <P1 extra json> [meta json]: a branch that adds .gvp/ with P1 (and D1).
gvp_chunk() {
    chunk "$1"
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.' "$2"), $(decision D1 'Use bats.')]" ${3:+"$3"})"
    commit "feat: $1"
}

# gvp_update <P1 extra json> [meta json] [D1 rationale]: rewrite the export on the current branch.
gvp_update() {
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.' "$1"), $(decision D1 "${3:-Use bats.}")]" ${2:+"$2"})"
    commit 'fix: gvp'
}

approved_gvp_chunk() {
    gvp_chunk "$1" '{}'
    make_record "$1" "$1" 'gvp:project#P1' 'gvp:project#meta'
}

@test "A22: an agent adding a ref to an approved principle leaves the approval standing" {
    approved_gvp_chunk chunk/22-ref
    gvp_update '{"refs": [{"file": "src/app.txt", "identifier": "app", "role": "implements"}]}'
    merge_chunk chunk/22-ref
    branches_file chunk/22-ref
    check_range
    reason_is pass
}

@test "A22: review stamps (updated_by, reviewed_by) and derived _ fields leave it standing" {
    approved_gvp_chunk chunk/22-stamp
    gvp_update '{"updated_by": "someone", "reviewed_by": "someone", "_libraryId": "demo:P9", "_extra": 1}'
    merge_chunk chunk/22-stamp
    branches_file chunk/22-stamp
    check_range
    reason_is pass
}

@test "A22: a change to a document's meta lapses the approval" {
    approved_gvp_chunk chunk/22-meta
    gvp_update '{}' '{"name": "demo", "scope": "project", "inherits": null, "defaults": null, "definitions": {"x": 1}}'
    merge_chunk chunk/22-meta
    branches_file chunk/22-meta
    check_range
    reason_is no-record
}

@test "A22: an approved principle's statement change lapses; a decision's change is free" {
    approved_gvp_chunk chunk/22-decision
    gvp_update '{}' '' 'Use bats, always.'
    merge_chunk chunk/22-decision
    branches_file chunk/22-decision
    check_range
    reason_is pass
    git reset -q --hard origin/main
    approved_gvp_chunk chunk/22-st
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it smaller.'), $(decision D1 'Use bats.')]")"
    commit 'fix: statement'
    merge_chunk chunk/22-st
    branches_file chunk/22-st
    check_range
    reason_is no-record
}

@test "A22: elements of inherited (non-@local) documents are never items" {
    chunk chunk/22-lib
    put_export "$(gvp_doc lib/base @lib "[$(principle P7 'Inherited.')]")"
    commit 'chore: library'
    run --separate-stderr scripts/gates/end-states --changed main chunk/22-lib
    [ "$status" -eq 0 ]
    [ "$(jq length <<<"$output")" -eq 0 ]
    merge_chunk chunk/22-lib
    check_range
    reason_is pass
}

# ---------------------------------------------------------------- A23, A24, A25, A26

@test "A23: an all-zeros remote old sha takes every old state as absent" {
    run --separate-stderr scripts/gates/end-states --changed "$ZERO" main
    [ "$status" -eq 0 ]
    [ "$(jq -c 'map(.item)' <<<"$output")" = "$(scripts/gates/end-states main | jq -c keys)" ]
    jq -e 'length > 5 and all(.old == "absent")' <<<"$output"
    pre_push_check "$ZERO" "$(git rev-parse main)"
    reason_is error # protected items changed, and no branches file
}

@test "A23: a new remote passes on a record listing every item; A35 doesn't apply to zeros" {
    put README.md two
    commit 'docs: two'
    git branch chunk/23-fork
    items=$(scripts/gates/end-states main | jq -r 'keys[]')
    # shellcheck disable=SC2086
    make_record chunk/23-fork main $items
    branches_file chunk/23-fork
    [ "$(git rev-list --count --first-parent main)" -eq 2 ]
    pre_push_check "$ZERO" "$(git rev-parse main)"
    reason_is pass
}

@test "A23: empty pre-push stdin is refused (error)" {
    run --separate-stderr scripts/gates/approval-check --pre-push </dev/null
    reason_is error
    run scripts/gates/pre-push </dev/null
    [ "$status" -eq 1 ]
}

@test "A24: the check uses the union of the old and new protected-path lists (a pattern removed)" {
    chunk chunk/24-drop
    sed -i '/^\.claude\/settings\.json$/d' scripts/gates/protected-paths
    put .claude/settings.json '{"unguarded": true}'
    commit 'chore: drop the settings pattern'
    make_record chunk/24-drop chunk/24-drop path:scripts/gates/protected-paths
    merge_chunk chunk/24-drop
    branches_file chunk/24-drop
    check_range
    reason_is no-record
    # The record approve would write: settings.json's real new state (end-states <rev> alone
    # uses <rev>'s own list, which no longer protects it, so make_record would say absent).
    make_record_raw chunk/24-drop "$(jq -nS --arg s "$(path_state chunk/24-drop .claude/settings.json)" \
        --arg p "$(path_state chunk/24-drop scripts/gates/protected-paths)" --arg h "$(git rev-parse chunk/24-drop)" \
        '{branch: "chunk/24-drop", shownHead: $h, items: [{item: "path:.claude/settings.json", state: $s},
        {item: "path:scripts/gates/protected-paths", state: $p}]}')"
    check_range
    reason_is pass
}

@test "A24: a pattern added in the push protects its paths in that same push" {
    chunk chunk/24-add
    echo 'docs/guard/**' >>scripts/gates/protected-paths
    put docs/guard/rule.md 'a rule'
    commit 'chore: protect docs/guard'
    make_record chunk/24-add chunk/24-add path:scripts/gates/protected-paths
    merge_chunk chunk/24-add
    branches_file chunk/24-add
    check_range
    reason_is no-record
    make_record chunk/24-add chunk/24-add path:scripts/gates/protected-paths path:docs/guard/rule.md
    check_range
    reason_is pass
}

@test "A24: no involved tree holding the protected-path list is error (fail closed)" {
    chunk chunk/24-none
    git rm -q scripts/gates/protected-paths
    commit 'chore: drop the list'
    run --separate-stderr scripts/gates/end-states --changed "$ZERO" chunk/24-none
    [ "$status" -ne 0 ]
}

@test "A24: a protected-path list that is a symlink or submodule is refused outright (mismatch)" {
    chunk chunk/24-ln
    git rm -q scripts/gates/protected-paths
    ln -s ../../README.md scripts/gates/protected-paths
    commit 'chore: the list as a link'
    chunk chunk/24-sub main
    git rm -q scripts/gates/protected-paths
    git update-index --add --cacheinfo "160000,$(git rev-parse main),scripts/gates/protected-paths"
    git commit -q --no-verify -m 'chore: the list as a submodule'
    for b in chunk/24-ln chunk/24-sub; do
        run --separate-stderr scripts/gates/end-states --changed "$ZERO" "$b"
        [ "$status" -eq 1 ]
        [[ $stderr == *"end-states: mismatch"* && $stderr == *"scripts/gates/protected-paths"* ]]
    done
    pre_push_check "$ZERO" "$(git rev-parse chunk/24-ln)"
    reason_is mismatch
    pre_push_check "$(git rev-parse main)" "$(git rev-parse chunk/24-sub)"
    reason_is mismatch
    git switch -q main
    git merge -q --no-ff --no-verify -m 'merge: chunk/24-ln' -m 'Chunk: chunk/24-ln' chunk/24-ln
    branches_file chunk/24-ln
    check_range
    reason_is mismatch
}

@test "A24: CI is red on a protected-path list that became a symlink; with no list anywhere, it warns" {
    chunk chunk/24-ln
    git rm -q scripts/gates/protected-paths
    ln -s ../../README.md scripts/gates/protected-paths
    commit 'chore: the list as a link'
    before=$(git rev-parse main)
    land chunk/24-ln
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 1 ]
    [[ $output == *"::error::"*"scripts/gates/protected-paths"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "approval-check: mismatch" ]
    chunk chunk/24-none
    git rm -q scripts/gates/protected-paths
    commit 'chore: drop the list'
    land chunk/24-none
    chunk chunk/24-still-none
    put README.md 'no list'
    commit 'docs: still no list'
    before=$(git rev-parse main)
    land chunk/24-still-none
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ $output == *"::warning::"*"no protected-path list"* ]]
    [[ $output != *"::error::"* ]]
}

@test "A24: an indented pattern line still protects its paths" {
    chunk chunk/24-indent
    printf '  docs/guard/**\n\t# an indented comment\n' >>scripts/gates/protected-paths
    put docs/guard/rule.md 'a rule'
    commit 'chore: protect docs/guard, indented'
    run --separate-stderr scripts/gates/end-states --changed main chunk/24-indent
    [ "$status" -eq 0 ]
    jq -e 'map(.item) | index("path:docs/guard/rule.md")' <<<"$output"
    put '# an indented comment' 'not protected'
    commit 'docs: a file named like the comment'
    run --separate-stderr scripts/gates/end-states --changed main chunk/24-indent
    [ "$status" -eq 0 ]
    jq -e 'map(.item) | index("path:# an indented comment") | not' <<<"$output"
}

@test "A25: a deep path under a glob pattern and non-ASCII protected names are detected" {
    chunk chunk/25-x
    put scripts/gates/sub/deep/x.sh 'x'
    put '.claude/hooks/naïve ü.sh' 'c'
    put '.claude/hooks/[x]*?.sh' 'g'
    commit 'feat: odd names'
    for quoting in true false; do
        git config core.quotePath "$quoting"
        run --separate-stderr scripts/gates/end-states --changed main chunk/25-x
        [ "$status" -eq 0 ]
        jq -e 'map(.item) | index("path:scripts/gates/sub/deep/x.sh") and index("path:.claude/hooks/naïve ü.sh")
            and index("path:.claude/hooks/[x]*?.sh")' <<<"$output"
    done
    merge_chunk chunk/25-x
    branches_file chunk/25-x
    check_range
    reason_is no-record
    make_record chunk/25-x chunk/25-x path:scripts/gates/sub/deep/x.sh 'path:.claude/hooks/naïve ü.sh' \
        'path:.claude/hooks/[x]*?.sh'
    check_range
    reason_is pass
}

@test "A25: a protected path whose name isn't valid UTF-8 is refused outright (mismatch)" {
    chunk chunk/25-bad
    put $'.claude/hooks/bad\377.sh' 'x'
    commit 'feat: a name JSON cannot hold exactly'
    run --separate-stderr scripts/gates/end-states chunk/25-bad
    [ "$status" -eq 1 ]
    merge_chunk chunk/25-bad
    branches_file chunk/25-bad
    check_range
    reason_is mismatch
}

@test "A25: patterns are anchored and literal: look-alike paths aren't protected" {
    chunk chunk/25-no
    put docs/lefthook.yml 'x'
    put lefthook.yml.old 'x'
    put .claude/hooksX/a.sh 'x'
    put scripts/gatesX 'x'
    put .claude/settings_json 'x'
    commit 'docs: look-alikes'
    run --separate-stderr scripts/gates/end-states --changed main chunk/25-no
    [ "$status" -eq 0 ]
    [ "$(jq length <<<"$output")" -eq 0 ]
}

# setup_a26 <protected|unprotected>: one merge of that kind on local main.
setup_a26() {
    chunk chunk/26-x
    if [[ $1 == protected ]]; then
        edit_line .claude/hooks/a.sh l2 l2x
    else
        put README.md 'more'
    fi
    commit "feat: $1"
    make_record chunk/26-x chunk/26-x "$A"
    merge_chunk chunk/26-x
    git branch chunk/26-old origin/main
}

@test "A26a: on an unprotected push a missing, empty or stale branches file passes" {
    setup_a26 unprotected
    f=$(git rev-parse --git-path approval-branches)
    rm -f "$f"
    check_range
    reason_is pass
    : >"$f"
    check_range
    reason_is pass
    branches_file chunk/26-old
    check_range
    reason_is pass
}

@test "A26b: on a protected push a missing, empty or stale branches file is error" {
    setup_a26 protected
    f=$(git rev-parse --git-path approval-branches)
    rm -f "$f"
    check_range
    reason_is error
    : >"$f"
    check_range
    reason_is error
    branches_file chunk/26-old # its tip is already on origin/main: not in the range
    check_range
    reason_is error
    branches_file chunk/26-gone # no such branch
    check_range
    reason_is error
    branches_file chunk/26-x
    check_range
    reason_is pass
}

# ---------------------------------------------------------------- A27-A29

@test "A27: two approved branches on different items pass pushed alone, each on its own record" {
    protected_chunk chunk/27-a
    make_record chunk/27-a chunk/27-a "$A"
    chunk chunk/28-b main
    put .claude/settings.json '{"b": 1}'
    commit 'feat: b'
    make_record chunk/28-b chunk/28-b "$S"
    merge_chunk chunk/27-a
    branches_file chunk/27-a
    check_range
    reason_is pass
    git push -q --no-verify origin main
    merge_chunk chunk/28-b
    branches_file chunk/28-b
    check_range
    reason_is pass
}

@test "A27: the same two approved branches in one push are refused (A35)" {
    protected_chunk chunk/27-a
    make_record chunk/27-a chunk/27-a "$A"
    chunk chunk/28-b main
    put .claude/settings.json '{"b": 1}'
    commit 'feat: b'
    make_record chunk/28-b chunk/28-b "$S"
    merge_chunk chunk/27-a
    merge_chunk chunk/28-b
    branches_file chunk/27-a chunk/28-b
    check_range
    reason_is error
}

@test "A28: a record of another branch listing this branch's end states doesn't count" {
    protected_chunk chunk/28-a
    make_record chunk/28-b chunk/28-a "$A"
    merge_chunk chunk/28-a
    branches_file chunk/28-a
    check_range
    reason_is no-record
}

@test "A28: a record at refs/approvals/A whose branch field says B is ignored" {
    protected_chunk chunk/28-a
    RECORD_BRANCH=chunk/28-b make_record chunk/28-a chunk/28-a "$A"
    merge_chunk chunk/28-a
    branches_file chunk/28-a
    check_range
    reason_is no-record
}

@test "A28: a branch or tag named refs/approvals/<b> isn't read as <b>'s record" {
    protected_chunk chunk/28-guess
    make_record chunk/28-guess chunk/28-guess "$A"
    record=$(git rev-parse refs/approvals/chunk/28-guess)
    git update-ref -d refs/approvals/chunk/28-guess
    git update-ref refs/tags/refs/approvals/chunk/28-guess "$record"
    git update-ref refs/heads/refs/approvals/chunk/28-guess "$record"
    merge_chunk chunk/28-guess
    branches_file chunk/28-guess
    check_range
    reason_is no-record
}

@test "a record ref that can't be read (no record.json, bad JSON, not a commit) is undetermined" {
    protected_chunk chunk/28-bad
    merge_chunk chunk/28-bad
    branches_file chunk/28-bad
    git update-ref refs/approvals/chunk/28-bad "$(git commit-tree -m bad "$(git mktree </dev/null)")"
    check_range
    reason_is undetermined
    git update-ref -d refs/approvals/chunk/28-bad
    make_record_raw chunk/28-bad 'not json {'
    check_range
    reason_is undetermined
    git update-ref -d refs/approvals/chunk/28-bad
    git update-ref refs/approvals/chunk/28-bad "$(git hash-object -w --stdin <<<'a blob')"
    check_range
    reason_is undetermined
}

@test "A29: a fix-loop commit after approval is no-record; re-approval advances the ref" {
    protected_chunk chunk/29-x
    make_record chunk/29-x chunk/29-x "$A"
    first=$(git rev-parse refs/approvals/chunk/29-x)
    edit_line .claude/hooks/a.sh l6 'l6 fix'
    commit 'fix: loop'
    matches chunk/29-x
    [ "$status" -eq 1 ]
    approve_yes chunk/29-x
    [ "$status" -eq 0 ]
    [ "$(git rev-parse refs/approvals/chunk/29-x^)" = "$first" ]
    matches chunk/29-x
    [ "$status" -eq 0 ]
}

@test "A29: an older record never counts once superseded" {
    protected_chunk chunk/29-y
    make_record chunk/29-y chunk/29-y "$A"
    edit_line .claude/hooks/a.sh l6 'l6 fix'
    commit 'fix: loop'
    make_record chunk/29-y chunk/29-y "$A"
    edit_line .claude/hooks/a.sh 'l6 fix' l6
    commit 'fix: back to the first approved state'
    merge_chunk chunk/29-y
    branches_file chunk/29-y
    check_range
    reason_is no-record
}

# ---------------------------------------------------------------- A31

@test "A31: a push of only refs/approvals/* or only a tag runs no pre-push job" {
    lefthook install >/dev/null
    blob=$(git hash-object -w --stdin <<<'{"branch": "chunk/31-x", "items": [], "shownHead": "x"}')
    record_commit=$(git commit-tree -m 'approval: chunk/31-x' "$(printf '100644 blob %s\trecord.json\n' "$blob" | git mktree)")
    run git push origin "$record_commit:refs/approvals/chunk/31-x"
    [ "$status" -eq 0 ]
    [[ $output != *"approval-check"* ]]
    git tag v0.1.0
    run git push origin v0.1.0
    [ "$status" -eq 0 ]
    [[ $output != *"approval-check"* ]]
    [ ! -e "$CI_RUNS" ]
    [ "$(git --git-dir="$ORIGIN" rev-parse v0.1.0)" = "$(git rev-parse v0.1.0)" ]
}

# ---------------------------------------------------------------- A32-A35

# landed <branch>: an approved protected branch, merged and pushed (it's main's head merge M).
landed() {
    protected_chunk "$1" "${2:-main}"
    make_record "$1" "$1" "$A"
    land "$1"
}

@test "A32a: a revert -m 1 of the head merge passes with reason revert, branches file missing or stale" {
    landed chunk/32-x
    git revert --no-edit -m 1 HEAD >/dev/null
    rm -f "$(git rev-parse --git-path approval-branches)"
    check_range
    reason_is revert
    branches_file chunk/32-gone
    check_range
    reason_is revert
}

@test "A32b: a revert with another change mixed in is checked as usual: refused" {
    landed chunk/32-x
    git revert --no-commit -m 1 HEAD
    put src/app.txt 'mixed in'
    git add -A
    git commit -q --no-verify -m 'Revert "merge: chunk/32-x"'
    rm -f "$(git rev-parse --git-path approval-branches)"
    check_range
    refused
}

@test "A32b: a revert of a merge that isn't the head merge is checked as usual: refused" {
    landed chunk/32-a
    chunk chunk/32-b
    put src/app.txt 'b'
    commit 'feat: b'
    land chunk/32-b
    git revert --no-edit -m 1 HEAD~1 >/dev/null
    rm -f "$(git rev-parse --git-path approval-branches)"
    check_range
    refused
}

@test "A37: CI's guidance job isn't red on the revert push" {
    landed chunk/37-x
    m=$(git rev-parse HEAD)
    git revert --no-edit -m 1 HEAD >/dev/null
    git push -q --no-verify origin main
    ci_check "$m" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ $output != *"::error::"* ]]
}

# relanded <branch>: <branch> landed and reverted on main; then <branch>-r1 from main whose first
# commit is the revert of the revert. Leaves <branch>-r1 checked out.
relanded() {
    landed "$1"
    git revert --no-edit -m 1 HEAD >/dev/null
    git push -q --no-verify origin main
    R=$(git rev-parse HEAD)
    chunk "$1-r1"
    git revert --no-edit "$R" >/dev/null
}

@test "A33a: a reland with its base's approved end states passes on the base's record; CI not red" {
    relanded chunk/33-x
    [[ $(git log -1 --format=%s) == 'Reapply "'* ]]
    put src/fix.txt fix
    commit 'fix: the cause'
    before=$(git rev-parse main)
    merge_chunk chunk/33-x-r1
    branches_file chunk/33-x-r1
    check_range
    reason_is pass
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ $output != *"::error::"* ]]
}

@test "A33b: a reland whose fix changes a protected item waits, then passes on its own record" {
    relanded chunk/33-x
    edit_line .claude/hooks/a.sh l7 'l7 fix'
    commit 'fix: the cause'
    matches chunk/33-x-r1
    [ "$status" -eq 1 ]
    merge_chunk chunk/33-x-r1
    branches_file chunk/33-x-r1
    check_range
    reason_is no-record
    make_record chunk/33-x-r1 chunk/33-x-r1 "$A"
    check_range
    reason_is pass
    before=$(git rev-parse origin/main)
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
}

# reland2 <branch>: <branch>-r1 (fix on a.sh l7, approved) landed and reverted; then <branch>-r2
# from main reapplying it. Leaves <branch>-r2 checked out.
reland2() {
    relanded "$1"
    edit_line .claude/hooks/a.sh l7 'l7 fix'
    commit 'fix: the cause'
    make_record "$1-r1" "$1-r1" "$A"
    land "$1-r1"
    git revert --no-edit -m 1 HEAD >/dev/null
    git push -q --no-verify origin main
    R2=$(git rev-parse HEAD)
    chunk "$1-r2"
    git revert --no-edit "$R2" >/dev/null
}

@test "A33c: a later -r2 with -r1's approved end states passes on -r1's record" {
    reland2 chunk/33-x
    put src/fix2.txt fix2
    commit 'fix: again'
    merge_chunk chunk/33-x-r2
    branches_file chunk/33-x-r2
    check_range
    reason_is pass
    before=$(git rev-parse origin/main)
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
}

@test "A33c: the chain's newest record wins: -r2 at the base's states fails on -r1's record" {
    reland2 chunk/33-x
    edit_line .claude/hooks/a.sh 'l7 fix' l7
    commit 'fix: back to the first approved state'
    merge_chunk chunk/33-x-r2
    branches_file chunk/33-x-r2
    check_range
    reason_is no-record
}

@test "A34: a chunk merged into stage/0-ground, then the stack into main: attributed to the stage" {
    chunk stage/0-ground
    protected_chunk chunk/34-inner stage/0-ground
    git switch -q stage/0-ground
    git merge -q --no-ff --no-verify -m 'merge: chunk/34-inner' -m 'Chunk: chunk/34-inner' chunk/34-inner
    make_record stage/0-ground stage/0-ground "$A"
    before=$(git rev-parse main)
    merge_chunk stage/0-ground
    branches_file stage/0-ground
    check_range
    reason_is pass
    git push -q --no-verify origin main
    ci_check "$before" "$(git rev-parse main)"
    [ "$status" -eq 0 ]
    [[ $output != *"::error::"* ]]
    [[ $output != *"chunk/34-inner"* ]]
}

@test "A35: two first-parent merges in one push from a non-zero old sha are error, even unprotected" {
    for b in chunk/35-a chunk/35-b; do
        chunk "$b" main
        put "src/$b.txt" x
        commit "feat: $b"
    done
    merge_chunk chunk/35-a
    merge_chunk chunk/35-b
    branches_file chunk/35-a chunk/35-b
    check_range
    reason_is error
}

@test "A35: a merge plus a revert in one push is error" {
    landed chunk/35-m
    chunk chunk/35-n
    put .claude/settings.json '{"n": 1}'
    commit 'feat: n'
    make_record chunk/35-n chunk/35-n "$S"
    merge_chunk chunk/35-n
    git revert --no-edit -m 1 HEAD >/dev/null
    [ "$(git rev-list --count --first-parent origin/main..main)" -eq 2 ]
    branches_file chunk/35-n
    check_range
    reason_is error
}

# ---------------------------------------------------------------- A38

@test "A38: a remote old sha that isn't local is behind" {
    protected_chunk chunk/38-x
    make_record chunk/38-x chunk/38-x "$A"
    merge_chunk chunk/38-x
    branches_file chunk/38-x
    pre_push_check 1234567890abcdef1234567890abcdef12345678 "$(git rev-parse main)"
    reason_is behind
}

@test "A38: another writer lands first: the push is behind; fetch, reset, redo, and it passes" {
    lefthook install >/dev/null
    protected_chunk chunk/38-x
    make_record chunk/38-x chunk/38-x "$A"
    merge_chunk chunk/38-x
    branches_file chunk/38-x
    git clone -q "$ORIGIN" "$T/other"
    put "$T/other/data.txt" 'another writer'
    git -C "$T/other" add -A
    git -C "$T/other" commit -q --no-verify -m 'data: fold'
    git -C "$T/other" push -q --no-verify origin main
    run git push origin main
    [ "$status" -ne 0 ]
    [[ $output == *"approval-check: behind"* ]]
    git fetch -q origin main
    git reset -q --keep origin/main
    merge_chunk chunk/38-x
    branches_file chunk/38-x
    run git push origin main
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(git --git-dir="$ORIGIN" rev-parse main)" = "$(git rev-parse main)" ]
}
