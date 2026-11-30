#!/usr/bin/env bats
# The live bite case (BUILD 3.1 item 1, stage 0 step 6): scripts/l0-running finds a real
# `claude` session started in travel-app's main checkout, since the CLI's process name is an
# implementation detail. It starts an interactive `claude` in a detached tmux session, checks,
# then kills it. Not part of `pnpm test` (CI has no claude); run it by hand:
#
#   TRIP_LIVE=1 bats tests/driver/live
#
# The main checkout is found from this repo with `git rev-parse --git-common-dir`, so it
# works from a worktree too.

setup() {
    [[ ${TRIP_LIVE:-} == 1 ]] || skip "live test: set TRIP_LIVE=1"
    command -v claude >/dev/null || skip "no claude on PATH"
    command -v tmux >/dev/null || skip "no tmux"
    ROOT=$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)
    MAIN=$(cd "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)
    SESSION="l0-running-live-$$"
}

teardown() {
    tmux kill-session -t "$SESSION" 2>/dev/null || true
}

@test "live: l0-running finds a real claude session started in the main checkout" {
    before=$(cd "$MAIN" && "$ROOT/scripts/l0-running" --claude | awk '{print $1}' | sort)
    tmux new-session -d -s "$SESSION" -c "$MAIN" claude
    pane_pid=$(tmux display-message -p -t "$SESSION" '#{pane_pid}')
    # The pane runs claude directly; wait until its process has its name.
    for _ in $(seq 100); do
        [[ -e /proc/$pane_pid ]] && grep -qE '^claude(\.exe)?$' "/proc/$pane_pid/comm" && break
        sleep 0.1
    done
    echo "pane pid $pane_pid comm=$(cat "/proc/$pane_pid/comm") argv0=$(tr '\0' '\n' <"/proc/$pane_pid/cmdline" | head -n1) cwd=$(readlink "/proc/$pane_pid/cwd")"
    run bash -c "cd '$MAIN' && '$ROOT/scripts/l0-running' --claude"
    echo "$output"
    [ "$status" -eq 0 ]
    grep -q "^$pane_pid claude $MAIN\$" <<<"$output"
    # From a worktree of the checkout too.
    run bash -c "cd '$ROOT' && '$ROOT/scripts/l0-running' --claude"
    grep -q "^$pane_pid claude $MAIN\$" <<<"$output"
    tmux kill-session -t "$SESSION"
    for _ in $(seq 50); do [[ -e /proc/$pane_pid ]] || break; sleep 0.1; done
    after=$(cd "$MAIN" && "$ROOT/scripts/l0-running" --claude | awk '{print $1}' | sort)
    ! grep -qx "$pane_pid" <<<"$after"
    echo "before: $before / after: $after"
}
