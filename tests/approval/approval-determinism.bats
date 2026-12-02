#!/usr/bin/env bats
# A15 (BUILD 6.1, property 4): the same branch gives identical end states and an identical check
# result whatever the global, system, repo-local or GIT_CONFIG_PARAMETERS git config, and however
# the cairn export orders its keys and elements. (Differing git versions can't be produced in
# one test run; CI's git and the local git cover that between them.)

load approval-helpers

# Config that changes porcelain, diff or log output, path quoting, line endings or abbreviation.
CONFIGS=(
    core.quotePath=false
    core.quotePath=true
    core.autocrlf=true
    core.eol=crlf
    core.safecrlf=false
    core.abbrev=12
    core.precomposeUnicode=true
    core.ignoreCase=true
    color.ui=always
    color.diff=always
    log.showSignature=true
    log.decorate=full
    format.pretty=oneline
    diff.noprefix=true
    diff.mnemonicPrefix=true
    diff.renames=copies
    diff.relative=true
    i18n.logOutputEncoding=ISO-8859-1
    i18n.commitEncoding=ISO-8859-1
    advice.detachedHead=false
    pager.log=true
    status.showUntrackedFiles=all
)

setup() {
    gate_setup
    seed_main
    chunk chunk/15-x
    sed -i 's/^l2$/l2 changed/' .claude/hooks/a.sh
    put '.claude/hooks/naïve ü.sh' 'n'
    put $'.claude/hooks/tab\there.sh' 't'
    put .github/workflows/ci.yml $'name: ci\r\non: push\r\n'
    chmod +x .github/workflows/ci.yml
    put_export "$(gvp_doc project @local "[$(principle P1 'Keep it small.'), $(principle P2 'Naïve.')]")" \
        "$(gvp_doc other @local "[$(principle P9 'Other.')]")"
    commit 'feat: determinism fixture'
    items=$(scripts/gates/end-states --changed main chunk/15-x | jq -r '.[].item')
    mapfile -t list <<<"$items"
    make_record chunk/15-x chunk/15-x "${list[@]}"
    # L0's merge, on a detached HEAD: with local main left at origin/main, --matches still sees
    # the branch's changes against its merge-base with main (a merged branch changes nothing).
    git switch -q --detach main
    git merge -q --no-ff --no-verify -m 'merge: chunk/15-x' -m 'Chunk: chunk/15-x' chunk/15-x
    branches_file chunk/15-x
    # the baseline, in the clean environment
    base_states=$(scripts/gates/end-states HEAD)
    base_changed=$(scripts/gates/end-states --changed origin/main HEAD)
    base_check=$(scripts/gates/approval-check --range origin/main..HEAD)
    base_matches=$(scripts/gates/approval-check --matches chunk/15-x)
}

# same_everywhere <label>: end-states, the range check and --matches give the baseline output
# and exit 0 (the baseline passes).
same_everywhere() {
    local got
    got=$(scripts/gates/end-states HEAD) || {
        echo "$1: end-states failed"
        return 1
    }
    [[ $got == "$base_states" ]] || {
        echo "$1: end-states differ: $got"
        return 1
    }
    got=$(scripts/gates/end-states --changed origin/main HEAD)
    [[ $got == "$base_changed" ]] || {
        echo "$1: changed items differ: $got"
        return 1
    }
    got=$(scripts/gates/approval-check --range origin/main..HEAD) || {
        echo "$1: range check refused: $got"
        return 1
    }
    [[ $got == "$base_check" ]] || {
        echo "$1: range check output differs: $got"
        return 1
    }
    got=$(scripts/gates/approval-check --matches chunk/15-x) || {
        echo "$1: --matches failed: $got"
        return 1
    }
    [[ $got == "$base_matches" ]] || {
        echo "$1: --matches output differs: $got"
        return 1
    }
}

@test "A15: the baseline itself passes, and covers path, mode, non-ASCII and element items" {
    [[ ${base_check##*$'\n'} == "approval-check: pass" ]]
    jq -e 'has("path:.claude/hooks/naïve ü.sh") and has("path:.claude/hooks/tab\there.sh")
        and has("gvp:project#P1") and has("gvp:project#P2") and has("gvp:project#meta")
        and has("gvp:other#P9")' <<<"$base_states"
}

# The one-key-at-a-time loops are split into SLICES interleaved slices of CONFIGS, one test each,
# so `bats --jobs` runs them side by side (one loop is ~23 checks of four gate runs each). Every
# key is still checked in every place; the slicing test below proves the slices cover CONFIGS.
SLICES=4

# slice <n>: the CONFIGS entries of slice n (1..SLICES), one per line.
slice() {
    local i
    for ((i = $1 - 1; i < ${#CONFIGS[@]}; i += SLICES)); do echo "${CONFIGS[i]}"; done
}

@test "A15: the config slices cover every CONFIGS entry exactly once" {
    local n all=()
    for ((n = 1; n <= SLICES; n++)); do mapfile -t -O "${#all[@]}" all < <(slice "$n"); done
    [ "$(printf '%s\n' "${all[@]}" | sort)" = "$(printf '%s\n' "${CONFIGS[@]}" | sort)" ]
    [ "${#all[@]}" -eq "${#CONFIGS[@]}" ]
}

# vary_global <n>: each key of slice n alone in the global (HOME) config.
vary_global() {
    local kv
    while read -r kv; do
        git config --global "${kv%%=*}" "${kv#*=}"
        same_everywhere "global $kv"
        git config --global --unset-all "${kv%%=*}"
    done < <(slice "$1")
}

@test "A15: global (HOME) config variations give the identical result (slice 1)" { vary_global 1; }
@test "A15: global (HOME) config variations give the identical result (slice 2)" { vary_global 2; }
@test "A15: global (HOME) config variations give the identical result (slice 3)" { vary_global 3; }
@test "A15: global (HOME) config variations give the identical result (slice 4)" { vary_global 4; }

@test "A15: global (HOME) config, every variation at once, gives the identical result" {
    local kv
    for kv in "${CONFIGS[@]}"; do git config --global "${kv%%=*}" "${kv#*=}"; done
    same_everywhere "global, all at once"
}

@test "A15: system (GIT_CONFIG_SYSTEM) config variations give the identical result" {
    local kv
    unset GIT_CONFIG_NOSYSTEM
    export GIT_CONFIG_SYSTEM="$T/system-gitconfig"
    : >"$GIT_CONFIG_SYSTEM"
    for kv in "${CONFIGS[@]}"; do
        git config --file "$GIT_CONFIG_SYSTEM" "${kv%%=*}" "${kv#*=}"
    done
    same_everywhere "system, all at once"
}

# vary_local <n>: each key of slice n alone in the repo-local config.
vary_local() {
    local kv
    while read -r kv; do
        git config --local "${kv%%=*}" "${kv#*=}"
        same_everywhere "local $kv"
        git config --local --unset-all "${kv%%=*}"
    done < <(slice "$1")
}

@test "A15: repo-local config variations give the identical result (slice 1)" { vary_local 1; }
@test "A15: repo-local config variations give the identical result (slice 2)" { vary_local 2; }
@test "A15: repo-local config variations give the identical result (slice 3)" { vary_local 3; }
@test "A15: repo-local config variations give the identical result (slice 4)" { vary_local 4; }

# vary_parameters <n>: each key of slice n alone in GIT_CONFIG_PARAMETERS.
vary_parameters() {
    local kv
    while read -r kv; do
        GIT_CONFIG_PARAMETERS="'${kv%%=*}'='${kv#*=}'" same_everywhere "parameters $kv"
    done < <(slice "$1")
}

@test "A15: GIT_CONFIG_PARAMETERS variations give the identical result (slice 1)" { vary_parameters 1; }
@test "A15: GIT_CONFIG_PARAMETERS variations give the identical result (slice 2)" { vary_parameters 2; }
@test "A15: GIT_CONFIG_PARAMETERS variations give the identical result (slice 3)" { vary_parameters 3; }
@test "A15: GIT_CONFIG_PARAMETERS variations give the identical result (slice 4)" { vary_parameters 4; }

@test "A15: GIT_CONFIG_PARAMETERS and GIT_CONFIG_COUNT, every variation at once, give the identical result" {
    local kv params='' i=0
    for kv in "${CONFIGS[@]}"; do params+="'${kv%%=*}'='${kv#*=}' "; done
    GIT_CONFIG_PARAMETERS=$params same_everywhere "parameters, all at once"
    for kv in "${CONFIGS[@]}"; do
        export "GIT_CONFIG_KEY_$i=${kv%%=*}" "GIT_CONFIG_VALUE_$i=${kv#*=}"
        i=$((i + 1))
    done
    GIT_CONFIG_COUNT=$i same_everywhere "GIT_CONFIG_COUNT, all at once"
}

@test "A15: the same check in CI's fresh clone gives the identical result" {
    local c="$T/ci"
    git push -q --no-verify origin chunk/15-x HEAD:refs/heads/main
    git clone -q "$ORIGIN" "$c"
    git -C "$c" fetch -q --no-tags origin 'refs/approvals/*:refs/approvals/*'
    git -C "$c" config core.autocrlf true
    run --separate-stderr bash -c 'cd "$1" && scripts/gates/end-states "$2"' _ "$c" "$(git rev-parse HEAD)"
    [ "$status" -eq 0 ]
    [ "$output" = "$base_states" ]
}

@test "A15: a cairn export with keys, elements and documents reordered gives identical states" {
    git switch -q chunk/15-x
    # the same export, every object's keys reversed and every array of documents/elements reversed
    jq --indent 4 '(.documents |= (reverse | map(.elements |= reverse)))
        | walk(if type == "object" then to_entries | reverse | from_entries else . end)' \
        .gvp/export.json >"$T/reordered.json"
    cp "$T/reordered.json" .gvp/export.json
    [ "$(cat .gvp/export.json)" != "$(git show chunk/15-x:.gvp/export.json)" ]
    commit 'style: reorder the export'
    run --separate-stderr scripts/gates/end-states chunk/15-x
    [ "$status" -eq 0 ]
    [ "$output" = "$base_states" ]
    git switch -q main
    git reset -q --hard origin/main
    merge_chunk chunk/15-x
    run --separate-stderr scripts/gates/approval-check --range origin/main..main
    reason_is pass
}

@test "A15: the real cairn, at the pinned version, exports @local non-decision elements (optional)" {
    command -v cairn >/dev/null || skip "cairn isn't on PATH (CI doesn't install it)"
    [[ -f $CAIRN_PIN ]] || skip "no scripts/gates/cairn-version yet"
    [[ $(cairn --version) == "$(cat "$CAIRN_PIN")" ]] || skip "cairn isn't at the pinned version"
    unset APPROVAL_CAIRN
    chunk chunk/15-real main
    put .gvp/library/project.yaml $'meta:\n  name: demo\n  scope: project\n\ngoals:\n  - id: G1\n    name: Ship\n    statement: Ship it.\n    tags: []\n    maps_to: []\nprinciples:\n  - id: P1\n    name: Small\n    statement: Keep it small.\n    tags: []\n    maps_to: [demo:G1]\ndecisions:\n  - id: D1\n    name: Bats\n    rationale: Use bats.\n    tags: []\n    maps_to: [demo:P1]\n'
    commit 'feat: a real library'
    run --separate-stderr scripts/gates/end-states chunk/15-real
    [ "$status" -eq 0 ]
    jq -e 'has("gvp:project#G1") and has("gvp:project#P1") and has("gvp:project#meta")
        and (has("gvp:project#D1") | not)' <<<"$output"
}
