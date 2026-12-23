#!/usr/bin/env bats
# scripts/gates/visual, snapshots at the journey checkpoints (BUILD 5.3; BUILD 6 deferred table,
# trigger C13). Built by C13, so it no longer fails closed as a placeholder.
#
# What it runs (C13's choice, as a11y does): it replays every journey file in
# tests/e2e/journeys/*.yaml, in sorted order, as `pnpm exec trip-drive journey <file> --json`, and
# reads each report's `checkpoints[].visual` ({baseline, diffPixels, actual?}) itself. It fails on
# a snapshot with more than VISUAL_MAX_DIFF_PIXELS (0) differing pixels, on a missing baseline
# (diffPixels null), and closed when it sampled nothing: no journey files, a journey that didn't run
# to a passing report, or no checkpoint at all. Its last line on a pass:
#   visual: <journeys> journey(s), <snapshots> snapshot(s), all within 0 differing pixel(s)
# `--update` replays them with TRIP_DRIVE_UPDATE_VISUAL=1, so the runner writes the baselines.
#
# The trip-drive runner is a stub `pnpm` on PATH, printing canned reports from $STUB_REPORTS.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    STUB_REPORTS="$BATS_TEST_TMPDIR/reports"
    mkdir -p "$REPO/scripts/gates" "$REPO/tests/e2e/journeys" "$STUBS" "$STUB_REPORTS"
    [ -f "$ROOT/scripts/gates/visual" ]
    [ -x "$ROOT/scripts/gates/visual" ]
    cp "$ROOT/scripts/gates/visual" "$REPO/scripts/gates/"
    # `pnpm exec trip-drive journey <file> --json`: records the call (and the update flag), prints
    # the canned report for <file>'s basename and exits with its canned code (default 0). With no
    # canned report it fails the way `pnpm exec` does for a missing bin.
    cat >"$STUBS/pnpm" <<'STUB'
#!/usr/bin/env bash
echo "pnpm $* update=${TRIP_DRIVE_UPDATE_VISUAL:-}" >>"$STUB_RUNS"
if [[ $1 == exec && $2 == trip-drive && $3 == journey ]]; then
    base=$(basename "$4" .yaml)
    if [[ -f $STUB_REPORTS/$base.json ]]; then
        cat "$STUB_REPORTS/$base.json"
        exit "$(cat "$STUB_REPORTS/$base.code" 2>/dev/null || echo 0)"
    fi
fi
echo 'Command "trip-drive" not found' >&2
exit 254
STUB
    chmod +x "$STUBS/pnpm"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs" STUB_REPORTS
    git -C "$REPO" init -q
    cd "$REPO"
}

visual_run() { scripts/gates/visual "$@" 2>&1; }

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

# cp_json <journey> <name> <scheme> [diffPixels]: one checkpoint result; diffPixels "null" means no
# baseline (the runner then names the screenshot it wrote).
cp_json() {
    jq -nc --arg j "$1" --arg n "$2" --arg s "$3" --argjson d "${4:-0}" \
        '{name: $n, scheme: $s, violations: [],
          visual: ({baseline: "tests/e2e/visual/\($j)/\($n)-\($s).png", diffPixels: $d} +
            (if $d == 0 then {} else {actual: "test-results/visual/\($j)/\($n)-\($s).png"} end))}'
}

clean_two_journeys() {
    journey alpha
    journey beta
    report alpha "[$(cp_json alpha trips light),$(cp_json alpha trips dark)]"
    report beta "[$(cp_json beta home light)]"
}

@test "visual: is no longer the fail-closed placeholder" {
    run grep -qF 'not built yet' scripts/gates/visual
    [ "$status" -eq 1 ]
}

@test "visual: the flag is on in .ai/gates-active.json (C13 flips it)" {
    [ "$(jq -r '.gates.visual.active' "$ROOT/.ai/gates-active.json")" = true ]
}

@test "visual: keeps its threshold, 0 differing pixels, as a readonly variable" {
    grep -qE '^readonly VISUAL_MAX_DIFF_PIXELS=0$' scripts/gates/visual
}

@test "visual: replays each journey file in sorted order as trip-drive journey <file> --json" {
    clean_two_journeys
    run visual_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(grep -F 'exec trip-drive' "$STUB_RUNS")" = 'pnpm exec trip-drive journey tests/e2e/journeys/alpha.yaml --json update=
pnpm exec trip-drive journey tests/e2e/journeys/beta.yaml --json update=' ]
}

@test "visual: with every snapshot at 0 differing pixels it passes and reports journeys and snapshots" {
    clean_two_journeys
    run visual_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "visual: 2 journey(s), 3 snapshot(s), all within 0 differing pixel(s)" ]
}

@test "visual: one differing pixel fails the gate, naming the journey, checkpoint, scheme, baseline and screenshot" {
    journey alpha
    report alpha "[$(cp_json alpha trips light),$(cp_json alpha trips dark 1)]"
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"DIFFERS tests/e2e/journeys/alpha.yaml: checkpoint trips (dark): 1 pixel(s) differ from tests/e2e/visual/alpha/trips-dark.png (this run's screenshot: test-results/visual/alpha/trips-dark.png)"* ]]
    [[ $output != *"all within"* ]]
}

@test "visual: a missing baseline fails the gate, naming the baseline it expected" {
    journey alpha
    report alpha "[$(cp_json alpha trips light null)]"
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"MISSING BASELINE tests/e2e/journeys/alpha.yaml: checkpoint trips (light): tests/e2e/visual/alpha/trips-light.png"* ]]
}

@test "visual: a checkpoint with no visual result in the report fails the gate" {
    journey alpha
    report alpha '[{"name":"trips","scheme":"light","violations":[]}]'
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"no visual result"* ]]
}

@test "visual: a journey that fails before its checkpoints fails the gate (nothing sampled is not a pass)" {
    clean_two_journeys
    report beta '[]' false 1
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *beta* ]]
}

@test "visual: fails closed with no journey files" {
    run visual_run
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output != *"all within"* ]]
}

@test "visual: fails closed when the journeys name no checkpoint at all" {
    journey alpha
    report alpha '[]'
    run visual_run
    echo "$output"
    [ "$status" -ne 0 ]
}

@test "visual: fails closed when trip-drive can't run (no report)" {
    journey alpha
    run visual_run
    echo "$output"
    [ "$status" -ne 0 ]
    [[ $output != *"all within"* ]]
}

@test "visual: --update replays with TRIP_DRIVE_UPDATE_VISUAL=1 and reports the baselines written" {
    clean_two_journeys
    run visual_run --update
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(grep -c 'update=1$' "$STUB_RUNS")" -eq 2 ]
    [ "${lines[${#lines[@]} - 1]}" = "visual: 2 journey(s), 3 baseline(s) written under tests/e2e/visual/" ]
}

@test "visual: an unknown argument is a usage error (exit 2) and replays nothing" {
    journey alpha
    run visual_run --bogus
    [ "$status" -eq 2 ]
    [ ! -e "$STUB_RUNS" ]
}

# Chunk 44 S10: the representative journey's theme variants. A variant's result carries
# `variant` (aqua-dark, ...) beside its `scheme` (the colour scheme it ran in), and its baseline is
# <checkpoint>-<variant>.png.

# var_json <journey> <name> <scheme> <variant> [diffPixels]: one theme-variant checkpoint result.
var_json() {
    jq -nc --arg j "$1" --arg n "$2" --arg s "$3" --arg v "$4" --argjson d "${5:-0}" \
        '{name: $n, scheme: $s, variant: $v, violations: [],
          visual: ({baseline: "tests/e2e/visual/\($j)/\($n)-\($v).png", diffPixels: $d} +
            (if $d == 0 then {} else {actual: "test-results/visual/\($j)/\($n)-\($v).png"} end))}'
}

# baselines <journey> <file>...: committed baseline PNGs in the scratch repo.
baselines() {
    local j=$1
    shift
    mkdir -p "tests/e2e/visual/$j"
    for f in "$@"; do printf 'png' >"tests/e2e/visual/$j/$f"; done
}

@test "visual: a theme variant's snapshots count, and the gate passes when they match" {
    journey alpha
    baselines alpha home-light.png home-dark.png home-aqua-dark.png
    report alpha "[$(cp_json alpha home light),$(cp_json alpha home dark),$(var_json alpha home dark aqua-dark)]"
    run visual_run
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "visual: 1 journey(s), 3 snapshot(s), all within 0 differing pixel(s)" ]
}

@test "visual: a missing variant baseline fails the gate, naming the variant and the file it expected" {
    journey alpha
    report alpha "[$(cp_json alpha home light),$(var_json alpha home light big-light null)]"
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"MISSING BASELINE tests/e2e/journeys/alpha.yaml: checkpoint home (big-light): tests/e2e/visual/alpha/home-big-light.png"* ]]
}

@test "visual: a differing variant snapshot fails the gate, naming the variant" {
    journey alpha
    report alpha "[$(var_json alpha home dark big-dark 3)]"
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"DIFFERS tests/e2e/journeys/alpha.yaml: checkpoint home (big-dark): 3 pixel(s) differ from tests/e2e/visual/alpha/home-big-dark.png"* ]]
}

@test "visual: bite: a committed baseline no snapshot of the run produced (a variant that stopped running) fails the gate" {
    journey alpha
    baselines alpha home-light.png home-dark.png home-aqua-light.png
    report alpha "[$(cp_json alpha home light),$(cp_json alpha home dark)]"
    run visual_run
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"NOT RUN tests/e2e/journeys/alpha.yaml: tests/e2e/visual/alpha/home-aqua-light.png"* ]]
    [[ $output != *"home-light.png"* ]]
    [[ $output != *"all within"* ]]
}

@test "visual: a baseline not run fails --update too (a stale baseline is removed by hand)" {
    journey alpha
    baselines alpha home-light.png home-gone.png
    report alpha "[$(cp_json alpha home light)]"
    run visual_run --update
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"NOT RUN tests/e2e/journeys/alpha.yaml: tests/e2e/visual/alpha/home-gone.png"* ]]
}

@test "visual: baselines of a journey file not in tests/e2e/journeys/ (a fixture's) are not its business" {
    clean_two_journeys
    baselines checkpoint-ok ok-light.png ok-dark.png
    run visual_run
    echo "$output"
    [ "$status" -eq 0 ]
}
