#!/usr/bin/env bats
# scripts/test-tier: a tier with no files says so, and tells ci-checks it skipped (through
# CI_CHECKS_SKIP_FILE) so the run reports it as skipped, never as a pass (BUILD 6, tests per tier).

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    SKIP_FILE="$BATS_TEST_TMPDIR/skip"
    mkdir -p "$REPO/scripts" "$STUBS"
    cp "$ROOT/scripts/test-tier" "$REPO/scripts/"
    printf '#!/usr/bin/env bash\necho "pnpm $*" >>"$STUB_RUNS"\necho "1 passed"\n' >"$STUBS/pnpm"
    chmod +x "$STUBS/pnpm"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs"
    unset CI_CHECKS_SKIP_FILE
    git -C "$REPO" init -q
    cd "$REPO"
}

@test "an empty golden tier writes skipped-no-files to CI_CHECKS_SKIP_FILE and still says SKIPPED" {
    CI_CHECKS_SKIP_FILE="$SKIP_FILE" run scripts/test-tier golden
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$output" = "test:golden: SKIPPED, ran nothing (no packages/*/src/**/*.golden.test.ts files yet)" ]
    [ "$(cat "$SKIP_FILE")" = "skipped-no-files: no packages/*/src/**/*.golden.test.ts files yet" ]
    [ ! -f "$STUB_RUNS" ]
}

@test "an empty e2e tier writes skipped-no-files naming its own pattern" {
    CI_CHECKS_SKIP_FILE="$SKIP_FILE" run scripts/test-tier e2e
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$output" = "test:e2e: SKIPPED, ran nothing (no tests/e2e/** files yet)" ]
    [ "$(cat "$SKIP_FILE")" = "skipped-no-files: no tests/e2e/** files yet" ]
}

@test "an empty tier with CI_CHECKS_SKIP_FILE unset writes no skip file" {
    run scripts/test-tier cli
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$output" = "test:cli: SKIPPED, ran nothing (no packages/*/src/**/*.cli.test.ts files yet)" ]
    [ ! -e "$SKIP_FILE" ]
    [ -z "$(git status --porcelain --untracked-files=all -- . ':!scripts')" ]
}

@test "an empty tier with CI_CHECKS_SKIP_FILE set but empty writes no skip file" {
    CI_CHECKS_SKIP_FILE='' run scripts/test-tier cli
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$output" = "test:cli: SKIPPED, ran nothing (no packages/*/src/**/*.cli.test.ts files yet)" ]
    [ -z "$(git status --porcelain --untracked-files=all -- . ':!scripts')" ]
}

@test "a tier with files runs its project and writes no skip file" {
    mkdir -p packages/core/src
    touch packages/core/src/a.golden.test.ts
    CI_CHECKS_SKIP_FILE="$SKIP_FILE" run scripts/test-tier golden
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_RUNS")" = "pnpm exec vitest run --project golden" ]
    [ ! -e "$SKIP_FILE" ]
}

# The e2e budget (BUILD 5.3; residue R-02; C13): the run is timed and ends with a budget line,
# a warning by default, failing only with TEST_E2E_BUDGET_STRICT=1.
e2e_files() { mkdir -p tests/e2e && touch tests/e2e/a.spec.ts; }

@test "e2e: runs playwright and ends with its wall time and the 256 s budget" {
    e2e_files
    run scripts/test-tier e2e
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(cat "$STUB_RUNS")" = "pnpm exec playwright test" ]
    [[ ${lines[${#lines[@]} - 1]} =~ ^test:e2e:\ [0-9]+s\ wall,\ exit\ 0\;\ budget\ 256s$ ]]
}

@test "e2e: over TEST_E2E_BUDGET it prints OVER BUDGET but still exits 0 (a warning by default)" {
    e2e_files
    printf '#!/usr/bin/env bash\necho "pnpm $*" >>"$STUB_RUNS"\nsleep 1.2\n' >"$STUBS/pnpm"
    TEST_E2E_BUDGET=0 run scripts/test-tier e2e
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *"test:e2e: OVER BUDGET: "*"s > 0s (TEST_E2E_BUDGET)"* ]]
    [[ ${lines[${#lines[@]} - 1]} == *"OVER BUDGET (0s)" ]]
}

@test "e2e: over budget with TEST_E2E_BUDGET_STRICT=1 it fails" {
    e2e_files
    printf '#!/usr/bin/env bash\necho "pnpm $*" >>"$STUB_RUNS"\nsleep 1.2\n' >"$STUBS/pnpm"
    TEST_E2E_BUDGET=0 TEST_E2E_BUDGET_STRICT=1 run scripts/test-tier e2e
    echo "$output"
    [ "$status" -eq 1 ]
}

@test "e2e: playwright's own failure is the exit code, within budget or not" {
    e2e_files
    printf '#!/usr/bin/env bash\nexit 3\n' >"$STUBS/pnpm"
    run scripts/test-tier e2e
    [ "$status" -eq 3 ]
    [[ ${lines[${#lines[@]} - 1]} == *"exit 3; budget 256s" ]]
}
