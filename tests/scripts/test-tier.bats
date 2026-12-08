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
