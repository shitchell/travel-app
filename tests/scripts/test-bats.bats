#!/usr/bin/env bats
# scripts/test-bats: the parallel runner's exit code, budget, serial fallback and real-git shim,
# on fixture suites in tests/fixtures/test-bats.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    FIX=tests/fixtures/test-bats
    cd "$ROOT"
    unset TEST_BATS_BUDGET TEST_BATS_BUDGET_STRICT TEST_BATS_PARALLEL
    export TEST_BATS_JOBS=2
}

@test "a passing run exits 0, lists its slowest file and stays in budget" {
    run scripts/test-bats "$FIX/pass.bats"
    [ "$status" -eq 0 ]
    [[ $output == *"slowest files"*"pass.bats"* ]]
    [[ ${lines[-1]} == "test-bats: "*"s wall, 2 job(s), exit 0; budget 1860s" ]]
}

@test "a failing test fails the run" {
    run scripts/test-bats "$FIX/pass.bats" "$FIX/fail.bats"
    [ "$status" -ne 0 ]
    [[ ${lines[-1]} == *"exit 1;"* ]]
}

@test "over budget warns loudly and passes; TEST_BATS_BUDGET_STRICT=1 fails it" {
    TEST_BATS_BUDGET=0 run scripts/test-bats "$FIX/pass.bats"
    [ "$status" -eq 0 ]
    [[ $output == *"OVER BUDGET: "*" > 0s"* ]]
    [[ ${lines[-1]} == *"OVER BUDGET (0s)" ]]
    TEST_BATS_BUDGET=0 TEST_BATS_BUDGET_STRICT=1 run scripts/test-bats "$FIX/pass.bats"
    [ "$status" -eq 1 ]
}

@test "without GNU parallel the suites run serially, with a warning, and still pass" {
    TEST_BATS_PARALLEL=no-such-parallel-binary run scripts/test-bats "$FIX/pass.bats"
    [ "$status" -eq 0 ]
    [[ $output == *"GNU parallel isn't installed"* ]]
    [[ ${lines[-1]} == *"1 job(s), exit 0"* ]]
}

@test "the suites run with GIT_PASSTHROUGH=true and the git on PATH left as it is" {
    mkdir -p "$BATS_TEST_TMPDIR/wrap"
    export FAKE_GIT_LOG="$BATS_TEST_TMPDIR/wrapper-called"
    printf '#!/usr/bin/env bash\n[[ -z ${IN_FIXTURE:-} ]] || echo "$GIT_PASSTHROUGH" >"$FAKE_GIT_LOG"\nexec %q "$@"\n' \
        "$(command -v git)" >"$BATS_TEST_TMPDIR/wrap/git"
    chmod +x "$BATS_TEST_TMPDIR/wrap/git"
    unset GIT_PASSTHROUGH
    PATH="$BATS_TEST_TMPDIR/wrap:$PATH" run scripts/test-bats "$FIX/git.bats"
    [ "$status" -eq 0 ]
    # the wrapper first on PATH was the git the fixture ran, and it saw the switch
    [ "$(cat "$FAKE_GIT_LOG")" = true ]
}
