#!/usr/bin/env bats
# scripts/gates/travel-data-parity (plan v0.2 C20; deviation D2-46; spec H12): the vendored
# tests/fixtures/travel-data/commit-msg must be byte-identical to the sibling travel-data
# checkout's scripts/gates/commit-msg. Sibling = $TRAVEL_DATA_SRC, else <main checkout>/../travel-data
# (the main checkout from `git rev-parse --git-common-dir`, so a chunk worktree finds it).
# Different or missing → exit 1; a missing sibling fails, never skips (outside Actions). Under
# GITHUB_ACTIONS=true only, it writes its skip line to $CI_CHECKS_SKIP_FILE and exits 0 (CI has no
# sibling; test:cli runs the vendored copy). It is an always-on ci-checks CHECKS member.
#
# Each case runs the real gate copied into a scratch repo (its own vendored copy), with a
# scratch sibling.

SKIP_LINE='skipped-ci: CI has no travel-data checkout; test:cli runs the vendored copy'

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    GATE_SRC="$ROOT/scripts/gates/travel-data-parity"
    BASE="$BATS_TEST_TMPDIR/base"
    REPO="$BASE/travel-app"
    SIB="$BASE/travel-data"
    SKIP_FILE="$BATS_TEST_TMPDIR/skip"
    unset GITHUB_ACTIONS TRAVEL_DATA_SRC CI_CHECKS_SKIP_FILE
    mkdir -p "$REPO/scripts/gates" "$REPO/tests/fixtures/travel-data" "$SIB/scripts/gates"
    [[ -x $GATE_SRC ]] || {
        echo "missing gate: $GATE_SRC"
        return 1
    }
    cp -p "$GATE_SRC" "$REPO/scripts/gates/travel-data-parity"
    printf '#!/usr/bin/env bash\necho a commit-msg check\n' >"$REPO/tests/fixtures/travel-data/commit-msg"
    cp -p "$REPO/tests/fixtures/travel-data/commit-msg" "$SIB/scripts/gates/commit-msg"
    cd "$REPO"
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify
}

gate() { run --separate-stderr scripts/gates/travel-data-parity; }

@test "same: a sibling (TRAVEL_DATA_SRC) whose commit-msg is byte-identical passes, writing no skip file" {
    TRAVEL_DATA_SRC=$SIB CI_CHECKS_SKIP_FILE=$SKIP_FILE gate
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    [ ! -e "$SKIP_FILE" ]
}

@test "differ: a sibling commit-msg that differs by one byte fails" {
    printf '\n' >>"$SIB/scripts/gates/commit-msg"
    TRAVEL_DATA_SRC=$SIB gate
    echo "$output $stderr"
    [ "$status" -eq 1 ]
}

@test "missing sibling: TRAVEL_DATA_SRC naming no checkout fails outside Actions, never skips" {
    TRAVEL_DATA_SRC="$BATS_TEST_TMPDIR/no-such-dir" CI_CHECKS_SKIP_FILE=$SKIP_FILE gate
    echo "$output $stderr"
    [ "$status" -eq 1 ]
    [ ! -s "$SKIP_FILE" ]
}

@test "missing sibling: a sibling checkout without scripts/gates/commit-msg fails" {
    rm "$SIB/scripts/gates/commit-msg"
    TRAVEL_DATA_SRC=$SIB gate
    [ "$status" -eq 1 ]
}

@test "missing vendored copy: no tests/fixtures/travel-data/commit-msg fails" {
    rm tests/fixtures/travel-data/commit-msg
    TRAVEL_DATA_SRC=$SIB gate
    [ "$status" -eq 1 ]
}

@test "default sibling: without TRAVEL_DATA_SRC it compares with <main checkout>/../travel-data" {
    gate
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    printf 'changed\n' >>"$SIB/scripts/gates/commit-msg"
    gate
    [ "$status" -eq 1 ]
}

@test "default sibling from a chunk worktree: the main checkout is found through --git-common-dir" {
    mkdir -p "$BATS_TEST_TMPDIR/elsewhere"
    git worktree add -q "$BATS_TEST_TMPDIR/elsewhere/wt" -b chunk/1-x
    cd "$BATS_TEST_TMPDIR/elsewhere/wt"
    gate
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    rm -rf "$SIB"
    gate
    [ "$status" -eq 1 ]
}

@test "missing sibling by default (no TRAVEL_DATA_SRC, no ../travel-data) fails outside Actions" {
    rm -rf "$SIB"
    CI_CHECKS_SKIP_FILE=$SKIP_FILE gate
    echo "$output $stderr"
    [ "$status" -eq 1 ]
    [ ! -s "$SKIP_FILE" ]
}

@test "GITHUB_ACTIONS=true: writes the skip line to CI_CHECKS_SKIP_FILE and exits 0, even with no sibling" {
    rm -rf "$SIB"
    GITHUB_ACTIONS=true CI_CHECKS_SKIP_FILE=$SKIP_FILE gate
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    [ "$(cat "$SKIP_FILE")" = "$SKIP_LINE" ]
}

@test "only GITHUB_ACTIONS=true skips: CI=true alone still compares and fails on a missing sibling" {
    rm -rf "$SIB"
    CI=true GITHUB_ACTIONS=false CI_CHECKS_SKIP_FILE=$SKIP_FILE gate
    [ "$status" -eq 1 ]
    [ ! -s "$SKIP_FILE" ]
}

@test "the repo's vendored copy exists and is executable bash" {
    [ -x "$ROOT/tests/fixtures/travel-data/commit-msg" ]
    head -n1 "$ROOT/tests/fixtures/travel-data/commit-msg" | grep -qx '#!/usr/bin/env bash'
}

@test "ci-checks lists travel-data-parity among its always-on CHECKS" {
    grep -qE '^ *"travel-data-parity\|scripts/gates/travel-data-parity"$' "$ROOT/scripts/gates/ci-checks"
}

@test "ci.yml's apt line installs mosquitto for the broker tests (D2-23)" {
    grep -E 'apt-get install .*\bmosquitto\b' "$ROOT/.github/workflows/ci.yml"
}
