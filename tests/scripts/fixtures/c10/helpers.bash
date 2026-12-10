# Shared setup for the C10 machinery suites (fold-push.bats, race-test.bats, e2e-run.bats):
# an isolated git environment, the one-file CLI built once per file (C10-06), and throwaway repos
# with a bare `origin` (testing-strategy §1, machinery seam).
#
# The fixture (synthetic, ~demo): fixtures/c10/data/ is a data dir whose one op file (device A)
# holds two unfolded op lines (ids 1, 2); fixtures/c10/ops/ holds single op lines another writer
# appends: a3 (device A, id 3), b4 (device B, id 4), c5 (device C, id 5), and q6 (device B, id 6,
# a non-boolean `done`, which the fold quarantines as bad-value), and s7 (device A, id 7, a
# machine op (`seeded_from`) on task-a1, which op 1 already set, so the fold skips it). Every other
# op ticks a distinct task, so each id becomes its own clock entry; HLCs are in the past; `dev`
# matches the op file's directory.

bats_require_minimum_version 1.5.0

ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
C10="$ROOT/tests/scripts/fixtures/c10"
CLI="$BATS_FILE_TMPDIR/trip.mjs"
SCHEMA="$ROOT/schema"
FOLD_PUSH="$ROOT/scripts/data-ci/fold-push"

DEV_A=01JC000000000000000000DA01
DEV_B=01JC000000000000000000DB01
DEV_C=01JC000000000000000000DC01
OPS_A="~demo/ops/$DEV_A/2026-10.jsonl"
OPS_B="~demo/ops/$DEV_B/2026-10.jsonl"
OPS_C="~demo/ops/$DEV_C/2026-10.jsonl"

# op_id <n>: the fixture's op id n.
op_id() { printf '01JB%022d' "$1"; }

# c10_bundle_cli (setup_file): the bundled CLI, by the contract's bundle command, from the root.
c10_bundle_cli() {
    (cd "$ROOT" && node packages/cli/scripts/bundle.mjs --outfile "$CLI") >/dev/null
    [ -s "$CLI" ]
}

# c10_git_env: own HOME, no system config, no inherited repo or Actions variables, English git
# messages (the push rejections are read by kind). GIT_PASSTHROUGH as scripts/test-bats sets it.
c10_git_env() {
    T=$BATS_TEST_TMPDIR
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR GIT_PREFIX \
        GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_CONFIG \
        GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM XDG_CONFIG_HOME LEFTHOOK LEFTHOOK_EXCLUDE \
        GITHUB_ACTIONS GITHUB_RUN_ID GITHUB_RUN_ATTEMPT GITHUB_REPOSITORY GITHUB_WORKSPACE \
        GH_TOKEN GITHUB_TOKEN RACE_BRANCH_PREFIX
    export HOME="$T/home" GIT_CONFIG_NOSYSTEM=1 LC_ALL=C GIT_PASSTHROUGH=true
    mkdir -p "$HOME"
    printf '[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n' \
        >"$HOME/.gitconfig"
}

# c10_identity <repo>: a committer identity in the repo's own config (fold-push's caller sets it).
c10_identity() {
    git -C "$1" config user.name t
    git -C "$1" config user.email t@example.org
}

# c10_seed_origin: a bare $ORIGIN whose main holds the fixture data dir, unfolded; $SEED its sha.
c10_seed_origin() {
    ORIGIN="$T/origin.git"
    git init -q --bare -b main "$ORIGIN"
    local s="$T/seeder"
    git init -q -b main "$s"
    c10_identity "$s"
    cp -R "$C10/data/." "$s/"
    git -C "$s" add -A
    git -C "$s" commit -q --no-verify -m seed
    git -C "$s" remote add origin "$ORIGIN"
    git -C "$s" push -q origin main
    SEED=$(git -C "$s" rev-parse HEAD)
}

# c10_clone <name>: a clone of $ORIGIN at $T/<name>, identity set.
c10_clone() {
    git clone -q "$ORIGIN" "$T/$1"
    c10_identity "$T/$1"
}

# add_ops <clone> <fixture op file> <data-dir path>: appends the fixture's op line(s) to the path.
add_ops() {
    mkdir -p "$(dirname "$1/$3")"
    cat "$C10/ops/$2" >>"$1/$3"
}

# commit_push <clone> <message>: commits everything and pushes it to origin's main; prints the sha.
commit_push() {
    git -C "$1" add -A
    git -C "$1" commit -q --no-verify -m "$2"
    git -C "$1" push -q origin HEAD:refs/heads/main
    git -C "$1" rev-parse HEAD
}

# remote_sha <branch>: the bare origin's branch tip, or nothing when it doesn't exist.
remote_sha() { git -C "$ORIGIN" rev-parse --verify -q "refs/heads/$1" || true; }

# remote_refs: every ref of the bare origin with its sha.
remote_refs() { git -C "$ORIGIN" for-each-ref --format='%(refname) %(objectname)'; }

# bundle_of <rev>: bundle.json at a revision of the bare origin.
bundle_of() { git -C "$ORIGIN" show "$1:bundle.json"; }

# clock_ops <rev>: the op ids of the bundle's ~demo clock entries at <rev>, sorted, one per line.
clock_ops() {
    bundle_of "$1" | jq -r '.files["~demo/state/clock.json"].fields[].op' | sort
}

# fold_push <clone> [args...]: runs fold-push in the clone with the bundled CLI, the schema dir and
# a fresh $REPORT (bats `run`: $status, $output).
fold_push() {
    local dir=$1
    shift
    REPORTS=$((${REPORTS:-0} + 1))
    REPORT="$T/report-$REPORTS.json"
    cd "$dir" || return 1
    run bash "$FOLD_PUSH" --cli "${FOLD_CLI:-$CLI}" --schema-dir "$SCHEMA" --report "$REPORT" "$@"
    cd "$T" || return 1
}

# fold_push_bg <clone> <log> [args...]: starts fold-push in the background; $FP_PID, $REPORT.
fold_push_bg() {
    local dir=$1 log=$2
    shift 2
    REPORTS=$((${REPORTS:-0} + 1))
    REPORT="$T/report-$REPORTS.json"
    (cd "$dir" && exec bash "$FOLD_PUSH" --cli "${FOLD_CLI:-$CLI}" --schema-dir "$SCHEMA" \
        --report "$REPORT" "$@") >"$log" 2>&1 3>&- &
    FP_PID=$!
}

# fold_push_wait: waits for the background fold-push; $FP_STATUS its exit status.
fold_push_wait() {
    FP_STATUS=0
    wait "$FP_PID" || FP_STATUS=$?
}

# wait_for_pause <pid> <log>: returns once the background fold-push has printed attempt 1's
# fold-ran line (a sync point only, never an assertion) and has had time to reach its --pause
# (a `sleep` child, or 3 s at most). Fails at once if the process ends first, or after 60 s.
wait_for_pause() {
    local pid=$1 log=$2 deadline=$((SECONDS + 60))
    until grep -q 'fold-ran: run [^ ]* attempt 1:' "$log" 2>/dev/null; do
        kill -0 "$pid" 2>/dev/null || { cat "$log" >&2; return 1; }
        ((SECONDS < deadline)) || { cat "$log" >&2; return 1; }
        sleep 0.1
    done
    local i
    for ((i = 0; i < 30; i++)); do
        pgrep -P "$pid" -x sleep >/dev/null 2>&1 && return 0
        sleep 0.1
    done
}

# report <jq filter>: a value from $REPORT (raw).
report() { jq -r "$1" "$REPORT"; }
