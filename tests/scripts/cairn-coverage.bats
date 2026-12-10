#!/usr/bin/env bats
# cairn-coverage (the ratchet over `cairn validate --coverage` W013 "decision has no refs"
# warnings), run in a scratch repo with the real script, a register, and a stub `cairn` on PATH
# that prints canned output and exits with a canned code.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    mkdir -p "$REPO/scripts/gates/cairn-coverage.d" "$STUBS"
    cp "$ROOT/scripts/gates/cairn-coverage" "$REPO/scripts/gates/"
    REGISTER="$REPO/scripts/gates/cairn-coverage.d/no-refs.txt"
    # Stub cairn: records its arguments, prints $STUB_CAIRN_OUT to stdout and $STUB_CAIRN_ERR
    # to stderr (files, either may be absent), and exits $STUB_CAIRN_RC.
    printf '%s\n' '#!/usr/bin/env bash' \
        'echo "$*" >>"$STUB_CAIRN_ARGS"' \
        '[[ -f $STUB_CAIRN_OUT ]] && cat "$STUB_CAIRN_OUT"' \
        '[[ -f $STUB_CAIRN_ERR ]] && cat "$STUB_CAIRN_ERR" >&2' \
        'exit "${STUB_CAIRN_RC:-0}"' >"$STUBS/cairn"
    chmod +x "$STUBS/cairn"
    # PATH without any real cairn, so only the stub (when STUBS is prepended) can answer.
    NO_CAIRN_PATH=$(tr ':' '\n' <<<"$PATH" | while read -r d; do
        if [[ -n $d && ! -x $d/cairn ]]; then printf '%s:' "$d"; fi
    done)
    NO_CAIRN_PATH=${NO_CAIRN_PATH%:}
    export PATH="$STUBS:$NO_CAIRN_PATH" STUB_CAIRN_RC=0 \
        STUB_CAIRN_OUT="$BATS_TEST_TMPDIR/cairn-out" STUB_CAIRN_ERR="$BATS_TEST_TMPDIR/cairn-err" \
        STUB_CAIRN_ARGS="$BATS_TEST_TMPDIR/cairn-args"
    cd "$REPO"
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify
}

# Canned cairn output: one W013 line per id given, plus a W012 line and a header and footer.
canned_w013() {
    {
        echo "Validating 3 libraries..."
        for id in "$@"; do
            printf 'WARN  W013  %s  Decision %s has no refs\n' "$id" "$id"
        done
        echo "WARN  W012    Identifier 'X' in docs/a.md is not referenced by any GVP element"
        echo "0 errors, $(($# + 1)) warnings"
    } >"$STUB_CAIRN_OUT"
}

register() {
    printf '%s\n' "$@" >"$REGISTER"
}

@test "cairn-coverage: passes when the W013 ids equal the register" {
    canned_w013 design:D12 build:D3 design:D7
    register build:D3 design:D12 design:D7
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output != *"a decision with no refs"* ]]
    [[ $output != *"has refs now"* ]]
}

@test "cairn-coverage: runs cairn as ci-checks did, 'cairn validate --coverage'" {
    canned_w013 design:D12
    register design:D12
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_CAIRN_ARGS")" = "validate --coverage" ]
}

@test "cairn-coverage: fails naming a new id (a W013 not in the register)" {
    canned_w013 design:D12 build:D3 design:D99
    register build:D3 design:D12
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    grep -qxF 'design:D99: a decision with no refs (add its refs; the register only shrinks)' <<<"$output"
    [[ $output != *"design:D12: a decision"* ]]
    [[ $output != *"build:D3: a decision"* ]]
}

@test "cairn-coverage: fails naming a stale id (in the register, no W013 any more)" {
    canned_w013 design:D12
    register build:D3 design:D12
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    grep -qxF 'build:D3: has refs now; remove it from scripts/gates/cairn-coverage.d/no-refs.txt' <<<"$output"
    [[ $output != *"design:D12: has refs now"* ]]
}

@test "cairn-coverage: fails when cairn exits non-zero, printing cairn's output" {
    canned_w013 design:D12
    register design:D12
    echo "ERROR E001  design:D12  bad ref 'nowhere:X'" >"$STUB_CAIRN_ERR"
    export STUB_CAIRN_RC=3
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"ERROR E001  design:D12  bad ref 'nowhere:X'"* ]]
    [[ $output == *"WARN  W013  design:D12  Decision design:D12 has no refs"* ]]
}

@test "cairn-coverage: exit 2 when the register is missing" {
    canned_w013 design:D12
    rm -f "$REGISTER"
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 2 ]
}

@test "cairn-coverage: exit 2 when cairn is not on PATH" {
    canned_w013 design:D12
    register design:D12
    PATH="$NO_CAIRN_PATH" run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 2 ]
    [ ! -f "$STUB_CAIRN_ARGS" ]
}

@test "cairn-coverage: W012 lines are ignored (not findings, not counted)" {
    {
        echo "WARN  W013  design:D12  Decision design:D12 has no refs"
        echo "WARN  W012    Identifier 'X' in docs/a.md is not referenced by any GVP element"
        echo "WARN  W012    Identifier 'Y' in docs/b.md is not referenced by any GVP element"
    } >"$STUB_CAIRN_OUT"
    register design:D12
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output != *"Identifier"* ]]
    [[ $output != *"docs/a.md"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "cairn-coverage: 1 decision(s) without refs, 1 in the register; 0 new, 0 stale" ]
}

@test "cairn-coverage: register comments and blank lines are ignored" {
    canned_w013 design:D12 build:D3
    register '# Decisions that had no refs; this register only shrinks.' '' 'build:D3' '' \
        '# another comment' 'design:D12' ''
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output != *"has refs now"* ]]
    [[ $output != *"#"*"has refs"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "cairn-coverage: 2 decision(s) without refs, 2 in the register; 0 new, 0 stale" ]
}

@test "cairn-coverage: duplicate W013 lines for one id count once" {
    canned_w013 design:D12 design:D12 build:D3
    register build:D3 design:D12
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "cairn-coverage: 2 decision(s) without refs, 2 in the register; 0 new, 0 stale" ]
}

@test "cairn-coverage: the summary line carries the counts (n, r, new, stale)" {
    canned_w013 design:D12 build:D3 design:D99 design:D98
    register build:D3 design:D12 build:D1
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    [ "${lines[${#lines[@]} - 1]}" = "cairn-coverage: 4 decision(s) without refs, 3 in the register; 2 new, 1 stale" ]
    grep -qxF 'design:D99: a decision with no refs (add its refs; the register only shrinks)' <<<"$output"
    grep -qxF 'design:D98: a decision with no refs (add its refs; the register only shrinks)' <<<"$output"
    grep -qxF 'build:D1: has refs now; remove it from scripts/gates/cairn-coverage.d/no-refs.txt' <<<"$output"
}

# The register only shrinks against the base (the merge-base with origin/main, or HEAD^1 on main),
# the rule ci-checks uses for gates-active.json.
commit_register() {
    git add -A
    git commit -q -m "$1" --no-verify
}

@test "cairn-coverage: an id added to the register since the base fails, even with a matching W013" {
    canned_w013 design:D12
    register design:D12
    commit_register "register at the base"
    canned_w013 design:D12 design:D99
    register design:D12 design:D99
    commit_register "an id added"
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    grep -qxF 'design:D99: added to the register since the base (it only shrinks: give the decision refs)' <<<"$output"
}

@test "cairn-coverage: an id added only in the working tree fails too" {
    canned_w013 design:D12
    register design:D12
    commit_register "register at the base"
    commit_register "a second commit" || git commit -q --allow-empty -m second --no-verify
    canned_w013 design:D12 design:D99
    register design:D12 design:D99
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    grep -qxF 'design:D99: added to the register since the base (it only shrinks: give the decision refs)' <<<"$output"
}

@test "cairn-coverage: removing an id from the register since the base passes" {
    canned_w013 design:D12 build:D3
    register design:D12 build:D3
    commit_register "register at the base"
    canned_w013 design:D12
    register design:D12
    commit_register "build:D3 got refs"
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 0 ]
}

@test "cairn-coverage: an origin/main base is used when it exists and isn't HEAD" {
    canned_w013 design:D12
    register design:D12
    commit_register "register on main"
    git update-ref refs/remotes/origin/main HEAD
    git commit -q --allow-empty -m "between" --no-verify
    canned_w013 design:D12 design:D99
    register design:D12 design:D99
    commit_register "an id added two commits after origin/main"
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    grep -qxF 'design:D99: added to the register since the base (it only shrinks: give the decision refs)' <<<"$output"
}

@test "cairn-coverage: no W013 at all with a non-empty register fails, printing what cairn ran and said" {
    echo "WARN  W006  design:D1  Element design:D1 has unreviewed updates" >"$STUB_CAIRN_OUT"
    register design:D12
    run scripts/gates/cairn-coverage
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"cairn printed no W013 lines, but the register lists 1"* ]]
    [[ $output == *"cairn: $STUBS/cairn"* ]]
    [[ $output == *"  | WARN  W006  design:D1"* ]]
}
