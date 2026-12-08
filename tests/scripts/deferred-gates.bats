#!/usr/bin/env bats
# The deferred gates (BUILD 6 deferred table): one script each, a no-op in ci-checks until its
# flag in .ai/gates-active.json is on. Each must fail closed, naming its trigger chunk, when its
# subject doesn't exist yet, so a flag flipped on early turns ci-checks red instead of passing.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    mkdir -p "$REPO/scripts/gates" "$REPO/.ai" "$STUBS"
    # A pnpm with no trip CLI behind it: every call fails the way `pnpm exec` does for a missing bin.
    printf '#!/usr/bin/env bash\necho "pnpm $*" >>"$STUB_RUNS"\necho "Command \\"trip\\" not found" >&2\nexit 254\n' \
        >"$STUBS/pnpm"
    chmod +x "$STUBS/pnpm"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs"
    git -C "$REPO" init -q
    cd "$REPO"
}

# install_gate <name>: the real script must exist and be executable; copy it into the scratch repo.
install_gate() {
    [ -f "$ROOT/scripts/gates/$1" ]
    [ -x "$ROOT/scripts/gates/$1" ]
    cp "$ROOT/scripts/gates/$1" scripts/gates/
}

# placeholder_fails_closed <name> <trigger>: exit 1, the stderr message names the trigger.
placeholder_fails_closed() {
    install_gate "$1"
    grep -qF 'ci-checks runs this only while its flag in .ai/gates-active.json is on' "scripts/gates/$1"
    run --separate-stderr "scripts/gates/$1"
    echo "stdout: $output"
    echo "stderr: $stderr"
    [ "$status" -eq 1 ]
    [[ $stderr == *"$1: not built yet: "*"$2"*" builds its subject and fills in this script (BUILD §6 deferred table)"* ]]
}

@test "ajv-build: exists, is executable, fails closed naming C1" {
    placeholder_fails_closed ajv-build C1
}

@test "a11y: exists, is executable, fails closed naming C12" {
    placeholder_fails_closed a11y C12
}

@test "visual: exists, is executable, fails closed naming C13" {
    placeholder_fails_closed visual C13
}

@test "csp-goldens: exists, is executable, fails closed naming C16" {
    placeholder_fails_closed csp-goldens C16
}

@test "outside-sends: exists, is executable, fails closed naming C16" {
    placeholder_fails_closed outside-sends C16
}

@test "a11y and visual define their thresholds as readonly variables" {
    install_gate a11y
    install_gate visual
    grep -qE '^readonly A11Y_BLOCKING_IMPACTS="serious critical"' scripts/gates/a11y
    grep -qE '^readonly VISUAL_MAX_DIFF_PIXELS=0\b' scripts/gates/visual
}

@test "mutation-floor: .ai/mutation-floor.json starts with no floor, non-blocking, set by residue R-05" {
    [ "$(jq -c '{floor, blocking}' "$ROOT/.ai/mutation-floor.json")" = '{"floor":null,"blocking":false}' ]
    [[ $(jq -r .setBy "$ROOT/.ai/mutation-floor.json") == *"R-05"* ]]
}

@test "mutation-floor: exists, is executable, fails closed while the floor is null" {
    install_gate mutation-floor
    grep -qF 'ci-checks runs this only while its flag in .ai/gates-active.json is on' scripts/gates/mutation-floor
    cp "$ROOT/.ai/mutation-floor.json" .ai/
    run mutation_floor_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"mutation-floor: no floor set yet (residue R-05)"* ]]
}

mutation_floor_run() { scripts/gates/mutation-floor 2>&1; }

@test "mutation-floor: fails closed with no .ai/mutation-floor.json at all" {
    install_gate mutation-floor
    run mutation_floor_run
    echo "$output"
    [ "$status" -ne 0 ]
}

@test "trip-validate: exists, is executable, fails closed naming C1 when there is no trip CLI" {
    install_gate trip-validate
    grep -qF 'ci-checks runs this only while its flag in .ai/gates-active.json is on' scripts/gates/trip-validate
    run trip_validate_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *C1* ]]
    [[ $output != *"fixture dir(s) valid"* ]]
}

trip_validate_run() { scripts/gates/trip-validate 2>&1; }

# A pnpm that succeeds, recording its arguments, and fails for any argument named in $STUB_FAIL.
passing_pnpm() {
    printf '#!/usr/bin/env bash\necho "pnpm $*" >>"$STUB_RUNS"\n[[ " $STUB_FAIL " != *" ${@: -1} "* ]]\n' >"$STUBS/pnpm"
    export STUB_FAIL=''
}

# The `trip validate` calls the stub saw, in order, with any trailing slash dropped.
validate_calls() { grep -F 'exec trip validate ' "$STUB_RUNS" | sed 's|/$||'; }

@test "trip-validate: validates the demo, then each fixture dir in sorted order, and prints the count" {
    install_gate trip-validate
    passing_pnpm
    mkdir -p tests/fixtures/valid/b-second tests/fixtures/valid/a-first
    touch tests/fixtures/valid/b-second/trip.yaml tests/fixtures/valid/a-first/trip.yaml tests/fixtures/valid/not-a-dir.txt
    run trip_validate_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(validate_calls)" = 'pnpm exec trip validate demo
pnpm exec trip validate tests/fixtures/valid/a-first
pnpm exec trip validate tests/fixtures/valid/b-second' ]
    [ "${lines[${#lines[@]} - 1]}" = "trip-validate: demo + 2 fixture dir(s) valid" ]
}

@test "trip-validate: no fixture dirs is fine: the demo alone" {
    install_gate trip-validate
    passing_pnpm
    run trip_validate_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(validate_calls)" = 'pnpm exec trip validate demo' ]
    [ "${lines[${#lines[@]} - 1]}" = "trip-validate: demo + 0 fixture dir(s) valid" ]
}

@test "trip-validate: one fixture dir that fails validation fails the gate" {
    install_gate trip-validate
    passing_pnpm
    mkdir -p tests/fixtures/valid/a-first tests/fixtures/valid/b-bad
    touch tests/fixtures/valid/a-first/trip.yaml tests/fixtures/valid/b-bad/trip.yaml
    export STUB_FAIL='tests/fixtures/valid/b-bad tests/fixtures/valid/b-bad/'
    run trip_validate_run
    echo "$output"
    [ "$status" -ne 0 ]
    validate_calls | grep -qxF 'pnpm exec trip validate tests/fixtures/valid/b-bad'
    [[ $output != *"fixture dir(s) valid"* ]]
}

@test "trip-validate: a demo that fails validation fails the gate" {
    install_gate trip-validate
    passing_pnpm
    export STUB_FAIL=demo
    run trip_validate_run
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output != *"fixture dir(s) valid"* ]]
}

# schema-dialect (C1): the gate is `trip validate --only dialect` over the repo's schema/.
schema_dialect_run() { scripts/gates/schema-dialect 2>&1; }

@test "schema-dialect: is executable and still says ci-checks runs it only while flagged" {
    install_gate schema-dialect
    grep -qF 'ci-checks runs this only while its flag in .ai/gates-active.json is on' scripts/gates/schema-dialect
}

@test "schema-dialect: runs exactly pnpm exec trip validate --only dialect, and passes when it passes" {
    install_gate schema-dialect
    passing_pnpm
    run schema_dialect_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(grep -F 'exec trip ' "$STUB_RUNS")" = 'pnpm exec trip validate --only dialect' ]
}

@test "schema-dialect: fails when trip validate --only dialect fails" {
    install_gate schema-dialect
    passing_pnpm
    export STUB_FAIL=dialect
    run schema_dialect_run
    echo "$output"
    [ "$status" -ne 0 ]
    grep -qxF 'pnpm exec trip validate --only dialect' "$STUB_RUNS"
}

@test "schema-dialect: fails closed when there is no trip CLI" {
    install_gate schema-dialect
    run schema_dialect_run
    echo "$output"
    [ "$status" -ne 0 ]
}

@test "schema-dialect: is no longer the not-built-yet placeholder" {
    install_gate schema-dialect
    run grep -qF 'not built yet' scripts/gates/schema-dialect
    [ "$status" -eq 1 ]
}
