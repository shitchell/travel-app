#!/usr/bin/env bats
# The red-main recovery's git side (BUILD 3.1, 6.1): scripts/red-main-case decides the plain case
# (A39), and commit-msg accepts the recovery's own commits (A37).

load approval-helpers

setup() {
    gate_setup
    seed_main
    if [[ -e $ROOT/scripts/red-main-case ]]; then cp -p "$ROOT/scripts/red-main-case" scripts/; fi
}

# landed <branch> [message trailer]: a chunk with one commit, merged --no-ff with that trailer
# (default "Chunk: <branch>"; empty for none), pushed, and origin/main fetched; sets M.
landed() {
    chunk "$1"
    put "src/$1.txt" x
    commit "feat: $1"
    git switch -q main
    local msg=(-m "merge: $1")
    [[ -z ${2-Chunk: $1} ]] || msg+=(-m "${2-Chunk: $1}")
    git merge -q --no-ff --no-verify "${msg[@]}" "$1"
    git push -q --no-verify origin main
    git fetch -q origin
    M=$(git rev-parse HEAD)
}

case_is() {
    run --separate-stderr scripts/red-main-case "$1"
}

@test "A39: a red chunk merge still at origin/main's head is the plain case" {
    landed chunk/40-x
    case_is "$M"
    [ "$status" -eq 0 ]
    [ "$output" = plain ]
}

@test "A39: a red chunk merge with a later commit on top (pushed by hand) is the declared stop" {
    landed chunk/40-x
    put src/later.txt later
    commit 'fix: on top'
    git push -q --no-verify origin main
    git fetch -q origin
    case_is "$M"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
}

@test "A39: a head that isn't a merge (a fast-forward or a revert) is the declared stop" {
    chunk chunk/40-ff
    put src/ff.txt ff
    commit 'feat: ff'
    git switch -q main
    git merge -q --ff-only chunk/40-ff
    git push -q --no-verify origin main
    git fetch -q origin
    case_is "$(git rev-parse HEAD)"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
    landed chunk/40-y
    git revert --no-edit -m 1 HEAD >/dev/null
    git push -q --no-verify origin main
    git fetch -q origin
    case_is "$(git rev-parse HEAD)"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
}

@test "A39: a merge with no Chunk: trailer is the declared stop" {
    landed chunk/40-x ''
    case_is "$M"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
}

@test "A39: the last Chunk: line counts; one whose value holds whitespace is no trailer" {
    landed chunk/40-x $'Chunk: stage/0-ground\nChunk: chunk/40-x'
    case_is "$M"
    [ "$status" -eq 0 ]
    [ "$output" = plain ]
    landed chunk/40-y $'Chunk: chunk/40-y\nChunk: chunk/40-y extra'
    case_is "$M"
    [ "$status" -eq 1 ]
    [[ $output == "stop: "*"no Chunk: trailer"* ]]
}

@test "A39: a raw merge message ending in blank lines is read as approval-check reads it" {
    chunk chunk/40-x
    put src/chunk-40-x.txt x
    commit 'feat: chunk/40-x'
    git switch -q main
    M=$(printf 'merge: chunk/40-x\n\nChunk: chunk/40-x\n\n' |
        git commit-tree -p main -p chunk/40-x "$(git rev-parse 'chunk/40-x^{tree}')")
    [[ $(git cat-file commit "$M"; echo x) == *$'Chunk: chunk/40-x\n\nx' ]]
    git merge -q --ff-only "$M"
    git push -q --no-verify origin main
    git fetch -q origin
    case_is "$M"
    [ "$status" -eq 0 ]
    [ "$output" = plain ]
}

@test "A39: a reland merge (Chunk: chunk/<n>-<slug>-r<k>) is the declared stop" {
    landed chunk/40-x-r1
    case_is "$M"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
}

@test "A39: a stage merge (Chunk: stage/0-ground) is the declared stop" {
    landed stage/0-ground
    case_is "$M"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
}

@test "A39: a sha that isn't origin/main (not fetched yet, or older) is the declared stop" {
    landed chunk/40-a
    first=$M
    landed chunk/40-b
    case_is "$first"
    [ "$status" -eq 1 ]
    [[ $output == stop:* ]]
}

# ---------------------------------------------------------------- A37: commit-msg

# message_of <rev>: the commit's message, as commit-msg would get it.
message_of() {
    git cat-file commit "$1" | sed '1,/^$/d'
}

commitlint_ok() {
    run bash -c 'cd "$1" && node_modules/.bin/commitlint --edit "$2"' _ "$ROOT" "$2"
    [ "$status" -eq 0 ] || {
        echo "commitlint refused $1: $output"
        return 1
    }
}

@test "A37: commitlint accepts git's Revert \"…\" subject for the main revert" {
    landed chunk/37-x
    git revert --no-edit -m 1 HEAD >/dev/null
    message_of HEAD >"$T/msg"
    [[ $(head -1 "$T/msg") == 'Revert "merge: chunk/37-x"' ]]
    commitlint_ok revert "$T/msg"
}

@test "A37: commitlint accepts git's Reapply \"…\" subject for the reland's first commit" {
    landed chunk/37-x
    git revert --no-edit -m 1 HEAD >/dev/null
    r=$(git rev-parse HEAD)
    chunk chunk/37-x-r1
    git revert --no-edit "$r" >/dev/null
    message_of HEAD >"$T/msg"
    [[ $(head -1 "$T/msg") == 'Reapply "merge: chunk/37-x"' ]]
    commitlint_ok reapply "$T/msg"
}

@test "A37: refs-trailer accepts the Revert and Reapply subjects of a packages/core change" {
    chunk chunk/37-core
    put packages/core/a.ts 'export const a = 1;'
    git add -A
    git commit -q --no-verify -m 'feat(core): a' -m 'Refs: D1'
    land chunk/37-core
    git revert --no-edit -m 1 HEAD >/dev/null
    message_of HEAD >"$T/revert-msg"
    git reset -q --soft HEAD~1
    run "$ROOT/scripts/gates/refs-trailer" "$T/revert-msg"
    [ "$status" -eq 0 ]
    git commit -q --no-verify -F "$T/revert-msg"
    r=$(git rev-parse HEAD)
    git revert --no-edit "$r" >/dev/null
    message_of HEAD >"$T/reapply-msg"
    git reset -q --soft HEAD~1
    [ -n "$(git diff --cached --name-only -- packages/core)" ]
    run "$ROOT/scripts/gates/refs-trailer" "$T/reapply-msg"
    [ "$status" -eq 0 ]
}
