#!/usr/bin/env bats
# .claude/hooks/session-start.sh (BUILD 7.2, 4.6): STATE.md freshness by mtime against main's
# head commit time, the driver-running warning, and the return path (owner-question issues
# answered or closed, refs/approvals/* new or changed, since the last session).

load helpers

setup() {
    common_setup
    HOOK="$ROOT/.claude/hooks/session-start.sh"
    head_ct=$(git -C "$REPO" log -1 --format=%ct main)
}
teardown() { common_teardown; }

iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }

@test "STATE.md older than main's head commit: warns" {
    state
    touch -d "@$((head_ct - 600))" "$REPO/.ai/STATE.md"
    run "$HOOK"
    [ "$status" -eq 0 ]
    [[ $output == *"WARNING: STATE.md is stale"* ]]
    [[ $output == *"next: driver chunk/1-example"* ]] # the handoff is surfaced
}

@test "STATE.md newer than main's head commit: no warning" {
    state
    touch -d "@$((head_ct + 600))" "$REPO/.ai/STATE.md"
    run "$HOOK"
    [ "$status" -eq 0 ]
    [[ $output != *"stale"* && $output != *WARNING* ]]
    [[ $output == *"lastPushed: owner/travel-app $APP"* ]]
    [[ $output == *"## Next action"* && $output == *"## Where we are"* ]]
    [[ $output != *"## Recent units"* ]]
}

@test "staleness is by mtime: a committed main newer than an untouched STATE.md warns" {
    state
    touch -d "@$((head_ct - 5))" "$REPO/.ai/STATE.md"
    echo x >"$REPO/x"
    git -C "$REPO" add x
    GIT_COMMITTER_DATE="@$((head_ct + 100))" git -C "$REPO" commit -q -m x --no-verify
    run "$HOOK"
    [[ $output == *"WARNING: STATE.md is stale"* ]]
}

@test "STATE.md missing: warns" {
    run "$HOOK"
    [ "$status" -eq 0 ]
    [[ $output == *"WARNING: $REPO/.ai/STATE.md is missing"* ]]
}

@test "a driver running and TRIP_DRIVER unset: warns; with TRIP_DRIVER set: doesn't" {
    state
    touch -d "@$((head_ct + 600))" "$REPO/.ai/STATE.md"
    run "$HOOK"
    [[ $output != *"a driver"* ]]
    echo hang >"$STUB_DIR/wait-ci.$APP"
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    run "$HOOK"
    [[ $output == *"WARNING: a driver (scripts/next-unit) is running"* ]]
    [[ $output == *"$DRIVER driver"* && $output == *"scripts/next-unit --stop"* ]]
    TRIP_DRIVER=1 run "$HOOK"
    [[ $output != *"a driver"* ]]
}

@test "lists owner-question issues answered or closed, and approval records new or changed, since the last session" {
    state
    git -C "$REPO" config trip.ownerLabel needs-owner # machine-local: an owner's name isn't tracked
    sha=$(git -C "$REPO" rev-parse HEAD)
    git -C "$REPO" update-ref refs/approvals/chunk/3-old "$sha"
    run "$HOOK"
    [[ $output == *"First session seen here"* ]]
    last=$(cat "$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)/trip-session-start/last")
    old=$(iso $((last - 3600))) new=$(iso $((last + 60)))
    cat >"$STUB_DIR/issues.json" <<JSON
[ {"number": 11, "title": "answered", "state": "OPEN", "closedAt": null,
   "comments": [{"createdAt": "$old"}, {"createdAt": "$new"}]},
  {"number": 12, "title": "closed", "state": "CLOSED", "closedAt": "$new", "comments": []},
  {"number": 13, "title": "untouched", "state": "OPEN", "closedAt": null,
   "comments": [{"createdAt": "$old"}]} ]
JSON
    echo y >"$REPO/y"
    git -C "$REPO" add y
    git -C "$REPO" commit -q -m y --no-verify
    git -C "$REPO" update-ref refs/approvals/chunk/4-new HEAD
    run "$HOOK"
    echo "$output"
    [[ $output == *"#11 [open] answered"* && $output == *"#12 [closed] closed"* ]]
    [[ $output != *"#13"* ]]
    [[ $output == *"chunk/4-new"* && $output != *"chunk/3-old"* ]]
    grep -q -- "--label needs-owner" "$STUB_DIR/gh.calls"
    # A changed record counts too; nothing new means nothing listed.
    git -C "$REPO" update-ref refs/approvals/chunk/3-old HEAD
    echo '[]' >"$STUB_DIR/issues.json"
    run "$HOOK"
    [[ $output == *"chunk/3-old"* && $output != *"chunk/4-new"* ]]
    run "$HOOK"
    [[ $output != *"Approval records"* ]]
}

@test "with no owner label configured, says so instead of querying" {
    state
    run "$HOOK"
    run "$HOOK"
    [[ $output == *"set the owner label with git config trip.ownerLabel"* ]]
    [ ! -e "$STUB_DIR/gh.calls" ]
}
