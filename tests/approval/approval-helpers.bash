# Shared fixtures for the approval-gate bite tests (BUILD 6.1): a bare `origin`, a clone `$W`
# holding copies of the real gate scripts from this worktree, a stub ci-checks and a stub cairn.
# Every case runs real git against real local repos; git_wrap only shadows it for the few cases
# one git can't produce (an older git, a race).

bats_require_minimum_version 1.5.0

ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
# Where the gate files are copied from: this worktree, unless APPROVAL_GATE_SRC points elsewhere
# (a candidate implementation under trial).
GATE_SRC=${APPROVAL_GATE_SRC:-$ROOT}
ZERO=0000000000000000000000000000000000000000
GATE_FILES=(
    scripts/gates/approval-check
    scripts/gates/approval-lib.sh
    scripts/gates/end-states
    scripts/gates/protected-paths
    scripts/gates/cairn-version
    scripts/gates/pre-push
    scripts/approve
)

# gate_setup: an isolated git environment (own HOME, no system config, no inherited repo
# variables), the stubs, an empty bare origin and an empty clone $W on main; cd into $W.
gate_setup() {
    T=$BATS_TEST_TMPDIR
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR GIT_PREFIX \
        GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_CONFIG \
        GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM LEFTHOOK LEFTHOOK_EXCLUDE XDG_CONFIG_HOME
    export HOME="$T/home" GIT_CONFIG_NOSYSTEM=1 LC_ALL=C
    mkdir -p "$HOME"
    printf '[user]\n\tname = t\n\temail = t@example.org\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n' \
        >"$HOME/.gitconfig"
    STUBS="$T/stubs"
    mkdir -p "$STUBS"
    # Stub cairn: --version answers the pin (or $STUB_CAIRN_VERSION); export prints
    # .gvp/export.json from its cwd. Every call is logged; $STUB_CAIRN_FAIL makes export fail.
    cat >"$STUBS/cairn" <<'STUB'
#!/usr/bin/env bash
echo "$PWD $*" >>"$CAIRN_CALLS"
case ${1:-} in
--version | -V)
    if [[ -n ${STUB_CAIRN_VERSION:-} ]]; then
        echo "$STUB_CAIRN_VERSION"
    else
        cat "$CAIRN_PIN" 2>/dev/null || echo 5.1.0
    fi
    ;;
export)
    if [[ -n ${STUB_CAIRN_FAIL:-} ]]; then
        echo "stub cairn: export failed" >&2
        exit 1
    fi
    cat .gvp/export.json
    ;;
*)
    echo "stub cairn: unexpected $*" >&2
    exit 2
    ;;
esac
STUB
    chmod +x "$STUBS/cairn"
    export APPROVAL_CAIRN="$STUBS/cairn" CAIRN_CALLS="$T/cairn-calls" CI_RUNS="$T/ci-runs" \
        CAIRN_PIN="$GATE_SRC/scripts/gates/cairn-version"
    export PATH="$ROOT/node_modules/.bin:$PATH"
    ORIGIN="$T/origin.git"
    W="$T/work"
    git init -q --bare -b main "$ORIGIN"
    git init -q -b main "$W"
    git -C "$W" remote add origin "$ORIGIN"
    cd "$W"
}

# put <path> <content>: write a file (no trailing newline added) under the current directory.
put() {
    mkdir -p "$(dirname "$1")"
    printf '%s' "$2" >"$1"
}

# commit <message>: stage everything and commit, hooks skipped (lefthook pre-commit needs pnpm).
commit() {
    git add -A
    git commit -q --no-verify -m "$1"
}

# The protected-path list the throwaway repos use: the machinery list the gate shipped with before
# v0 emptied the live one (the owner's direction, DECISIONS-v16), so the A-cases keep proving the
# gate's mechanics on real protected paths. The live list is checked in live-list.bats.
FIXTURE_PATHS="$BATS_TEST_DIRNAME/fixtures/protected-paths"

# install_gate [dir]: copy the real gate files that exist in $GATE_SRC (modes kept), the fixture
# protected-path list over the copied live one, its real lefthook.yml, and a stub ci-checks that
# logs its call and passes.
install_gate() {
    local d=${1:-.} f
    mkdir -p "$d/scripts/gates"
    for f in "${GATE_FILES[@]}"; do
        if [[ -e $GATE_SRC/$f ]]; then cp -p "$GATE_SRC/$f" "$d/$f"; fi
    done
    cp "$FIXTURE_PATHS" "$d/scripts/gates/protected-paths"
    cp "$GATE_SRC/lefthook.yml" "$d/lefthook.yml"
    printf '#!/usr/bin/env bash\necho "ci-checks $*" >>"$CI_RUNS"\n' >"$d/scripts/gates/ci-checks"
    chmod +x "$d/scripts/gates/ci-checks"
}

# base_files: the protected and unprotected files every seeded main starts with.
base_files() {
    put .claude/hooks/a.sh $'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n'
    chmod +x .claude/hooks/a.sh
    put .claude/settings.json '{}'
    put .github/workflows/ci.yml 'name: ci'
    put README.md 'readme'
    put src/app.txt 'app'
}

# seed_main: main holds the gate and the base files, pushed to origin (hooks skipped: this is
# history that already landed).
seed_main() {
    install_gate
    base_files
    commit 'chore: seed'
    git push -q --no-verify -u origin main
}

# chunk <branch> [start]: a new branch from main (or <start>), checked out.
chunk() {
    git switch -q -c "$1" "${2:-main}"
}

# merge_chunk <branch>: L0's local --no-ff merge into main, with the Chunk: trailer.
merge_chunk() {
    git switch -q main
    git merge -q --no-ff --no-verify -m "merge: $1" -m "Chunk: $1" "$1"
}

# land <branch>: merge_chunk, then push main with hooks skipped (a merge that already landed).
land() {
    merge_chunk "$1"
    git push -q --no-verify origin main
}

# branches_file <branch>...: write the approval-branches file directly (its format, per the
# contract), so check tests don't depend on --write-branches.
branches_file() {
    printf '%s\n' "$@" >"$(git rev-parse --git-path approval-branches)"
}

# make_record <ref branch> <rev> <item>...: build a record the way scripts/approve does (states
# from end-states at <rev>, absent when missing), push it, then move the local ref.
# RECORD_BRANCH overrides the record's branch field.
make_record() {
    local ref=$1 rev=$2 states items
    shift 2
    states=$(scripts/gates/end-states "$rev") || {
        echo "make_record: end-states $rev failed: $states" >&2
        return 1
    }
    items=$(jq -nc --argjson s "$states" \
        '[$ARGS.positional[] | {item: ., state: ($s[.] // "absent")}] | sort_by(.item)' --args "$@")
    make_record_raw "$ref" "$(jq -nS --arg b "${RECORD_BRANCH:-$ref}" --arg h "$(git rev-parse "$rev")" \
        --argjson i "$items" '{branch: $b, shownHead: $h, items: $i}')"
}

# make_record_raw <ref branch> <record.json content>: commit it at refs/approvals/<ref branch>
# (its parent: the ref's current record), push it, then move the local ref.
make_record_raw() {
    local ref=$1 blob tree parent record_commit
    blob=$(git hash-object -w --stdin <<<"$2")
    tree=$(printf '100644 blob %s\trecord.json\n' "$blob" | git mktree)
    parent=$(git rev-parse -q --verify "refs/approvals/$ref" || true)
    record_commit=$(git commit-tree ${parent:+-p "$parent"} -m "approval: $ref" "$tree")
    git push -q --no-verify origin "$record_commit:refs/approvals/$ref"
    git update-ref "refs/approvals/$ref" "$record_commit"
}

# path_state <rev> <path>: the oracle for a path item's state, "<mode> <blob oid>", from ls-tree.
path_state() {
    git ls-tree -z --full-tree "$1" -- ":(literal)$2" | tr '\0' '\n' |
        awk -F'\t' 'NF { split($1, m, " "); print m[1] " " m[3] }'
}

# check_range: L0's range check, as it runs it before a protected push.
check_range() {
    run --separate-stderr scripts/gates/approval-check --range origin/main..main
}

# pre_push_check <old> <new>: approval-check --pre-push with one refs/heads/main line, as the
# dispatcher hands it on.
pre_push_check() {
    run --separate-stderr scripts/gates/approval-check --pre-push <<<"refs/heads/main $2 refs/heads/main $1"
}

# reason_is <reason>: the run ended stdout with `approval-check: <reason>`, with the matching exit
# code (0 for pass and revert, 1 for a refusal).
reason_is() {
    local want=$1 code=1 last=''
    [[ $want == pass || $want == revert ]] && code=0
    ((${#lines[@]})) && last=${lines[${#lines[@]} - 1]}
    if [[ $last != "approval-check: $want" || $status -ne $code ]]; then
        echo "expected 'approval-check: $want' and exit $code; got exit $status"
        echo "stdout: $output"
        echo "stderr: ${stderr:-}"
        return 1
    fi
}

# refused: the run refused (exit 1) with a reason other than pass and revert.
refused() {
    local last=''
    ((${#lines[@]})) && last=${lines[${#lines[@]} - 1]}
    if [[ $status -ne 1 || $last != "approval-check: "* || $last == *": pass" || $last == *": revert" ]]; then
        echo "expected a refusal; got exit $status, stdout: $output, stderr: ${stderr:-}"
        return 1
    fi
}

# approve_yes <branch>...: run the real scripts/approve, answering y to every prompt.
approve_yes() {
    local answers='' b
    for b in "$@"; do answers+=$'y\n'; done
    run --separate-stderr scripts/approve "$@" <<<"$answers"
}

# ci_check <before> <after>: CI's guidance job on a push, in a fresh full clone of origin with
# refs/approvals/* fetched (as the job checks out, fetch-depth 0).
ci_check() {
    local c="$T/ci-$RANDOM$RANDOM"
    git clone -q "$ORIGIN" "$c"
    git -C "$c" fetch -q --no-tags origin 'refs/approvals/*:refs/approvals/*'
    run --separate-stderr bash -c 'cd "$1" && scripts/gates/approval-check --ci "$2" "$3"' _ "$c" "$1" "$2"
}

# git_wrap <bash body>: put a `git` first on PATH that runs <body> (with "$@" as git's arguments
# and $REAL_GIT the git it shadows) and execs the real git when <body> falls through. For the few
# cases real git can't produce here (another git version, a race between two processes).
git_wrap() {
    REAL_GIT=$(command -v git)
    export REAL_GIT
    mkdir -p "$T/wrap"
    printf '#!/usr/bin/env bash\n%s\nexec "$REAL_GIT" "$@"\n' "$1" >"$T/wrap/git"
    chmod +x "$T/wrap/git"
    export PATH="$T/wrap:$PATH"
}

# gvp_doc <documentPath> <source> <elements json array> [meta json]: one exported document.
gvp_doc() {
    local meta='{"name": "demo", "scope": "project", "inherits": null, "defaults": null, "definitions": null}'
    jq -nc --arg p "$1" --arg s "$2" --argjson e "$3" --argjson m "${4:-$meta}" \
        '{name: "demo", documentPath: $p, source: $s, meta: $m, elements: $e}'
}

# principle <id> <statement> [extra json]: an exported principle element.
principle() {
    jq -nc --arg id "$1" --arg st "$2" --argjson x "${3:-"{}"}" \
        '{id: $id, name: $id, status: "active", tags: [], maps_to: [], statement: $st,
          _category: "principle", _libraryId: ("demo:" + $id), _canonicalId: ("@local:project:" + $id)} + $x'
}

# decision <id> <rationale>: an exported decision element.
decision() {
    jq -nc --arg id "$1" --arg r "$2" \
        '{id: $id, name: $id, status: "active", tags: [], maps_to: [], rationale: $r,
          _category: "decision", _libraryId: ("demo:" + $id), _canonicalId: ("@local:project:" + $id)}'
}

# put_export <document json>...: write .gvp/export.json (what the stub cairn prints).
put_export() {
    mkdir -p .gvp
    jq -nS '{documents: $ARGS.positional | map(fromjson), categories: {}, tags: {}}' --args "$@" \
        >.gvp/export.json
}
