#!/usr/bin/env bats
# scripts/gates/a11y, axe at the journey checkpoints (BUILD 5.3; BUILD 6 deferred table, trigger
# C12; plan v0.1 C12; residue R-02). Built by C12, so it no longer fails closed as a placeholder.
#
# What it runs (C12's choice): it replays every journey file in tests/e2e/journeys/*.yaml, in
# sorted order, as `pnpm exec trip-drive journey <file> --json`, and reads each report's
# `checkpoints[].violations` itself. It blocks on the impacts in A11Y_BLOCKING_IMPACTS ("serious
# critical"), reports lower ones, and fails closed when it sampled nothing: no journey files, a
# journey that didn't run to a report or failed, or no checkpoint at all. Its last line on a pass:
#   a11y: <journeys> journey(s), <checkpoints> checkpoint(s), 0 blocking finding(s)
# where a checkpoint counts once per scheme it ran in.
#
# The trip-drive runner is a stub `pnpm` on PATH, printing canned reports from $STUB_REPORTS.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    STUB_REPORTS="$BATS_TEST_TMPDIR/reports"
    mkdir -p "$REPO/scripts/gates" "$REPO/tests/e2e/journeys" "$STUBS" "$STUB_REPORTS"
    [ -f "$ROOT/scripts/gates/a11y" ]
    [ -x "$ROOT/scripts/gates/a11y" ]
    cp "$ROOT/scripts/gates/a11y" "$REPO/scripts/gates/"
    # `pnpm exec trip-drive journey <file> --json`: records the call, prints the canned report for
    # <file>'s basename and exits with its canned code (default 0). With no canned report it fails
    # the way `pnpm exec` does for a missing bin.
    cat >"$STUBS/pnpm" <<'EOF'
#!/usr/bin/env bash
echo "pnpm $*" >>"$STUB_RUNS"
if [[ $1 == exec && $2 == trip-drive && $3 == journey ]]; then
    base=$(basename "$4" .yaml)
    if [[ -f $STUB_REPORTS/$base.json ]]; then
        cat "$STUB_REPORTS/$base.json"
        exit "$(cat "$STUB_REPORTS/$base.code" 2>/dev/null || echo 0)"
    fi
fi
echo 'Command "trip-drive" not found' >&2
exit 254
EOF
    chmod +x "$STUBS/pnpm"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs" STUB_REPORTS
    git -C "$REPO" init -q
    cd "$REPO"
}

a11y_run() { scripts/gates/a11y 2>&1; }

# journey <name>: a journey file in the scratch repo.
journey() { printf 'journey: %s\napp: demo\nsteps:\n  - checkpoint: x\n' "$1" >"tests/e2e/journeys/$1.yaml"; }

# report <name> <checkpoints-json> [ok] [code]: the canned `--json` report for journey <name>.
report() {
    local ok=${3:-true}
    jq -n --arg j "$1" --argjson cps "$2" --argjson ok "$ok" \
        '{journey: $j, file: ("tests/e2e/journeys/" + $j + ".yaml"), ok: $ok,
          steps: [{index: 1, step: "checkpoint", ok: $ok}],
          failed: (if $ok then null else {index: 1, step: "checkpoint", error: "failed"} end),
          checkpoints: $cps}' >"$STUB_REPORTS/$1.json"
    echo "${4:-0}" >"$STUB_REPORTS/$1.code"
}

# cp <name> <scheme> [violations-json]
cp_json() { jq -nc --arg n "$1" --arg s "$2" --argjson v "${3:-[]}" '{name: $n, scheme: $s, violations: $v}'; }

clean_two_journeys() {
    journey alpha
    journey beta
    report alpha "[$(cp_json trips light),$(cp_json trips dark)]"
    report beta "[$(cp_json home light)]"
}

@test "a11y: is no longer the fail-closed placeholder" {
    run grep -qF 'not built yet' scripts/gates/a11y
    [ "$status" -eq 1 ]
}

@test "a11y: the flag is on in .ai/gates-active.json (C12 flips it)" {
    [ "$(jq -r '.gates.a11y.active' "$ROOT/.ai/gates-active.json")" = true ]
}

@test "a11y: keeps its threshold, serious and critical, as a readonly variable" {
    grep -qE '^readonly A11Y_BLOCKING_IMPACTS="serious critical"' scripts/gates/a11y
}

@test "a11y: replays each journey file in sorted order as trip-drive journey <file> --json" {
    clean_two_journeys
    run a11y_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(grep -F 'exec trip-drive' "$STUB_RUNS")" = 'pnpm exec trip-drive journey tests/e2e/journeys/alpha.yaml --json
pnpm exec trip-drive journey tests/e2e/journeys/beta.yaml --json' ]
}

@test "a11y: with no serious+ finding it passes and reports journeys, checkpoints and 0 blocking" {
    clean_two_journeys
    run a11y_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "a11y: 2 journey(s), 3 checkpoint(s), 0 blocking finding(s)" ]
}

@test "a11y: a serious finding fails the gate, naming the journey, checkpoint, scheme and rule" {
    journey alpha
    report alpha "[$(cp_json trips light),$(cp_json trips dark '[{"id":"color-contrast","impact":"serious","nodes":2}]')]"
    run a11y_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *alpha* ]]
    [[ $output == *trips* ]]
    [[ $output == *dark* ]]
    [[ $output == *color-contrast* ]]
    [[ $output != *"0 blocking finding(s)"* ]]
}

@test "a11y: a critical finding fails the gate even when the runner itself exited 0 (the gate reads the report)" {
    journey alpha
    report alpha "[$(cp_json home light '[{"id":"button-name","impact":"critical","nodes":1}]')]" true 0
    run a11y_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *button-name* ]]
}

@test "a11y: moderate and minor findings are reported but do not block" {
    journey alpha
    report alpha "[$(cp_json home light '[{"id":"region","impact":"moderate","nodes":1},{"id":"x-minor","impact":"minor","nodes":1}]'),$(cp_json home dark)]"
    run a11y_run
    echo "$output"
    [ "$status" -eq 0 ]
    [[ $output == *region* ]]
    [ "${lines[${#lines[@]} - 1]}" = "a11y: 1 journey(s), 2 checkpoint(s), 0 blocking finding(s)" ]
}

@test "a11y: a journey that fails before its checkpoints fails the gate (nothing sampled is not a pass)" {
    clean_two_journeys
    report beta '[]' false 1
    run a11y_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *beta* ]]
}

@test "a11y: fails closed with no journey files" {
    run a11y_run
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output != *"blocking finding(s)"* ]]
}

@test "a11y: fails closed when the journeys name no checkpoint at all" {
    journey alpha
    report alpha '[]'
    run a11y_run
    echo "$output"
    [ "$status" -ne 0 ]
}

@test "a11y: fails closed when trip-drive can't run (no report)" {
    journey alpha
    run a11y_run
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output != *"blocking finding(s)"* ]]
}

@test "a11y: a finding at a theme variant (chunk 44 S10) blocks, naming the variant, not just the scheme" {
    journey alpha
    report alpha "[$(cp_json home light),$(jq -nc '{name: "home", scheme: "dark", variant: "big-dark",
        violations: [{id: "color-contrast", impact: "serious", nodes: 2}]}')]"
    run a11y_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"BLOCKING tests/e2e/journeys/alpha.yaml: checkpoint home (big-dark): color-contrast, serious, 2 node(s)"* ]]
}
