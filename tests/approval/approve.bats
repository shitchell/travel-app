#!/usr/bin/env bats
# scripts/approve, the owner's approval tool (BUILD 6.1): what it shows, the record it writes,
# A17 (the stage-0 baseline), A20 (head moves between display and record), A30 (push fails).

load approval-helpers

A=path:.claude/hooks/a.sh

setup() {
    STUB_PIDS=()
    gate_setup
    if [[ $BATS_TEST_DESCRIPTION != A17:* ]]; then seed_main; fi
}

teardown() {
    local p
    for p in "${STUB_PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
}

# protected_chunk <branch>: a branch whose one commit edits a.sh's l2.
protected_chunk() {
    chunk "$1" "${2:-main}"
    sed -i "s|^l2\$|l2 $1|" .claude/hooks/a.sh
    commit "feat: $1"
}

record_json() {
    git cat-file -p "refs/approvals/$1:record.json"
}

# ---------------------------------------------------------------- the record

@test "approve: writes {branch, shownHead, items} (sorted, jq -S) as the only blob in its tree" {
    protected_chunk chunk/1-x
    put .claude/hooks/b.sh 'b'
    commit 'feat: b'
    head=$(git rev-parse chunk/1-x)
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    [ "$(git ls-tree --name-only refs/approvals/chunk/1-x)" = record.json ]
    json=$(record_json chunk/1-x)
    [ "$json" = "$(jq -S . <<<"$json")" ]
    [ "$(jq -r .branch <<<"$json")" = chunk/1-x ]
    [ "$(jq -r .shownHead <<<"$json")" = "$head" ]
    [ "$(jq -c '.items | map(.item)' <<<"$json")" = '["path:.claude/hooks/a.sh","path:.claude/hooks/b.sh"]' ]
    [ "$(jq -r '.items[0].state' <<<"$json")" = "$(path_state "$head" .claude/hooks/a.sh)" ]
    [ "$(jq -r '.items[1].state' <<<"$json")" = "$(path_state "$head" .claude/hooks/b.sh)" ]
    [ -z "$(git rev-parse -q --verify refs/approvals/chunk/1-x^ || true)" ]
    [[ $(git log -1 --format=%s refs/approvals/chunk/1-x) == "approval: chunk/1-x at $head" ]]
}

@test "approve: the record is on origin too, at the same commit" {
    protected_chunk chunk/1-x
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    [ "$(git --git-dir="$ORIGIN" rev-parse refs/approvals/chunk/1-x)" = "$(git rev-parse refs/approvals/chunk/1-x)" ]
}

@test "approve: a deleted protected item is recorded as absent" {
    chunk chunk/1-rm
    git rm -q .claude/settings.json
    commit 'chore: drop settings'
    approve_yes chunk/1-rm
    [ "$status" -eq 0 ]
    [ "$(record_json chunk/1-rm | jq -r '.items[] | select(.item == "path:.claude/settings.json") | .state')" = absent ]
}

@test "approve: element items are recorded with their sha256 state" {
    chunk chunk/1-gvp
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    commit 'feat: gvp'
    approve_yes chunk/1-gvp
    [ "$status" -eq 0 ]
    record_json chunk/1-gvp | jq -e '[.items[].item] == ["gvp:project#P1", "gvp:project#meta"]
        and all(.items[].state; test("^sha256:[0-9a-f]{64}$"))'
}

@test "approve: a re-approval's record has the previous record as its parent" {
    protected_chunk chunk/1-x
    approve_yes chunk/1-x
    first=$(git rev-parse refs/approvals/chunk/1-x)
    sed -i 's/^l3$/l3 again/' .claude/hooks/a.sh
    commit 'fix: again'
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    [ "$(git rev-parse refs/approvals/chunk/1-x^)" = "$first" ]
    [ "$(record_json chunk/1-x | jq -r .shownHead)" = "$(git rev-parse chunk/1-x)" ]
}

@test "approve: several branches at once, each its own record" {
    protected_chunk chunk/1-a
    chunk chunk/2-b main
    put .claude/settings.json '{"b": 1}'
    commit 'feat: b'
    approve_yes chunk/1-a chunk/2-b
    [ "$status" -eq 0 ]
    [ "$(record_json chunk/1-a | jq -c '[.items[].item]')" = "[\"$A\"]" ]
    [ "$(record_json chunk/2-b | jq -c '[.items[].item]')" = '["path:.claude/settings.json"]' ]
}

# ---------------------------------------------------------------- what it shows

@test "approve: shows branch, head, base, each item old -> new, and the raw diff, then prompts" {
    protected_chunk chunk/1-x
    head=$(git rev-parse chunk/1-x)
    base=$(git rev-parse main)
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    [[ $output == *chunk/1-x* && $output == *"$head"* && $output == *"$base"* ]]
    [[ $output == *"$A"* ]]
    [[ $output == *"$(path_state "$base" .claude/hooks/a.sh)"* ]]
    [[ $output == *"$(path_state "$head" .claude/hooks/a.sh)"* ]]
    [[ $output == *"+l2 chunk/1-x"* && $output == *"-l2"* ]]
    [[ $output == *"Record approval for chunk/1-x at $head? [y/N] "* ]]
}

@test "approve: element items are shown as a diff of their canonical JSON" {
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.')]")"
    commit 'feat: gvp'
    git push -q --no-verify origin main
    chunk chunk/1-gvp
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it smaller.')]")"
    commit 'fix: wording'
    approve_yes chunk/1-gvp
    [ "$status" -eq 0 ]
    [[ $output == *'gvp:project#P1'* ]]
    [[ $output == *'-  "statement": "Keep it small."'* ]]
    [[ $output == *'+  "statement": "Keep it smaller."'* ]]
}

@test "approve: a protected path with a tab in its name shows that file's diff" {
    chunk chunk/1-tab
    put $'.claude/hooks/tab\there.sh' 'tabbed content'
    commit 'feat: a tab in a name'
    approve_yes chunk/1-tab
    [ "$status" -eq 0 ]
    [[ $output == *"+tabbed content"* ]]
}

@test "approve --notes: the notes file is printed first" {
    protected_chunk chunk/1-x
    printf 'LENS SUMMARY: fine\nRECOMMENDATION: approve\n' >"$T/notes"
    run --separate-stderr scripts/approve --notes "$T/notes" chunk/1-x <<<y
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = "LENS SUMMARY: fine" ]
    [ "${lines[1]}" = "RECOMMENDATION: approve" ]
    git rev-parse -q --verify refs/approvals/chunk/1-x
}

# ---------------------------------------------------------------- answers and failures

@test "approve: any answer but y/yes skips the branch, records nothing, and isn't a failure" {
    protected_chunk chunk/1-x
    for answer in n no '' Y-not maybe; do
        run --separate-stderr scripts/approve chunk/1-x <<<"$answer"
        [ "$status" -eq 0 ]
        run ! git rev-parse -q --verify refs/approvals/chunk/1-x
    done
    run --separate-stderr scripts/approve chunk/1-x <<<yes
    [ "$status" -eq 0 ]
    git rev-parse -q --verify refs/approvals/chunk/1-x
}

@test "approve: a branch with no protected change prints nothing to approve and records nothing" {
    chunk chunk/1-docs
    put README.md 'docs'
    commit 'docs: x'
    approve_yes chunk/1-docs
    [ "$status" -eq 0 ]
    [[ $output == *"nothing to approve"* ]]
    run ! git rev-parse -q --verify refs/approvals/chunk/1-docs
}

@test "approve: a missing branch fails (exit 1) but the others are still approved" {
    protected_chunk chunk/1-x
    approve_yes chunk/9-missing chunk/1-x
    [ "$status" -eq 1 ]
    git rev-parse -q --verify refs/approvals/chunk/1-x
    run ! git rev-parse -q --verify refs/approvals/chunk/9-missing
}

@test "approve: no branch is a usage error (exit 2)" {
    run --separate-stderr scripts/approve </dev/null
    [ "$status" -eq 2 ]
}

# ---------------------------------------------------------------- A20, A30

@test "A20: the branch head moves between display and record: approve refuses, records nothing" {
    protected_chunk chunk/20-x
    shown=$(git rev-parse chunk/20-x)
    mkfifo "$T/answers"
    scripts/approve chunk/20-x <"$T/answers" >"$T/out" 2>&1 &
    pid=$!
    exec 7>"$T/answers"
    for _ in $(seq 100); do
        grep -qF "Record approval for chunk/20-x at $shown?" "$T/out" 2>/dev/null && break
        sleep 0.1
    done
    if ! grep -qF "Record approval for chunk/20-x at $shown?" "$T/out"; then
        exec 7>&-
        kill "$pid" 2>/dev/null || true
        echo "no prompt; output: $(cat "$T/out")"
        return 1
    fi
    sed -i 's/^l4$/l4 moved/' .claude/hooks/a.sh
    commit 'fix: moved under the prompt'
    [ "$(git rev-parse chunk/20-x)" != "$shown" ]
    echo y >&7
    exec 7>&-
    rc=0
    wait "$pid" || rc=$?
    cat "$T/out"
    [ "$rc" -eq 1 ]
    run ! git rev-parse -q --verify refs/approvals/chunk/20-x
    run ! git --git-dir="$ORIGIN" rev-parse -q --verify refs/approvals/chunk/20-x
}

@test "A30: a driver poll fetching the record between approve's push and update-ref is success" {
    protected_chunk chunk/30-x
    approve_yes chunk/30-x
    first=$(git rev-parse refs/approvals/chunk/30-x)
    sed -i 's/^l3$/l3 again/' .claude/hooks/a.sh
    commit 'fix: again'
    # the poll's fetch, run right after approve's own push of the record
    git_wrap 'if [[ $1 == push && $* == *:refs/approvals/* ]]; then
    "$REAL_GIT" "$@" || exit
    exec "$REAL_GIT" fetch -q --no-tags origin "refs/approvals/*:refs/approvals/*"
fi'
    approve_yes chunk/30-x
    [ "$status" -eq 0 ]
    [[ $output == *"chunk/30-x: approved at"* ]]
    record=$(git rev-parse refs/approvals/chunk/30-x)
    [ "$record" != "$first" ]
    [ "$(git rev-parse "$record^")" = "$first" ]
    [ "$record" = "$(git --git-dir="$ORIGIN" rev-parse refs/approvals/chunk/30-x)" ]
}

@test "A30: offline (origin gone): the local ref isn't moved and approve exits non-zero" {
    protected_chunk chunk/30-x
    mv "$ORIGIN" "$T/away.git"
    approve_yes chunk/30-x
    [ "$status" -eq 1 ]
    run ! git rev-parse -q --verify refs/approvals/chunk/30-x
    mv "$T/away.git" "$ORIGIN"
    run ! git --git-dir="$ORIGIN" rev-parse -q --verify refs/approvals/chunk/30-x
    run --separate-stderr scripts/gates/approval-check --matches chunk/30-x
    [ "$status" -eq 1 ]
}

@test "A30: rejected (origin holds a different record): local ref unmoved, origin's unchanged" {
    protected_chunk chunk/30-x
    blob=$(git hash-object -w --stdin <<<'{"branch": "chunk/30-x", "items": [], "shownHead": "x"}')
    other=$(git commit-tree -m 'approval: elsewhere' "$(printf '100644 blob %s\trecord.json\n' "$blob" | git mktree)")
    git push -q --no-verify origin "$other:refs/approvals/chunk/30-x"
    approve_yes chunk/30-x
    [ "$status" -eq 1 ]
    run ! git rev-parse -q --verify refs/approvals/chunk/30-x
    [ "$(git --git-dir="$ORIGIN" rev-parse refs/approvals/chunk/30-x)" = "$other" ]
}

@test "A30: a failed re-approval push leaves the previous local record in place" {
    protected_chunk chunk/30-x
    approve_yes chunk/30-x
    first=$(git rev-parse refs/approvals/chunk/30-x)
    sed -i 's/^l3$/l3 again/' .claude/hooks/a.sh
    commit 'fix: again'
    mv "$ORIGIN" "$T/away.git"
    approve_yes chunk/30-x
    [ "$status" -eq 1 ]
    [ "$(git rev-parse refs/approvals/chunk/30-x)" = "$first" ]
}

# ---------------------------------------------------------------- the driver nudge

# stub_driver: a live process whose argv0 is next-unit (a stand-in driver); STUB is its pid.
stub_driver() {
    bash -c 'exec -a next-unit sleep 30' >/dev/null 2>&1 3>&- &
    STUB=$!
    STUB_PIDS+=("$STUB")
    local _
    for _ in $(seq 100); do
        tr '\0' '\n' </proc/"$STUB"/cmdline 2>/dev/null | grep -qx next-unit && return 0
        sleep 0.05
    done
    echo "stub driver never exec'd"
    return 1
}
# advertise <pid>: write <pid> as the repo's driver-pid, as a listening driver does.
advertise() { echo "$1" >"$(git rev-parse --path-format=absolute --git-common-dir)/driver-pid"; }
nudge_file() { echo "$(git rev-parse --path-format=absolute --git-common-dir)/driver-nudge"; }

@test "P1: approve with no driver-pid file writes no driver-nudge" {
    protected_chunk chunk/1-x
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    git rev-parse -q --verify refs/approvals/chunk/1-x
    [ ! -e "$(nudge_file)" ]
    [[ $output != *nudged* ]]
    # control: the same approval with a live driver advertised does nudge
    stub_driver
    advertise "$STUB"
    protected_chunk chunk/2-x
    approve_yes chunk/2-x
    [ "$status" -eq 0 ]
    [ -e "$(nudge_file)" ]
}

@test "P2: approve with driver-pid naming a live next-unit creates driver-nudge and still exits 0" {
    stub_driver
    advertise "$STUB"
    protected_chunk chunk/1-x
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    git rev-parse -q --verify refs/approvals/chunk/1-x
    [ -e "$(nudge_file)" ]
    [ ! -s "$(nudge_file)" ] # an empty request file
    [[ $output == *"nudged the running driver (pid $STUB)"* ]]
    [ -z "$stderr" ]
}

@test "P3: driver-pid naming a dead pid, or a live process that isn't next-unit, writes nothing" {
    sleep 0 &
    dead=$!
    wait "$dead"
    advertise "$dead"
    protected_chunk chunk/1-x
    approve_yes chunk/1-x
    [ "$status" -eq 0 ]
    [ ! -e "$(nudge_file)" ]
    sleep 30 >/dev/null 2>&1 3>&- &
    other=$!
    STUB_PIDS+=("$other")
    advertise "$other"
    protected_chunk chunk/2-x
    approve_yes chunk/2-x
    [ "$status" -eq 0 ]
    [ ! -e "$(nudge_file)" ]
    [[ $output != *nudged* ]]
    # the driver's own L0 (claude -p /next-unit) and next-unit --stop aren't the driver either
    bash -c 'sleep 30; :' claude -p /next-unit >/dev/null 2>&1 3>&- &
    other=$!
    STUB_PIDS+=("$other")
    advertise "$other"
    protected_chunk chunk/4-x
    approve_yes chunk/4-x
    [ "$status" -eq 0 ]
    [ ! -e "$(nudge_file)" ]
    bash -c 'sleep 30; :' bash scripts/next-unit --stop >/dev/null 2>&1 3>&- &
    other=$!
    STUB_PIDS+=("$other")
    advertise "$other"
    protected_chunk chunk/5-x
    approve_yes chunk/5-x
    [ "$status" -eq 0 ]
    [ ! -e "$(nudge_file)" ]
    # control: a live next-unit in its place is nudged
    stub_driver
    advertise "$STUB"
    protected_chunk chunk/3-x
    approve_yes chunk/3-x
    [ "$status" -eq 0 ]
    [ -e "$(nudge_file)" ]
}

@test "P4: a push failure (A30, origin gone) with a live driver writes no nudge; approve exits non-zero" {
    stub_driver
    advertise "$STUB"
    protected_chunk chunk/30-x
    mv "$ORIGIN" "$T/away.git"
    approve_yes chunk/30-x
    [ "$status" -eq 1 ]
    run ! git rev-parse -q --verify refs/approvals/chunk/30-x
    [ ! -e "$(nudge_file)" ]
    # control: once the push succeeds, the same driver is nudged
    mv "$T/away.git" "$ORIGIN"
    approve_yes chunk/30-x
    [ "$status" -eq 0 ]
    [ -e "$(nudge_file)" ]
}

@test "P5: a skipped branch (answer n) with a live driver writes no nudge" {
    stub_driver
    advertise "$STUB"
    protected_chunk chunk/1-x
    run --separate-stderr scripts/approve chunk/1-x <<<n
    [ "$status" -eq 0 ]
    run ! git rev-parse -q --verify refs/approvals/chunk/1-x
    [ ! -e "$(nudge_file)" ]
    # control: answering y to the same branch nudges
    run --separate-stderr scripts/approve chunk/1-x <<<y
    [ "$status" -eq 0 ]
    [ -e "$(nudge_file)" ]
}

# ---------------------------------------------------------------- A17

# baseline: step 0a's seeded empty root on main, and stage/0-ground adding every protected file
# (the gate itself included), checked out, with lefthook installed from it.
baseline() {
    git commit -q --no-verify --allow-empty -m 'chore: seed'
    git push -q --no-verify -u origin main
    chunk stage/0-ground
    install_gate
    base_files
    commit 'feat: stage 0 ground'
    lefthook install >/dev/null
}

@test "A17: the stage-0 baseline: every old state is absent; with no approval the push is refused" {
    baseline
    [ -z "$(git ls-tree main)" ]
    run --separate-stderr scripts/gates/end-states --changed main stage/0-ground
    [ "$status" -eq 0 ]
    jq -e 'length > 5 and all(.old == "absent")' <<<"$output"
    [ "$(jq -c 'map(.item)' <<<"$output")" = "$(scripts/gates/end-states stage/0-ground | jq -c keys)" ]
    merge_chunk stage/0-ground
    branches_file stage/0-ground
    run git push origin main
    [ "$status" -ne 0 ]
    [[ $output == *"approval-check: no-record"* ]]
    [ -z "$(git --git-dir="$ORIGIN" ls-tree main)" ]
}

@test "A17: the stage-0 baseline approved through scripts/approve passes through lefthook" {
    baseline
    approve_yes stage/0-ground
    [ "$status" -eq 0 ]
    [ "$(record_json stage/0-ground | jq -c '[.items[].item]')" = "$(scripts/gates/end-states stage/0-ground | jq -c keys)" ]
    merge_chunk stage/0-ground
    run scripts/gates/approval-check --write-branches stage/0-ground
    [ "$status" -eq 0 ]
    check_range
    reason_is pass
    run git push origin main
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(git --git-dir="$ORIGIN" rev-parse main)" = "$(git rev-parse main)" ]
}
