#!/usr/bin/env bats
# scripts/gates/genericness: a total allowlist of identifier vocabulary (BUILD 6).
# The owner-specific strings live only in tests/fixtures/genericness/, which the gate exempts;
# each planted/<case>.<ext> has a planted/<case>.expect naming the one token it must be caught on.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    GATE="$ROOT/scripts/gates/genericness"
    FIX="$ROOT/tests/fixtures/genericness"
}

# A scratch repo holding a copy of the gate, so staged and whole-tree runs can be planted.
scratch_repo() {
    REPO="$BATS_TEST_TMPDIR/repo"
    mkdir -p "$REPO/scripts/gates"
    cp -r "$ROOT/scripts/gates/genericness" "$ROOT/scripts/gates/genericness.mjs" \
        "$ROOT/scripts/gates/genericness.d" "$REPO/scripts/gates/"
    git -C "$REPO" init -q
    printf 'The trip plan lists every stop.\n' >"$REPO/notes.md"
    cd "$REPO"
}

@test "each planted owner identifier fails, caught on exactly its planted token" {
    local n=0
    for expect in "$FIX"/planted/*.expect; do
        token=$(<"$expect")
        file=$(ls "${expect%.expect}".* | grep -v '\.expect$')
        run "$GATE" --no-exempt "$file"
        echo "$file (expect \"$token\") -> $status"
        echo "$output"
        [ "$status" -eq 1 ]
        findings=$(grep -c ': "' <<<"$output")
        [ "$findings" -ge 1 ]
        [ "$(grep ': "' <<<"$output" | grep -cF "\"$token")" -eq "$findings" ]
        n=$((n + 1))
    done
    [ "$n" -ge 10 ]
}

@test "generic text with allowlisted hosts, words and ~demo passes" {
    run "$GATE" --no-exempt "$FIX/ok/clean.md"
    echo "$output"
    [ "$status" -eq 0 ]
}

@test "tests/fixtures/genericness/** is exempt by default" {
    run "$GATE" "$FIX"/planted/*
    [ "$status" -eq 0 ]
}

@test "a planted file in a tracked tree fails the whole-tree run" {
    scratch_repo
    run "$GATE"
    echo "$output"
    [ "$status" -eq 0 ]
    cp "$FIX/planted/owner-handle.txt" readme.txt
    run "$GATE"
    [ "$status" -eq 1 ]
    [[ $output == *"readme.txt:1: word not in vocabulary: \"$(<"$FIX/planted/owner-handle.expect")\""* ]]
}

@test "the same file under tests/fixtures/genericness/ passes the whole-tree run" {
    scratch_repo
    mkdir -p tests/fixtures/genericness
    cp "$FIX/planted/owner-handle.txt" tests/fixtures/genericness/
    run "$GATE"
    [ "$status" -eq 0 ]
}

@test "--staged checks the index content, not the working tree" {
    scratch_repo
    cp "$FIX/staged.md" staged.md
    git add staged.md
    printf 'Ask the owner.\n' >staged.md
    run "$GATE" --staged
    [ "$status" -eq 1 ]
    [[ $output == *"staged.md:1: word not in vocabulary: \"$(<"$FIX/planted/owner-name.expect")\""* ]]
    run "$GATE"
    [ "$status" -eq 0 ]
}

@test "UUIDs (cairn provenance ids) are skipped, but a word beside one is still checked" {
    scratch_repo
    printf 'id: 0%s-9f2e-4c1a-bd7e-a1c3e5f7b9d2\n' "$(printf '%s' ec f adb3)" >ids.yaml
    run "$GATE" ids.yaml
    echo "$output"
    [ "$status" -eq 0 ]
    # A UUID-shaped run that isn't one (a letter outside hex) is read as words. Built at run
    # time, so this file's own text stays generic.
    printf 'id: 0%s-9f2e-4c1a-bd7e-a1c3e5f7b9dz\n' "$(printf '%s' ec f adb3)" >ids.yaml
    run "$GATE" ids.yaml
    echo "$output"
    [ "$status" -eq 1 ]
}

@test "file paths are checked too" {
    scratch_repo
    name=$(<"$FIX/dir-name/name")
    mkdir -p "$name"
    printf 'plan\n' >"$name/notes.md"
    run "$GATE"
    [ "$status" -eq 1 ]
    [[ $output == *"$name/notes.md (path): word not in vocabulary: \"$name\""* ]]
}

@test "a symlink to an absolute home path fails" {
    scratch_repo
    ln -s "$(<"$FIX/symlink-target")" link
    run "$GATE"
    [ "$status" -eq 1 ]
    [[ $output == *'link:1: absolute home path'* ]]
}

@test "the repository's own tracked text passes" {
    cd "$ROOT"
    run "$GATE"
    echo "$output" | tail -20
    [ "$status" -eq 0 ]
}
