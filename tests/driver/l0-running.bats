#!/usr/bin/env bats
# scripts/l0-running's match and exclusions (BUILD 3.1 item 1), on stubbed processes. The live
# match against a real claude is tests/driver/live (run by hand).

load helpers

setup() { common_setup; }
teardown() { common_teardown; }

pids_of() { awk '{print $1}' <<<"$1" | sort -n | tr '\n' ' '; }

@test "matches claude by comm, claude.exe by comm, and claude by argv0 only; cwd anywhere inside the checkout" {
    mkdir -p "$REPO/a/b"
    fake_claude "$REPO/a/b" comm
    p1=$FAKE_PID
    fake_claude "$REPO" exe
    p2=$FAKE_PID
    fake_claude "$REPO" argv0
    p3=$FAKE_PID
    run "$ROOT/scripts/l0-running"
    [ "$status" -eq 0 ]
    [[ $output == *"$p1 claude $REPO/a/b"* && $output == *"$p2 claude $REPO"* && $output == *"$p3 claude $REPO"* ]]
}

@test "nothing in the checkout: exit 1; a claude outside it doesn't count" {
    fake_claude "$BATS_TEST_TMPDIR" comm
    run "$ROOT/scripts/l0-running"
    [ "$status" -eq 1 ]
    [ -z "$output" ]
}

@test "from a worktree, it looks at the main checkout (git-common-dir), worktrees included" {
    git worktree add -q "$REPO/.claude/worktrees/w" -b w
    fake_claude "$REPO" comm
    p1=$FAKE_PID
    fake_claude "$REPO/.claude/worktrees/w" argv0
    p2=$FAKE_PID
    run bash -c "cd '$REPO/.claude/worktrees/w' && '$ROOT/scripts/l0-running' --claude"
    [ "$status" -eq 0 ]
    [ "$(pids_of "$output")" = "$(printf '%s\n' "$p1" "$p2" | sort -n | tr '\n' ' ')" ]
}

@test "leaves out its caller and the caller's ancestors (a claude session checking for others)" {
    printf '#!/bin/bash\n"%s" >"%s"; echo $? >>"%s"\n' "$ROOT/scripts/l0-running" \
        "$BATS_TEST_TMPDIR/out" "$BATS_TEST_TMPDIR/out" >"$FAKE/claude"
    chmod +x "$FAKE/claude"
    (cd "$REPO" && "$FAKE/claude") 3>&-
    [ "$(cat "$BATS_TEST_TMPDIR/out")" = 1 ]
}

@test "leaves out the calling driver's descendants only; the ancestors' other descendants count" {
    fake_claude "$REPO" comm # a sibling: a child of this test, an ancestor of the caller
    sibling=$FAKE_PID
    # A stub driver (argv names next-unit) with its own claude child, then the check.
    cat >"$FAKE/next-unit" <<SCRIPT
#!/bin/bash
(exec -a claude sleep 600) &
echo \$! >"$BATS_TEST_TMPDIR/child"
sleep 0.3
"$ROOT/scripts/l0-running" >"$BATS_TEST_TMPDIR/out"
kill \$(cat "$BATS_TEST_TMPDIR/child")
SCRIPT
    chmod +x "$FAKE/next-unit"
    (cd "$REPO" && "$FAKE/next-unit") 3>&-
    child=$(cat "$BATS_TEST_TMPDIR/child")
    cat "$BATS_TEST_TMPDIR/out"
    [ "$(pids_of "$(cat "$BATS_TEST_TMPDIR/out")")" = "$sibling " ]
    [[ $(cat "$BATS_TEST_TMPDIR/out") != *"$child"* ]]
}

@test "a driver of another checkout above the caller hides nothing (the bite tests run under the real driver)" {
    # A headless L0 runs ci-checks, so every bite test runs below the real driver, whose cwd is
    # the real checkout. Taken for the calling driver, it hid the scratch checkout's claudes and
    # drivers from the scratch driver, which then never refused or stopped: ci-checks hung.
    mkdir -p "$BATS_TEST_TMPDIR/other"
    cat >"$FAKE/next-unit" <<SCRIPT
#!/bin/bash
(cd "$REPO" && exec -a claude sleep 600) &
echo \$! >"$BATS_TEST_TMPDIR/child"
sleep 0.3
(cd "$REPO" && "$ROOT/scripts/l0-running") >"$BATS_TEST_TMPDIR/out"
echo \$? >>"$BATS_TEST_TMPDIR/out"
kill \$(cat "$BATS_TEST_TMPDIR/child")
SCRIPT
    chmod +x "$FAKE/next-unit"
    (cd "$BATS_TEST_TMPDIR/other" && "$FAKE/next-unit") 3>&-
    child=$(cat "$BATS_TEST_TMPDIR/child")
    cat "$BATS_TEST_TMPDIR/out"
    [[ $(cat "$BATS_TEST_TMPDIR/out") == *"$child claude $REPO"* ]]
    [ "$(tail -n 1 "$BATS_TEST_TMPDIR/out")" = 0 ]
}

@test "drivers: next-unit without --stop/--check is listed once; --stop and --check aren't drivers" {
    state
    echo hang >"$STUB_DIR/wait-ci.$APP"
    driver_bg
    wait_for 10 bash -c "[ -s '$STUB_DIR/wait-ci.calls' ]"
    run "$ROOT/scripts/l0-running" --drivers
    [ "$status" -eq 0 ]
    [ "$output" = "$DRIVER driver $REPO" ]
    printf '#!/bin/bash\nsleep 600\n' >"$FAKE/next-unit"
    chmod +x "$FAKE/next-unit"
    (cd "$REPO" && exec "$FAKE/next-unit" --stop) >/dev/null 2>&1 3>&- &
    PIDS+=($!)
    (cd "$REPO" && exec "$FAKE/next-unit" --check) >/dev/null 2>&1 3>&- &
    PIDS+=($!)
    sleep 0.2
    run "$ROOT/scripts/l0-running" --drivers
    [ "$output" = "$DRIVER driver $REPO" ]
    run "$ROOT/scripts/l0-running" --claude
    [ "$status" -eq 1 ]
}

@test "a program with scripts/next-unit open (an editor, a pager) isn't a driver" {
    printf '#!/bin/bash\nsleep 600\n' >"$FAKE/less"
    chmod +x "$FAKE/less"
    (cd "$REPO" && exec "$FAKE/less" "$ROOT/scripts/next-unit") >/dev/null 2>&1 3>&- &
    PIDS+=($!)
    (cd "$REPO" && exec -a vim sleep 600) >/dev/null 2>&1 3>&- &
    PIDS+=($!)
    sleep 0.2
    run "$ROOT/scripts/l0-running"
    [ "$status" -eq 1 ]
    [ -z "$output" ]
}

@test "outside a git checkout: exit 2 (which the driver reads as a failure, never as nothing found)" {
    cd "$BATS_TEST_TMPDIR"
    mkdir -p plain-dir && cd plain-dir
    run "$ROOT/scripts/l0-running"
    [ "$status" -eq 2 ]
}
