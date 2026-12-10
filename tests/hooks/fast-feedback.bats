#!/usr/bin/env bats
# fast-feedback.sh (PostToolUse Edit|Write): format + lint the edited file, report diagnostics
# through additionalContext, and cache lint-clean content so pre-commit's lint skips it
# (scripts/gates/lint-staged-cached). Run in a scratch repo using the real linters.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    HOOK="$ROOT/.claude/hooks/fast-feedback.sh"
    LINT_STAGED="$ROOT/scripts/gates/lint-staged-cached"
    REPO="$BATS_TEST_TMPDIR/repo"
    mkdir -p "$REPO/node_modules/.bin"
    # The repo's own linters, behind wrappers (the pnpm shims find their packages from their path).
    for b in prettier eslint stylelint; do
        printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "$ROOT/node_modules/.bin/$b" >"$REPO/node_modules/.bin/$b"
        chmod +x "$REPO/node_modules/.bin/$b"
    done
    cd "$REPO"
    echo '{ "type": "module" }' >package.json
    echo 'export default [{ rules: { "no-unused-vars": "error" } }];' >eslint.config.js
    echo 'export default { rules: { "color-no-invalid-hex": true } };' >stylelint.config.js
    echo node_modules/ >.gitignore
    git init -q -b main
    git config user.email t@example.org
    git config user.name t
    git config commit.gpgsign false
    git add -A
    git commit -q -m init --no-verify
    CACHE="$(git rev-parse --path-format=absolute --git-common-dir)/lint-clean-cache"
}

edit_input() { # edit_input <file_path> [tool]
    jq -cn --arg f "$1" --arg t "${2:-Write}" --arg cwd "$REPO" '{
        session_id: "s1", transcript_path: "/dev/null", cwd: $cwd,
        hook_event_name: "PostToolUse", tool_name: $t,
        tool_input: { file_path: $f, content: "" }, tool_response: {}
    }'
}

hook() { run --separate-stderr "$HOOK" <<<"$(edit_input "$@")"; }

context() { jq -r .hookSpecificOutput.additionalContext <<<"$output"; }

@test "a lint error surfaces in additionalContext, and nothing is cached" {
    printf 'const unused = 1;\n' >a.js
    hook "$REPO/a.js"
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    [ "$(jq -r .hookSpecificOutput.hookEventName <<<"$output")" = PostToolUse ]
    [[ "$(context)" == "[guard:fast-feedback]"* ]]
    [[ "$(context)" == *"a.js"* ]]
    [[ "$(context)" == *no-unused-vars* ]]
    [ ! -s "$CACHE" ]
}

@test "a clean file is formatted, is silent, and its content is cached" {
    printf 'export const a  =  1\n' >a.js
    hook "$REPO/a.js" Edit
    echo "$output $stderr"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    [ -z "$stderr" ]
    [ "$(cat a.js)" = 'export const a = 1;' ]
    grep -q "^$(git hash-object a.js) .* a.js$" "$CACHE"
}

@test "a relative file_path resolves against the input cwd" {
    printf 'const unused = 1;\n' >a.js
    hook a.js
    [[ "$(context)" == *no-unused-vars* ]]
}

@test "a css error surfaces through stylelint" {
    printf 'a {\n  color: #1234567;\n}\n' >a.css
    hook "$REPO/a.css"
    echo "$output"
    [[ "$(context)" == *color-no-invalid-hex* ]]
}

@test "trip validate --file runs on data files only when the repo has the trip CLI" {
    printf '{ "a": 1 }\n' >trip.json
    hook "$REPO/trip.json"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    printf '#!/usr/bin/env bash\necho "trip: $1 $2 $3"\nexit 1\n' >node_modules/.bin/trip
    chmod +x node_modules/.bin/trip
    hook "$REPO/trip.json"
    echo "$output"
    [[ "$(context)" == *"trip: validate --file $REPO/trip.json"* ]]
}

@test "journey files (tests/e2e/journeys/, tests/e2e/fixtures/journeys/) are not trip-validated" {
    printf '#!/usr/bin/env bash\necho "trip: $1 $2 $3"\nexit 1\n' >node_modules/.bin/trip
    chmod +x node_modules/.bin/trip
    mkdir -p tests/e2e/journeys tests/e2e/fixtures/journeys tests/e2e/other
    for f in tests/e2e/journeys/j.yaml tests/e2e/fixtures/journeys/j.yaml; do
        printf 'journey: j\nsteps: []\n' >"$f"
        hook "$REPO/$f"
        [ "$status" -eq 0 ]
        [ -z "$output" ]
    done
    # Another YAML file in tests/e2e/ is still validated.
    printf 'a: 1\n' >tests/e2e/other/j.yaml
    hook "$REPO/tests/e2e/other/j.yaml"
    [[ "$(context)" == *"trip: validate --file $REPO/tests/e2e/other/j.yaml"* ]]
}

@test "a file outside a repo with this tooling is left alone" {
    mkdir -p "$BATS_TEST_TMPDIR/plain"
    printf 'const unused = 1;\n' >"$BATS_TEST_TMPDIR/plain/a.js"
    hook "$BATS_TEST_TMPDIR/plain/a.js"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    rm node_modules/.bin/prettier
    printf 'const unused = 1;\n' >a.js
    hook "$REPO/a.js"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
}

@test "malformed stdin is reported (exit 2, prefixed, on stderr)" {
    for bad in 'not json' '[]' '{}' '{"tool_input":{}}' '{"tool_input":{"file_path":3}}'; do
        run --separate-stderr "$HOOK" <<<"$bad"
        echo "$bad -> $status $stderr"
        [ "$status" -eq 2 ]
        [ -z "$output" ]
        [[ $stderr == "[guard:fast-feedback]"* ]]
    done
}

@test "lint-staged-cached: a file the hook linted clean is skipped, a changed one is linted" {
    printf 'export const a = 1;\n' >a.js
    hook "$REPO/a.js"
    [ -z "$output" ]
    printf 'const unused = 2;\n' >b.js
    git add a.js b.js
    run "$LINT_STAGED" a.js b.js
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output == *"1 file already linted clean"* ]]
    [[ $output == *b.js* ]]
    [[ $output == *no-unused-vars* ]]
}

@test "lint-staged-cached: the STAGED content is what counts, and a cached key skips lint" {
    # Forge a cache entry for a staged blob that would fail lint: it is skipped, so it passes.
    printf 'const unused = 3;\n' >c.js
    git add c.js
    source "$ROOT/scripts/gates/lint-cache.sh"
    lint_cache_key "$REPO" c.js "$(git ls-files -s -- c.js | cut -d' ' -f2)" >>"$CACHE"
    run "$LINT_STAGED" c.js
    echo "$output"
    [ "$status" -eq 0 ]
    # Changing the working copy alone doesn't matter; changing what's staged does.
    printf 'const unused = 4;\n' >c.js
    run "$LINT_STAGED" c.js
    [ "$status" -eq 0 ]
    git add c.js
    run "$LINT_STAGED" c.js
    [ "$status" -ne 0 ]
    [[ $output == *no-unused-vars* ]]
}

@test "lint-staged-cached: a clean uncached file passes and is then cached" {
    printf 'export const d = 1;\n' >d.js
    git add d.js
    run "$LINT_STAGED" d.js
    [ "$status" -eq 0 ]
    run "$LINT_STAGED" d.js
    [[ $output == *"1 file already linted clean"* ]]
}

@test "lint-staged-cached: a lint-config change invalidates the cache" {
    printf 'export var e = 1;\n' >e.js
    hook "$REPO/e.js"
    [ -z "$output" ]
    git add e.js
    run "$LINT_STAGED" e.js
    [ "$status" -eq 0 ]
    echo 'export default [{ rules: { "no-unused-vars": "error", "no-var": "error" } }];' >eslint.config.js
    run "$LINT_STAGED" e.js
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output == *no-var* ]]
}

@test "lint-staged-cached: stylelint runs on staged css, and no files is a no-op" {
    printf 'a {\n  color: #1234567;\n}\n' >a.css
    git add a.css
    run "$LINT_STAGED" a.css
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output == *color-no-invalid-hex* ]]
    run "$LINT_STAGED"
    [ "$status" -eq 0 ]
}

@test "the cache lives in the common git dir, shared by worktrees" {
    git worktree add -q "$BATS_TEST_TMPDIR/wt" -b wt
    cp -r node_modules "$BATS_TEST_TMPDIR/wt/"
    printf 'export const f = 1;\n' >"$BATS_TEST_TMPDIR/wt/f.js"
    hook "$BATS_TEST_TMPDIR/wt/f.js"
    [ -z "$output" ]
    grep -q " f.js$" "$CACHE"
}
